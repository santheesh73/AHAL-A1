// Contract.md §14 system endpoints S01–S04.
import { z } from 'zod';

import { issue, NonEmptyStringSchema } from './common.js';

export const HealthResponseSchema = z
  .strictObject({ status: z.literal('ok') })
  .meta({ id: 'HealthResponse' });
export type HealthResponse = z.infer<typeof HealthResponseSchema>;

const CheckStatusSchema = z.enum(['ok', 'fail']);

export const ReadinessResponseSchema = z
  .strictObject({
    status: z.enum(['ready', 'not_ready']),
    checks: z.strictObject({ postgres: CheckStatusSchema, redis: CheckStatusSchema }),
  })
  .superRefine((r, ctx) => {
    const allOk = Object.values(r.checks).every((c) => c === 'ok');
    if (allOk !== (r.status === 'ready'))
      issue(ctx, 'status is ready exactly when every check is ok', ['status']);
  })
  .meta({ id: 'ReadinessResponse' });
export type ReadinessResponse = z.infer<typeof ReadinessResponseSchema>;

export const WebhookHeadersSchema = z
  .looseObject({
    'x-github-event': NonEmptyStringSchema,
    'x-github-delivery': NonEmptyStringSchema,
    'x-hub-signature-256': z.string().regex(/^sha256=[0-9a-f]{64}$/),
  })
  .meta({ id: 'WebhookHeaders' });

/** Raw GitHub webhook payload (shape owned by GitHub). */
export const WebhookPayloadSchema = z
  .record(z.string(), z.unknown())
  .meta({ id: 'WebhookPayload' });

export const WebhookAcceptedSchema = z
  .strictObject({ accepted: z.literal(true), deliveryId: NonEmptyStringSchema })
  .meta({ id: 'WebhookAccepted' });
export type WebhookAccepted = z.infer<typeof WebhookAcceptedSchema>;

export const WebhookDuplicateSchema = z
  .strictObject({ duplicate: z.literal(true), deliveryId: NonEmptyStringSchema })
  .meta({ id: 'WebhookDuplicate' });
export type WebhookDuplicate = z.infer<typeof WebhookDuplicateSchema>;

/** S01 handled events and actions (Contract.md §14). `null` = every action / no action field. */
export const HANDLED_WEBHOOK_EVENTS: Record<string, readonly string[] | null> = {
  installation: ['created', 'deleted', 'suspend', 'unsuspend'],
  installation_repositories: ['added', 'removed'],
  pull_request: ['opened', 'synchronize', 'reopened', 'ready_for_review', 'closed'],
  push: null,
  check_run: ['rerequested', 'requested_action'],
  workflow_run: ['completed'],
  deployment_status: null,
};

export const MetricsTextSchema = z
  .string()
  .meta({ id: 'PrometheusText', description: 'Prometheus text exposition format.' });
