// Contract.md §12 E14 AccuracyResponse.
import { z } from 'zod';

import {
  BacktestRunIdSchema,
  HttpsUrlSchema,
  issue,
  NonNegativeIntSchema,
  RateSchema,
  RepoIdSchema,
  Sha256HashSchema,
  TimestampSchema,
  WeekStartSchema,
} from './common.js';
import { BASELINE_METHODS, BaselineMethodSchema } from './enums.js';

export const LabelTierSchema = z.enum(['T1', 'T2', 'T3']).meta({ id: 'LabelTier' });
export type LabelTier = z.infer<typeof LabelTierSchema>;

export const MethodMetricsSchema = z
  .strictObject({
    method: BaselineMethodSchema,
    recallAt10: RateSchema,
    recallAt25: RateSchema,
    precisionAt10: RateSchema,
    precisionAt25: RateSchema,
  })
  .meta({ id: 'MethodMetrics' });
export type MethodMetrics = z.infer<typeof MethodMetricsSchema>;

export const RecallCurveSchema = z
  .strictObject({
    method: BaselineMethodSchema,
    points: z.array(z.strictObject({ k: z.number().int().min(1), recall: RateSchema })).min(1),
  })
  .superRefine((c, ctx) => {
    for (let i = 1; i < c.points.length; i++) {
      if (c.points[i]!.k <= c.points[i - 1]!.k)
        issue(ctx, 'points must be in ascending k order', ['points', i, 'k']);
    }
  })
  .meta({ id: 'RecallCurve' });
export type RecallCurve = z.infer<typeof RecallCurveSchema>;

export const BacktestSchema = z
  .strictObject({
    runId: BacktestRunIdSchema,
    status: z.enum(['running', 'completed', 'failed']),
    /** sha256 of evaluation/preregistration.md at run time. */
    preregistrationHash: Sha256HashSchema,
    labelTiers: z.array(LabelTierSchema).min(1),
    prCount: NonNegativeIntSchema,
    completedAt: TimestampSchema.nullable(),
    /** Published report. */
    reportUrl: HttpsUrlSchema.nullable(),
    /** Always 5 rows: ahal + 4 baselines. */
    methods: z.array(MethodMetricsSchema).length(BASELINE_METHODS.length),
    recallCurve: z.array(RecallCurveSchema),
    testSelection: z
      .strictObject({ recall: RateSchema, ciTimeSavedPercent: RateSchema })
      .nullable(),
  })
  .superRefine((b, ctx) => {
    if (new Set(b.methods.map((m) => m.method)).size !== BASELINE_METHODS.length)
      issue(ctx, 'methods must contain ahal and each of the 4 baselines exactly once', ['methods']);
    if (new Set(b.recallCurve.map((c) => c.method)).size !== b.recallCurve.length)
      issue(ctx, 'recallCurve has at most one curve per method', ['recallCurve']);
    if ((b.status === 'completed') !== (b.completedAt !== null))
      issue(ctx, 'completedAt is set exactly when status is completed', ['completedAt']);
  })
  .meta({ id: 'Backtest' });
export type Backtest = z.infer<typeof BacktestSchema>;

export const AccuracyResponseSchema = z
  .strictObject({
    repoId: RepoIdSchema,
    /** null until the onboarding backtest has run. */
    backtest: BacktestSchema.nullable(),
    live: z.strictObject({
      dismissalRateByWeek: z.array(
        z.strictObject({
          weekStart: WeekStartSchema,
          rate: RateSchema.nullable(),
          shownItems: NonNegativeIntSchema,
        }),
      ),
      unresolvedRateByWeek: z.array(
        z.strictObject({ weekStart: WeekStartSchema, rate: RateSchema }),
      ),
    }),
    gates: z.strictObject({
      enforcedTestSelectionEligible: z.boolean(),
      /** Why not eligible, e.g. "Test-selection recall 0.92 < 0.95". */
      reason: z.string().min(1).nullable(),
    }),
  })
  .superRefine((a, ctx) => {
    if (a.gates.enforcedTestSelectionEligible !== (a.gates.reason === null))
      issue(ctx, 'gates.reason is null exactly when eligible', ['gates', 'reason']);
    if (a.gates.enforcedTestSelectionEligible && a.backtest?.status !== 'completed')
      issue(ctx, 'eligibility requires a completed backtest', [
        'gates',
        'enforcedTestSelectionEligible',
      ]);
  })
  .meta({
    id: 'AccuracyResponse',
    description: 'E14 — backtest vs baselines, live trends and gates.',
  });
export type AccuracyResponse = z.infer<typeof AccuracyResponseSchema>;
