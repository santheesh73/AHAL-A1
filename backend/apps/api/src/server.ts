// Entry point: `pnpm --filter @ahal/api dev` (watch) or `node dist/server.js`.
import { ConfigError, loadApiConfig } from '@ahal/config';
import { createDb } from '@ahal/db';
import { createGitHubUserClient } from '@ahal/github';
import { createLogger, initTelemetry } from '@ahal/observability';
import { createRedisConnection } from '@ahal/queues';

import { buildApp } from './app.js';
import { createTokenCipher } from './auth/crypto.js';
import { createOidcVerifier } from './auth/oidc.js';
import { redisPermissionCache } from './auth/visibility.js';
import { createRedisWebhookSink } from './webhooks/sink.js';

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

// No API request needs a long statement: a slow or stuck query must not hold a pool connection.
const db = createDb(config.DATABASE_URL, {
  statementTimeoutMs: 15_000,
  idleInTransactionTimeoutMs: 15_000,
  onConnectionError: (e) => logger.warn({ err: e.message }, 'postgres closed a connection'),
});
// One Redis connection for the readiness probe, webhook dedupe and the job queues: fail fast while Redis is down (the
// webhook answers 503 and GitHub's redelivery is handled later), reconnect automatically when it returns.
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
const webhookSink = createRedisWebhookSink(redis);

// B7: the dashboard API is live once the App's OAuth client is configured.
const dashboard =
  config.GITHUB_CLIENT_ID && config.GITHUB_CLIENT_SECRET
    ? {
        db,
        github: createGitHubUserClient({
          clientId: config.GITHUB_CLIENT_ID,
          clientSecret: config.GITHUB_CLIENT_SECRET,
          oauthUrl: config.GITHUB_OAUTH_URL,
          apiUrl: config.GITHUB_API_URL,
        }),
        cache: redisPermissionCache(redis),
        cipher: createTokenCipher(config.SESSION_SECRET),
        now: () => new Date(),
        webOrigin: config.WEB_ORIGIN.replace(/\/$/, ''),
        ...(config.SEED_USER_GITHUB_LOGIN
          ? {
              seedUser: {
                login: config.SEED_USER_GITHUB_LOGIN,
                installationId: (await import('@ahal/db/mock-world')).MOCK_WORLD.installation.id,
              },
            }
          : {}),
      }
    : undefined;
if (dashboard?.seedUser)
  logger.warn(
    { login: dashboard.seedUser.login, installationId: dashboard.seedUser.installationId },
    'SEED_USER_GITHUB_LOGIN set: this login sees the mock world without a GitHub check (dev only)',
  );
if (!dashboard)
  logger.warn('GITHUB_CLIENT_ID/GITHUB_CLIENT_SECRET not set: /api/v1 serves mocks or 501');

const app = await buildApp({
  config,
  logger,
  checks: {
    postgres: () => db.ping(),
    redis: async () => {
      await redis.ping();
    },
  },
  webhooks: { sink: webhookSink },
  actions: {
    db,
    verifier: createOidcVerifier({
      issuer: config.ACTIONS_OIDC_ISSUER,
      audience: config.ACTIONS_OIDC_AUDIENCE,
    }),
  },
  ...(dashboard ? { dashboard } : {}),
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
    await webhookSink.close();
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

// '::' serves IPv4 (Fly's proxy) and IPv6 (Fly's private network, where Prometheus scrapes /metrics).
await app.listen({ host: config.API_HOST, port: config.API_PORT });
