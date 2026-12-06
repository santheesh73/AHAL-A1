// GitHub App state (B6, ADR 0016): installations (public schema), repositories, pull requests, analyses and immutable
// predictions (tenant schema). JSON columns are validated with the contract schemas on the way in and out.
import {
  GraphResponseSchema,
  PredictionReportSchema,
  RepoSettingsPatchSchema,
  type AnalysisStatus,
  type GraphResponse,
  type PredictionReport,
  type RepoMode,
} from '@ahal/contracts';

import type { DbClient } from './client.js';
import { createTenantSchema, type TenantTx } from './tenant.js';

/** Days between uninstall and data deletion (Contract S01: ≤ 30 days). */
export const DELETION_GRACE_DAYS = 30;
/** Graph payloads are capped at this many nodes (kickoff §B6). */
export const MAX_GRAPH_NODES = 5_000;

export interface InstallationRecord {
  id: string;
  githubInstallationId: number;
  accountLogin: string;
}

/** Creates (or revives) the installation row and its tenant schema. Idempotent. */
export async function registerInstallation(
  client: DbClient,
  inst: InstallationRecord,
): Promise<void> {
  await client.pool.query(
    `INSERT INTO installations (id, github_installation_id, account_login) VALUES ($1, $2, $3)
     ON CONFLICT (github_installation_id) DO UPDATE SET account_login = EXCLUDED.account_login,
       deleted_at = NULL, deletion_due_at = NULL, suspended_at = NULL`,
    [inst.id, inst.githubInstallationId, inst.accountLogin],
  );
  await createTenantSchema(client, inst.id);
}

/** Uninstall: the tenant stops being served now; its data is due for deletion in 30 days (the job is B9). */
export async function scheduleDeletion(
  client: DbClient,
  githubInstallationId: number,
): Promise<void> {
  await client.pool.query(
    `UPDATE installations SET deleted_at = COALESCE(deleted_at, now()),
       deletion_due_at = COALESCE(deletion_due_at, now() + make_interval(days => $2))
     WHERE github_installation_id = $1`,
    [githubInstallationId, DELETION_GRACE_DAYS],
  );
}

export async function setSuspended(
  client: DbClient,
  githubInstallationId: number,
  suspended: boolean,
): Promise<void> {
  await client.pool.query(
    `UPDATE installations SET suspended_at = CASE WHEN $2 THEN COALESCE(suspended_at, now()) ELSE NULL END
     WHERE github_installation_id = $1`,
    [githubInstallationId, suspended],
  );
}

export async function isSuspended(
  client: DbClient,
  githubInstallationId: number,
): Promise<boolean> {
  const { rows } = await client.pool.query<{ s: boolean }>(
    'SELECT suspended_at IS NOT NULL AS s FROM installations WHERE github_installation_id = $1',
    [githubInstallationId],
  );
  return rows[0]?.s ?? false;
}

export interface GithubRepoRecord {
  id: string;
  githubRepoId: number;
  fullName: string;
  /** Unknown until the first clone; the placeholder is replaced by backfill. */
  defaultBranch: string;
}

/** Registers repositories (re-enabling removed ones); keeps a known default branch. */
export async function addRepos(tx: TenantTx, repos: readonly GithubRepoRecord[]): Promise<void> {
  for (const r of repos)
    await tx.query(
      `INSERT INTO repos (id, full_name, default_branch, github_repo_id) VALUES ($1, $2, $3, $4)
       ON CONFLICT (id) DO UPDATE SET full_name = EXCLUDED.full_name, github_repo_id = EXCLUDED.github_repo_id,
         disabled_at = NULL`,
      [r.id, r.fullName, r.defaultBranch, r.githubRepoId],
    );
}

export async function disableRepos(tx: TenantTx, repoIds: readonly string[]): Promise<void> {
  if (repoIds.length === 0) return;
  await tx.query('UPDATE repos SET disabled_at = COALESCE(disabled_at, now()) WHERE id = ANY($1)', [
    repoIds,
  ]);
}

export async function setRepoBackfill(
  tx: TenantTx,
  repoId: string,
  update: { defaultBranch?: string; commitCount?: number },
): Promise<void> {
  await tx.query(
    `UPDATE repos SET default_branch = COALESCE($2, default_branch), commit_count = COALESCE($3, commit_count)
     WHERE id = $1`,
    [repoId, update.defaultBranch ?? null, update.commitCount ?? null],
  );
}

