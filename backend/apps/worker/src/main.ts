// Entry point: `pnpm --filter @ahal/worker dev` (watch) or `node dist/main.js`.
import { ConfigError, loadWorkerConfig } from '@ahal/config';
import { createLogger, initTelemetry } from '@ahal/observability';
import { createRedisConnection } from '@ahal/queues';

import { startWorkers } from './workers.js';

const SHUTDOWN_TIMEOUT_MS = 30_000;

let config;
try {
  config = loadWorkerConfig();
} catch (e) {
  if (e instanceof ConfigError) {
    process.stderr.write(`${e.message}\n`);
    process.exit(1);
  }
  throw e;
}

const logger = createLogger({
  name: 'ahal-worker',
  level: config.LOG_LEVEL,
  pretty: config.NODE_ENV === 'development' && process.stdout.isTTY,
});
const telemetry = await initTelemetry({
  serviceName: 'ahal-worker',
  endpoint: config.OTEL_EXPORTER_OTLP_ENDPOINT,
});
const connection = createRedisConnection(config.REDIS_URL);
const pool = await startWorkers({ connection, concurrency: config.WORKER_CONCURRENCY, logger });

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'shutting down: closing workers, then the Redis connection');
  const force = setTimeout(() => {
    logger.error('shutdown timed out; exiting');
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS).unref();
  try {
    await pool.close();
    await telemetry.shutdown();
  } finally {
    clearTimeout(force);
    process.exit(0);
  }
}
process.once('SIGTERM', () => void shutdown('SIGTERM'));
process.once('SIGINT', () => void shutdown('SIGINT'));
