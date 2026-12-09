// Outcome tracker store (B8, ADR 0018): GitHub Actions runs, jobs and JUnit test cases; the 14-day outcome window of
// each merged PR's prediction; the facts a window's outcomes are derived from; the completeness check; and per-file
// test durations for test selection. Identifiers, times and conclusions only: no logs, output or messages.
import type { TenantTx } from './tenant.js';

/** Days after the merge in which reverts, hotfixes and SZZ-attributed fixes count against the prediction. */
export const OUTCOME_WINDOW_DAYS = 14;
/** Default-branch commits after the merge commit whose CI failures are recorded (observed, not claimed caused). */
export const POST_MERGE_COMMITS = 10;
/** A window not closed this long after `closes_at` is overdue (the completeness check alerts). */
export const OVERDUE_GRACE_MS = 72 * 3_600_000;

export type TestsStatus = 'none' | 'parsed' | 'expired' | 'too_large' | 'error';
export type TestStatus = 'passed' | 'failed' | 'error' | 'skipped';

export interface CiRunRecord {
  id: number;
  repoId: string;
  workflowName: string;
  headSha: string;
  headBranch: string | null;
  event: string;
  attempt: number;
  conclusion: string | null;
  onDefaultBranch: boolean;
  prNumbers: readonly number[];
  startedAt: string | null;
  completedAt: string | null;
  durationMs: number | null;
  testsStatus: TestsStatus;
}

export interface CiJobRecord {
  id: number;
  name: string;
  conclusion: string | null;
  startedAt: string | null;
  completedAt: string | null;
  durationMs: number | null;
}

export interface CiTestRecord {
  /** Repo-relative test file, when the report names one. */
  file: string | null;
  suite: string;
  name: string;
  status: TestStatus;
  durationMs: number;
}

const iso = (v: Date | string | null): string | null =>
  v === null ? null : (v instanceof Date ? v : new Date(v)).toISOString();

/** The repository's default branch and name, or null when unknown or removed from the installation. */
export async function ciRepo(
  tx: TenantTx,
  repoId: string,
): Promise<{ fullName: string; defaultBranch: string } | null> {
  const { rows } = await tx.query<{ full_name: string; default_branch: string }>(
    'SELECT full_name, default_branch FROM repos WHERE id = $1 AND disabled_at IS NULL',
    [repoId],
  );
  const r = rows[0];
  return r ? { fullName: r.full_name, defaultBranch: r.default_branch } : null;
}

/**
 * Whether a run is on the head of a PR AHAL knows: a head it analysed (or queued), the PR's current head, or one of the
 * PRs GitHub lists for the run. Only such runs, and default-branch runs, are kept. A PR's head is known as soon as its
 * webhook is synced, before its analysis starts, so a fast workflow that completes first is not dropped.
 */
export async function isPrHeadRun(
  tx: TenantTx,
  repoId: string,
  headSha: string,
  prNumbers: readonly number[],
): Promise<boolean> {
  const { rowCount } = await tx.query(
    `SELECT 1 FROM pull_requests p WHERE p.repo_id = $1 AND (
       p.head_sha = $2 OR p.number = ANY($3::int[])
       OR EXISTS (SELECT 1 FROM analyses a WHERE a.pr_id = p.id AND a.head_sha = $2)
     ) LIMIT 1`,
    [repoId, headSha, [...prNumbers]],
  );
  return (rowCount ?? 0) > 0;
}

/** The stored attempt of a run, or null when the run is not stored. */
export async function storedRunAttempt(tx: TenantTx, runId: number): Promise<number | null> {
  const { rows } = await tx.query<{ attempt: number }>(
    'SELECT attempt FROM ci_runs WHERE id = $1',
    [runId],
  );
  return rows[0]?.attempt ?? null;
}

const CHUNK = 2_000;

/**
 * Stores a run with its jobs and test cases. A later attempt replaces the stored one (and its jobs and tests); the
 * same attempt again replaces it too (an idempotent re-ingest); an earlier attempt is dropped as `stale`.
 */
