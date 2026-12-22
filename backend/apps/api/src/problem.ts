// RFC 9457 problem+json helpers (Contract.md §3).
import type { FastifyReply, FastifyRequest } from 'fastify';

import {
  ERROR_STATUS,
  ERROR_TYPE_BASE,
  type ErrorCode,
  type FieldError,
  type ProblemDetails,
} from '@ahal/contracts';
import type { GitHubApiError } from '@ahal/github';

export const PROBLEM_CONTENT_TYPE = 'application/problem+json; charset=utf-8';

const TITLES: Record<ErrorCode, string> = {
  bad_request: 'Bad request',
  invalid_oauth_state: 'Invalid OAuth state',
  unauthenticated: 'Unauthenticated',
  invalid_signature: 'Invalid signature',
  forbidden: 'Forbidden',
  csrf_failed: 'CSRF check failed',
  not_found: 'Not found',
  conflict: 'Conflict',
  gate_not_met: 'Gate not met',
  undo_window_expired: 'Undo window expired',
  precondition_failed: 'Precondition failed',
  validation_failed: 'Request validation failed',
  rate_limited: 'Too many requests',
  internal: 'Internal server error',
  not_implemented: 'Not implemented',
  unavailable: 'Service unavailable',
};

/** Seconds a client waits after a 503 whose cause gives no time of its own. */
export const DEFAULT_RETRY_AFTER_S = 5;

export interface ProblemExtras {
  errors?: FieldError[];
  existingDismissalId?: string;
}

/** An error that maps directly onto a problem+json response. */
export class HttpProblem extends Error {
  override readonly name = 'HttpProblem';
  readonly statusCode: number;
  constructor(
    readonly code: ErrorCode,
    readonly detail: string,
    readonly extras: ProblemExtras = {},
    /** `Retry-After` in seconds, when the cause says how long to wait. */
    readonly retryAfterS?: number,
  ) {
    super(detail);
    this.statusCode = ERROR_STATUS[code];
  }
}

/**
 * GitHub failed a call this request needs. When its rate limit is the cause, retrying before the reset is
 * no use (GitHub's windows are an hour at most).
 */
export const githubUnavailable = (e: GitHubApiError, now: Date): HttpProblem =>
  new HttpProblem(
    'unavailable',
    'GitHub is unavailable; retry shortly.',
    {},
    e.rateLimitReset !== null && Number.isFinite(e.rateLimitReset)
      ? Math.min(3600, Math.max(1, Math.ceil(e.rateLimitReset - now.getTime() / 1000)))
      : undefined,
  );

export function problemBody(
  request: FastifyRequest,
  code: ErrorCode,
  detail: string,
  extras: ProblemExtras = {},
): ProblemDetails {
  return {
    type: `${ERROR_TYPE_BASE}${code}`,
    title: TITLES[code],
    status: ERROR_STATUS[code],
    code,
    detail,
    instance: request.url.split('?')[0] ?? '/',
    requestId: request.id,
    ...extras,
  };
}

export function sendProblem(
  reply: FastifyReply,
  code: ErrorCode,
  detail: string,
  extras: ProblemExtras = {},
) {
  // Contract.md §3: every 503 says when to retry.
  if (code === 'unavailable' && !reply.hasHeader('retry-after'))
    reply.header('Retry-After', String(DEFAULT_RETRY_AFTER_S));
  return reply
    .code(ERROR_STATUS[code])
    .type(PROBLEM_CONTENT_TYPE)
    .send(problemBody(reply.request, code, detail, extras));
}
