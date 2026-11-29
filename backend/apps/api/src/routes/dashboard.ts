// Registers every dashboard endpoint (E01–E16) from the contract registry under /api/v1.
// Default: 501 not_implemented ("Planned for milestone <milestone>"). API_SERVE_MOCKS: the contract mock.
import type { FastifyInstance, FastifySchema } from 'fastify';

import { endpoints, fastifyPath, type EndpointDef, type MockEnvelope } from '@ahal/contracts';
import { NotImplementedError } from '@ahal/errors';

const JSON_TYPES = new Set(['application/json', 'application/problem+json']);

/** Fastify route schema (Zod) for an endpoint: params, querystring, body and JSON responses. */
export function routeSchema(e: EndpointDef): FastifySchema {
  const response: Record<string, unknown> = {};
  for (const [status, r] of Object.entries(e.responses)) {
    if (r.schema && JSON_TYPES.has(r.contentType ?? 'application/json'))
      response[status] = r.schema;
  }
  return {
    ...(e.request?.params ? { params: e.request.params } : {}),
    ...(e.request?.query ? { querystring: e.request.query } : {}),
    ...(e.request?.body ? { body: e.request.body } : {}),
    response,
  };
}

export const dashboardEndpoints = (): EndpointDef[] => endpoints.filter((e) => e.mount === 'api');

export function registerDashboardRoutes(
  app: FastifyInstance,
  mocks: Map<string, MockEnvelope> | null,
): void {
  for (const e of dashboardEndpoints()) {
    const mock = mocks?.get(e.id);
    app.route({
      method: e.method,
      url: fastifyPath(e),
      schema: routeSchema(e),
      config: { endpoint: e },
      handler: async (_request, reply) => {
        if (!mock) throw new NotImplementedError(e.milestone, `${e.id} ${e.method} ${e.path}`);
        reply.code(mock.status);
        for (const [name, value] of Object.entries(mock.headers ?? {})) reply.header(name, value);
        if (mock.status >= 400) reply.type('application/problem+json; charset=utf-8');
        return reply.send(mock.body);
      },
    });
  }
}