export async function saveCiRun(
  tx: TenantTx,
  run: CiRunRecord,
  jobs: readonly CiJobRecord[],
  tests: readonly CiTestRecord[],
): Promise<'stored' | 'stale'> {
  const { rows } = await tx.query<{ attempt: number }>(
    'SELECT attempt FROM ci_runs WHERE id = $1 FOR UPDATE',
    [run.id],
  );
  if (rows[0] && rows[0].attempt > run.attempt) return 'stale';
  await tx.query('DELETE FROM ci_runs WHERE id = $1', [run.id]); // cascades to its jobs and tests
  await tx.query(
    `INSERT INTO ci_runs (id, repo_id, workflow_name, head_sha, head_branch, event, attempt, conclusion,
       on_default_branch, pr_numbers, started_at, completed_at, duration_ms, tests_status, ingested_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::timestamptz, $12::timestamptz, $13, $14, now())`,
    [
      run.id,
      run.repoId,
      run.workflowName,
      run.headSha,
      run.headBranch,
      run.event,
      run.attempt,
      run.conclusion,
      run.onDefaultBranch,
      [...run.prNumbers],
      run.startedAt,
      run.completedAt,
      run.durationMs,
      run.testsStatus,
    ],
  );
  if (jobs.length)
    await tx.query(
      `INSERT INTO ci_jobs (id, run_id, name, conclusion, started_at, completed_at, duration_ms)
       SELECT j.id, $1, j.name, j.conclusion, j.started_at, j.completed_at, j.duration_ms
       FROM jsonb_to_recordset($2::jsonb) AS j(id bigint, name text, conclusion text, started_at timestamptz,
         completed_at timestamptz, duration_ms bigint)
       ON CONFLICT (id) DO NOTHING`,
      [
        run.id,
        JSON.stringify(
          jobs.map((j) => ({
            id: j.id,
            name: j.name,
            conclusion: j.conclusion,
            started_at: j.startedAt,
            completed_at: j.completedAt,
            duration_ms: j.durationMs,
          })),
        ),
      ],
    );
  for (let i = 0; i < tests.length; i += CHUNK)
    await tx.query(
      `INSERT INTO ci_tests (run_id, ord, repo_id, file, suite, name, status, duration_ms)
       SELECT $1, t.ord, $2, t.file, t.suite, t.name, t.status, t.duration_ms
       FROM jsonb_to_recordset($3::jsonb) AS t(ord integer, file text, suite text, name text, status text,
         duration_ms bigint)`,
      [
        run.id,
        run.repoId,
        JSON.stringify(
          tests.slice(i, i + CHUNK).map((t, k) => ({
            ord: i + k,
            file: t.file,
            suite: t.suite,
            name: t.name,
            status: t.status,
            duration_ms: Math.max(0, Math.round(t.durationMs)),
          })),
        ),
      ],
    );
  return 'stored';
}

// ---------------------------------------------------------------------------------------------------------------
// Windows

export interface WindowCandidate {
  predictionId: string;
  prId: string;
  repoId: string;
  prNumber: number;
  mergeSha: string;
  mergedAt: string;
  /** The prediction is for the head that was merged (otherwise for the PR's last analysed head). */
  headMatches: boolean;
}

export type WindowSkip =
  | 'unknown_pr'
  | 'not_merged'
  | 'no_merge_sha'
  | 'not_default_base'
  | 'no_prediction';

/**
 * The prediction a merged PR's window belongs to: the latest prediction of the merged head, else the PR's latest
 * prediction. A PR that is not merged, or has no prediction, has no window.
 */
export async function windowCandidate(
  tx: TenantTx,
  prId: string,
): Promise<WindowCandidate | { skip: WindowSkip }> {
  const { rows: prs } = await tx.query<{
    repo_id: string;
    number: number;
    state: string;
    head_sha: string;
    merged_at: Date | null;
    merge_commit_sha: string | null;
    on_default_base: boolean;
  }>(
    `SELECT p.repo_id, p.number, p.state, p.head_sha, p.merged_at, p.merge_commit_sha,
       (p.base_ref IS NULL OR p.base_ref = r.default_branch) AS on_default_base
     FROM pull_requests p JOIN repos r ON r.id = p.repo_id WHERE p.id = $1`,
    [prId],
  );
  const pr = prs[0];
  if (!pr) return { skip: 'unknown_pr' };
  if (pr.state !== 'merged' || !pr.merged_at) return { skip: 'not_merged' };
  if (!pr.merge_commit_sha) return { skip: 'no_merge_sha' };
  // Merged into another branch: the merge commit is not on the mined default branch, so post-merge facts would be
  // silently empty. No window.
  if (!pr.on_default_base) return { skip: 'not_default_base' };
  const { rows } = await tx.query<{ id: string; head_matches: boolean }>(
    `SELECT id, head_sha = $2 AS head_matches FROM predictions WHERE pr_id = $1
     ORDER BY (head_sha = $2) DESC, created_at DESC, id DESC LIMIT 1`,
    [prId, pr.head_sha],
  );
  const p = rows[0];
  if (!p) return { skip: 'no_prediction' };
  return {
    predictionId: p.id,
    prId,
    repoId: pr.repo_id,
    prNumber: pr.number,
    mergeSha: pr.merge_commit_sha,
    mergedAt: pr.merged_at.toISOString(),
    headMatches: p.head_matches,
  };
}

