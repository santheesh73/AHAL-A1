// Integration: /readyz against real Postgres 16 and Redis 7 (Testcontainers), including Redis going down.
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadApiConfig } from '@ahal/config';
import { createDb, migrate, type DbClient } from '@ahal/db';
import { createLogger } from '@ahal/observability';
import { createRedisConnection, type Redis } from '@ahal/queues';

import { buildApp } from '../src/app.js';
import { testEnv } from './helpers.js';

describe('readiness against real dependencies', () => {
  let pg: StartedPostgreSqlContainer;
  let redisContainer: StartedRedisContainer;
  let db: DbClient;
  let redis: Redis;
  let app: FastifyInstance;

  beforeAll(async () => {
    [pg, redisContainer] = await Promise.all([
      new PostgreSqlContainer('postgres:16-alpine').start(),
      new RedisContainer('redis:7-alpine').start(),
    ]);
    db = createDb(pg.getConnectionUri());
    await migrate(db);
    redis = createRedisConnection(redisContainer.getConnectionUrl(), {
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
    });
    redis.on('error', () => undefined);
    if (redis.status !== 'ready') await new Promise((resolve) => redis.once('ready', resolve));
    app = await buildApp({
      config: loadApiConfig({
        ...testEnv,
        DATABASE_URL: pg.getConnectionUri(),
        REDIS_URL: redisContainer.getConnectionUrl(),
      }),
      logger: createLogger({ name: 'test', level: 'silent' }),
      checks: { postgres: () => db.ping(), redis: async () => void (await redis.ping()) },
    });
  });

  afterAll(async () => {
    await app?.close();
    redis?.disconnect();
    await db?.close();
    await Promise.allSettled([pg?.stop(), redisContainer?.stop()]);
  });

  it('is ready when both are up', async () => {
    const res = await app.inject({ method: 'GET', url: '/readyz' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ready', checks: { postgres: 'ok', redis: 'ok' } });
  });

  it('reports 503 with redis: fail when Redis stops', async () => {
    await redisContainer.stop();
    const res = await app.inject({ method: 'GET', url: '/readyz' });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ status: 'not_ready', checks: { postgres: 'ok', redis: 'fail' } });
  });
});
