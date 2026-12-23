import type {
  AnalysisStatus,
  BackfillStatus,
  BaselineMethod,
  DismissalReason,
  EdgeKind,
  ImpactSource,
  ItemKind,
  PrState,
  RepoMode,
  RepoTier,
  Resolution,
  RiskBand,
  RiskTermName,
  UnresolvedReason,
} from '@ahal/contracts';

/**
 * Display labels for contract enums (docs/frontend-spec.md §11). Each map is keyed by the full
 * enum, so a value added to the contract fails typecheck here until it has a label.
 */

/**
 * The label for a value the API sent, or the value itself when it is newer than this build: adding an
 * enum value is a non-breaking contract change (Contract.md §1), so it must not crash or go blank.
 */
export function labelFor<K extends string>(labels: Readonly<Record<K, string>>, value: K): string {
  return Object.hasOwn(labels, value) ? labels[value] : value;
}

/** Looks up the style of an API enum value; `fallback` for a value newer than this build. */
export function styleFor<K extends string, V>(styles: Readonly<Record<K, V>>, value: K, fallback: V): V {
  return Object.hasOwn(styles, value) ? styles[value] : fallback;
}

export const RISK_TERM_LABEL: Record<RiskTermName, string> = {
  fan_in: 'Dependents',
  depth: 'Propagation depth',
  public_surface: 'Public surface',
  test_gap: 'Test gap',
  history: 'History',
  uncertainty: 'Unresolved calls',
  size: 'Change size',
};

export const UNRESOLVED_REASON_LABEL: Record<UnresolvedReason, string> = {
  dynamic_import: 'Dynamic import',
  eval: 'eval',
  computed_call: 'Computed call',
  untyped_any: 'Untyped (any)',
  parse_timeout: 'Parse timeout',
  unsupported_syntax: 'Unsupported syntax',
};

export const RISK_BAND_LABEL: Record<RiskBand, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
};

export const TIER_LABEL: Record<RepoTier, string> = {
  full: 'Full history',
  standard: 'Standard history',
  low_history: 'Low history',
};

export const TIER_TOOLTIP: Record<RepoTier, string> = {
  full: '2,000+ commits of history.',
  standard: '500–2,000 commits.',
  low_history: 'Under 500 commits. AHAL uses code structure only, without history.',
};

export const ANALYSIS_STATUS_LABEL: Record<AnalysisStatus, string> = {
  queued: 'Queued',
  running: 'Analysing…',
  completed: 'Completed',
  partial: 'Partial',
  over_budget: 'Over budget',
  failed: 'Failed',
};

export const BACKFILL_STATUS_LABEL: Record<BackfillStatus, string> = {
  pending: 'Indexing history…',
  running: 'Indexing history…',
  completed: 'Ready',
  failed: 'Failed',
};

export const SOURCE_LABEL: Record<ImpactSource, string> = {
  STATIC: 'STATIC',
  HISTORY: 'HISTORY',
  BOTH: 'BOTH',
};

export const RESOLUTION_LABEL: Record<Resolution, string> = {
  SEMANTIC: 'Semantic',
  SYNTACTIC: 'Syntactic',
  UNRESOLVED: 'UNRESOLVED',
};

export const ITEM_KIND_LABEL: Record<ItemKind, string> = {
  function: 'Function',
  method: 'Method',
  class: 'Class',
  export: 'Export',
  route: 'Route',
  component: 'Component',
  job: 'Job',
  file: 'File',
};

export const EDGE_KIND_LABEL: Record<EdgeKind, string> = {
  call: 'calls',
  import: 'imports',
  route: 'routes to',
  render: 'renders',
  cochange: 'changes with',
};

export const PR_STATE_LABEL: Record<PrState, string> = {
  open: 'Open',
  merged: 'Merged',
  closed: 'Closed',
};

export const DISMISSAL_REASON_LABEL: Record<DismissalReason, string> = {
  dynamic_dispatch: 'Dynamic dispatch',
  test_only: 'Test-only change',
  generated_code: 'Generated code',
  not_relevant: 'Not relevant',
  other: 'Other',
};

export const REPO_MODE_LABEL: Record<RepoMode, string> = {
  advisory: 'Advisory',
  required_high: 'Required for High',
};

export const BASELINE_METHOD_LABEL: Record<BaselineMethod, string> = {
  ahal: 'AHAL',
  changed_files: 'Changed files only',
  directory: 'Directory proximity',
  cochange: 'Co-change only',
  static: 'Static only',
};

export const TEST_VIA_LABEL: Record<'static' | 'coverage' | 'both', string> = {
  static: 'static',
  coverage: 'coverage',
  both: 'both',
};

export const NARROWED_FROM_LABEL: Record<'nx' | 'turborepo', string> = {
  nx: 'Nx',
  turborepo: 'Turborepo',
};

/** Standard copy (spec §11). */
export const COPY = {
  uncalibratedTooltip:
    'This score uses starting weights. It becomes calibrated once AHAL publishes a backtest showing scores match real outcomes.',
  unresolvedExplanation:
    "Calls AHAL couldn't trace from the code alone, such as dynamic imports. AHAL shows them instead of guessing, and they raise the risk score.",
  sourceTooltip:
    'STATIC: found in the code. HISTORY: these files usually change together. BOTH: found both ways.',
} as const;
