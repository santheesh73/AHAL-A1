// Contract.md §13 E15/E16 RepoSettings.
import { z } from 'zod';

import { issue, NonEmptyStringSchema, RepoIdSchema, TimestampSchema } from './common.js';
import { RepoModeSchema } from './enums.js';

export const SETTINGS_LIMITS = {
  commentThreshold: { min: 0, max: 100 },
  computeMinutesPerMonth: { min: 60, max: 100_000 },
  llmTokensPerMonth: { min: 0, max: 50_000_000 },
} as const;

const L = SETTINGS_LIMITS;
const CommentThresholdSchema = z
  .number()
  .int()
  .min(L.commentThreshold.min)
  .max(L.commentThreshold.max);
const ComputeMinutesSchema = z
  .number()
  .int()
  .min(L.computeMinutesPerMonth.min)
  .max(L.computeMinutesPerMonth.max);
const LlmTokensSchema = z.number().int().min(L.llmTokensPerMonth.min).max(L.llmTokensPerMonth.max);

export const RepoSettingsSchema = z
  .strictObject({
    repoId: RepoIdSchema,
    /** Default 'advisory'. */
    mode: RepoModeSchema,
    /** 0–100, default 30: no PR comment below this score. */
    commentThreshold: CommentThresholdSchema,
    /** Default false. */
    enforceTestSelection: z.boolean(),
    /** Read-only, from the accuracy gate. */
    enforceTestSelectionEligible: z.boolean(),
    /** Default false. */
    llmSummary: z.boolean(),
    budget: z.strictObject({
      /** Default 600. */
      computeMinutesPerMonth: ComputeMinutesSchema,
      /** Default 0 (LLM off). */
      llmTokensPerMonth: LlmTokensSchema,
    }),
    /** Read-only. */
    usage: z.strictObject({
      computeMinutesThisMonth: z.number().min(0),
      llmTokensThisMonth: z.number().int().min(0),
      periodStart: TimestampSchema,
    }),
    updatedAt: TimestampSchema,
    updatedBy: z.strictObject({ login: NonEmptyStringSchema }).nullable(),
  })
  .superRefine((s, ctx) => {
    if (s.llmSummary && s.budget.llmTokensPerMonth === 0)
      issue(ctx, 'llmSummary requires budget.llmTokensPerMonth > 0', [
        'budget',
        'llmTokensPerMonth',
      ]);
  })
  .meta({ id: 'RepoSettings' });
export type RepoSettings = z.infer<typeof RepoSettingsSchema>;

export const RepoSettingsPatchSchema = z
  .strictObject({
    mode: RepoModeSchema.optional(),
    commentThreshold: CommentThresholdSchema.optional(),
    /** Setting true requires enforceTestSelectionEligible, else 409 gate_not_met. */
    enforceTestSelection: z.boolean().optional(),
    /** If true, budget.llmTokensPerMonth must end up > 0. */
    llmSummary: z.boolean().optional(),
    budget: z
      .strictObject({
        computeMinutesPerMonth: ComputeMinutesSchema.optional(),
        llmTokensPerMonth: LlmTokensSchema.optional(),
      })
      .optional(),
  })
  .superRefine((p, ctx) => {
    if (Object.keys(p).length === 0) issue(ctx, 'Patch must change at least one field');
    if (p.budget !== undefined && Object.keys(p.budget).length === 0)
      issue(ctx, 'budget must change at least one field', ['budget']);
    if (p.llmSummary === true && p.budget?.llmTokensPerMonth === 0)
      issue(ctx, 'llmSummary requires budget.llmTokensPerMonth > 0', [
        'budget',
        'llmTokensPerMonth',
      ]);
  })
  .meta({ id: 'RepoSettingsPatch', description: 'E16 — partial update; only writable fields.' });
export type RepoSettingsPatch = z.infer<typeof RepoSettingsPatchSchema>;
