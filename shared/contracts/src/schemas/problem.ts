// Contract.md §3 Errors — RFC 9457 problem+json.
import { z } from 'zod';

import { DismissalIdSchema, issue } from './common.js';

/** Every error `code` and its HTTP status (Contract.md §3 error table). */
export const ERROR_STATUS = {
  bad_request: 400,
  invalid_oauth_state: 400,
  unauthenticated: 401,
  invalid_signature: 401,
  forbidden: 403,
  csrf_failed: 403,
  not_found: 404,
  conflict: 409,
  gate_not_met: 409,
  undo_window_expired: 410,
  precondition_failed: 412,
  payload_too_large: 413,
  validation_failed: 422,
  rate_limited: 429,
  internal: 500,
  /** Temporary: returned by routes not yet implemented (until their milestone). */
  not_implemented: 501,
  unavailable: 503,
} as const;

export type ErrorCode = keyof typeof ERROR_STATUS;

export const ErrorCodeSchema = z
  .enum(Object.keys(ERROR_STATUS) as [ErrorCode, ...ErrorCode[]])
  .meta({ id: 'ErrorCode' });

export const ERROR_TYPE_BASE = 'https://docs.ahal.dev/errors/';

export const FieldErrorSchema = z
  .strictObject({
    path: z.string(),
    message: z.string().min(1),
  })
  .meta({ id: 'FieldError' });
export type FieldError = z.infer<typeof FieldErrorSchema>;

export const ProblemDetailsSchema = z
  .strictObject({
    type: z.url(),
    title: z.string().min(1),
    status: z.number().int().min(400).max(599),
    code: ErrorCodeSchema,
    detail: z.string(),
    instance: z.string().min(1),
    requestId: z.uuid(),
    /** Only for 422 validation_failed. */
    errors: z.array(FieldErrorSchema).min(1).optional(),
    /** Only for 409 conflict on E12 (duplicate dismissal). */
    existingDismissalId: DismissalIdSchema.optional(),
  })
  .superRefine((p, ctx) => {
    if (ERROR_STATUS[p.code] !== p.status)
      issue(ctx, `status ${p.status} does not match code ${p.code}`, ['status']);
    if (p.type !== `${ERROR_TYPE_BASE}${p.code}`)
      issue(ctx, `type must be ${ERROR_TYPE_BASE}${p.code}`, ['type']);
    if (p.errors !== undefined && p.code !== 'validation_failed')
      issue(ctx, 'errors[] is only allowed for validation_failed', ['errors']);
    if (p.code === 'validation_failed' && p.errors === undefined)
      issue(ctx, 'validation_failed requires errors[]', ['errors']);
    if (p.existingDismissalId !== undefined && p.code !== 'conflict')
      issue(ctx, 'existingDismissalId is only allowed for conflict', ['existingDismissalId']);
  })
  .meta({
    id: 'ProblemDetails',
    description: 'RFC 9457 problem details (application/problem+json).',
  });
export type ProblemDetails = z.infer<typeof ProblemDetailsSchema>;
