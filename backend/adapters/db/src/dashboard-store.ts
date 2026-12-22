// Read models of the dashboard API (B7, Contract.md §8–§13), per tenant. Every query runs inside `withTenant` and
// takes the repository it is scoped to; authorisation (which repositories a user may see) is the API's job.
import {
  BacktestSchema,
  DismissalReasonSchema,
  GraphResponseSchema,
  PredictionReportSchema,
  RepoSettingsPatchSchema,
  type AnalysisSummary,
  type Backtest,
  type BackfillStatus,
  type DismissalReason,
  type GraphResponse,
  type PredictionReport,
  type PullRequestSummary,
  type RepoSettings,
  type RepoTier,
  type RiskBand,
} from '@ahal/contracts';

import type { TenantTx } from './tenant.js';

/** ISO 8601 UTC with `Z`, without `.000` when the time has no milliseconds (the contract's examples). */
export const isoTime = (d: Date): string => d.toISOString().replace(/\.000Z$/, 'Z');
const isoOrNull = (d: Date | null): string | null => (d ? isoTime(d) : null);

/** Contract tiers by first-parent commit count (≥ 2,000 full; 500–2,000 standard; < 500 or unknown low_history). */
export const tierForCount = (commitCount: number | null): RepoTier =>
  commitCount === null
    ? 'low_history'
    : commitCount >= 2_000
      ? 'full'
      : commitCount >= 500
        ? 'standard'
        : 'low_history';

// ── Repositories ───────────────────────────────────────────────────────────

export interface RepoRow {
  id: string;
  githubRepoId: number;
  fullName: string;
  defaultBranch: string;
  /** Unknown for repositories registered before B7: shown as private (never claim a repository is public). */
  private: boolean;
  tier: RepoTier;
  backfill: {
    status: BackfillStatus;
    progress: number;
    startedAt: string | null;
    completedAt: string | null;
    error: string | null;
  };
  lastActivityAt: string | null;
}

interface RepoDbRow {
  id: string;
  github_repo_id: string | null;
  full_name: string;
  default_branch: string;
  private: boolean | null;
  commit_count: number | null;
  /** B3's column: none | running | done | failed. */
  backfill_status: string;
  backfill_progress: number | null;
  backfill_started_at: Date | null;
  backfill_completed_at: Date | null;
  backfill_error: string | null;
  last_activity_at: Date | null;
  created_at: Date;
}

const REPO_COLUMNS = `id, github_repo_id, full_name, default_branch, private, commit_count, backfill_status,
  backfill_progress, backfill_started_at, backfill_completed_at, backfill_error, last_activity_at, created_at`;

/** B3's backfill_status → the contract's BackfillStatus. */
const BACKFILL_STATUS: Record<string, BackfillStatus> = {
  none: 'pending',
  running: 'running',
  done: 'completed',
  failed: 'failed',
};

/**
 * B3's backfill_status → the contract's RepoBackfill. Rows backfilled before B7 recorded no times or error: their start
 * falls back to the repository's registration, their completion to the start, and a failure to a generic message, so
 * the contract's invariants (a started backfill has `startedAt`, a completed one `completedAt`, a failed one `error`)
 * hold.
 */
function backfillOf(r: RepoDbRow): RepoRow['backfill'] {
  const status = BACKFILL_STATUS[r.backfill_status] ?? 'pending';
  if (status === 'pending')
    return { status, progress: 0, startedAt: null, completedAt: null, error: null };
  const startedAt = r.backfill_started_at ?? r.backfill_completed_at ?? r.created_at;
  return {
    status,
    progress:
      status === 'completed'
        ? 1
        : r.backfill_progress === null
          ? 0
          : Math.min(1, Math.round(r.backfill_progress * 1000) / 1000),
    startedAt: isoTime(startedAt),
    completedAt: status === 'completed' ? isoTime(r.backfill_completed_at ?? startedAt) : null,
    error: status === 'failed' ? r.backfill_error || 'History backfill failed.' : null,
  };
}

const repoRow = (r: RepoDbRow): RepoRow => ({
  id: r.id,
  githubRepoId: Number(r.github_repo_id),
  fullName: r.full_name,
  defaultBranch: r.default_branch,
  private: r.private ?? true,
  tier: tierForCount(r.commit_count),
  backfill: backfillOf(r),
  lastActivityAt: isoOrNull(r.last_activity_at),
});

