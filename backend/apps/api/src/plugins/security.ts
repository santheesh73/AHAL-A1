// CORS (web origin only, credentials), cookies, security headers and rate limiting.
import { createHash } from 'node:crypto';

import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import type { FastifyInstance, FastifyRequest } from 'fastify';

import type { ApiConfig } from '@ahal/config';

import { HttpProblem } from '../problem.js';

export const SESSION_COOKIE = 'ahal_session';
/** randomToken(): 32 bytes, base64url. */
const SESSION_ID = /^[\w-]{43}$/;

/** WEB_ORIGIN as browsers send it in `Origin`: lower case, no default port, path or trailing slash. */
export const webOriginOf = (webOrigin: string): string => new URL(webOrigin).origin;
export const RATE_LIMIT_PER_MINUTE = 600;
/**
 * Tighter limits (ADR 0022), counted per endpoint and in place of the global one there: sign-in per IP (each callback
 * costs GitHub calls), writes per session.
 */
export const LOGIN_RATE_LIMIT = {
  max: 20,
  timeWindow: '1 minute',
  // Always by IP: a cookie must not choose the bucket of a request that has no session yet.
  keyGenerator: (request: FastifyRequest) => `login:${request.ip}`,
};
export const WRITE_RATE_LIMIT = { max: 60, timeWindow: '1 minute' } as const;

export async function registerSecurity(app: FastifyInstance, config: ApiConfig): Promise<void> {
  await app.register(cors, {
    origin: webOriginOf(config.WEB_ORIGIN),
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'DELETE'],
    allowedHeaders: ['Content-Type', 'X-CSRF-Token', 'X-Request-Id', 'If-Match', 'If-None-Match'],
    exposedHeaders: [
      'X-Request-Id',
      'ETag',
      'RateLimit-Limit',
      'RateLimit-Remaining',
      'RateLimit-Reset',
      'Retry-After',
    ],
  });
  await app.register(cookie, { secret: config.SESSION_SECRET });
  await app.register(helmet, { global: true });
  // Nothing is cached unless the route says so (dashboard GETs: `private, no-cache`, Contract.md §1).
  app.addHook('onSend', async (_request, reply) => {
    if (!reply.hasHeader('cache-control')) reply.header('Cache-Control', 'no-store');
  });
  await app.register(rateLimit, {
    global: true,
    max: RATE_LIMIT_PER_MINUTE,
    timeWindow: '1 minute',
    enableDraftSpec: true,
    // Per session when the cookie is correctly signed (hashed: no raw cookie values in memory keys), else per IP:
    // made-up cookies must not buy a fresh bucket per request.
    keyGenerator: (request) => {
      const raw = request.cookies[SESSION_COOKIE];
      const session = raw ? request.unsignCookie(raw) : null;
      // Signatures do not name their cookie, so another signed value (the sign-in state, `<token>.<path>`) would pass:
      // only a session ID's shape counts.
      return session?.valid && session.value && SESSION_ID.test(session.value)
        ? `s:${createHash('sha256').update(session.value).digest('hex').slice(0, 32)}`
        : `ip:${request.ip}`;
    },
    errorResponseBuilder: (_request, context) =>
      new HttpProblem(
        'rate_limited',
        `Rate limit of ${context.max} requests per minute exceeded; retry after ${context.after}.`,
      ),
  });
}
