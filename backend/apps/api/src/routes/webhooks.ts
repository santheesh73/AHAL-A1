// S01 POST /webhooks/github — raw-body HMAC check, then ignore (204), or dedupe by delivery ID and enqueue (202).
// No database work here: the handler only touches Redis, so it answers well within GitHub's limits (B6, ADR 0016).
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';

import type { ApiConfig } from '@ahal/config';
import { endpointById, HANDLED_WEBHOOK_EVENTS } from '@ahal/contracts';
import { verifyWebhookSignature } from '@ahal/github';
import { analyzePrJobId, CLOSED_HEAD } from '@ahal/queues';

import { sendProblem } from '../problem.js';
import { planWebhook, WebhookPayloadError, type PlannedJob } from '../webhooks/plan.js';
import type { WebhookSink } from '../webhooks/sink.js';

const MAX_PAYLOAD_BYTES = 25 * 1024 * 1024; // GitHub caps webhook payloads at 25 MB.

type Payload = {
  action?: string;
  ref?: string;
  repository?: { default_branch?: string };
  check_run?: { app?: { id?: number } };
};

/** Whether AHAL acts on this event (Contract.md §14 S01 "Handled events"). */
export function isHandledEvent(event: string, payload: Payload, githubAppId?: string): boolean {
  if (!Object.hasOwn(HANDLED_WEBHOOK_EVENTS, event)) return false;
  const actions = HANDLED_WEBHOOK_EVENTS[event];
  if (actions && (payload.action === undefined || !actions.includes(payload.action))) return false;
  if (event === 'push') {
    const branch = payload.repository?.default_branch;
    return branch !== undefined && payload.ref === `refs/heads/${branch}`;
  }
  if (event === 'check_run' && githubAppId !== undefined)
    return payload.check_run?.app?.id === Number(githubAppId);
  return true;
}

const header = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

export interface WebhookDeps {
  sink: WebhookSink;
  /** Epoch ms; injectable for tests. */
  now?: () => number;
}

type EnqueueOutcome = { queue: string; jobId: string; result: 'enqueued' | 'stale' };

/**
 * Enqueue one planned job. A push's analyze-pr (or a PR close) first advances the PR's latest head (compare-and-set
 * on `pull_request.updated_at`): an out-of-order older delivery is dropped, and a newer head removes the older head's
 * waiting job. On a timestamp tie neither job is removed: both run and ask GitHub which head is current. A re-run is
 * enqueued only while its head is still the latest (or the latest is ambiguous).
 */
async function enqueueJob(
  sink: WebhookSink,
  job: PlannedJob,
  log: FastifyBaseLogger,
): Promise<EnqueueOutcome> {
  const out = { queue: job.queue, jobId: job.jobId };
  if (job.latest) {
    const { repoId, prNumber, head } = job.latest;
    const r = await sink.advanceLatest(repoId, prNumber, head);
    if (!r.advanced && r.reason === 'stale') return { ...out, result: 'stale' };
    await sink.enqueue(job);
    if (r.advanced && r.previous && r.previous !== CLOSED_HEAD && !r.tie) {
      const previousJob = analyzePrJobId(repoId, prNumber, r.previous);
      const removed = await sink.removeWaiting('analyze-pr', previousJob);
      log.info({ repoId, prNumber, superseded: r.previous, removed }, 'older head superseded');
    }
    if (r.advanced && r.tie)
      log.warn({ repoId, prNumber, previous: r.previous }, 'two heads with the same updated_at');
    return { ...out, result: 'enqueued' };
  }
  if (job.onlyIfLatest) {
    const { repoId, prNumber, sha } = job.onlyIfLatest;
    const latest = await sink.readLatest(repoId, prNumber);
    if (latest && latest.sha !== sha && !latest.ambiguous) return { ...out, result: 'stale' };
  }
  await sink.enqueue(job);
  return { ...out, result: 'enqueued' };
}