/** One enabled repository of the tenant, or null. */
export async function repoById(tx: TenantTx, repoId: string): Promise<RepoRow | null> {
  const { rows } = await tx.query<RepoDbRow>(
    `SELECT ${REPO_COLUMNS} FROM repos WHERE id = $1 AND disabled_at IS NULL`,
    [repoId],
  );
  return rows[0] ? repoRow(rows[0]) : null;
}

/** Locks the repository row until the transaction ends (E16: read, check and write settings atomically). */
export async function lockRepo(tx: TenantTx, repoId: string): Promise<void> {
  await tx.query('SELECT 1 FROM repos WHERE id = $1 FOR UPDATE', [repoId]);
}

/** The tenant's enabled repositories among these GitHub repository IDs (what the user's token can see). */
export async function reposByGithubIds(
  tx: TenantTx,
  githubRepoIds: readonly number[],
): Promise<RepoRow[]> {
  if (githubRepoIds.length === 0) return [];
  const { rows } = await tx.query<RepoDbRow>(
    `SELECT ${REPO_COLUMNS} FROM repos
     WHERE github_repo_id = ANY($1::bigint[]) AND disabled_at IS NULL ORDER BY id`,
    [githubRepoIds],
  );
  return rows.map(repoRow);
}

// ── Pull requests (E08, E09) ───────────────────────────────────────────────

export interface PullRequestQuery {
  state: 'open' | 'merged' | 'closed' | 'all';
  bands?: readonly RiskBand[];
  statuses?: readonly string[];
  q?: string;
  sort: 'updated' | 'risk';
  /** Keyset position after which to continue (decoded cursor). */
  after?: { key: string | number; id: string };
  limit: number;
}

/** The sort key of a row, for the next cursor: the updated time (ISO) or the latest score (-1 when none). */
export interface PullRequestPageRow {
  summary: PullRequestSummary;
  sortKey: string | number;
}

interface PrDbRow {
  id: string;
  number: number;
  title: string | null;
  html_url: string | null;
  author_login: string | null;
  author_avatar_url: string | null;
  state: 'open' | 'merged' | 'closed';
  base_ref: string | null;
  head_sha: string;
  updated: Date;
  merged_at: Date | null;
  a_status: string | null;
  a_prediction_id: string | null;
  a_started_at: Date | null;
  a_completed_at: Date | null;
  p_score: number | null;
  p_band: RiskBand | null;
  p_calibrated: boolean | null;
  p_items_total: number | null;
  p_tests_selected: number | null;
  p_test_gaps: number | null;
  p_unresolved: number | null;
  risk_key: number;
}

/**
 * One row per PR with its latest analysis: the one for the current head if any, else the newest; superseded heads
 * are never shown (they are not an `AnalysisStatus`).
 */
const PR_SELECT = `
  SELECT pr.id, pr.number, pr.title, pr.html_url, pr.author_login, pr.author_avatar_url, pr.state, pr.base_ref,
    pr.head_sha, date_trunc('milliseconds', COALESCE(pr.github_updated_at, pr.updated_at)) AS updated, pr.merged_at,
    a.status AS a_status, a.prediction_id AS a_prediction_id, a.started_at AS a_started_at,
    a.completed_at AS a_completed_at,
    p.score AS p_score, p.band AS p_band, (p.report->'risk'->>'calibrated')::boolean AS p_calibrated,
    (p.report->>'itemsTotal')::int AS p_items_total, (p.report->'tests'->>'selectedCount')::int AS p_tests_selected,
    jsonb_array_length(p.report->'testGaps') AS p_test_gaps, (p.report->'unresolved'->>'count')::int AS p_unresolved,
    COALESCE(p.score, -1) AS risk_key
  FROM pull_requests pr
  LEFT JOIN LATERAL (
    SELECT * FROM analyses a WHERE a.pr_id = pr.id AND a.status <> 'superseded'
    ORDER BY (a.head_sha = pr.head_sha) DESC, a.created_at DESC, a.id DESC LIMIT 1
  ) a ON true
  LEFT JOIN predictions p ON p.id = a.prediction_id`;

const pullRequestUrl = (htmlUrl: string | null, repoFullName: string, number: number): string =>
  htmlUrl ?? `https://github.com/${repoFullName}/pull/${number}`;

