// Contract.md §4.2 AnalysisSummary, PullRequestSummary; §9 E09 detail.
import { z } from 'zod';

import {
  GitShaSchema,
  HttpsUrlSchema,
  issue,
  NonEmptyStringSchema,
  NonNegativeIntSchema,
  PredictionIdSchema,
  PullRequestIdSchema,
  ScoreSchema,
  TimestampSchema,
} from './common.js';
import {
  AnalysisStatusSchema,
  PredictionStatusSchema,
  PrStateSchema,
  RiskBandSchema,
} from './enums.js';

const WITH_REPORT = new Set(['completed', 'partial', 'over_budget']);

export const AnalysisSummarySchema = z
  .strictObject({
    status: AnalysisStatusSchema,
    /** null while queued/running or if failed. */
    predictionId: PredictionIdSchema.nullable(),
    score: ScoreSchema.nullable(),
    band: RiskBandSchema.nullable(),
    calibrated: z.boolean().nullable(),
    itemsTotal: NonNegativeIntSchema.nullable(),
    testsSelected: NonNegativeIntSchema.nullable(),
    testGaps: NonNegativeIntSchema.nullable(),
    unresolved: NonNegativeIntSchema.nullable(),
    startedAt: TimestampSchema.nullable(),
    completedAt: TimestampSchema.nullable(),
  })
  .superRefine((a, ctx) => {
    const hasReport = WITH_REPORT.has(a.status);
    const reportFields = [
      'predictionId',
      'score',
      'band',
      'calibrated',
      'itemsTotal',
      'testsSelected',
      'testGaps',
      'unresolved',
    ] as const;
    for (const f of reportFields) {
      if (hasReport !== (a[f] !== null))
        issue(ctx, `${f} is set exactly when status is completed, partial or over_budget`, [f]);
    }
    if ((a.status === 'queued') !== (a.startedAt === null))
      issue(ctx, 'startedAt is null exactly when queued', ['startedAt']);
    if ((a.status === 'queued' || a.status === 'running') !== (a.completedAt === null))
      issue(ctx, 'completedAt is null exactly while queued or running', ['completedAt']);
  })
  .meta({ id: 'AnalysisSummary' });
export type AnalysisSummary = z.infer<typeof AnalysisSummarySchema>;

export const PullRequestSummarySchema = z
  .strictObject({
    id: PullRequestIdSchema,
    number: z.number().int().min(1),
    title: NonEmptyStringSchema,
    url: HttpsUrlSchema,
    author: z.strictObject({ login: NonEmptyStringSchema, avatarUrl: HttpsUrlSchema }),
    state: PrStateSchema,
    baseRef: NonEmptyStringSchema,
    headSha: GitShaSchema,
    updatedAt: TimestampSchema,
    mergedAt: TimestampSchema.nullable(),
    /** null if never analysed. */
    latestAnalysis: AnalysisSummarySchema.nullable(),
  })
  .superRefine((pr, ctx) => {
    if ((pr.state === 'merged') !== (pr.mergedAt !== null))
      issue(ctx, 'mergedAt is set exactly when state is merged', ['mergedAt']);
  })
  .meta({ id: 'PullRequestSummary' });
export type PullRequestSummary = z.infer<typeof PullRequestSummarySchema>;

export const PredictionHistoryEntrySchema = z
  .strictObject({
    predictionId: PredictionIdSchema,
    headSha: GitShaSchema,
    score: ScoreSchema,
    band: RiskBandSchema,
    /** false: the score was not calibrated when this prediction was made; show "uncalibrated" next to it. */
    calibrated: z.boolean(),
    status: PredictionStatusSchema,
    createdAt: TimestampSchema,
  })
  .meta({ id: 'PredictionHistoryEntry' });
export type PredictionHistoryEntry = z.infer<typeof PredictionHistoryEntrySchema>;

export const PullRequestDetailSchema = z
  .strictObject({
    pullRequest: PullRequestSummarySchema,
    /** Newest first, one per analysed push, max 50. */
    predictions: z.array(PredictionHistoryEntrySchema).max(50),
  })
  .superRefine((d, ctx) => {
    for (let i = 1; i < d.predictions.length; i++) {
      if (d.predictions[i]!.createdAt > d.predictions[i - 1]!.createdAt)
        issue(ctx, 'predictions must be newest first', ['predictions', i, 'createdAt']);
    }
  })
  .meta({ id: 'PullRequestDetail', description: 'E09 — one PR with its prediction history.' });
export type PullRequestDetail = z.infer<typeof PullRequestDetailSchema>;