export async function registerWebhookRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  deps?: WebhookDeps,
): Promise<void> {
  const now = deps?.now ?? Date.now;
  await app.register((scope, _options, done) => {
    // Keep the raw body: the signature covers the exact bytes GitHub sent.
    scope.removeContentTypeParser('application/json');
    scope.addContentTypeParser(
      'application/json',
      { parseAs: 'string', bodyLimit: MAX_PAYLOAD_BYTES },
      (_req, body, done) => done(null, body),
    );

    scope.post(
      '/webhooks/github',
      {
        bodyLimit: MAX_PAYLOAD_BYTES,
        config: { rateLimit: false, endpoint: endpointById.S01 },
        schema: {
          response: {
            200: endpointById.S01.responses[200].schema,
            202: endpointById.S01.responses[202].schema,
            400: endpointById.S01.responses[400].schema,
            401: endpointById.S01.responses[401].schema,
            503: endpointById.S01.responses[503].schema,
          },
        },
      },
      async (request, reply) => {
        const raw = typeof request.body === 'string' ? request.body : '';
        const signature = header(request.headers['x-hub-signature-256']);
        if (!(await verifyWebhookSignature(config.GITHUB_WEBHOOK_SECRET, raw, signature))) {
          request.log.warn('webhook rejected: invalid signature');
          return sendProblem(reply, 'invalid_signature', 'Webhook signature verification failed.');
        }
        const event = header(request.headers['x-github-event']);
        const deliveryId = header(request.headers['x-github-delivery']);
        if (!event || !deliveryId)
          return sendProblem(
            reply,
            'bad_request',
            'X-GitHub-Event and X-GitHub-Delivery are required.',
          );

        let payload: Payload;
        try {
          payload = JSON.parse(raw) as Payload;
        } catch {
          return sendProblem(reply, 'bad_request', 'Webhook body is not valid JSON.');
        }

        const log = request.log.child({ event, action: payload.action, deliveryId });
        if (!isHandledEvent(event, payload, config.GITHUB_APP_ID)) {
          log.info('webhook ignored');
          // 204 has no body, so it has no response schema; widen the typed status union.
          return reply.code(204 as never).send();
        }
        const receivedAt = now();
        if (!deps) {
          // No queue wired (contract tests, API_SERVE_MOCKS): verify and acknowledge only.
          log.info('webhook accepted (no queue configured)');
          return reply.code(202).send({ accepted: true as const, deliveryId });
        }

        let plan;
        try {
          plan = planWebhook(event, payload, deliveryId, receivedAt);
        } catch (e) {
          if (!(e instanceof WebhookPayloadError)) throw e;
          log.warn({ err: e.message }, 'webhook payload rejected');
          return sendProblem(reply, 'bad_request', e.message);
        }
        if (plan.kind === 'ignore') {
          log.info({ reason: plan.reason }, 'webhook ignored');
          return reply.code(204 as never).send();
        }

        const { sink } = deps;
        let claimed = false;
        try {
          claimed = await sink.claimDelivery(deliveryId);
          if (!claimed) {
            log.info('webhook duplicate delivery');
            return reply.code(200).send({ duplicate: true as const, deliveryId });
          }
          const outcomes: EnqueueOutcome[] = [];
          // Sequential: a PR's jobs share its latest-head key, and the order keeps logs readable.
          for (const job of plan.jobs) outcomes.push(await enqueueJob(sink, job, log));
          log.info({ jobs: outcomes, note: plan.note }, 'webhook accepted');
          return await reply.code(202).send({ accepted: true as const, deliveryId });
        } catch (e) {
          // Redis or the queue is down: forget the delivery so a redelivery (the worker's sweep, or a manual one) is
          // processed, and say so.
          if (claimed) await sink.releaseDelivery(deliveryId).catch(() => undefined);
          log.error({ err: e instanceof Error ? e.message : String(e) }, 'webhook enqueue failed');
          reply.header('retry-after', '60');
          return sendProblem(
            reply,
            'unavailable',
            'The job queue is unavailable; redeliver later.',
          );
        }
      },
    );
    done();
  });
}