/** What the analysis needs from RepoSettings (contract defaults when unset). */
export interface AnalysisSettings {
  mode: RepoMode;
  commentThreshold: number;
  computeMinutesPerMonth: number;
}
export const DEFAULT_ANALYSIS_SETTINGS: AnalysisSettings = {
  mode: 'advisory',
  commentThreshold: 30,
  computeMinutesPerMonth: 600,
};

export interface RepoState {
  id: string;
  fullName: string;
  defaultBranch: string;
  disabled: boolean;
  commitCount: number | null;
  settings: AnalysisSettings;
}

export async function repoState(tx: TenantTx, repoId: string): Promise<RepoState | null> {
  const { rows } = await tx.query<{
    full_name: string;
    default_branch: string;
    disabled: boolean;
    commit_count: number | null;
    settings: unknown;
  }>(
    `SELECT full_name, default_branch, disabled_at IS NOT NULL AS disabled, commit_count, settings
     FROM repos WHERE id = $1`,
    [repoId],
  );
  const r = rows[0];
  if (!r) return null;
  // Stored settings are a validated patch over the defaults; an invalid blob falls back to the defaults.
  const patch =
    r.settings === null ? {} : (RepoSettingsPatchSchema.safeParse(r.settings).data ?? {});
  return {
    id: repoId,
    fullName: r.full_name,
    defaultBranch: r.default_branch,
    disabled: r.disabled,
    commitCount: r.commit_count,
    settings: {
      mode: patch.mode ?? DEFAULT_ANALYSIS_SETTINGS.mode,
      commentThreshold: patch.commentThreshold ?? DEFAULT_ANALYSIS_SETTINGS.commentThreshold,
      computeMinutesPerMonth:
        patch.budget?.computeMinutesPerMonth ?? DEFAULT_ANALYSIS_SETTINGS.computeMinutesPerMonth,
    },
  };
}

export interface PullRequestRecord {
  id: string;
  repoId: string;
  number: number;
  headSha: string;
  /**
   * GitHub's `pull_request.updated_at` of the event. A row only changes for an event at least as new as the last one
   * applied, so a late or out-of-order job cannot move the head back or reopen a closed PR. `null` (a check re-run,
   * which carries no PR timestamp) only inserts a missing row.
   */
  updatedAt: string | null;
}

/** Applies when the row is new or the event is not older than the last one applied. */
const NOT_OLDER = `pull_requests.github_updated_at IS NULL OR pull_requests.github_updated_at <= EXCLUDED.github_updated_at`;

/** An open PR at this head (opened, synchronize, reopened, ready_for_review). */
export async function upsertPullRequest(tx: TenantTx, pr: PullRequestRecord): Promise<void> {
  if (pr.updatedAt === null) {
    await tx.query(
      `INSERT INTO pull_requests (id, repo_id, number, head_sha) VALUES ($1, $2, $3, $4)
       ON CONFLICT (id) DO NOTHING`,
      [pr.id, pr.repoId, pr.number, pr.headSha],
    );
    return;
  }
  await tx.query(
    `INSERT INTO pull_requests (id, repo_id, number, head_sha, github_updated_at) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (id) DO UPDATE SET head_sha = EXCLUDED.head_sha, state = 'open', merged_at = NULL,
       github_updated_at = EXCLUDED.github_updated_at, updated_at = now()
     WHERE ${NOT_OLDER}`,
    [pr.id, pr.repoId, pr.number, pr.headSha, pr.updatedAt],
  );
}

export async function closePullRequest(
  tx: TenantTx,
  pr: PullRequestRecord & { updatedAt: string; merged: boolean; mergedAt: string | null },
): Promise<void> {
  await tx.query(
    `INSERT INTO pull_requests (id, repo_id, number, head_sha, state, merged_at, github_updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (id) DO UPDATE SET state = EXCLUDED.state, merged_at = EXCLUDED.merged_at,
       head_sha = EXCLUDED.head_sha, github_updated_at = EXCLUDED.github_updated_at, updated_at = now()
     WHERE ${NOT_OLDER}`,
    [
      pr.id,
      pr.repoId,
      pr.number,
      pr.headSha,
      pr.merged ? 'merged' : 'closed',
      pr.mergedAt,
      pr.updatedAt,
    ],
  );
}

