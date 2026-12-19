import { loadApiConfig } from '@ahal/config';
import { createLogger } from '@ahal/observability';

import { buildApp } from '../src/app.js';
import type { ActionsDeps } from '../src/routes/actions.js';
import type { DashboardDeps } from '../src/routes/v1/types.js';
import type { WebhookDeps } from '../src/routes/webhooks.js';

export const WEBHOOK_SECRET = 'test-webhook-secret';

export const testEnv = {
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  DATABASE_URL: 'postgres://ahal:ahal@localhost:5432/ahal',
  REDIS_URL: 'redis://localhost:6379',
  WEB_ORIGIN: 'http://localhost:5173',
  SESSION_SECRET: 'x'.repeat(40),
  GITHUB_WEBHOOK_SECRET: WEBHOOK_SECRET,
  METRICS_TOKEN: 'metrics-token-0123456789',
};

const ok = () => Promise.resolve();

export async function buildTestApp(
  options: {
    env?: Record<string, string>;
    postgres?: () => Promise<void>;
    redis?: () => Promise<void>;
    webhooks?: WebhookDeps;
    dashboard?: DashboardDeps;
    actions?: ActionsDeps;
  } = {},
) {
  const config = loadApiConfig({ ...testEnv, ...options.env });
  const app = await buildApp({
    config,
    logger: createLogger({ name: 'test', level: 'silent' }),
    checks: { postgres: options.postgres ?? ok, redis: options.redis ?? ok },
    ...(options.webhooks ? { webhooks: options.webhooks } : {}),
    ...(options.dashboard ? { dashboard: options.dashboard } : {}),
    ...(options.actions ? { actions: options.actions } : {}),
  });
  await app.ready();
  return app;
}

/** Concrete sample values for every path parameter, taken from the mock world. */
export const SAMPLE_PARAMS: Record<string, string> = {
  repoId: 'repo_01JD8Y6Q3W',
  prNumber: '482',
  predictionId: 'pred_01JDA1P9Q8',
  itemId: 'item_01JDA1PA01',
  dismissalId: 'dis_01JDA2B7C8',
};

/** A valid request body for endpoints that take one. */
export const SAMPLE_BODIES: Record<string, unknown> = {
  E12: { reason: 'dynamic_dispatch', note: 'Handler is registered at runtime, not called here' },
  E16: { mode: 'required_high', commentThreshold: 40 },
};

/** Required query strings. */
export const SAMPLE_QUERIES: Record<string, string> = {
  E02: '?code=0123456789abcdef&state=6b1f2e9c0d4a4f7e8c3b5a9d1e2f4c6a',
};

export const samplePath = (path: string) =>
  path.replace(/\{(\w+)\}/g, (_, name: string) => SAMPLE_PARAMS[name]!);