/** The PR a prediction belongs to. */
export async function prOfPrediction(tx: TenantTx, predictionId: string): Promise<string | null> {
  const { rows } = await tx.query<{ pr_id: string }>(
    'SELECT pr_id FROM predictions WHERE id = $1',
    [predictionId],
  );
  return rows[0]?.pr_id ?? null;
}

export interface OutcomeWindow {
  predictionId: string;
  prId: string;
  mergeSha: string;
  mergedAt: string;
  closesAt: string;
  closedAt: string | null;
  headMatches: boolean;
  pendingReason: string | null;
}

interface WindowRow {
  prediction_id: string;
  pr_id: string;
  merge_sha: string;
  merged_at: Date;
  closes_at: Date;
  closed_at: Date | null;
  head_matches: boolean;
  pending_reason: string | null;
}

const toWindow = (r: WindowRow): OutcomeWindow => ({
  predictionId: r.prediction_id,
  prId: r.pr_id,
  mergeSha: r.merge_sha,
  mergedAt: r.merged_at.toISOString(),
  closesAt: r.closes_at.toISOString(),
  closedAt: iso(r.closed_at),
  headMatches: r.head_matches,
  pendingReason: r.pending_reason,
});

/**
 * Opens the PR's window for the candidate prediction. An open window of another prediction of the same PR is
 * replaced (a later analysis of the merged head finished after the merge); a closed window is final and kept.
 * Returns the PR's window afterwards.
 */
export async function openOutcomeWindow(tx: TenantTx, c: WindowCandidate): Promise<OutcomeWindow> {
  const { rows: existing } = await tx.query<WindowRow>(
    'SELECT * FROM outcome_windows WHERE pr_id = $1 FOR UPDATE',
    [c.prId],
  );
  const old = existing[0];
  if (old && (old.prediction_id === c.predictionId || old.closed_at !== null)) return toWindow(old);
  if (old) await tx.query('DELETE FROM outcome_windows WHERE pr_id = $1', [c.prId]);
  const { rows } = await tx.query<WindowRow>(
    `INSERT INTO outcome_windows (prediction_id, pr_id, merge_sha, merged_at, closes_at, head_matches)
     VALUES ($1, $2, $3, $4::timestamptz, $4::timestamptz + make_interval(days => $5), $6)
     RETURNING *`,
    [c.predictionId, c.prId, c.mergeSha, c.mergedAt, OUTCOME_WINDOW_DAYS, c.headMatches],
  );
  return toWindow(rows[0]!);
}

export async function outcomeWindowOf(
  tx: TenantTx,
  predictionId: string,
): Promise<OutcomeWindow | null> {
  const { rows } = await tx.query<WindowRow>(
    'SELECT * FROM outcome_windows WHERE prediction_id = $1',
    [predictionId],
  );
  return rows[0] ? toWindow(rows[0]) : null;
}

/**
 * Locks a window's row for the rest of the transaction (track-outcomes: facts are read and the outcomes saved under it,
 * so two jobs of one window cannot interleave). Returns whether it is still open.
 */
export async function lockOutcomeWindow(tx: TenantTx, predictionId: string): Promise<boolean> {
  const { rows } = await tx.query<{ closed_at: Date | null }>(
    'SELECT closed_at FROM outcome_windows WHERE prediction_id = $1 FOR UPDATE',
    [predictionId],
  );
  return rows.length > 0 && rows[0]!.closed_at === null;
}

// ---------------------------------------------------------------------------------------------------------------
// Facts for linking

export interface RunFact {
  id: number;
  workflowName: string;
  headSha: string;
  attempt: number;
  conclusion: string | null;
  completedAt: string | null;
  onDefaultBranch: boolean;
  /** Names of the run's jobs that concluded failure or timed_out, sorted. */
  failedJobs: string[];
}

