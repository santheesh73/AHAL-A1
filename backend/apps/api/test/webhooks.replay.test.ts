// S01 replay tests (B6 acceptance): constructed GitHub payloads through the real route, with an in-memory sink that
// follows the Redis semantics (dedupe NX, the latest-head compare-and-set, BullMQ job-ID dedupe). The same scenarios
// run against real Redis and BullMQ in webhooks.int.test.ts.
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';

import type { AdvanceResult, LatestHead, QueueName } from '@ahal/queues';

import type { PlannedJob } from '../src/webhooks/plan.js';
import type { WebhookSink } from '../src/webhooks/sink.js';
import { buildTestApp } from './helpers.js';
import {
  BASE,
  deliver,
  fixture,
  HEAD_1,
  HEAD_2,
  newDeliveryId,
  REPO_ID,
  synchronize,
} from './webhook-replay.js';

class FakeSink implements WebhookSink {
  deliveries = new Set<string>();
  latest = new Map<string, LatestHead>();
  /** Waiting jobs by queue + job ID (insertion order). */
  jobs = new Map<string, PlannedJob>();
  removed: string[] = [];
  failEnqueue = false;

  claimDelivery(id: string) {
    if (this.deliveries.has(id)) return Promise.resolve(false);
    this.deliveries.add(id);
    return Promise.resolve(true);
  }
  releaseDelivery(id: string) {
    this.deliveries.delete(id);
    return Promise.resolve();
  }
  /** The Lua compare-and-set of @ahal/queues: epoch-ms order, a tie between different heads is ambiguous. */
  advanceLatest(
    repoId: string,
    pr: number,
    head: Pick<LatestHead, 'sha' | 'updatedAt'>,
  ): Promise<AdvanceResult> {
    const key = `${repoId}:${pr}`;
    const cur = this.latest.get(key);
    const ts = Date.parse(head.updatedAt);
    const curTs = cur ? Date.parse(cur.updatedAt) : null;
    if (curTs !== null && curTs > ts) return Promise.resolve({ advanced: false, reason: 'stale' });
    if (cur && cur.sha === head.sha) {
      if (curTs! < ts) this.latest.set(key, { ...head });
      return Promise.resolve({ advanced: false, reason: 'current' });
    }
    const tie = curTs === ts;
    this.latest.set(key, { ...head, ...(tie ? { ambiguous: true } : {}) });
    return Promise.resolve({ advanced: true, previous: cur?.sha ?? null, tie });
  }
  readLatest(repoId: string, pr: number) {
    return Promise.resolve(this.latest.get(`${repoId}:${pr}`) ?? null);
  }
  enqueue(job: PlannedJob) {
    if (this.failEnqueue) return Promise.reject(new Error('connection is closed'));
    const key = `${job.queue}/${job.jobId}`;
    if (!this.jobs.has(key)) this.jobs.set(key, job); // BullMQ: an existing job ID is a no-op
    return Promise.resolve();
  }
  removeWaiting(queue: QueueName, jobId: string) {
    this.removed.push(jobId);
    return Promise.resolve(this.jobs.delete(`${queue}/${jobId}`));
  }
  close() {
    return Promise.resolve();
  }
  queued(queue?: QueueName) {
    return [...this.jobs.values()].filter((j) => !queue || j.queue === queue);
  }
}

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function setup(now = 1_765_000_000_000) {
  const sink = new FakeSink();
  app = await buildTestApp({ webhooks: { sink, now: () => now } });
  return { sink, app };
}

const jobIdOf = (head: string) => `${REPO_ID}.1347.${head}`;

