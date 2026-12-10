// Integration: one job per queue against Redis 7 (Testcontainers); every job completes.
import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import { QueueEvents } from 'bullmq';
import { pino } from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createWorkerMetrics } from '@ahal/observability';
import {
  createDeadLetterQueue,
  createQueue,
  createRedisConnection,
  DeadLetterSchema,
  QUEUE_NAMES,
  type JobPayload,
  type QueueName,
} from '@ahal/queues';

import { startWorkers, type WorkerPool } from '../src/workers.js';

const SHA = 'a'.repeat(40);
const base = { repoId: 'repo_01JD8Y6Q3W', installationId: 1 };
const PAYLOADS: { [N in QueueName]: JobPayload<N> } = {
  'analyze-pr': {
    ...base,
    prNumber: 482,
    headSha: SHA,
    baseSha: 'c'.repeat(40),
    repo: { githubRepoId: 1296269, fullName: 'octo-org/hello-world' },
    receivedAt: 0,
  },
  'backfill-repo': { ...base },
  'mine-history': { ...base, untilSha: SHA },
  'index-commit': { ...base, sha: SHA },
  'ingest-ci': { ...base, workflowRunId: 9 },
  'track-outcomes': { ...base, predictionId: 'pred_01JDA1P9Q8' },
  'github-sync': {
    deliveryId: 'd-1',
    event: {
      kind: 'installation',
      action: 'suspend',
      installationId: 1,
      accountLogin: 'octo-org',
      repos: [],
    },
  },
};

describe('worker', () => {
  let container: StartedRedisContainer;
  let pool: WorkerPool;
  const logs: { msg: string; queues?: string[]; alert?: string }[] = [];
  const metrics = createWorkerMetrics('worker');

  beforeAll(async () => {
    container = await new RedisContainer('redis:7-alpine').start();
    const logger = pino(
      { level: 'info' },
      { write: (line: string) => void logs.push(JSON.parse(line) as { msg: string }) },
    );
    pool = await startWorkers({
      connection: createRedisConnection(container.getConnectionUrl()),
      concurrency: 2,
      logger,
      metrics,
    });
  });

  afterAll(async () => {
    await pool?.close();
    await container?.stop();
  });

  it('logs "worker ready" with every queue (stubs without GitHub App configuration)', () => {
    const ready = logs.find((l) => l.msg === 'worker ready');
    expect(ready?.queues).toEqual([...QUEUE_NAMES]);
  });

  it.each([...QUEUE_NAMES])('completes a %s job', async (name) => {
    const connection = createRedisConnection(container.getConnectionUrl());
    const queue = createQueue(name, connection);
    const events = new QueueEvents(name, {
      connection: createRedisConnection(container.getConnectionUrl()),
    });
    try {
      await events.waitUntilReady();
      const job = await queue.add(`test-${name}`, PAYLOADS[name]);
      const result = (await job.waitUntilFinished(events, 30_000)) as {
        status: string;
        queue: string;
      };
      expect(result).toMatchObject({ status: 'stub', queue: name });
      expect(logs.some((l) => l.msg.startsWith(`${name} job received — implemented in B`))).toBe(
        true,
      );
    } finally {
      await queue.close();
      await events.close();
      await connection.quit();
    }
  });

  it('dead-letters a job on its final failed attempt (not before), with its payload and error', async () => {
    const url = container.getConnectionUrl();
    const connection = createRedisConnection(url);
    const queue = createQueue('index-commit', connection);
    const dlq = createDeadLetterQueue(connection);
    const events = new QueueEvents('index-commit', { connection: createRedisConnection(url) });
    try {
      await events.waitUntilReady();
      // Not a SHA: the processor's payload validation throws on every attempt.
      const bad = { ...base, sha: 'not-a-sha' };
      const job = await queue.add('bad', bad, {
        jobId: 'bad.1',
        attempts: 2,
        backoff: { type: 'fixed', delay: 10 },
      });
      await expect(job.waitUntilFinished(events, 30_000)).rejects.toThrow();
      let letters = await dlq.getJobs(['waiting']);
      for (let i = 0; i < 50 && letters.length === 0; i++) {
        await new Promise((r) => setTimeout(r, 100));
        letters = await dlq.getJobs(['waiting']);
      }
      expect(letters).toHaveLength(1);
      expect(letters[0]!.id).toBe('index-commit.bad.1.2');
      const entry = DeadLetterSchema.parse(letters[0]!.data);
      expect(entry).toMatchObject({
        queue: 'index-commit',
        jobId: 'bad.1',
        reason: 'exhausted',
        attemptsMade: 2,
        data: bad,
      });
      expect(entry.error.length).toBeGreaterThan(0);
      expect(entry.error.length).toBeLessThanOrEqual(500);
      expect(logs.filter((l) => l.alert === 'job_dead_lettered')).toHaveLength(1);
      const text = await metrics.registry.metrics();
      expect(text).toContain(
        'ahal_jobs_total{queue="index-commit",result="retried",service="worker"} 1',
      );
      expect(text).toContain(
        'ahal_jobs_total{queue="index-commit",result="failed",service="worker"} 1',
      );
      expect(text).toContain(
        'ahal_jobs_total{queue="index-commit",result="dead_lettered",service="worker"} 1',
      );
    } finally {
      await queue.close();
      await dlq.close();
      await events.close();
      await connection.quit();
    }
  });
});