export async function commentIdOf(tx: TenantTx, prId: string): Promise<number | null> {
  const { rows } = await tx.query<{ comment_id: string | null }>(
    'SELECT comment_id FROM pull_requests WHERE id = $1',
    [prId],
  );
  const v = rows[0]?.comment_id;
  return v === null || v === undefined ? null : Number(v);
}

export async function setCommentId(tx: TenantTx, prId: string, commentId: number): Promise<void> {
  await tx.query('UPDATE pull_requests SET comment_id = $2 WHERE id = $1', [prId, commentId]);
}

type AnalysisState =
  Exclude<AnalysisStatus, 'completed' | 'partial' | 'over_budget'> | 'superseded';

/** Marks the analysis of one head (queued → running → … ); re-running a head resets its row. */
export async function setAnalysis(
  tx: TenantTx,
  a: {
    prId: string;
    headSha: string;
    status: AnalysisState;
    /** A new check run (and the job that created it) replaces the stored one and its conclusion. */
    checkRun?: { id: number; jobId: string };
    error?: string | null;
  },
): Promise<void> {
  await tx.query(
    `INSERT INTO analyses (pr_id, head_sha, status, check_run_id, job_id, error) VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (pr_id, head_sha) DO UPDATE SET status = EXCLUDED.status,
       check_run_id = COALESCE(EXCLUDED.check_run_id, analyses.check_run_id),
       job_id = COALESCE(EXCLUDED.job_id, analyses.job_id),
       conclusion = CASE WHEN EXCLUDED.check_run_id IS NULL THEN analyses.conclusion END,
       acknowledged_by = CASE WHEN EXCLUDED.check_run_id IS NULL THEN analyses.acknowledged_by END,
       acknowledged_at = CASE WHEN EXCLUDED.check_run_id IS NULL THEN analyses.acknowledged_at END,
       error = EXCLUDED.error, updated_at = now()`,
    [
      a.prId,
      a.headSha,
      a.status,
      a.checkRun?.id ?? null,
      a.checkRun?.jobId ?? null,
      a.error ?? null,
    ],
  );
}

/** Records how the head's check run was completed (after the GitHub call succeeded). */
export async function setCheckConclusion(
  tx: TenantTx,
  a: { prId: string; headSha: string; checkRunId: number; conclusion: string },
): Promise<void> {
  await tx.query(
    `UPDATE analyses SET conclusion = $4, updated_at = now()
     WHERE pr_id = $1 AND head_sha = $2 AND check_run_id = $3`,
    [a.prId, a.headSha, a.checkRunId, a.conclusion],
  );
}

export type AcknowledgeResult = 'acknowledged' | 'unknown' | 'not_required' | 'already';

/**
 * Records an Acknowledge of a check this tenant's analyses created. Only an `action_required` check can be
 * acknowledged, and only once.
 */
export async function acknowledgeCheck(
  tx: TenantTx,
  checkRunId: number,
  actor: string,
): Promise<AcknowledgeResult> {
  const { rows } = await tx.query<{ conclusion: string | null; acknowledged_at: Date | null }>(
    'SELECT conclusion, acknowledged_at FROM analyses WHERE check_run_id = $1 FOR UPDATE',
    [checkRunId],
  );
  const r = rows[0];
  if (!r) return 'unknown';
  if (r.acknowledged_at) return 'already';
  if (r.conclusion !== 'action_required') return 'not_required';
  await tx.query(
    `UPDATE analyses SET acknowledged_by = $2, acknowledged_at = now(), conclusion = 'neutral', updated_at = now()
     WHERE check_run_id = $1`,
    [checkRunId, actor],
  );
  return 'acknowledged';
}

export interface AnalysisRow {
  status: string;
  checkRunId: number | null;
  /** The job that created `checkRunId`. */
  jobId: string | null;
  conclusion: string | null;
  predictionId: string | null;
  error: string | null;
}