describe('S01 routing', () => {
  it('pull_request.opened → one analyze-pr job with deterministic IDs and the receive time', async () => {
    const { sink, app } = await setup();
    const res = await deliver(app, 'pull_request', fixture('pull_request.opened'), 'deliv-1');
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ accepted: true, deliveryId: 'deliv-1' });
    expect(sink.queued()).toEqual([
      expect.objectContaining({
        queue: 'analyze-pr',
        jobId: jobIdOf(HEAD_1),
        payload: {
          repoId: REPO_ID,
          installationId: 42,
          prNumber: 1347,
          headSha: HEAD_1,
          baseSha: BASE,
          repo: { githubRepoId: 1296269, fullName: 'octo-org/hello-world', private: true },
          deliveryId: 'deliv-1',
          receivedAt: 1_765_000_000_000,
          prUpdatedAt: '2026-12-01T10:00:00Z',
          // Display fields for the dashboard (B7); the fixture's user has no avatar_url, so none is sent.
          prMeta: {
            title: 'Add retry to checkout',
            url: 'https://github.com/octo-org/hello-world/pull/1347',
            authorLogin: 'octocat',
            baseRef: 'main',
          },
        },
      }),
    ]);
    expect(sink.latest.get(`${REPO_ID}:1347`)).toEqual({
      sha: HEAD_1,
      updatedAt: '2026-12-01T10:00:00Z',
    });
  });

  it('skips draft pull requests with 204 and enqueues nothing', async () => {
    const { sink, app } = await setup();
    const res = await deliver(app, 'pull_request', fixture('pull_request.opened.draft'));
    expect(res.statusCode).toBe(204);
    expect(sink.queued()).toHaveLength(0);
    expect(sink.deliveries.size).toBe(0);
  });

  it('pull_request.closed (merged) → github-sync pr_closed; the PR stops being analysed', async () => {
    const { sink, app } = await setup();
    await deliver(app, 'pull_request', synchronize(HEAD_2, '2026-12-01T10:05:00Z'));
    const res = await deliver(
      app,
      'pull_request',
      fixture('pull_request.closed.merged'),
      'd-close',
    );
    expect(res.statusCode).toBe(202);
    expect(sink.queued()).toEqual([
      expect.objectContaining({
        queue: 'github-sync',
        jobId: 'sync.d-close',
        payload: {
          deliveryId: 'd-close',
          event: {
            kind: 'pr_closed',
            installationId: 42,
            repo: { githubRepoId: 1296269, fullName: 'octo-org/hello-world', private: true },
            prNumber: 1347,
            headSha: HEAD_2,
            merged: true,
            mergedAt: '2026-12-01T11:00:00Z',
            updatedAt: '2026-12-01T11:00:00Z',
            meta: {
              title: 'Add retry to checkout',
              url: 'https://github.com/octo-org/hello-world/pull/1347',
              authorLogin: 'octocat',
              baseRef: 'main',
            },
          },
        },
      }),
    ]);
    // The waiting analysis of the closed PR's head is dropped, and the latest head is the closed marker.
    expect(sink.removed).toEqual([jobIdOf(HEAD_2)]);
    expect(sink.latest.get(`${REPO_ID}:1347`)).toEqual({
      sha: 'closed',
      updatedAt: '2026-12-01T11:00:00Z',
    });
  });

  it('push to the default branch → index-commit + mine-history', async () => {
    const { sink, app } = await setup();
    expect((await deliver(app, 'push', fixture('push.default-branch'))).statusCode).toBe(202);
    const sha = 'd'.repeat(40);
    expect(sink.queued().map((j) => [j.queue, j.jobId, j.payload])).toEqual([
      ['index-commit', `index.${REPO_ID}.${sha}`, { repoId: REPO_ID, installationId: 42, sha }],
      [
        'mine-history',
        `mine.${REPO_ID}.${sha}`,
        { repoId: REPO_ID, installationId: 42, untilSha: sha },
      ],
    ]);
  });

  it('workflow_run.completed → ingest-ci', async () => {
    const { sink, app } = await setup();
    expect((await deliver(app, 'workflow_run', fixture('workflow_run.completed'))).statusCode).toBe(
      202,
    );
    expect(sink.queued().map((j) => [j.queue, j.payload])).toEqual([
      ['ingest-ci', { repoId: REPO_ID, installationId: 42, workflowRunId: 30433642 }],
    ]);
  });

  it('installation events → github-sync', async () => {
    const { sink, app } = await setup();
    await deliver(app, 'installation', fixture('installation.created'), 'd-inst');
    await deliver(
      app,
      'installation_repositories',
      fixture('installation_repositories.added'),
      'd-repos',
    );
    expect(sink.queued().map((j) => j.payload)).toEqual([
      {
        deliveryId: 'd-inst',
        event: {
          kind: 'installation',
          action: 'created',
          installationId: 42,
          accountLogin: 'octo-org',
          accountType: 'organization',
          repos: [{ githubRepoId: 1296269, fullName: 'octo-org/hello-world', private: true }],
        },
      },
      {
        deliveryId: 'd-repos',
        event: {
          kind: 'installation_repositories',
          installationId: 42,
          added: [{ githubRepoId: 1296270, fullName: 'octo-org/spoon-knife', private: false }],
          removed: [],
        },
      },
    ]);
  });

  it('check_run.requested_action acknowledge → github-sync acknowledge; other identifiers are ignored', async () => {
    const { sink, app } = await setup();
    const payload = fixture('check_run.requested_action');
    expect((await deliver(app, 'check_run', payload, 'd-ack')).statusCode).toBe(202);
    expect(sink.queued()[0]?.payload).toEqual({
      deliveryId: 'd-ack',
      event: {
        kind: 'acknowledge',
        installationId: 42,
        repo: { githubRepoId: 1296269, fullName: 'octo-org/hello-world', private: true },
        checkRunId: 4,
        headSha: HEAD_2,
        actor: 'octocat',
      },
    });
    const other = { ...payload, requested_action: { identifier: 'something-else' } };
    expect((await deliver(app, 'check_run', other)).statusCode).toBe(204);
  });

  it('deployment_status is acknowledged and only logged', async () => {
    const { sink, app } = await setup();
    const res = await deliver(app, 'deployment_status', fixture('deployment_status.created'));
    expect(res.statusCode).toBe(202);
    expect(sink.queued()).toHaveLength(0);
  });

  it('rejects a handled event without the fields AHAL reads (400) and does not claim the delivery', async () => {
    const { sink, app } = await setup();
    const res = await deliver(app, 'pull_request', { action: 'opened', number: 1 });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: 'bad_request' });
    expect(res.json().detail).toContain('installation');
    expect(sink.deliveries.size).toBe(0);
  });
});