export interface BugLinkFact {
  fixSha: string;
  inducingSha: string;
  method: 'szz' | 'revert' | 'hotfix';
  confidence: 'high' | 'medium' | 'low';
  files: string[];
  knownAt: string;
}

export interface OutcomeFacts {
  window: OutcomeWindow;
  repoId: string;
  prNumber: number;
  /** The head the prediction analysed. */
  predictedHead: string;
  headRuns: RunFact[];
  /** The merge commit (position 0) and up to POST_MERGE_COMMITS later default-branch commits before closes_at. */
  postMergeCommits: { sha: string; position: number }[];
  postMergeRuns: RunFact[];
  /** Bug links inducing in the PR's commits, known within [merged_at, closes_at). */
  bugLinks: BugLinkFact[];
  /** The mined history's watermark (B3), or null when the repository was never mined. */
  history: { headSha: string; headSeq: number; headCommittedAt: string | null } | null;
}

async function runsOn(tx: TenantTx, repoId: string, shas: readonly string[]): Promise<RunFact[]> {
  if (!shas.length) return [];
  const { rows } = await tx.query<{
    id: string;
    workflow_name: string;
    head_sha: string;
    attempt: number;
    conclusion: string | null;
    completed_at: Date | null;
    on_default_branch: boolean;
    failed_jobs: string[];
  }>(
    `SELECT r.id, r.workflow_name, r.head_sha, r.attempt, r.conclusion, r.completed_at, r.on_default_branch,
       COALESCE(ARRAY(SELECT j.name FROM ci_jobs j WHERE j.run_id = r.id AND j.conclusion IN ('failure', 'timed_out')
         ORDER BY j.name COLLATE "C"), '{}') AS failed_jobs
     FROM ci_runs r WHERE r.repo_id = $1 AND r.head_sha = ANY($2) ORDER BY r.id`,
    [repoId, [...shas]],
  );
  return rows.map((r) => ({
    id: Number(r.id),
    workflowName: r.workflow_name,
    headSha: r.head_sha,
    attempt: r.attempt,
    conclusion: r.conclusion,
    completedAt: iso(r.completed_at),
    onDefaultBranch: r.on_default_branch,
    failedJobs: r.failed_jobs,
  }));
}

/** Everything a window's outcomes are derived from, read in one transaction. */
export async function outcomeFacts(
  tx: TenantTx,
  predictionId: string,
): Promise<OutcomeFacts | null> {
  const window = await outcomeWindowOf(tx, predictionId);
  if (!window) return null;
  const { rows: meta } = await tx.query<{ repo_id: string; number: number; head_sha: string }>(
    `SELECT p.repo_id, p.number, pr.head_sha FROM predictions pr JOIN pull_requests p ON p.id = pr.pr_id
     WHERE pr.id = $1`,
    [predictionId],
  );
  const m = meta[0]!;
  const repoId = m.repo_id;

  const { rows: after } = await tx.query<{ sha: string }>(
    `SELECT c.sha FROM commits c, commits merge
     WHERE merge.repo_id = $1 AND merge.sha = $2 AND merge.seq IS NOT NULL
       AND c.repo_id = $1 AND c.seq > merge.seq AND c.committed_at < $3::timestamptz
     ORDER BY c.seq LIMIT $4`,
    [repoId, window.mergeSha, window.closesAt, POST_MERGE_COMMITS],
  );
  const postMergeCommits = [window.mergeSha, ...after.map((r) => r.sha)].map((sha, position) => ({
    sha,
    position,
  }));

  const { rows: links } = await tx.query<{
    fix_sha: string;
    inducing_sha: string;
    method: BugLinkFact['method'];
    confidence: BugLinkFact['confidence'];
    files: string[];
    known_at: Date;
  }>(
    `SELECT b.fix_sha, b.inducing_sha, b.method, b.confidence, b.files, b.known_at FROM bug_links b
     WHERE b.repo_id = $1 AND b.known_at >= $4::timestamptz AND b.known_at < $5::timestamptz
       AND (b.inducing_sha = $2 OR EXISTS (SELECT 1 FROM commits c WHERE c.repo_id = b.repo_id
         AND c.sha = b.inducing_sha AND (c.pr_number = $3 OR c.github_pr = $3)))
     ORDER BY b.fix_sha, b.method, b.inducing_sha`,
    [repoId, window.mergeSha, m.number, window.mergedAt, window.closesAt],
  );

  const { rows: hist } = await tx.query<{
    head_sha: string;
    head_seq: number;
    committed_at: Date | null;
  }>(
    `SELECT h.head_sha, h.head_seq, c.committed_at FROM history_state h
     LEFT JOIN commits c ON c.repo_id = h.repo_id AND c.sha = h.head_sha WHERE h.repo_id = $1`,
    [repoId],
  );
  const h = hist[0];

  return {
    window,
    repoId,
    prNumber: m.number,
    predictedHead: m.head_sha,
    headRuns: await runsOn(tx, repoId, [m.head_sha]),
    postMergeCommits,
    // Post-merge CI is the default branch's: a PR's own runs on a fast-forwarded head are pr_head facts.
    postMergeRuns: (
      await runsOn(
        tx,
        repoId,
        postMergeCommits.map((c) => c.sha),
      )
    ).filter((r) => r.onDefaultBranch),
    bugLinks: links.map((l) => ({
      fixSha: l.fix_sha,
      inducingSha: l.inducing_sha,
      method: l.method,
      confidence: l.confidence,
      files: l.files,
      knownAt: l.known_at.toISOString(),
    })),
    history: h
      ? { headSha: h.head_sha, headSeq: h.head_seq, headCommittedAt: iso(h.committed_at) }
      : null,
  };
}

