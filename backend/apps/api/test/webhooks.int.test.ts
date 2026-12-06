// S01 replay against real Redis 7 and BullMQ (Testcontainers): delivery dedupe, the latest-head Lua compare-and-set,
// removal of a superseded waiting job, and a Redis outage answering 503.
import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  advanceLatestHead,
  createQueue,
  createRedisConnection,
  latestHeadKey,
  readLatestHead,
  type Redis,
} from '@ahal/queues';

import { createRedisWebhookSink, deliveryKey, type WebhookSink } from '../src/webhooks/sink.js';
import { buildTestApp } from './helpers.js';
import { deliver, fixture, HEAD_1, HEAD_2, REPO_ID, synchronize } from './webhook-replay.js';

describe('S01 against real Redis and BullMQ', () => {
  let container: StartedRedisContainer;
  let redis: Redis;
  let sink: WebhookSink;
  let app: FastifyInstance;

  beforeAll(async () => {
    container = await new RedisContainer('redis:7-alpine').start();
    redis = createRedisConnection(container.getConnectionUrl(), {
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
    });
    redis.on('error', () => undefined);
    if (redis.status !== 'ready') await new Promise((resolve) => redis.once('ready', resolve));
    sink = createRedisWebhookSink(redis);
    app = await buildTestApp({ webhooks: { sink } });
  });

  afterAll(async () => {
    await app?.close();
    await sink?.close().catch(() => undefined);
    redis?.disconnect();
    await container?.stop().catch(() => undefined);
  });

  const jobId = (head: string) => `${REPO_ID}.1347.${head}`;

  it('the latest-head compare-and-set advances, reports current, and refuses older deliveries', async () => {
    const pr = 900;
    const at = (m: number) => `2026-12-01T10:${String(m).padStart(2, '0')}:00Z`;
    expect(await advanceLatestHead(redis, REPO_ID, pr, { sha: HEAD_1, updatedAt: at(0) })).toEqual({
      advanced: true,
      previous: null,
      tie: false,
    });
    expect(await advanceLatestHead(redis, REPO_ID, pr, { sha: HEAD_1, updatedAt: at(0) })).toEqual({
      advanced: false,
      reason: 'current',
    });
    expect(await advanceLatestHead(redis, REPO_ID, pr, { sha: HEAD_2, updatedAt: at(5) })).toEqual({
      advanced: true,
      previous: HEAD_1,
      tie: false,
    });
    expect(await advanceLatestHead(redis, REPO_ID, pr, { sha: HEAD_1, updatedAt: at(1) })).toEqual({
      advanced: false,
      reason: 'stale',
    });
    expect(await readLatestHead(redis, REPO_ID, pr)).toEqual({ sha: HEAD_2, updatedAt: at(5) });
    expect(await redis.ttl(latestHeadKey(REPO_ID, pr))).toBeGreaterThan(29 * 24 * 3600);

    // Same updated_at, a different head: stored but ambiguous; a strictly newer delivery clears it.
    const HEAD_3 = 'f'.repeat(40);
    expect(await advanceLatestHead(redis, REPO_ID, pr, { sha: HEAD_3, updatedAt: at(5) })).toEqual({
      advanced: true,
      previous: HEAD_2,
      tie: true,
    });
    expect(await readLatestHead(redis, REPO_ID, pr)).toEqual({
      sha: HEAD_3,
      updatedAt: at(5),
      ambiguous: true,
    });
    expect(await advanceLatestHead(redis, REPO_ID, pr, { sha: HEAD_3, updatedAt: at(6) })).toEqual({
      advanced: false,
      reason: 'current',
    });
    expect(await readLatestHead(redis, REPO_ID, pr)).toEqual({ sha: HEAD_3, updatedAt: at(6) });
    // Instants, not strings: a fractional-second timestamp just after at(6) is newer.
    const later = new Date(Date.parse(at(6)) + 500).toISOString();
    expect(await advanceLatestHead(redis, REPO_ID, pr, { sha: HEAD_1, updatedAt: later })).toEqual({
      advanced: true,
      previous: HEAD_3,
      tie: false,
    });
  });

  it('dedupes deliveries for 7 days and enqueues one BullMQ job', async () => {
    const queue = createQueue('analyze-pr', redis);
    try {
      const payload = fixture('pull_request.opened');
      expect((await deliver(app, 'pull_request', payload, 'int-dup')).statusCode).toBe(202);
      expect((await deliver(app, 'pull_request', payload, 'int-dup')).statusCode).toBe(200);
      const ttl = await redis.ttl(deliveryKey('int-dup'));
      expect(ttl).toBeGreaterThan(6 * 24 * 3600);
      const job = await queue.getJob(jobId(HEAD_1));
      expect(job?.data).toMatchObject({ prNumber: 1347, headSha: HEAD_1, repoId: REPO_ID });
      expect(await queue.getWaitingCount()).toBe(1);
    } finally {
      await queue.obliterate({ force: true });
      await redis.del(latestHeadKey(REPO_ID, 1347));
      await queue.close();
    }
  });

  it('a newer push removes the older waiting job; a late older delivery is dropped', async () => {
    const queue = createQueue('analyze-pr', redis);
    try {
      await deliver(app, 'pull_request', synchronize(HEAD_1, '2026-12-01T10:00:00Z'));
      await deliver(app, 'pull_request', synchronize(HEAD_2, '2026-12-01T10:05:00Z'));
      await deliver(app, 'pull_request', synchronize(HEAD_1, '2026-12-01T10:00:00Z'));
      expect(await queue.getJob(jobId(HEAD_1))).toBeUndefined();
      const waiting = await queue.getWaiting();
      expect(waiting.map((j) => j.id)).toEqual([jobId(HEAD_2)]);
    } finally {
      await queue.obliterate({ force: true });
      await redis.del(latestHeadKey(REPO_ID, 1347));
      await queue.close();
    }
  });

  it('answers 503 while Redis is down', async () => {
    await container.stop();
    const res = await deliver(app, 'pull_request', fixture('pull_request.opened'), 'while-down');
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({ code: 'unavailable' });
  });
});
