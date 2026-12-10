// Integration: `ahal dlq` against Redis 7 (Testcontainers).
import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  addDeadLetter,
  createDeadLetterQueue,
  createQueue,
  createRedisConnection,
} from '@ahal/queues';

import { loadOpsDeps } from '../src/ops.js';

const SHA = 'a'.repeat(40);
const base = { repoId: 'repo_01JD8Y6Q3W', installationId: 1 };

describe('ahal dlq', () => {
  let container: StartedRedisContainer;
  beforeAll(async () => {
    container = await new RedisContainer('redis:7-alpine').start();
  });
  afterAll(async () => {
    await container?.stop();
  });

  it('list, retry (re-enqueued under a new ID, removed from the DLQ) and drop', async () => {
    const url = container.getConnectionUrl();
    const connection = createRedisConnection(url);
    const dlq = createDeadLetterQueue(connection);
    const previous = process.env.REDIS_URL;
    process.env.REDIS_URL = url;
    try {
      const payload = { ...base, sha: SHA };
      for (const jobId of ['ok.1', 'ok.2'])
        await addDeadLetter(dlq, {
          queue: 'index-commit',
          jobId,
          data: payload,
          reason: 'unrecoverable',
          error: 'x'.repeat(900),
          attemptsMade: 1,
          failedAt: '2026-01-01T00:00:00.000Z',
        });
      const ops = await loadOpsDeps();
      try {
        const rows = await ops.listDeadLetters(10);
        expect(rows.map((r) => r.id).sort()).toEqual([
          'index-commit.ok.1.1',
          'index-commit.ok.2.1',
        ]);
        expect(rows[0]!.error).toHaveLength(500);
        const newId = await ops.retryDeadLetter('index-commit.ok.1.1');
        expect(newId).toMatch(/^ok\.1\.retry\d+$/);
        const retried = await createQueue('index-commit', connection).getJob(newId);
        expect(retried?.data).toEqual(payload);
        expect(await ops.dropDeadLetter('index-commit.ok.2.1')).toBe(true);
        expect(await ops.dropDeadLetter('index-commit.ok.2.1')).toBe(false);
        expect(await ops.listDeadLetters(10)).toEqual([]);
        await expect(ops.retryDeadLetter('nope')).rejects.toThrow('no dead letter nope');
      } finally {
        await ops.close();
      }
    } finally {
      if (previous === undefined) delete process.env.REDIS_URL;
      else process.env.REDIS_URL = previous;
      await dlq.close();
      await connection.quit();
    }
  });
});
