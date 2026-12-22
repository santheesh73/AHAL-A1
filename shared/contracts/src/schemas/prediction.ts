// Contract.md §4.2 AffectedItem, TestSelection, TestGap, Unresolved; §10 E10 PredictionReport.
import { z } from 'zod';

import {
  DismissalIdSchema,
  GitShaSchema,
  HttpsUrlSchema,
  issue,
  ItemIdSchema,
  NonEmptyStringSchema,
  NonNegativeIntSchema,
  PredictionIdSchema,
  PullRequestIdSchema,
  RepoIdSchema,
  Sha256HashSchema,
  TimestampSchema,
} from './common.js';
import {
  DismissalReasonSchema,
  ImpactSourceSchema,
  ItemKindSchema,
  PredictionStatusSchema,
  RepoTierSchema,
  UNRESOLVED_REASONS,
  UnresolvedReasonSchema,
} from './enums.js';
import { RiskSchema } from './risk.js';
import { EvidenceSchema, SymbolRefSchema } from './symbol.js';

export const MAX_ITEMS_IN_REPORT = 50;
export const MAX_UNRESOLVED_SAMPLES = 20;
export const MAX_DEPTH = 6;

export const AffectedItemSchema = z
  .strictObject({
    id: ItemIdSchema,
    /** 1 = highest risk contribution. */
    rank: z.number().int().min(1),
    kind: ItemKindSchema,
    ref: SymbolRefSchema,
    /** 0 = changed symbol itself, max 6. */
    depth: z.number().int().min(0).max(MAX_DEPTH),
    source: ImpactSourceSchema,
    isChanged: z.boolean(),
    isPublicSurface: z.boolean(),
    /** Path from a changed symbol to this item. */
    evidence: z.array(EvidenceSchema),
    /** The current user's dismissal, if any. */
    dismissed: z
      .strictObject({
        dismissalId: DismissalIdSchema,
        reason: DismissalReasonSchema,
      })
      .nullable(),
  })
  .superRefine((item, ctx) => {
    if (item.isChanged !== (item.depth === 0))
      issue(ctx, 'depth is 0 exactly when the item is a changed symbol', ['depth']);
    if (!item.isChanged && item.evidence.length === 0)
      issue(ctx, 'an unchanged item needs at least one evidence edge', ['evidence']);
  })
  .meta({ id: 'AffectedItem' });
export type AffectedItem = z.infer<typeof AffectedItemSchema>;

export const SelectedTestSchema = z
  .strictObject({
    testId: NonEmptyStringSchema,
    file: NonEmptyStringSchema,
    name: z.string().min(1).nullable(),
    via: z.enum(['static', 'coverage', 'both']),
  })
  .meta({ id: 'SelectedTest' });
export type SelectedTest = z.infer<typeof SelectedTestSchema>;

export const TestSelectionSchema = z
  .strictObject({
    selected: z.array(SelectedTestSchema),
    selectedCount: NonNegativeIntSchema,
    totalTestFiles: NonNegativeIntSchema,
    /** e.g. "pnpm vitest run src/billing/__tests__/invoice.test.ts ..." */
    command: z.string(),
    runner: z.enum(['jest', 'vitest', 'unknown']),
    estMinutesSaved: z.number().min(0).nullable(),
    narrowedFrom: z.enum(['nx', 'turborepo']).nullable(),
  })
  .superRefine((t, ctx) => {
    if (t.selectedCount < t.selected.length)
      issue(ctx, 'selectedCount must be ≥ selected.length', ['selectedCount']);
  })
  .meta({ id: 'TestSelection' });
export type TestSelection = z.infer<typeof TestSelectionSchema>;

export const TestGapSchema = z
  .strictObject({
    ref: SymbolRefSchema,
    kind: ItemKindSchema,
  })
  .meta({ id: 'TestGap' });
export type TestGap = z.infer<typeof TestGapSchema>;

/** `Record<UnresolvedReason, number>` with every reason present. */
export const UnresolvedByReasonSchema = z
  .strictObject(
    Object.fromEntries(UNRESOLVED_REASONS.map((r) => [r, NonNegativeIntSchema])) as Record<
      (typeof UNRESOLVED_REASONS)[number],
      typeof NonNegativeIntSchema
    >,
  )
  .meta({
    id: 'UnresolvedByReason',
    description: 'Count per UnresolvedReason; every reason key is present.',
  });