function summaryOf(r: PrDbRow, repoFullName: string): PullRequestSummary {
  const analysis: AnalysisSummary | null =
    r.a_status === null
      ? null
      : {
          status: r.a_status as AnalysisSummary['status'],
          predictionId: r.a_prediction_id,
          score: r.p_score,
          band: r.p_band,
          calibrated: r.p_calibrated,
          itemsTotal: r.p_items_total,
          testsSelected: r.p_tests_selected,
          testGaps: r.p_test_gaps,
          unresolved: r.p_unresolved,
          startedAt: isoOrNull(r.a_started_at),
          completedAt: isoOrNull(r.a_completed_at),
        };
  return {
    id: r.id,
    number: r.number,
    // Rows from before B7 (or a re-run that created the row) have no title yet: the next PR event fills it.
    title: r.title ?? `#${r.number}`,
    url: pullRequestUrl(r.html_url, repoFullName, r.number),
    author: {
      login: r.author_login ?? 'unknown',
      // GitHub redirects <login>.png to the user's avatar; `ghost` is GitHub's placeholder account.
      avatarUrl: r.author_avatar_url ?? `https://github.com/${r.author_login ?? 'ghost'}.png`,
    },
    state: r.state,
    baseRef: r.base_ref ?? 'unknown',
    headSha: r.head_sha,
    updatedAt: isoTime(r.updated),
    mergedAt: isoOrNull(r.merged_at),
    latestAnalysis: analysis,
  };
}