export type OutcomeType = 'ci_fail' | 'revert' | 'hotfix' | 'szz' | 'error';
export type OutcomePhase = 'pr_head' | 'post_merge';

export interface OutcomeRecord {
  type: OutcomeType;
  phase: OutcomePhase;
  /** Workflow run ID (ci_fail) or fix commit SHA. */
  ref: string;
  files: string[];
  observedAt: string;
  detail: Record<string, unknown>;
}

/**
 * Replaces the window's outcomes and either closes it (`close`) or records why it cannot close yet. A closed window
 * is final: nothing changes and `false` is returned.
 */
export async function saveOutcomes(
  tx: TenantTx,
  predictionId: string,
  outcomes: readonly OutcomeRecord[],
  state: { close: true; at: string } | { close: false; pendingReason: string | null },
): Promise<boolean> {
  const { rows } = await tx.query<{ closed_at: Date | null }>(
    'SELECT closed_at FROM outcome_windows WHERE prediction_id = $1 FOR UPDATE',
    [predictionId],
  );
  if (!rows[0] || rows[0].closed_at !== null) return false;
  await tx.query('DELETE FROM outcomes WHERE prediction_id = $1', [predictionId]);
  if (outcomes.length)
    await tx.query(
      `INSERT INTO outcomes (prediction_id, type, phase, ref, files, observed_at, detail)
       SELECT $1, o.type, o.phase, o.ref, ARRAY(SELECT jsonb_array_elements_text(o.files)), o.observed_at, o.detail
       FROM jsonb_to_recordset($2::jsonb) AS o(type text, phase text, ref text, files jsonb, observed_at timestamptz,
         detail jsonb)`,
      [
        predictionId,
        JSON.stringify(
          outcomes.map((o) => ({
            type: o.type,
            phase: o.phase,
            ref: o.ref,
            files: o.files,
            observed_at: o.observedAt,
            detail: o.detail,
          })),
        ),
      ],
    );
  await tx.query(
    `UPDATE outcome_windows SET closed_at = $2::timestamptz, pending_reason = $3 WHERE prediction_id = $1`,
    state.close ? [predictionId, state.at, null] : [predictionId, null, state.pendingReason],
  );
  return true;
}

export async function outcomesOf(tx: TenantTx, predictionId: string): Promise<OutcomeRecord[]> {
  const { rows } = await tx.query<{
    type: OutcomeType;
    phase: OutcomePhase;
    ref: string;
    files: string[];
    observed_at: Date;
    detail: Record<string, unknown>;
  }>(
    `SELECT type, phase, ref, files, observed_at, detail FROM outcomes WHERE prediction_id = $1
     ORDER BY type, phase, ref COLLATE "C"`,
    [predictionId],
  );
  return rows.map((r) => ({
    type: r.type,
    phase: r.phase,
    ref: r.ref,
    files: r.files,
    observedAt: r.observed_at.toISOString(),
    detail: r.detail,
  }));
}

// ---------------------------------------------------------------------------------------------------------------
// Sweep and completeness