export const UnresolvedSampleSchema = z
  .strictObject({
    ref: SymbolRefSchema,
    reason: UnresolvedReasonSchema,
  })
  .meta({ id: 'UnresolvedSample' });
export type UnresolvedSample = z.infer<typeof UnresolvedSampleSchema>;

export const UnresolvedSchema = z
  .strictObject({
    count: NonNegativeIntSchema,
    byReason: UnresolvedByReasonSchema,
    /** Up to 20. */
    samples: z.array(UnresolvedSampleSchema).max(MAX_UNRESOLVED_SAMPLES),
  })
  .superRefine((u, ctx) => {
    const sum = Object.values(u.byReason).reduce((a, b) => a + b, 0);
    if (sum !== u.count) issue(ctx, 'byReason must sum to count', ['byReason']);
    if (u.samples.length > u.count) issue(ctx, 'samples cannot exceed count', ['samples']);
    for (const [i, s] of u.samples.entries()) {
      if (u.byReason[s.reason] === 0)
        issue(ctx, `sample reason ${s.reason} has a zero count`, ['samples', i, 'reason']);
    }
  })
  .meta({ id: 'Unresolved' });
export type Unresolved = z.infer<typeof UnresolvedSchema>;

export const PredictionWarningSchema = z
  .strictObject({
    code: z.enum([
      'parse_timeout',
      'high_unresolved',
      'over_budget',
      'low_history',
      'coverage_stale',
    ]),
    message: NonEmptyStringSchema,
  })
  .meta({ id: 'PredictionWarning' });
export type PredictionWarning = z.infer<typeof PredictionWarningSchema>;

export const PredictionSummarySchema = z
  .strictObject({
    text: NonEmptyStringSchema,
    verified: z.literal(true),
  })
  .meta({
    id: 'PredictionSummary',
    description: 'Optional LLM summary, verified against the graph.',
  });
export type PredictionSummary = z.infer<typeof PredictionSummarySchema>;

export const PredictionReportSchema = z
  .strictObject({
    id: PredictionIdSchema,
    repoId: RepoIdSchema,
    prId: PullRequestIdSchema,
    prNumber: z.number().int().min(1),
    baseSha: GitShaSchema,
    headSha: GitShaSchema,
    /** sha256 of (graph snapshot, diff, weights version). */
    inputHash: Sha256HashSchema,
    status: PredictionStatusSchema,
    tier: RepoTierSchema,
    createdAt: TimestampSchema,
    durationMs: NonNegativeIntSchema,
    risk: RiskSchema,
    /** Optional LLM summary; null when off. */
    summary: PredictionSummarySchema.nullable(),
    /** Ranked, max 50 (full set via E11). */
    items: z.array(AffectedItemSchema).max(MAX_ITEMS_IN_REPORT),
    itemsTotal: NonNegativeIntSchema,
    tests: TestSelectionSchema,
    testGaps: z.array(TestGapSchema),
    unresolved: UnresolvedSchema,
    warnings: z.array(PredictionWarningSchema),
    checkRunUrl: HttpsUrlSchema.nullable(),
    /**
     * AHAL's one comment on the PR, which always shows the PR's latest analysis. null: no comment link, for whatever
     * reason (not posted yet, below the comment threshold, posting failed). It says nothing about the risk.
     */
    commentUrl: HttpsUrlSchema.nullable(),
  })
  .superRefine((p, ctx) => {
    p.items.forEach((item, i) => {
      if (item.rank !== i + 1)
        issue(ctx, 'items must be ranked 1..n in order', ['items', i, 'rank']);
    });
    if (p.itemsTotal < p.items.length)
      issue(ctx, 'itemsTotal must be ≥ items.length', ['itemsTotal']);
    if (new Set(p.items.map((i) => i.id)).size !== p.items.length)
      issue(ctx, 'item ids must be unique', ['items']);
    if (p.status === 'over_budget' && !p.warnings.some((w) => w.code === 'over_budget'))
      issue(ctx, 'over_budget reports carry an over_budget warning', ['warnings']);
    if (p.tier === 'low_history' && !p.warnings.some((w) => w.code === 'low_history'))
      issue(ctx, 'low_history reports carry a low_history warning', ['warnings']);
  })
  .meta({ id: 'PredictionReport', description: 'E10 — the full, immutable prediction report.' });
export type PredictionReport = z.infer<typeof PredictionReportSchema>;
