// Entry point: `pnpm --filter @ahal/worker dev` (watch) or `node dist/main.js`.
import { readFile } from 'node:fs/promises';

import { ConfigError, loadWorkerConfig } from '@ahal/config';
import { createLlmGate, groqProvider } from '@ahal/llm';
import { createLogger, createWorkerMetrics, initTelemetry } from '@ahal/observability';
import { createDeadLetterQueue, createRedisConnection } from '@ahal/queues';

import { startRedeliverySweep } from './github/redeliver.js';
import { createGithubApp } from './github-app.js';
import { startLifecycleSweep } from './lifecycle/sweep.js';
import { startMetricsServer, startQueueSampler } from './metrics-server.js';
import { startOutcomeSweep } from './outcomes/sweep.js';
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
const metrics = createWorkerMetrics();
// B10: the LLM summary's provider (off unless LLM_PROVIDER is set; each repository also opts in with llmSummary).
// The verifier is bound per analysis to that report and graph (analyze-pr).
const llm =
  config.LLM_PROVIDER === 'groq'
    ? createLlmGate({
        provider: groqProvider({
          apiKey: (
            config.GROQ_API_KEY ?? (await readFile(config.GROQ_API_KEY_FILE!, 'utf8'))
          ).trim(),
          model: config.GROQ_MODEL!,
          baseUrl: config.GROQ_API_URL,
        }),
        timeoutMs: config.LLM_TIMEOUT_MS,
      })
    : undefined;
// The GitHub App pipeline (B6) runs when the database and App credentials are configured (validated together).
const githubApp =
  config.DATABASE_URL && config.GITHUB_APP_ID && config.GITHUB_APP_PRIVATE_KEY_PATH
    ? createGithubApp({
        databaseUrl: config.DATABASE_URL,
        appId: config.GITHUB_APP_ID,
        privateKey: await readFile(config.GITHUB_APP_PRIVATE_KEY_PATH, 'utf8'),
        apiUrl: config.GITHUB_API_URL,
        connection,
        metrics,
        onConnectionError: (e) => logger.warn({ err: e.message }, 'postgres closed a connection'),
        analyze: {
          deadlineMs: config.ANALYSIS_DEADLINE_MS,
          maxSourceBytes: config.ANALYSIS_MAX_SOURCE_BYTES,
          ...(llm ? { llm } : {}),
        },
        ...(config.AHAL_WORKDIR ? { workdir: config.AHAL_WORKDIR } : {}),
      })
    : null;
const pool = await startWorkers({
  connection,
  concurrency: config.WORKER_CONCURRENCY,
  logger,
  metrics,
  ...(githubApp ? { app: githubApp.app, history: githubApp.history } : {}),
});
const sampler = startQueueSampler({ connection, metrics, logger });
const metricsServer =
  config.WORKER_METRICS_PORT > 0
    ? await startMetricsServer({
        metrics,
        port: config.WORKER_METRICS_PORT,
        logger,
        ...(config.METRICS_TOKEN ? { token: config.METRICS_TOKEN } : {}),
      })
    : null;

// GitHub does not retry failed webhook deliveries; the App redelivers its own (one worker per interval).
const stopSweep = githubApp
  ? startRedeliverySweep({ client: githubApp.client, redis: connection, logger })
  : null;

// Outcome windows (B8): re-link open windows, close the due ones, and check completeness once a day.
const stopOutcomeSweep = githubApp
  ? startOutcomeSweep({
      db: githubApp.db,
      redis: connection,
      logger,
      enqueue: githubApp.enqueueTrackOutcomes,
      metrics: githubApp.outcomeMetrics,
    })
  : null;

// Data lifecycle (B9, ADR 0019): purge uninstalled installations when due, and apply retention, once a day.
const lifecycleDeadLetters = githubApp ? createDeadLetterQueue(connection) : null;
const stopLifecycleSweep =
  githubApp && lifecycleDeadLetters
    ? startLifecycleSweep({
        db: githubApp.db,
        redis: connection,
        logger,
        metrics,
        mirrors: githubApp.mirrors,
        deadLetters: lifecycleDeadLetters,
      })
    : null;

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
    stopSweep?.();
    stopOutcomeSweep?.();
    stopLifecycleSweep?.();
    await lifecycleDeadLetters?.close();
    await sampler.stop();
    await metricsServer?.close();
    await pool.close();
    await githubApp?.close();
    await telemetry.shutdown();
  } finally {
    clearTimeout(force);
    process.exit(0);
  }
}
process.once('SIGTERM', () => void shutdown('SIGTERM'));
process.once('SIGINT', () => void shutdown('SIGINT'));
