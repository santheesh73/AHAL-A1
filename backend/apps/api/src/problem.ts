// RFC 9457 problem+json helpers (Contract.md §3).
import type { FastifyReply, FastifyRequest } from 'fastify';

import {
  ERROR_STATUS,
  ERROR_TYPE_BASE,
  type ErrorCode,
  type FieldError,
  type ProblemDetails,
} from '@ahal/contracts';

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
  payload_too_large: 'Payload too large',
  validation_failed: 'Request validation failed',
  rate_limited: 'Too many requests',
  internal: 'Internal server error',
  not_implemented: 'Not implemented',
  unavailable: 'Service unavailable',
};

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
  ) {
    super(detail);
    this.statusCode = ERROR_STATUS[code];
  }
}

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
  return reply
    .code(ERROR_STATUS[code])
    .type(PROBLEM_CONTENT_TYPE)
    .send(problemBody(reply.request, code, detail, extras));
}