/** Open windows (to re-link or close) and merged PRs with a prediction but no window (a missed open), by repo. */
export async function windowsToTrack(
  tx: TenantTx,
): Promise<{ open: { predictionId: string; repoId: string }[]; unopened: string[] }> {
  const { rows: open } = await tx.query<{ prediction_id: string; repo_id: string }>(
    `SELECT w.prediction_id, p.repo_id FROM outcome_windows w JOIN pull_requests p ON p.id = w.pr_id
     WHERE w.closed_at IS NULL ORDER BY w.closes_at, w.prediction_id`,
  );
  const { rows: unopened } = await tx.query<{ id: string }>(
    `SELECT p.id FROM pull_requests p JOIN repos r ON r.id = p.repo_id
     WHERE p.state = 'merged' AND p.merge_commit_sha IS NOT NULL
       AND (p.base_ref IS NULL OR p.base_ref = r.default_branch)
       AND EXISTS (SELECT 1 FROM predictions pr WHERE pr.pr_id = p.id)
       AND NOT EXISTS (SELECT 1 FROM outcome_windows w WHERE w.pr_id = p.id)
     ORDER BY p.merged_at, p.id`,
  );
  return {
    open: open.map((r) => ({ predictionId: r.prediction_id, repoId: r.repo_id })),
    unopened: unopened.map((r) => r.id),
  };
}

export interface OutcomeCompleteness {
  /** Windows whose closes_at has passed. */
  due: number;
  /** Of those, closed. */
  closed: number;
  /** Due windows not closed OVERDUE_GRACE_MS after closes_at, with why. */
  overdue: { predictionId: string; closesAt: string; pendingReason: string | null }[];
  /** Merged PRs with a prediction but no window, merged more than OVERDUE_GRACE_MS ago. */
  mergedWithoutWindow: string[];
  /**
   * Merged PRs with a prediction whose merge commit is unknown (merged before B8 stored it): they cannot have a
   * window. Reported, not alerted on.
   */
  mergedWithoutMergeSha: number;
}

