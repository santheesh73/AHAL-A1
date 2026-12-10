// S02 /healthz, S03 /readyz, S04 /metrics — mounted at the API root, exempt from rate limiting.
import type { FastifyInstance } from 'fastify';

import type { ApiConfig } from '@ahal/config';
import { endpointById, type ReadinessResponse } from '@ahal/contracts';
import { metricsAccessAllowed, type Metrics } from '@ahal/observability';

import { sendProblem } from '../problem.js';

export { isPrivateAddress } from '@ahal/observability';

export type ReadinessCheck = () => Promise<void>;

const CHECK_TIMEOUT_MS = 1_500;

const withTimeout = (check: ReadinessCheck): Promise<'ok' | 'fail'> =>
  Promise.race([
    check().then(() => 'ok' as const),
    new Promise<'fail'>((resolve) => setTimeout(() => resolve('fail'), CHECK_TIMEOUT_MS).unref()),
  ]).catch(() => 'fail' as const);

export function registerSystemRoutes(
  app: FastifyInstance,
  options: {
    config: ApiConfig;
    metrics: Metrics;
    checks: { postgres: ReadinessCheck; redis: ReadinessCheck };
  },
): void {
  const noLimit = { rateLimit: false } as const;

  app.get(
    '/healthz',
    {
      schema: { response: { 200: endpointById.S02.responses[200].schema } },
      config: { ...noLimit, endpoint: endpointById.S02 },
    },
    () => ({
      status: 'ok' as const,
    }),
  );

  app.get(
    '/readyz',
    {
      schema: {
        response: {
          200: endpointById.S03.responses[200].schema,
          503: endpointById.S03.responses[503].schema,
        },
      },
      config: { ...noLimit, endpoint: endpointById.S03 },
    },
    async (_request, reply) => {
      const [postgres, redis] = await Promise.all([
        withTimeout(options.checks.postgres),
        withTimeout(options.checks.redis),
      ]);
      const ready = postgres === 'ok' && redis === 'ok';
      const body: ReadinessResponse = {
        status: ready ? 'ready' : 'not_ready',
        checks: { postgres, redis },
      };
      if (!ready) reply.header('Retry-After', '5');
      return reply.code(ready ? 200 : 503).send(body);
    },
  );

  app.get(
    '/metrics',
    { config: { ...noLimit, endpoint: endpointById.S04 } },
    async (request, reply) => {
      const allowed = metricsAccessAllowed(
        request.ip,
        request.headers.authorization,
        options.config.METRICS_TOKEN,
      );
      if (!allowed)
        return sendProblem(reply, 'not_found', 'The requested resource does not exist.');
      return reply
        .type(options.metrics.registry.contentType)
        .send(await options.metrics.registry.metrics());
    },
  );
}
