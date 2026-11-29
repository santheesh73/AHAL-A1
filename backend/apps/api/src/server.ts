// Entry point: `pnpm --filter @ahal/api dev` (watch) or `node dist/server.js`.
import { ConfigError, loadApiConfig } from '@ahal/config';
import { createDb } from '@ahal/db';
import { createLogger, initTelemetry } from '@ahal/observability';
import { createRedisConnection } from '@ahal/queues';

import { buildApp } from './app.js';

const SHUTDOWN_TIMEOUT_MS = 10_000;

let config;
try {
  config = loadApiConfig();
} catch (e) {
  if (e instanceof ConfigError) {
    process.stderr.write(`${e.message}\n`);
    process.exit(1);
  }
  throw e;
}

const logger = createLogger({
  name: 'ahal-api',
  level: config.LOG_LEVEL,
  pretty: config.NODE_ENV === 'development' && process.stdout.isTTY,
});
const telemetry = await initTelemetry({
  serviceName: 'ahal-api',
  endpoint: config.OTEL_EXPORTER_OTLP_ENDPOINT,
});

const db = createDb(config.DATABASE_URL);
// Readiness probe connection: fail fast while Redis is down, reconnect automatically when it returns.
const redis = createRedisConnection(config.REDIS_URL, {
  maxRetriesPerRequest: 1,
  enableOfflineQueue: false,
  lazyConnect: true,
});
let redisDown = false;
redis.on('error', (err: Error) => {
  if (!redisDown) logger.warn({ err: err.message }, 'redis unavailable');
  redisDown = true;
});
redis.on('ready', () => {
  if (redisDown) logger.info('redis reconnected');
  redisDown = false;
});
redis.connect().catch(() => undefined);

const app = await buildApp({
  config,
  logger,
  checks: {
    postgres: () => db.ping(),
    redis: async () => {
      await redis.ping();
    },
  },
});

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'shutting down');
  const force = setTimeout(() => {
    logger.error('shutdown timed out; exiting');
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS).unref();
  try {
    await app.close();
    await db.close();
    redis.disconnect();
    await telemetry.shutdown();
  } finally {
    clearTimeout(force);
    process.exit(0);
  }
}
process.once('SIGTERM', () => void shutdown('SIGTERM'));
process.once('SIGINT', () => void shutdown('SIGINT'));

await app.listen({ host: '0.0.0.0', port: config.API_PORT });