/** The completeness check: every prediction of a merged PR due for closure is linked (100% expected). */
export async function outcomeCompleteness(tx: TenantTx, now: Date): Promise<OutcomeCompleteness> {
  const { rows: counts } = await tx.query<{ due: string; closed: string }>(
    `SELECT count(*) AS due, count(closed_at) AS closed FROM outcome_windows WHERE closes_at <= $1::timestamptz`,
    [now.toISOString()],
  );
  const { rows: overdue } = await tx.query<{
    prediction_id: string;
    closes_at: Date;
    pending_reason: string | null;
  }>(
    `SELECT prediction_id, closes_at, pending_reason FROM outcome_windows
     WHERE closed_at IS NULL AND closes_at + make_interval(secs => $2) < $1::timestamptz
     ORDER BY closes_at, prediction_id`,
    [now.toISOString(), OVERDUE_GRACE_MS / 1000],
  );
  const { rows: missing } = await tx.query<{ id: string; merge_commit_sha: string | null }>(
    `SELECT p.id, p.merge_commit_sha FROM pull_requests p JOIN repos r ON r.id = p.repo_id
     WHERE p.state = 'merged' AND p.merged_at + make_interval(secs => $2) < $1::timestamptz
       AND (p.base_ref IS NULL OR p.base_ref = r.default_branch)
       AND EXISTS (SELECT 1 FROM predictions pr WHERE pr.pr_id = p.id)
       AND NOT EXISTS (SELECT 1 FROM outcome_windows w WHERE w.pr_id = p.id)
     ORDER BY p.merged_at, p.id`,
    [now.toISOString(), OVERDUE_GRACE_MS / 1000],
  );
  return {
    due: Number(counts[0]?.due ?? 0),
    closed: Number(counts[0]?.closed ?? 0),
    overdue: overdue.map((r) => ({
      predictionId: r.prediction_id,
      closesAt: r.closes_at.toISOString(),
      pendingReason: r.pending_reason,
    })),
    mergedWithoutWindow: missing.filter((r) => r.merge_commit_sha).map((r) => r.id),
    mergedWithoutMergeSha: missing.filter((r) => !r.merge_commit_sha).length,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Durations

/** Default-branch runs with parsed reports that per-file durations are taken from (the latest before the cutoff). */
export const DURATION_RUNS = 20;

/**
 * Median duration (ms) of each test file over the latest DURATION_RUNS default-branch runs with parsed reports that
 * completed before `before` (hard rule 5: the PR's base commit time). A file's duration in a run is the sum of its
 * non-skipped test cases. Keys are repo-relative paths as stored.
 */
export async function testFileDurations(
  tx: TenantTx,
  repoId: string,
  before: Date,
): Promise<Map<string, number>> {
  const { rows } = await tx.query<{ file: string; ms: number }>(
    `WITH runs AS (
       SELECT id FROM ci_runs WHERE repo_id = $1 AND on_default_branch AND tests_status = 'parsed'
         AND completed_at < $2::timestamptz ORDER BY completed_at DESC, id DESC LIMIT $3
     ), per_run AS (
       SELECT t.run_id, t.file, sum(t.duration_ms) AS ms FROM ci_tests t JOIN runs r ON r.id = t.run_id
       WHERE t.file IS NOT NULL AND t.status <> 'skipped' GROUP BY t.run_id, t.file
     )
     SELECT file, percentile_cont(0.5) WITHIN GROUP (ORDER BY ms)::double precision AS ms
     FROM per_run GROUP BY file ORDER BY file COLLATE "C"`,
    [repoId, before.toISOString(), DURATION_RUNS],
  );
  return new Map(rows.map((r) => [r.file, Number(r.ms)]));
}

/**
 * Whether any CI run of the repository was ingested, and the minutes a full test run takes now: the sum of every test
 * file's median duration (E07's run-all baseline).
 */
export async function ciRunAllMinutes(
  tx: TenantTx,
  repoId: string,
  before: Date,
): Promise<{ ingested: boolean; runAllMinutes: number }> {
  const { rowCount } = await tx.query('SELECT 1 FROM ci_runs WHERE repo_id = $1 LIMIT 1', [repoId]);
  if (!rowCount) return { ingested: false, runAllMinutes: 0 };
  let ms = 0;
  for (const v of (await testFileDurations(tx, repoId, before)).values()) ms += v;
  return { ingested: true, runAllMinutes: ms / 60_000 };
}

// ---------------------------------------------------------------------------------------------------------------
// Export (calibration, B10)

export interface OutcomeExportRow {
  repoId: string;
  repoFullName: string;
  prId: string;
  prNumber: number;
  window: OutcomeWindow;
  /** The stored prediction report (contract PredictionReport). */
  report: unknown;
  outcomes: OutcomeRecord[];
  dismissals: {
    itemId: string;
    reason: string;
    userId: string;
    createdAt: string;
    undoneAt: string | null;
  }[];
}

/** Every window (or only closed ones) with its prediction, outcomes and dismissals, by repo, merge time and ID. */
export async function outcomeExportRows(
  tx: TenantTx,
  filter: { repoId?: string; closedOnly?: boolean } = {},
): Promise<OutcomeExportRow[]> {
  const { rows } = await tx.query<
    WindowRow & { repo_id: string; full_name: string; number: number; report: unknown }
  >(
    `SELECT w.*, p.repo_id, r.full_name, p.number, pr.report
     FROM outcome_windows w
     JOIN pull_requests p ON p.id = w.pr_id
     JOIN repos r ON r.id = p.repo_id
     JOIN predictions pr ON pr.id = w.prediction_id
     WHERE ($1::text IS NULL OR p.repo_id = $1) AND (NOT $2 OR w.closed_at IS NOT NULL)
     ORDER BY p.repo_id COLLATE "C", w.merged_at, w.prediction_id COLLATE "C"`,
    [filter.repoId ?? null, filter.closedOnly === true],
  );
  const out: OutcomeExportRow[] = [];
  for (const r of rows) {
    const { rows: dis } = await tx.query<{
      item_id: string;
      reason: string;
      user_id: string;
      created_at: Date;
      undone_at: Date | null;
    }>(
      `SELECT item_id, reason, user_id, created_at, undone_at FROM dismissals WHERE prediction_id = $1
       ORDER BY created_at, id COLLATE "C"`,
      [r.prediction_id],
    );
    out.push({
      repoId: r.repo_id,
      repoFullName: r.full_name,
      prId: r.pr_id,
      prNumber: r.number,
      window: toWindow(r),
      report: r.report,
      outcomes: await outcomesOf(tx, r.prediction_id),
      dismissals: dis.map((d) => ({
        itemId: d.item_id,
        reason: d.reason,
        userId: d.user_id,
        createdAt: d.created_at.toISOString(),
        undoneAt: iso(d.undone_at),
      })),
    });
  }
  return out;
}
