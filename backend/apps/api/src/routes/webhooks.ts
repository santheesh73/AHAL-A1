// S01 POST /webhooks/github — raw-body HMAC check, then accept (202) or ignore (204).
// Dedup by delivery ID and enqueueing are milestone B6.
import type { FastifyInstance } from 'fastify';

import type { ApiConfig } from '@ahal/config';
import { endpointById, HANDLED_WEBHOOK_EVENTS } from '@ahal/contracts';
import { verifyWebhookSignature } from '@ahal/github';

import { sendProblem } from '../problem.js';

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

export async function registerWebhookRoutes(
  app: FastifyInstance,
  config: ApiConfig,
): Promise<void> {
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
            401: endpointById.S01.responses[401].schema,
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
        // TODO(B6): deduplicate by X-GitHub-Delivery (kept 7 days → 200 { duplicate: true }) and enqueue
        // analyze-pr / backfill-repo / index-commit / mine-history / ingest-ci via @ahal/queues.
        log.info('webhook accepted');
        return reply.code(202).send({ accepted: true as const, deliveryId });
      },
    );
    done();
  });
}