export async function analysisOf(
  tx: TenantTx,
  prId: string,
  headSha: string,
): Promise<AnalysisRow | null> {
  const { rows } = await tx.query<{
    status: string;
    check_run_id: string | null;
    job_id: string | null;
    conclusion: string | null;
    prediction_id: string | null;
    error: string | null;
  }>(
    `SELECT status, check_run_id, job_id, conclusion, prediction_id, error
     FROM analyses WHERE pr_id = $1 AND head_sha = $2`,
    [prId, headSha],
  );
  const r = rows[0];
  return r
    ? {
        status: r.status,
        checkRunId: r.check_run_id === null ? null : Number(r.check_run_id),
        jobId: r.job_id,
        conclusion: r.conclusion,
        predictionId: r.prediction_id,
        error: r.error,
      }
    : null;
}

/**
 * Stores a prediction, its graph payload and the finished analysis in one transaction (the caller's `tx`).
 * Predictions are immutable: an existing ID is left as it is (same PR, same inputs → same report).
 * Returns whether the prediction row was new.
 */
export async function savePrediction(
  tx: TenantTx,
  input: { report: PredictionReport; graph: GraphResponse; timings: Record<string, number> },
): Promise<boolean> {
  const report = PredictionReportSchema.parse(input.report);
  const graph = GraphResponseSchema.parse(input.graph);
  if (graph.predictionId !== report.id) throw new Error('graph belongs to another prediction');
  if (graph.nodes.length > MAX_GRAPH_NODES)
    throw new Error(`graph has ${graph.nodes.length} nodes; the cap is ${MAX_GRAPH_NODES}`);
  const inserted = await tx.query(
    `INSERT INTO predictions (id, pr_id, head_sha, input_hash, weights_version, score, band, report, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT DO NOTHING`,
    [
      report.id,
      report.prId,
      report.headSha,
      report.inputHash,
      report.risk.weightsVersion,
      report.risk.score,
      report.risk.band,
      report,
      report.createdAt,
    ],
  );
  const isNew = (inserted.rowCount ?? 0) > 0;
  if (isNew)
    await tx.query(
      'INSERT INTO prediction_graphs (prediction_id, node_count, graph) VALUES ($1, $2, $3)',
      [report.id, graph.nodes.length, graph],
    );
  await tx.query(
    `INSERT INTO analyses (pr_id, head_sha, status, prediction_id, timings, error) VALUES ($1, $2, $3, $4, $5, NULL)
     ON CONFLICT (pr_id, head_sha) DO UPDATE SET status = EXCLUDED.status, prediction_id = EXCLUDED.prediction_id,
       timings = EXCLUDED.timings, error = NULL, updated_at = now()`,
    [report.prId, report.headSha, report.status, report.id, input.timings],
  );
  return isNew;
}

export async function loadPrediction(
  tx: TenantTx,
  predictionId: string,
): Promise<PredictionReport | null> {
  const { rows } = await tx.query<{ report: unknown }>(
    'SELECT report FROM predictions WHERE id = $1',
    [predictionId],
  );
  return rows[0] ? PredictionReportSchema.parse(rows[0].report) : null;
}

/** First day of the UTC month of `at`, as YYYY-MM-DD. */
const monthOf = (at: Date) => `${at.toISOString().slice(0, 7)}-01`;

export async function addComputeMs(
  tx: TenantTx,
  repoId: string,
  ms: number,
  at: Date,
): Promise<void> {
  await tx.query(
    `INSERT INTO repo_usage (repo_id, month, compute_ms) VALUES ($1, $2, $3)
     ON CONFLICT (repo_id, month) DO UPDATE SET compute_ms = repo_usage.compute_ms + EXCLUDED.compute_ms`,
    [repoId, monthOf(at), Math.max(0, Math.round(ms))],
  );
}

export async function computeMsThisMonth(tx: TenantTx, repoId: string, at: Date): Promise<number> {
  const { rows } = await tx.query<{ compute_ms: string }>(
    'SELECT compute_ms FROM repo_usage WHERE repo_id = $1 AND month = $2',
    [repoId, monthOf(at)],
  );
  return rows[0] ? Number(rows[0].compute_ms) : 0;
}

/** Audit trail (public schema), e.g. a High-risk acknowledgement. */
export async function writeAudit(
  client: DbClient,
  entry: { actor: string; action: string; target: string },
): Promise<void> {
  await client.pool.query('INSERT INTO audit_log (actor, action, target) VALUES ($1, $2, $3)', [
    entry.actor,
    entry.action,
    entry.target,
  ]);
}
