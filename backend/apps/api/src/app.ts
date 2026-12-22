// buildApp(): the Fastify instance with every plugin and route. server.ts wires real dependencies;
// tests inject stubs.
import Fastify, { type FastifyBaseLogger, type FastifyInstance } from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';

import type { ApiConfig } from '@ahal/config';
import { endpoints, type EndpointDef } from '@ahal/contracts';
import { resolveRequestId, type Logger, type Metrics, createMetrics } from '@ahal/observability';

import { createAuth } from './auth/session.js';
import { loadServedMocks } from './mocks.js';
import { handleBadPath, registerErrorHandling } from './plugins/errors.js';
import { registerSecurity } from './plugins/security.js';
import { registerActionsRoutes, type ActionsDeps } from './routes/actions.js';
import { registerDashboardRoutes } from './routes/dashboard.js';
import { registerDocsRoutes } from './routes/docs.js';
import { registerSystemRoutes, type ReadinessCheck } from './routes/system.js';
import { liveHandlers } from './routes/v1/index.js';
import type { DashboardDeps } from './routes/v1/types.js';
import { registerWebhookRoutes, type WebhookDeps } from './routes/webhooks.js';

declare module 'fastify' {
  interface FastifyContextConfig {
    /** The contract registry entry this route implements. */
    endpoint?: EndpointDef;
  }
}

export interface BuildAppOptions {
  config: ApiConfig;
  logger: Logger;
  checks: { postgres: ReadinessCheck; redis: ReadinessCheck };
  metrics?: Metrics;
  /** S01's Redis sink (dedupe, supersede, queues). Without it the webhook verifies and acknowledges only. */
  webhooks?: WebhookDeps;
  /** B7: the live dashboard API. Without it, /api/v1 serves mocks (API_SERVE_MOCKS) or 501. */
  dashboard?: DashboardDeps;
  /** B11: S05/S06 for AHAL's GitHub Actions. Without it they answer 401 (no token can be verified). */
  actions?: ActionsDeps;
}

export async function buildApp({
  config,
  logger,
  checks,
  metrics = createMetrics('api'),
  webhooks,
  dashboard,
  actions,
}: BuildAppOptions): Promise<FastifyInstance> {
  if (config.API_SERVE_MOCKS && config.NODE_ENV === 'production')
    throw new Error('API_SERVE_MOCKS is refused in production');
  if (dashboard?.seedUser && config.NODE_ENV === 'production')
    throw new Error('SEED_USER_GITHUB_LOGIN is refused in production');

  // Pino's Logger is structurally a FastifyBaseLogger; annotate so Fastify infers the default logger type.
  const fastifyLogger: FastifyBaseLogger = logger;
  const app = Fastify({
    loggerInstance: fastifyLogger,
    genReqId: (req) => resolveRequestId(req.headers['x-request-id']),
    // Trust exactly TRUST_PROXY reverse-proxy hops for request.ip (0 = none): keeps /metrics' private-network rule unspoofable.
    trustProxy: (_address: string, hop: number) => hop < config.TRUST_PROXY,
    return503OnClosing: true,
    frameworkErrors: handleBadPath,
    forceCloseConnections: 'idle',
  });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  // B9 security review: a route that is not classified fails at startup instead of shipping (assertRouteClassified).
  const inventory: string[] = [];
  app.decorate('routeInventory', inventory);
  app.addHook('onRoute', (route) => {
    assertRouteClassified(route);
    for (const m of [route.method].flat()) inventory.push(`${m} ${route.url}`);
  });

  app.addHook('onRequest', async (request, reply) => {
    reply.header('X-Request-Id', request.id);
  });
  app.addHook('onResponse', async (request, reply) => {
    metrics.httpRequestDuration.observe(
      {
        method: request.method,
        route: request.routeOptions.url ?? 'unmatched',
        // A failed sign-in leaves as a redirect; counted by its own status, so the 5xx alert still sees it.
        status: String(request.signInFailure ?? reply.statusCode),
      },
      reply.elapsedTime / 1000,
    );
  });

  registerErrorHandling(app, { webOrigin: config.WEB_ORIGIN.replace(/\/$/, '') });
  await registerSecurity(app, config);

  const mocks = config.API_SERVE_MOCKS ? loadServedMocks(endpoints) : null;
  if (mocks)
    app.log.warn({ endpoints: [...mocks.keys()] }, 'API_SERVE_MOCKS=true: serving contract mocks');

  registerSystemRoutes(app, { config, metrics, checks });
  await registerWebhookRoutes(app, config, webhooks);
  await registerActionsRoutes(app, actions);
  if (config.NODE_ENV !== 'production') await registerDocsRoutes(app);
  const auth = dashboard ? createAuth(dashboard) : null;
  registerDashboardRoutes(
    app,
    mocks,
    dashboard && auth ? { handlers: liveHandlers(dashboard, auth), auth } : undefined,
  );

  return app;
}

/** Swagger UI and the OpenAPI document: registered only outside production (routes/docs.ts). */
export const isDocsRoute = (url: string): boolean =>
  url === '/docs' || url.startsWith('/docs/') || url === '/api/v1/openapi.json';

declare module 'fastify' {
  interface FastifyInstance {
    /** Every registered route as `METHOD url` (B9 route inventory). */
    routeInventory: readonly string[];
  }
}

/**
 * Every route is a contract endpoint, which carries its auth class (none, webhook HMAC, metrics token, session,
 * session + CSRF, admin, Actions OIDC), the CORS preflight, or one of the non-production docs routes. Throws otherwise.
 */
export function assertRouteClassified(route: {
  method: string | string[];
  url: string;
  config?: unknown;
}): void {
  const endpoint = (route.config as { endpoint?: unknown } | undefined)?.endpoint;
  // CORS preflight (@fastify/cors): answers OPTIONS with the allowed origin and methods only.
  const preflight = route.method === 'OPTIONS' && route.url === '*';
  if (endpoint || preflight || isDocsRoute(route.url)) return;
  throw new Error(
    `route ${[route.method].flat().join(',')} ${route.url} has no contract endpoint (config.endpoint): its auth is unclassified`,
  );
}
