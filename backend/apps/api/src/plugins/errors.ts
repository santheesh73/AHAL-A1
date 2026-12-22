// Error and not-found handlers: everything leaves as problem+json, except failed sign-ins (E01/E02), which redirect to
// the login page; stack traces never leak.
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  hasZodFastifySchemaValidationErrors,
  isResponseSerializationError,
} from 'fastify-type-provider-zod';

import { ERROR_STATUS, type ErrorCode, type FieldError } from '@ahal/contracts';
import { isNotImplementedError } from '@ahal/errors';

import { HttpProblem, sendProblem, type ProblemExtras } from '../problem.js';

const toFieldErrors = (error: FastifyError): FieldError[] =>
  (error.validation ?? []).map((v) => ({
    path: v.instancePath
      ? v.instancePath.replace(/^\//, '').replaceAll('/', '.')
      : (error.validationContext ?? ''),
    message: v.message ?? 'Invalid value',
  }));

declare module 'fastify' {
  interface FastifyRequest {
    /** The status of a failed sign-in, which the client sees as a redirect. For the request metric. */
    signInFailure: number | null;
  }
}

interface Outcome {
  code: ErrorCode;
  detail: string;
  extras?: ProblemExtras;
  retryAfterS?: number | undefined;
}

const NOT_FOUND: Outcome = {
  code: 'not_found',
  detail: 'The requested resource does not exist.',
};
const INTERNAL: Outcome = { code: 'internal', detail: 'An unexpected error occurred.' };

/** What the client is told about an error. Unexpected errors are logged here. */
function outcomeOf(error: FastifyError, request: FastifyRequest): Outcome {
  const endpoint = request.routeOptions.config.endpoint;
  if (hasZodFastifySchemaValidationErrors(error)) {
    // No resource has a malformed ID, so it reads like an unknown one (Contract.md §3).
    if (endpoint?.mount === 'api' && error.validationContext === 'params') return NOT_FOUND;
    const fields = toFieldErrors(error);
    const invalid = endpoint?.invalidRequest;
    const detail =
      fields.map((f) => (f.path ? `${f.path}: ${f.message}` : f.message)).join('; ') ||
      'Invalid request';
    if (invalid && invalid.code !== 'validation_failed') return { code: invalid.code, detail };
    return {
      code: 'validation_failed',
      detail,
      extras: { errors: fields.length ? fields : [{ path: '', message: detail }] },
    };
  }
  if (error instanceof HttpProblem)
    return {
      code: error.code,
      detail: error.detail,
      extras: error.extras,
      retryAfterS: error.retryAfterS,
    };
  if (isNotImplementedError(error))
    return { code: 'not_implemented', detail: `Planned for milestone ${error.milestone}` };
  if (isResponseSerializationError(error)) {
    request.log.error(
      { err: error, cause: error.cause.issues },
      'response failed its contract schema',
    );
    return INTERNAL;
  }
  const status = error.statusCode ?? 500;
  if (status === 404) return NOT_FOUND;
  if (status === 429) return { code: 'rate_limited', detail: error.message };
  if (status >= 400 && status < 500) return { code: 'bad_request', detail: error.message };
  request.log.error({ err: error }, 'unhandled error');
  return INTERNAL;
}

/**
 * Paths Fastify refuses before routing (a broken %-escape, a parameter over 100 characters): no resource has one, so
 * they read like any unknown path.
 */
export function handleBadPath(
  _error: FastifyError,
  request: FastifyRequest,
  reply: FastifyReply,
): void {
  reply.header('X-Request-Id', request.id);
  void sendProblem(reply, NOT_FOUND.code, NOT_FOUND.detail);
}

export function registerErrorHandling(
  app: FastifyInstance,
  options: {
    /** The web app's origin, without a trailing slash. */
    webOrigin: string;
  },
): void {
  app.decorateRequest('signInFailure', null);
  app.setErrorHandler((error: FastifyError, request, reply) => {
    const { code, detail, extras, retryAfterS } = outcomeOf(error, request);
    const endpoint = request.routeOptions.config.endpoint;
    // Sign-in (E01/E02) is a full-page navigation, so JSON would leave the user on the API's address. Only our own code
    // goes into the URL, never a detail or what the request said. 501 (sign-in is not configured here) stays JSON.
    if (endpoint?.mount === 'api' && endpoint.auth === 'none' && code !== 'not_implemented') {
      request.log.warn({ code, detail }, 'sign-in failed');
      request.signInFailure = ERROR_STATUS[code];
      return reply.redirect(`${options.webOrigin}/login?error=${code}`, 302);
    }
    if (retryAfterS !== undefined) reply.header('Retry-After', String(retryAfterS));
    return sendProblem(reply, code, detail, extras);
  });

  app.setNotFoundHandler((_request, reply) => sendProblem(reply, NOT_FOUND.code, NOT_FOUND.detail));
}