describe('S01 replay: duplicate, out-of-order, dropped, failure', () => {
  it('a duplicate delivery answers 200 duplicate and enqueues once', async () => {
    const { sink, app } = await setup();
    const payload = fixture('pull_request.opened');
    expect((await deliver(app, 'pull_request', payload, 'dup-1')).statusCode).toBe(202);
    const again = await deliver(app, 'pull_request', payload, 'dup-1');
    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual({ duplicate: true, deliveryId: 'dup-1' });
    expect(sink.queued()).toHaveLength(1);
  });

  it('a newer push supersedes the older waiting job', async () => {
    const { sink, app } = await setup();
    await deliver(app, 'pull_request', synchronize(HEAD_1, '2026-12-01T10:00:00Z'));
    await deliver(app, 'pull_request', synchronize(HEAD_2, '2026-12-01T10:05:00Z'));
    expect(sink.removed).toEqual([jobIdOf(HEAD_1)]);
    expect(sink.queued().map((j) => j.jobId)).toEqual([jobIdOf(HEAD_2)]);
  });

  it('an out-of-order older delivery never becomes latest and is never queued', async () => {
    const { sink, app } = await setup();
    await deliver(app, 'pull_request', synchronize(HEAD_2, '2026-12-01T10:05:00Z'));
    const late = await deliver(app, 'pull_request', synchronize(HEAD_1, '2026-12-01T10:00:00Z'));
    expect(late.statusCode).toBe(202); // accepted (and logged as stale), so GitHub does not redeliver it
    expect(sink.queued().map((j) => j.jobId)).toEqual([jobIdOf(HEAD_2)]);
    expect(sink.latest.get(`${REPO_ID}:1347`)?.sha).toBe(HEAD_2);
    expect(sink.removed).toEqual([]);
  });

  it('a dropped delivery is recovered by the next push', async () => {
    const { sink, app } = await setup();
    // HEAD_1's delivery never arrives; HEAD_2's does.
    await deliver(app, 'pull_request', synchronize(HEAD_2, '2026-12-01T10:05:00Z'));
    expect(sink.queued().map((j) => j.jobId)).toEqual([jobIdOf(HEAD_2)]);
  });

  it('a dropped delivery is recovered by a check re-run, which is refused for a superseded head', async () => {
    const { sink, app } = await setup();
    const rerun = fixture('check_run.rerequested'); // for HEAD_2, no latest head recorded yet
    const res = await deliver(app, 'check_run', rerun, 'rerun-1');
    expect(res.statusCode).toBe(202);
    expect(sink.queued().map((j) => j.jobId)).toEqual([`${jobIdOf(HEAD_2)}.rerun-rerun-1`]);

    // Once a newer head is latest, re-running the old check enqueues nothing.
    const newer = 'e'.repeat(40);
    await deliver(app, 'pull_request', synchronize(newer, '2026-12-01T12:00:00Z'));
    await deliver(app, 'check_run', rerun, 'rerun-2');
    expect(sink.queued().map((j) => j.jobId)).toEqual([
      `${jobIdOf(HEAD_2)}.rerun-rerun-1`,
      jobIdOf(newer),
    ]);
  });

  it('a check re-run of the latest head analyses it again (distinct job ID)', async () => {
    const { sink, app } = await setup();
    await deliver(app, 'pull_request', synchronize(HEAD_2, '2026-12-01T10:05:00Z'));
    await deliver(app, 'check_run', fixture('check_run.rerequested'), 'again');
    expect(sink.queued().map((j) => j.jobId)).toEqual([
      jobIdOf(HEAD_2),
      `${jobIdOf(HEAD_2)}.rerun-again`,
    ]);
  });

  it('a queue failure answers 503, releases the delivery, and the redelivery is processed', async () => {
    const { sink, app } = await setup();
    sink.failEnqueue = true;
    const payload = synchronize(HEAD_1, '2026-12-01T10:00:00Z');
    const res = await deliver(app, 'pull_request', payload, 'retry-me');
    expect(res.statusCode).toBe(503);
    expect(res.headers['retry-after']).toBe('60');
    expect(res.json()).toMatchObject({ code: 'unavailable' });
    expect(sink.deliveries.has('retry-me')).toBe(false);
    // The latest head already moved to HEAD_1; the redelivery still enqueues it ("current", deduped by job ID).
    sink.failEnqueue = false;
    expect((await deliver(app, 'pull_request', payload, 'retry-me')).statusCode).toBe(202);
    expect(sink.queued().map((j) => j.jobId)).toEqual([jobIdOf(HEAD_1)]);
  });

  it('two heads with the same updated_at are both kept and the latest is marked ambiguous', async () => {
    const { sink, app } = await setup();
    // GitHub's updated_at has one-second precision: two pushes in the same second cannot be ordered by it.
    await deliver(app, 'pull_request', synchronize(HEAD_2, '2026-12-01T10:05:00Z'));
    await deliver(app, 'pull_request', synchronize(HEAD_1, '2026-12-01T10:05:00Z'));
    expect(sink.removed).toEqual([]);
    expect(sink.queued().map((j) => j.jobId)).toEqual([jobIdOf(HEAD_2), jobIdOf(HEAD_1)]);
    expect(sink.latest.get(`${REPO_ID}:1347`)).toMatchObject({ ambiguous: true });
    // A re-run of either head is allowed while it is ambiguous (the worker asks GitHub).
    await deliver(app, 'check_run', fixture('check_run.rerequested'), 'amb');
    expect(sink.queued().map((j) => j.jobId)).toContain(`${jobIdOf(HEAD_2)}.rerun-amb`);
    // A strictly newer push resolves it.
    const newer = 'e'.repeat(40);
    await deliver(app, 'pull_request', synchronize(newer, '2026-12-01T10:05:01Z'));
    expect(sink.latest.get(`${REPO_ID}:1347`)).toEqual({
      sha: newer,
      updatedAt: '2026-12-01T10:05:01Z',
    });
  });

  it('timestamps are compared as instants, not strings', async () => {
    const { sink, app } = await setup();
    await deliver(app, 'pull_request', synchronize(HEAD_2, '2026-12-01T10:05:00.500Z'));
    // Lexically "…10:05:00Z" > "…10:05:00.500Z", but it is earlier: stale.
    await deliver(app, 'pull_request', synchronize(HEAD_1, '2026-12-01T10:05:00Z'));
    expect(sink.latest.get(`${REPO_ID}:1347`)?.sha).toBe(HEAD_2);
  });

  it('after a close, an older push is stale and a reopen analyses the PR again', async () => {
    const { sink, app } = await setup();
    await deliver(app, 'pull_request', fixture('pull_request.closed.merged'));
    const late = await deliver(app, 'pull_request', synchronize(HEAD_1, '2026-12-01T10:30:00Z'));
    expect(late.statusCode).toBe(202);
    expect(sink.queued('analyze-pr')).toHaveLength(0);
    // The close's own redelivery after a reopen is stale too (not enqueued twice).
    const reopened = { ...synchronize(HEAD_1, '2026-12-01T12:00:00Z'), action: 'reopened' };
    await deliver(app, 'pull_request', reopened);
    expect(sink.queued('analyze-pr').map((j) => j.jobId)).toEqual([jobIdOf(HEAD_1)]);
    await deliver(app, 'pull_request', fixture('pull_request.closed.merged'));
    expect(sink.queued('github-sync')).toHaveLength(1);
  });

  it('the same head delivered under two delivery IDs is queued once', async () => {
    const { sink, app } = await setup();
    const payload = synchronize(HEAD_1, '2026-12-01T10:00:00Z');
    await deliver(app, 'pull_request', payload, newDeliveryId());
    await deliver(app, 'pull_request', payload, newDeliveryId());
    expect(sink.queued()).toHaveLength(1);
  });
});
