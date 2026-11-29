// Contract.md §4.2 Repo; §8 E07 overview.
import { z } from 'zod';

import {
  BacktestRunIdSchema,
  InstallationIdSchema,
  issue,
  NonEmptyStringSchema,
  NonNegativeIntSchema,
  RateSchema,
  RepoIdSchema,
  TimestampSchema,
  WeekStartSchema,
} from './common.js';
import { BackfillStatusSchema, RepoTierSchema, WindowSchema } from './enums.js';

export const RepoBackfillSchema = z
  .strictObject({
    status: BackfillStatusSchema,
    progress: RateSchema,
    startedAt: TimestampSchema.nullable(),
    completedAt: TimestampSchema.nullable(),
    error: z.string().min(1).nullable(),
  })
  .superRefine((b, ctx) => {
    if ((b.status === 'pending') !== (b.startedAt === null))
      issue(ctx, 'startedAt is null exactly when status is pending', ['startedAt']);
    if ((b.status === 'completed') !== (b.completedAt !== null))
      issue(ctx, 'completedAt is set exactly when status is completed', ['completedAt']);
    if ((b.status === 'failed') !== (b.error !== null))
      issue(ctx, 'error is set exactly when status is failed', ['error']);
    if (b.status === 'completed' && b.progress !== 1)
      issue(ctx, 'completed backfill has progress 1', ['progress']);
    if (b.status === 'pending' && b.progress !== 0)
      issue(ctx, 'pending backfill has progress 0', ['progress']);
  })
  .meta({ id: 'RepoBackfill' });
export type RepoBackfill = z.infer<typeof RepoBackfillSchema>;

export const RepoSchema = z
  .strictObject({
    id: RepoIdSchema,
    installationId: InstallationIdSchema,
    githubRepoId: z.number().int().positive(),
    fullName: z.string().regex(/^[^/\s]+\/[^/\s]+$/, 'Must be "owner/name"'),
    defaultBranch: NonEmptyStringSchema,
    private: z.boolean(),
    tier: RepoTierSchema,
    backfill: RepoBackfillSchema,
    lastActivityAt: TimestampSchema.nullable(),
    permissions: z.strictObject({ canAdmin: z.boolean() }),
  })
  .meta({ id: 'Repo' });
export type Repo = z.infer<typeof RepoSchema>;

const BandCountsSchema = z.strictObject({
  low: NonNegativeIntSchema,
  medium: NonNegativeIntSchema,
  high: NonNegativeIntSchema,
});

export const RiskTrendPointSchema = z
  .strictObject({
    weekStart: WeekStartSchema,
    low: NonNegativeIntSchema,
    medium: NonNegativeIntSchema,
    high: NonNegativeIntSchema,
  })
  .meta({ id: 'RiskTrendPoint' });
export type RiskTrendPoint = z.infer<typeof RiskTrendPointSchema>;

export const RepoOverviewSchema = z
  .strictObject({
    repoId: RepoIdSchema,
    window: WindowSchema,
    generatedAt: TimestampSchema,
    predictions: z.strictObject({
      total: NonNegativeIntSchema,
      byBand: BandCountsSchema,
    }),
    /** null when fewer than 20 shown items in the window. */
    dismissalRate: RateSchema.nullable(),
    unresolvedRate: RateSchema,
    /** null when no CI data has been ingested yet. `enforced: false` ⇒ minutes are an estimate. */
    ciMinutesSaved: z
      .strictObject({
        total: z.number().min(0),
        percentVsRunAll: RateSchema,
        enforced: z.boolean(),
      })
      .nullable(),
    accuracy: z.strictObject({
      /** null when there is no completed backtest for this repo. */
      recallAt25: RateSchema.nullable(),
      calibrated: z.boolean(),
      backtestRunId: BacktestRunIdSchema.nullable(),
    }),
    riskTrend: z.array(RiskTrendPointSchema),
  })
  .superRefine((o, ctx) => {
    const { low, medium, high } = o.predictions.byBand;
    if (low + medium + high !== o.predictions.total)
      issue(ctx, 'predictions.byBand must sum to predictions.total', ['predictions', 'total']);
    if (o.accuracy.recallAt25 !== null && o.accuracy.backtestRunId === null)
      issue(ctx, 'recallAt25 requires a backtestRunId', ['accuracy', 'backtestRunId']);
    const weeks = o.riskTrend.map((p) => p.weekStart);
    if ([...weeks].sort().join() !== weeks.join() || new Set(weeks).size !== weeks.length)
      issue(ctx, 'riskTrend must be in ascending, unique weekStart order', ['riskTrend']);
  })
  .meta({ id: 'RepoOverview', description: 'E07 — repo dashboard metrics.' });
export type RepoOverview = z.infer<typeof RepoOverviewSchema>;
