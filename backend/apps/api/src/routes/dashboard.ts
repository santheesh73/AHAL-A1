// Registers every dashboard endpoint (E01–E16) from the contract registry under /api/v1.
// Live (B7): the endpoint's handler, when the dashboard is configured (database + OAuth client). Otherwise
// API_SERVE_MOCKS serves the contract mock, else 501 not_implemented ("Planned for milestone <milestone>").
import type { FastifyInstance, FastifyReply, FastifyRequest, FastifySchema } from 'fastify';

import { endpoints, fastifyPath, type EndpointDef, type MockEnvelope } from '@ahal/contracts';
import { NotImplementedError } from '@ahal/errors';

import type { Auth, AuthContext } from '../auth/session.js';
import { LOGIN_RATE_LIMIT, WRITE_RATE_LIMIT } from '../plugins/security.js';
import type { LiveHandlers } from './v1/types.js';
import { etagMatches, etagOf } from './v1/util.js';

declare module 'fastify' {
  interface FastifyRequest {
    /** The dashboard session, set before validation on authenticated live routes. */
    auth: AuthContext | null;
  }
}

export interface LiveDashboard {
  handlers: LiveHandlers;
  auth: Auth;
}

/**
 * Authenticated GETs answer with an ETag (a handler's own, or a hash of the body) and `304` on a matching
 * `If-None-Match`. Responses are per user: `private, no-cache` lets the browser keep them but revalidate each time.
 */
function conditionalGet(request: FastifyRequest, reply: FastifyReply, payload: unknown) {
  if (reply.statusCode !== 200 || typeof payload !== 'string') return payload;
  reply.header('Cache-Control', 'private, no-cache');
  const etag = (reply.getHeader('etag') as string | undefined) ?? etagOf(payload);
  reply.header('ETag', etag);
  if (etagMatches(request.headers['if-none-match'], etag)) {
    reply.code(304);
    return '';
  }
  return payload;
}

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
  live?: LiveDashboard,
): void {
  app.decorateRequest('auth', null);
  for (const e of dashboardEndpoints()) {
    const mock = mocks?.get(e.id);
    const handler = live?.handlers[e.id];
    const auth = live?.auth;
    const authenticated = handler && auth && e.auth !== 'none';
    // E01/E02 are the only endpoints without a session: sign-in.
    const limit =
      e.auth === 'none' ? LOGIN_RATE_LIMIT : e.method === 'GET' ? undefined : WRITE_RATE_LIMIT;
    app.route({
      method: e.method,
      url: fastifyPath(e),
      schema: routeSchema(e),
      config: { endpoint: e, ...(limit ? { rateLimit: limit } : {}) },
      // Session and CSRF are checked before the request is validated: 401/403 come before 422 and
      // before the 404 of a malformed ID (Contract.md §2). In
      // preParsing, not onRequest: the rate limiter (onRequest) must count refused requests too.
      ...(authenticated
        ? {
            preParsing: async (request: FastifyRequest, reply: FastifyReply) => {
              request.auth = await auth.authenticate(request, reply);
              if (e.method !== 'GET') auth.requireCsrf(request, request.auth);
            },
            ...(e.method === 'GET'
              ? {
                  onSend: async (request: FastifyRequest, reply: FastifyReply, payload: unknown) =>
                    conditionalGet(request, reply, payload),
                }
              : {}),
          }
        : {}),
      handler: async (request, reply) => {
        if (handler) return handler(request, reply);
        if (!mock) throw new NotImplementedError(e.milestone, `${e.id} ${e.method} ${e.path}`);
        reply.code(mock.status);
        for (const [name, value] of Object.entries(mock.headers ?? {})) reply.header(name, value);
        if (mock.status >= 400) reply.type('application/problem+json; charset=utf-8');
        return reply.send(mock.body);
      },
    });
  }
}
