// Mock fixture envelope (Contract.md §15): { status, headers?, body? }; body omitted for 204/302/304.
import { z } from 'zod';

import { ProblemDetailsSchema } from './schemas/index.js';

import type { EndpointDef } from './endpoints.js';

export const MockEnvelopeSchema = z
  .strictObject({
    status: z.number().int().min(100).max(599),
    headers: z.record(z.string(), z.string()).optional(),
    body: z.unknown().optional(),
  })
  .meta({ id: 'MockEnvelope' });
export type MockEnvelope = z.infer<typeof MockEnvelopeSchema>;

export type MockValidation = { ok: true; envelope: MockEnvelope } | { ok: false; errors: string[] };

const formatIssues = (error: z.ZodError): string[] =>
  error.issues.map((i) => `${i.path.length ? i.path.join('.') : '(root)'}: ${i.message}`);

/** Validates a parsed fixture file against an endpoint's response schema for its status. */
export function validateMock(endpoint: EndpointDef, raw: unknown): MockValidation {
  const env = MockEnvelopeSchema.safeParse(raw);
  if (!env.success) return { ok: false, errors: formatIssues(env.error) };
  const { status, body } = env.data;
  const response = endpoint.responses[status];
  if (!response)
    return {
      ok: false,
      errors: [`status ${status} is not a documented response of ${endpoint.id}`],
    };
  if (!response.schema) {
    return body === undefined
      ? { ok: true, envelope: env.data }
      : { ok: false, errors: [`status ${status} has no body; remove "body"`] };
  }
  if (body === undefined) return { ok: false, errors: [`status ${status} requires a body`] };
  const parsed = response.schema.safeParse(body);
  return parsed.success
    ? { ok: true, envelope: env.data }
    : { ok: false, errors: formatIssues(parsed.error) };
}

/** Validates a shared error fixture (mocks/errors/<status>.json). */
export function validateErrorMock(status: number, raw: unknown): MockValidation {
  const env = MockEnvelopeSchema.safeParse(raw);
  if (!env.success) return { ok: false, errors: formatIssues(env.error) };
  if (env.data.status !== status)
    return { ok: false, errors: [`envelope status ${env.data.status} ≠ file name ${status}`] };
  const parsed = ProblemDetailsSchema.safeParse(env.data.body);
  if (!parsed.success) return { ok: false, errors: formatIssues(parsed.error) };
  if (parsed.data.status !== status)
    return { ok: false, errors: [`body status ${parsed.data.status} ≠ ${status}`] };
  return { ok: true, envelope: env.data };
}
