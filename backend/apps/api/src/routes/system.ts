// S02 /healthz, S03 /readyz, S04 /metrics — mounted at the API root, exempt from rate limiting.
import { timingSafeEqual } from 'node:crypto';
import { BlockList, isIP } from 'node:net';

import type { FastifyInstance } from 'fastify';

import type { ApiConfig } from '@ahal/config';
import { endpointById, type ReadinessResponse } from '@ahal/contracts';
import type { Metrics } from '@ahal/observability';

import { sendProblem } from '../problem.js';

export type ReadinessCheck = () => Promise<void>;

const CHECK_TIMEOUT_MS = 1_500;

const privateNetworks = new BlockList();
for (const [net, prefix] of [
  ['10.0.0.0', 8],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['100.64.0.0', 10],
] as const)
  privateNetworks.addSubnet(net, prefix, 'ipv4');
for (const [net, prefix] of [
  ['::1', 128],
  ['fc00::', 7],
  ['fe80::', 10],
] as const)
  privateNetworks.addSubnet(net, prefix, 'ipv6');

/** True for loopback, RFC 1918, CGNAT, link-local and IPv6 ULA addresses (incl. IPv4-mapped IPv6). */
export function isPrivateAddress(ip: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1];
  const addr = mapped ?? ip;
  const family = isIP(addr);
  if (family === 0) return false;
  return privateNetworks.check(addr, family === 4 ? 'ipv4' : 'ipv6');
}

const safeEqual = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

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
      const token = options.config.METRICS_TOKEN;
      const auth = request.headers.authorization;
      const allowed =
        isPrivateAddress(request.ip) ||
        (token !== undefined && auth !== undefined && safeEqual(auth, `Bearer ${token}`));
      if (!allowed)
        return sendProblem(reply, 'not_found', 'The requested resource does not exist.');
      return reply
        .type(options.metrics.registry.contentType)
        .send(await options.metrics.registry.metrics());
    },
  );
}
