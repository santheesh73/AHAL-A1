// Contract.md §4.1 Enums.
import { z } from 'zod';

export const RepoTierSchema = z
  .enum(['full', 'standard', 'low_history'])
  .meta({ id: 'RepoTier', description: '≥2,000 / 500–2,000 / <500 commits' });
export type RepoTier = z.infer<typeof RepoTierSchema>;

export const BackfillStatusSchema = z
  .enum(['pending', 'running', 'completed', 'failed'])
  .meta({ id: 'BackfillStatus' });
export type BackfillStatus = z.infer<typeof BackfillStatusSchema>;

export const RiskBandSchema = z
  .enum(['low', 'medium', 'high'])
  .meta({ id: 'RiskBand', description: 'Default bands: <30 / 30–65 / >65' });
export type RiskBand = z.infer<typeof RiskBandSchema>;

export const RiskTermNameSchema = z
  .enum(['fan_in', 'depth', 'public_surface', 'test_gap', 'history', 'uncertainty', 'size'])
  .meta({ id: 'RiskTermName' });
export type RiskTermName = z.infer<typeof RiskTermNameSchema>;

export const ImpactSourceSchema = z
  .enum(['STATIC', 'HISTORY', 'BOTH'])
  .meta({ id: 'ImpactSource' });
export type ImpactSource = z.infer<typeof ImpactSourceSchema>;

export const ResolutionSchema = z
  .enum(['SEMANTIC', 'SYNTACTIC', 'UNRESOLVED'])
  .meta({ id: 'Resolution' });
export type Resolution = z.infer<typeof ResolutionSchema>;

export const ItemKindSchema = z
  .enum(['function', 'method', 'class', 'export', 'route', 'component', 'job', 'file'])
  .meta({ id: 'ItemKind' });
export type ItemKind = z.infer<typeof ItemKindSchema>;

export const EdgeKindSchema = z
  .enum(['call', 'import', 'route', 'render', 'cochange'])
  .meta({ id: 'EdgeKind' });
export type EdgeKind = z.infer<typeof EdgeKindSchema>;

export const UnresolvedReasonSchema = z
  .enum([
    'dynamic_import',
    'eval',
    'computed_call',
    'untyped_any',
    'parse_timeout',
    'unsupported_syntax',
  ])
  .meta({ id: 'UnresolvedReason' });
export type UnresolvedReason = z.infer<typeof UnresolvedReasonSchema>;

export const AnalysisStatusSchema = z
  .enum(['queued', 'running', 'completed', 'partial', 'over_budget', 'failed'])
  .meta({ id: 'AnalysisStatus' });
export type AnalysisStatus = z.infer<typeof AnalysisStatusSchema>;

export const PrStateSchema = z.enum(['open', 'merged', 'closed']).meta({ id: 'PrState' });
export type PrState = z.infer<typeof PrStateSchema>;

export const DismissalReasonSchema = z
  .enum(['dynamic_dispatch', 'test_only', 'generated_code', 'not_relevant', 'other'])
  .meta({ id: 'DismissalReason' });
export type DismissalReason = z.infer<typeof DismissalReasonSchema>;

export const RepoModeSchema = z.enum(['advisory', 'required_high']).meta({ id: 'RepoMode' });
export type RepoMode = z.infer<typeof RepoModeSchema>;

export const BaselineMethodSchema = z
  .enum(['ahal', 'changed_files', 'directory', 'cochange', 'static'])
  .meta({ id: 'BaselineMethod' });
export type BaselineMethod = z.infer<typeof BaselineMethodSchema>;

export const WindowSchema = z.enum(['7d', '30d', '90d']).meta({ id: 'Window' });
export type Window = z.infer<typeof WindowSchema>;
/** Alias for `Window` that does not shadow the DOM global in frontend code. */
export type MetricsWindow = Window;

/** Status of a stored prediction report (subset of AnalysisStatus that produces a report). */
export const PredictionStatusSchema = z
  .enum(['completed', 'partial', 'over_budget'])
  .meta({ id: 'PredictionStatus' });
export type PredictionStatus = z.infer<typeof PredictionStatusSchema>;

export const RISK_TERM_NAMES = RiskTermNameSchema.options;
export const UNRESOLVED_REASONS = UnresolvedReasonSchema.options;
export const BASELINE_METHODS = BaselineMethodSchema.options;
export const RISK_BANDS = RiskBandSchema.options;
export const ANALYSIS_STATUSES = AnalysisStatusSchema.options;