/** One page of a repository's pull requests (`limit + 1` rows are read to know whether another page exists). */
export async function listPullRequests(
  tx: TenantTx,
  repo: { id: string; fullName: string },
  query: PullRequestQuery,
): Promise<{ rows: PullRequestPageRow[]; hasMore: boolean }> {
  const where: string[] = ['pr.repo_id = $1'];
  const params: unknown[] = [repo.id];
  const p = (v: unknown) => {
    params.push(v);
    return `$${params.length}`;
  };
  if (query.state !== 'all') where.push(`pr.state = ${p(query.state)}`);
  if (query.bands?.length) where.push(`p.band = ANY(${p(query.bands)}::text[])`);
  if (query.statuses?.length) where.push(`a.status = ANY(${p(query.statuses)}::text[])`);
  if (query.q) {
    const q = query.q.trim();
    const like = p(`%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    const num = /^#?\d{1,9}$/.test(q) ? Number(q.replace('#', '')) : null;
    where.push(
      `(pr.title ILIKE ${like} OR pr.author_login ILIKE ${like}${num === null ? '' : ` OR pr.number = ${p(num)}`})`,
    );
  }
  const keyExpr = query.sort === 'risk' ? 'risk_key' : 'updated';
  const outer: string[] = [];
  if (query.after) {
    const key = p(query.after.key);
    const id = p(query.after.id);
    const cast = query.sort === 'risk' ? '::int' : '::timestamptz';
    outer.push(`(${keyExpr} < ${key}${cast} OR (${keyExpr} = ${key}${cast} AND id > ${id}))`);
  }
  const sql = `SELECT * FROM (${PR_SELECT} WHERE ${where.join(' AND ')}) t
    ${outer.length ? `WHERE ${outer.join(' AND ')}` : ''}
    ORDER BY ${keyExpr} DESC, id ASC LIMIT ${p(query.limit + 1)}`;
  const { rows } = await tx.query<PrDbRow>(sql, params);
  const page = rows.slice(0, query.limit);
  return {
    rows: page.map((r) => ({
      summary: summaryOf(r, repo.fullName),
      sortKey: query.sort === 'risk' ? r.risk_key : isoTime(r.updated),
    })),
    hasMore: rows.length > query.limit,
  };
}

export async function pullRequestByNumber(
  tx: TenantTx,
  repo: { id: string; fullName: string },
  number: number,
): Promise<PullRequestSummary | null> {
  const { rows } = await tx.query<PrDbRow>(
    // bigint: a number beyond Postgres' integer range is an unknown PR, not an error.
    `${PR_SELECT} WHERE pr.repo_id = $1 AND pr.number = $2::bigint`,
    [repo.id, number],
  );
  return rows[0] ? summaryOf(rows[0], repo.fullName) : null;
}

/** E09: up to 50 predictions of the PR, newest first. */
export async function predictionHistory(tx: TenantTx, prId: string, limit = 50) {
  const { rows } = await tx.query<{
    id: string;
    head_sha: string;
    score: number;
    band: RiskBand;
    calibrated: boolean;
    status: 'completed' | 'partial' | 'over_budget';
    created_at: Date;
  }>(
    `SELECT id, head_sha, score, band, (report->'risk'->>'calibrated')::boolean AS calibrated,
       report->>'status' AS status, created_at
     FROM predictions
     WHERE pr_id = $1 ORDER BY created_at DESC, id DESC LIMIT $2`,
    [prId, limit],
  );
  return rows.map((r) => ({
    predictionId: r.id,
    headSha: r.head_sha,
    score: r.score,
    band: r.band,
    calibrated: r.calibrated,
    status: r.status,
    createdAt: isoTime(r.created_at),
  }));
}

// ── Predictions (E10, E11) ─────────────────────────────────────────────────

export async function predictionReport(
  tx: TenantTx,
  predictionId: string,
): Promise<PredictionReport | null> {
  const { rows } = await tx.query<{ report: unknown }>(
    'SELECT report FROM predictions WHERE id = $1',
    [predictionId],
  );
  return rows[0] ? PredictionReportSchema.parse(rows[0].report) : null;
}

/**
 * The PR's one AHAL comment on GitHub, or null when none is stored. The comment is posted after the (immutable) report
 * is saved, so its link is read with the report instead of being part of it.
 */
export async function pullRequestCommentUrl(
  tx: TenantTx,
  prId: string,
  repoFullName: string,
): Promise<string | null> {
  const { rows } = await tx.query<{
    html_url: string | null;
    number: number;
    comment_id: string | null;
  }>('SELECT html_url, number, comment_id FROM pull_requests WHERE id = $1', [prId]);
  const pr = rows[0];
  if (!pr || pr.comment_id === null) return null;
  return `${pullRequestUrl(pr.html_url, repoFullName, pr.number)}#issuecomment-${pr.comment_id}`;
}

export async function predictionGraph(
  tx: TenantTx,
  predictionId: string,
): Promise<GraphResponse | null> {
  const { rows } = await tx.query<{ graph: unknown }>(
    'SELECT graph FROM prediction_graphs WHERE prediction_id = $1',
    [predictionId],
  );
  return rows[0] ? GraphResponseSchema.parse(rows[0].graph) : null;
}

/** Whether `itemId` is an affected item of the prediction (its top items or a graph node that is an item). */
export async function predictionHasItem(
  tx: TenantTx,
  predictionId: string,
  itemId: string,
): Promise<boolean> {
  const { rows } = await tx.query(
    `SELECT 1 FROM predictions p LEFT JOIN prediction_graphs g ON g.prediction_id = p.id
     WHERE p.id = $1 AND (
       EXISTS (SELECT 1 FROM jsonb_array_elements(p.report->'items') i WHERE i->>'id' = $2)
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(g.graph->'nodes') n WHERE n->>'id' = $2))`,
    [predictionId, itemId],
  );
  return rows.length > 0;
}

// ── Dismissals (E12, E13) ──────────────────────────────────────────────────

export interface DismissalRow {
  id: string;
  predictionId: string;
  itemId: string;
  userId: string;
  reason: DismissalReason;
  note: string | null;
  createdAt: Date;
  undoneAt: Date | null;
}

interface DismissalDbRow {
  id: string;
  prediction_id: string;
  item_id: string;
  user_id: string;
  reason: string;
  note: string | null;
  created_at: Date;
  undone_at: Date | null;
}

const dismissalRow = (r: DismissalDbRow): DismissalRow => ({
  id: r.id,
  predictionId: r.prediction_id,
  itemId: r.item_id,
  userId: r.user_id,
  reason: DismissalReasonSchema.parse(r.reason),
  note: r.note,
  createdAt: r.created_at,
  undoneAt: r.undone_at,
});

/** The user's live dismissals of a prediction's items (E10 `items[].dismissed`). */
export async function userDismissals(
  tx: TenantTx,
  predictionId: string,
  userId: string,
): Promise<Map<string, { dismissalId: string; reason: DismissalReason }>> {
  const { rows } = await tx.query<{ id: string; item_id: string; reason: string }>(
    `SELECT id, item_id, reason FROM dismissals
     WHERE prediction_id = $1 AND user_id = $2 AND undone_at IS NULL ORDER BY id`,
    [predictionId, userId],
  );
  return new Map(
    rows.map((r) => [
      r.item_id,
      { dismissalId: r.id, reason: DismissalReasonSchema.parse(r.reason) },
    ]),
  );
}

/** Inserts a dismissal; on a live duplicate returns the existing one instead. */
export async function createDismissal(
  tx: TenantTx,
  d: Omit<DismissalRow, 'undoneAt'>,
): Promise<{ created: true; row: DismissalRow } | { created: false; existingId: string }> {
  // The conflicting row can be undone between the INSERT and the SELECT (a concurrent E13): then insert again.
  for (let attempt = 0; ; attempt++) {
    const inserted = await tx.query<DismissalDbRow>(
      `INSERT INTO dismissals (id, prediction_id, item_id, user_id, reason, note, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (prediction_id, item_id, user_id) WHERE undone_at IS NULL DO NOTHING
       RETURNING *`,
      [d.id, d.predictionId, d.itemId, d.userId, d.reason, d.note, d.createdAt],
    );
    if (inserted.rows[0]) return { created: true, row: dismissalRow(inserted.rows[0]) };
    const { rows } = await tx.query<{ id: string }>(
      `SELECT id FROM dismissals WHERE prediction_id = $1 AND item_id = $2 AND user_id = $3 AND undone_at IS NULL`,
      [d.predictionId, d.itemId, d.userId],
    );
    if (rows[0]) return { created: false, existingId: rows[0].id };
    if (attempt >= 2) throw new Error(`dismissal ${d.id}: conflicting row kept changing`);
  }
}

export async function dismissalById(tx: TenantTx, id: string): Promise<DismissalRow | null> {
  const { rows } = await tx.query<DismissalDbRow>('SELECT * FROM dismissals WHERE id = $1', [id]);
  return rows[0] ? dismissalRow(rows[0]) : null;
}

export async function undoDismissal(tx: TenantTx, id: string, at: Date): Promise<void> {
  await tx.query('UPDATE dismissals SET undone_at = $2 WHERE id = $1 AND undone_at IS NULL', [
    id,
    at,
  ]);
}

// ── Windowed statistics (E07, E14 live) ────────────────────────────────────

/** One prediction of the window, as the aggregations need it. */
export interface PredictionStat {
  createdAt: Date;
  band: RiskBand;
  calibrated: boolean;
  /** Items shown to users (the report's top items). */
  shownItems: number;
  /** Shown items with at least one live dismissal (any user). */
  dismissedItems: number;
  /** UNRESOLVED call sites in the blast radius. */
  unresolved: number;
  /** Resolved static edges in the stored graph. */
  resolvedEdges: number;
  /** The report's test-selection estimate (B8), null without CI durations. */
  estMinutesSaved: number | null;
}

export async function predictionStats(
  tx: TenantTx,
  repoId: string,
  window: { from: Date; to: Date },
): Promise<PredictionStat[]> {
  const { rows } = await tx.query<{
    created_at: Date;
    band: RiskBand;
    calibrated: boolean | null;
    shown: number;
    dismissed: number;
    unresolved: number;
    resolved: string;
    est_minutes_saved: number | null;
  }>(
    `SELECT p.created_at, p.band, (p.report->'risk'->>'calibrated')::boolean AS calibrated,
       (p.report->'tests'->>'estMinutesSaved')::double precision AS est_minutes_saved,
       jsonb_array_length(p.report->'items') AS shown,
       (SELECT count(DISTINCT d.item_id)::int FROM dismissals d
          WHERE d.prediction_id = p.id AND d.undone_at IS NULL
            -- Only items the report shows count; E12 also accepts graph nodes, which are not "shown" here.
            AND d.item_id IN (SELECT i->>'id' FROM jsonb_array_elements(p.report->'items') i)) AS dismissed,
       COALESCE((p.report->'unresolved'->>'count')::int, 0) AS unresolved,
       (SELECT count(*) FROM jsonb_array_elements(COALESCE(g.graph->'edges', '[]'::jsonb)) e
          WHERE e->>'impactSource' = 'STATIC' AND e->>'resolution' IN ('SEMANTIC', 'SYNTACTIC')) AS resolved
     FROM predictions p
     JOIN pull_requests pr ON pr.id = p.pr_id
     LEFT JOIN prediction_graphs g ON g.prediction_id = p.id
     WHERE pr.repo_id = $1 AND p.created_at >= $2 AND p.created_at < $3
     ORDER BY p.created_at, p.id`,
    [repoId, window.from, window.to],
  );
  return rows.map((r) => ({
    createdAt: r.created_at,
    band: r.band,
    calibrated: r.calibrated === true,
    shownItems: r.shown,
    dismissedItems: Math.min(r.dismissed, r.shown),
    unresolved: r.unresolved,
    resolvedEdges: Number(r.resolved),
    estMinutesSaved: r.est_minutes_saved === null ? null : Number(r.est_minutes_saved),
  }));
}

// ── Backtest (E07 accuracy, E14, gates) ────────────────────────────────────

/** The latest completed run (official or exploratory), else the latest running or failed one, else null. */
export async function latestBacktestForDashboard(
  tx: TenantTx,
  repoId: string,
): Promise<Backtest | null> {
  const { rows } = await tx.query<{ metrics: unknown }>(
    `SELECT metrics FROM backtest_runs WHERE repo_id = $1
     ORDER BY (status = 'completed') DESC, COALESCE(completed_at, created_at) DESC, id LIMIT 1`,
    [repoId],
  );
  return rows[0] ? BacktestSchema.parse(rows[0].metrics) : null;
}

// ── Settings (E15, E16) ────────────────────────────────────────────────────

export const SETTINGS_DEFAULTS = {
  mode: 'advisory',
  commentThreshold: 30,
  enforceTestSelection: false,
  llmSummary: false,
  budget: { computeMinutesPerMonth: 600, llmTokensPerMonth: 0 },
} as const;

/** The stored, writable part of RepoSettings with defaults applied. */
export type StoredSettings = Pick<
  RepoSettings,
  'mode' | 'commentThreshold' | 'enforceTestSelection' | 'llmSummary' | 'budget'
>;

export interface SettingsRow {
  settings: StoredSettings;
  updatedAt: Date;
  updatedBy: string | null;
  computeMsThisMonth: number;
  llmTokensThisMonth: number;
}

export function applySettingsPatch(base: StoredSettings, patch: unknown): StoredSettings {
  const p = RepoSettingsPatchSchema.safeParse(patch).data ?? {};
  return {
    mode: p.mode ?? base.mode,
    commentThreshold: p.commentThreshold ?? base.commentThreshold,
    enforceTestSelection: p.enforceTestSelection ?? base.enforceTestSelection,
    llmSummary: p.llmSummary ?? base.llmSummary,
    budget: {
      computeMinutesPerMonth:
        p.budget?.computeMinutesPerMonth ?? base.budget.computeMinutesPerMonth,
      llmTokensPerMonth: p.budget?.llmTokensPerMonth ?? base.budget.llmTokensPerMonth,
    },
  };
}

export async function repoSettings(
  tx: TenantTx,
  repoId: string,
  month: string,
): Promise<SettingsRow | null> {
  const { rows } = await tx.query<{
    settings: unknown;
    settings_updated_at: Date | null;
    settings_updated_by: string | null;
    created_at: Date;
    compute_ms: string | null;
    llm_tokens: string | null;
  }>(
    `SELECT r.settings, r.settings_updated_at, r.settings_updated_by, r.created_at, u.compute_ms, u.llm_tokens
     FROM repos r LEFT JOIN repo_usage u ON u.repo_id = r.id AND u.month = $2
     WHERE r.id = $1 AND r.disabled_at IS NULL`,
    [repoId, month],
  );
  const r = rows[0];
  if (!r) return null;
  return {
    settings: applySettingsPatch(
      { ...SETTINGS_DEFAULTS, budget: { ...SETTINGS_DEFAULTS.budget } },
      r.settings,
    ),
    updatedAt: r.settings_updated_at ?? r.created_at,
    updatedBy: r.settings_updated_by,
    computeMsThisMonth: r.compute_ms === null ? 0 : Number(r.compute_ms),
    llmTokensThisMonth: r.llm_tokens === null ? 0 : Number(r.llm_tokens),
  };
}

/** Writes the full settings (validated as a patch) with who and when. */
export async function writeRepoSettings(
  tx: TenantTx,
  repoId: string,
  s: { settings: StoredSettings; at: Date; by: string },
): Promise<void> {
  await tx.query(
    `UPDATE repos SET settings = $2, settings_updated_at = $3, settings_updated_by = $4 WHERE id = $1`,
    [repoId, RepoSettingsPatchSchema.parse(s.settings), s.at, s.by],
  );
}
