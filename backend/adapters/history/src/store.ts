// Tenant-scoped storage of mined history (tenant migration 0001). Writes take a mining result; every read takes an
// explicit `asOf` and returns only what was knowable strictly before it (hard rule 5). Nothing here stores a commit
// message, an author email or source text.
import type { TenantTx } from '@ahal/db';

import type { MineResult, MineTimings } from './miner.js';
import type { AsOf } from './pure/asof.js';
import {
  cochangePairs,
  DEFAULT_COCHANGE_CONFIG,
  inWindow,
  type CochangeConfig,
} from './pure/cochange.js';
import type { LinkConfidence } from './pure/fixes.js';
import { BASELINE_COCHANGE, partnerPairs, type HistoryAtBase } from './pure/input.js';
import type { BugLink, LinkCommit, LinkMethod } from './pure/links.js';
import { historyView, type HistoryCommit, type HistoryView } from './pure/view.js';

const BATCH = 2_000;
const DAY = 86_400;

/** Batched insert: `$1` is a JSON array of rows (read with jsonb_to_recordset), `$2...` are `params`. */
async function insertJson(
  tx: TenantTx,
  sql: string,
  rows: readonly object[],
  params: readonly unknown[],
): Promise<void> {
  for (let i = 0; i < rows.length; i += BATCH)
    await tx.query(sql, [JSON.stringify(rows.slice(i, i + BATCH)), ...params]);
}

export interface HistoryState {
  headSha: string;
  headSeq: number;
}

export async function loadHistoryState(tx: TenantTx, repoId: string): Promise<HistoryState | null> {
  const { rows } = await tx.query<{ head_sha: string; head_seq: number }>(
    'SELECT head_sha, head_seq FROM history_state WHERE repo_id = $1',
    [repoId],
  );
  return rows[0] ? { headSha: rows[0].head_sha, headSeq: rows[0].head_seq } : null;
}

export async function setBackfillStatus(
  tx: TenantTx,
  repoId: string,
  status: 'none' | 'running' | 'done' | 'failed',
): Promise<void> {
  await tx.query('UPDATE repos SET backfill_status = $2 WHERE id = $1', [repoId, status]);
}

/**
 * Stores one mining run (commits, files, links) and moves the watermark to its newest commit. Idempotent for the
 * same run. An empty run (nothing new) changes nothing.
 */
export async function saveMined(
  tx: TenantTx,
  repoId: string,
  result: Pick<MineResult, 'commits' | 'fixes' | 'links' | 'prLookups' | 'stats' | 'timings'>,
): Promise<void> {
  const head = result.commits.at(-1);
  if (!head) return;
  await insertJson(
    tx,
    `INSERT INTO commits (repo_id, sha, committed_at, seq, parent_shas, authored_at, is_bot, is_mass,
       excluded_reason, pr_number, is_revert, reverts_sha, fix_tier)
     SELECT $2, x.sha, to_timestamp(x.committed_at), x.seq, x.parent_shas, to_timestamp(x.authored_at),
       x.is_bot, x.is_mass, x.excluded_reason, x.pr_number, x.is_revert, x.reverts_sha, x.fix_tier
     FROM jsonb_to_recordset($1::jsonb) AS x(sha text, committed_at double precision, seq integer,
       parent_shas text[], authored_at double precision, is_bot boolean, is_mass boolean,
       excluded_reason text, pr_number integer, is_revert boolean, reverts_sha text, fix_tier text)
     ON CONFLICT (repo_id, sha) DO UPDATE SET committed_at = EXCLUDED.committed_at, seq = EXCLUDED.seq,
       parent_shas = EXCLUDED.parent_shas, authored_at = EXCLUDED.authored_at,
       is_bot = EXCLUDED.is_bot, is_mass = EXCLUDED.is_mass, excluded_reason = EXCLUDED.excluded_reason,
       pr_number = EXCLUDED.pr_number, is_revert = EXCLUDED.is_revert, reverts_sha = EXCLUDED.reverts_sha,
       fix_tier = EXCLUDED.fix_tier`,
    result.commits.map((c) => ({
      sha: c.sha,
      committed_at: c.committedAt,
      seq: c.seq,
      parent_shas: c.parents,
      authored_at: c.authoredAt,
      is_bot: c.isBot,
      is_mass: c.isMass,
      excluded_reason: c.excludedReason,
      pr_number: c.flags.prNumber,
      is_revert: c.flags.isRevert,
      reverts_sha: c.flags.revertsSha,
      fix_tier: result.fixes.get(c.sha)?.tier ?? null,
    })),

    [repoId],
  );
  if (result.prLookups.size > 0)
    await insertJson(
      tx,
      `UPDATE commits c SET github_pr = x.pr
       FROM jsonb_to_recordset($1::jsonb) AS x(sha text, pr integer)
       WHERE c.repo_id = $2 AND c.sha = x.sha`,
      [...result.prLookups].sort(([a], [b]) => (a < b ? -1 : 1)).map(([sha, pr]) => ({ sha, pr })),
      [repoId],
    );
  const shas = result.commits.map((c) => c.sha);
  await tx.query('DELETE FROM commit_files WHERE repo_id = $1 AND sha = ANY($2)', [repoId, shas]);
  await insertJson(
    tx,
    `INSERT INTO commit_files (repo_id, sha, path, old_path, change, added, deleted, whitespace_only, excluded,
       counted)
     SELECT $2, x.sha, x.path, x.old_path, x.change, x.added, x.deleted, x.whitespace_only,
       x.excluded, x.counted
     FROM jsonb_to_recordset($1::jsonb) AS x(sha text, path text, old_path text, change text, added integer,
       deleted integer, whitespace_only boolean, excluded boolean, counted boolean)`,
    result.commits.flatMap((c) => {
      const counted = new Set(c.counted);
      // A path listed twice in one commit (a copy and a change) keeps its first entry.
      const seen = new Set<string>();
      return c.files.flatMap((f) => {
        if (seen.has(f.path)) return [];
        seen.add(f.path);
        return [
          {
            sha: c.sha,
            path: f.path,
            old_path: f.oldPath,
            change: f.status,
            added: f.added,
            deleted: f.deleted,
            whitespace_only: f.whitespaceOnly,
            excluded: f.excluded,
            counted: counted.has(f.path),
          },
        ];
      });
    }),

    [repoId],
  );
  await tx.query('DELETE FROM bug_links WHERE repo_id = $1 AND fix_sha = ANY($2)', [repoId, shas]);
  await insertJson(
    tx,
    `INSERT INTO bug_links (repo_id, fix_sha, inducing_sha, method, confidence, files, issue_numbers, known_at)
     SELECT $2, x.fix_sha, x.inducing_sha, x.method, x.confidence, x.files,
       x.issue_numbers, to_timestamp(x.known_at)
     FROM jsonb_to_recordset($1::jsonb) AS x(fix_sha text, inducing_sha text, method text, confidence text,
       files text[], issue_numbers integer[], known_at double precision)`,
    result.links.map((l) => ({
      fix_sha: l.fixSha,
      inducing_sha: l.inducingSha,
      method: l.method,
      confidence: l.confidence,
      files: l.files,
      issue_numbers: l.issueNumbers,
      known_at: l.knownAt,
    })),

    [repoId],
  );
  await tx.query(
    `INSERT INTO history_state (repo_id, head_sha, head_seq, last_run) VALUES ($1, $2, $3, $4)
     ON CONFLICT (repo_id) DO UPDATE SET head_sha = EXCLUDED.head_sha, head_seq = EXCLUDED.head_seq,
       last_run = EXCLUDED.last_run, updated_at = now()`,
    [repoId, head.sha, head.seq, JSON.stringify(lastRun(result.stats, result.timings))],
  );
}

const lastRun = (stats: MineResult['stats'], timings: MineTimings) => ({
  stats,
  timings: Object.fromEntries(
    Object.entries(timings).map(([k, v]: [string, number]) => [k, Math.round(v)]),
  ),
});

/**
 * Rebuilds the dashboard co-change table for the current head: the window ending at, and including, the mined head.
 * Predictions never read it (they compute at their own cutoff with `historyAt`).
 */
export async function refreshHeadCochange(
  tx: TenantTx,
  repoId: string,
  config: CochangeConfig = DEFAULT_COCHANGE_CONFIG,
): Promise<number> {
  const state = await loadHistoryState(tx, repoId);
  if (!state) return 0;
  const head = await commitTime(tx, repoId, state.headSha);
  // "Including the head" = the window ending just after it.
  const commits = await loadCommits(
    tx,
    repoId,
    { timestamp: head + 1, seq: state.headSeq + 1 },
    config,
  );
  const pairs = cochangePairs(inWindow(commits, head + 1, config.windowDays), config);
  await tx.query('DELETE FROM cochange_pairs WHERE repo_id = $1', [repoId]);
  await insertJson(
    tx,
    `INSERT INTO cochange_pairs (repo_id, window_end_sha, file_a, file_b, support, commits_a, confidence)
     SELECT $2, $3, x.file_a, x.file_b, x.support, x.commits_a, x.confidence
     FROM jsonb_to_recordset($1::jsonb) AS x(file_a text, file_b text, support integer, commits_a integer,
       confidence double precision)`,
    pairs.map((p) => ({
      file_a: p.from,
      file_b: p.to,
      support: p.support,
      commits_a: p.commitsFrom,
      confidence: p.confidence,
    })),

    [repoId, state.headSha],
  );
  return pairs.length;
}

async function commitTime(tx: TenantTx, repoId: string, sha: string): Promise<number> {
  const { rows } = await tx.query<{ t: number }>(
    'SELECT extract(epoch FROM committed_at)::double precision AS t FROM commits WHERE repo_id = $1 AND sha = $2',
    [repoId, sha],
  );
  if (!rows[0]) throw new Error(`commit ${sha} is not stored`);
  return rows[0].t;
}

/** Position of `sha` on the mined first-parent line, or undefined when it is not on it (or not mined). */
export async function cutoffSeqOf(
  tx: TenantTx,
  repoId: string,
  sha: string,
): Promise<number | undefined> {
  const { rows } = await tx.query<{ seq: number | null }>(
    'SELECT seq FROM commits WHERE repo_id = $1 AND sha = $2',
    [repoId, sha],
  );
  return rows[0]?.seq ?? undefined;
}

/** Mined commits strictly before the cutoff (time and, when known, position) inside the co-change window. */
async function loadCommits(
  tx: TenantTx,
  repoId: string,
  cutoff: { timestamp: number; seq: number | undefined; excludeSha?: string },
  config: CochangeConfig,
): Promise<HistoryCommit[]> {
  // One extra day on the window start: the exact boundary is applied in pure code (inWindow).
  const { rows } = await tx.query<{
    sha: string;
    seq: number;
    t: number;
    pr_number: number | null;
    files: { path: string; old_path: string | null; change: string; counted: boolean }[] | null;
  }>(
    `SELECT c.sha, c.seq, extract(epoch FROM c.committed_at)::double precision AS t, c.pr_number,
       (SELECT json_agg(json_build_object('path', f.path, 'old_path', f.old_path, 'change', f.change,
          'counted', f.counted) ORDER BY f.path)
        FROM commit_files f WHERE f.repo_id = c.repo_id AND f.sha = c.sha) AS files
     FROM commits c
     WHERE c.repo_id = $1 AND c.seq IS NOT NULL
       AND c.committed_at < to_timestamp($2) AND c.committed_at >= to_timestamp($3)
       AND ($4::integer IS NULL OR c.seq < $4) AND c.sha <> $5
     ORDER BY c.seq`,
    [
      repoId,
      cutoff.timestamp,
      cutoff.timestamp - (config.windowDays + 1) * DAY,
      cutoff.seq ?? null,
      cutoff.excludeSha ?? '',
    ],
  );
  return rows.map((r) => {
    const files = r.files ?? [];
    return {
      sha: r.sha,
      seq: r.seq,
      committedAt: r.t,
      prNumber: r.pr_number,
      counted: files
        .filter((f) => f.counted)
        .map((f) => f.path)
        .sort(),
      renames: files
        .filter((f) => f.change === 'R' && f.old_path !== null)
        .map((f) => [f.old_path!, f.path] as const),
    };
  });
}

/** Links knowable before the cutoff whose fix commit is itself before the cutoff. */
async function loadLinks(
  tx: TenantTx,
  repoId: string,
  asOf: AsOf,
  seq: number | undefined,
): Promise<BugLink[]> {
  const { rows } = await tx.query<{
    fix_sha: string;
    inducing_sha: string;
    method: LinkMethod;
    confidence: LinkConfidence;
    files: string[];
    issue_numbers: number[];
    known_at: number;
  }>(
    `SELECT b.fix_sha, b.inducing_sha, b.method, b.confidence, b.files, b.issue_numbers,
       extract(epoch FROM b.known_at)::double precision AS known_at
     FROM bug_links b JOIN commits c ON c.repo_id = b.repo_id AND c.sha = b.fix_sha
     WHERE b.repo_id = $1 AND b.known_at < to_timestamp($2) AND c.committed_at < to_timestamp($2)
       AND c.sha <> $3 AND ($4::integer IS NULL OR c.seq < $4)
     ORDER BY b.fix_sha, b.inducing_sha, b.method`,
    [repoId, asOf.timestamp, asOf.sha, seq ?? null],
  );
  return rows.map((r) => ({
    fixSha: r.fix_sha,
    inducingSha: r.inducing_sha,
    method: r.method,
    confidence: r.confidence,
    files: r.files,
    knownAt: r.known_at,
    issueNumbers: r.issue_numbers,
  }));
}

/**
 * What history says at `asOf` for a change touching `changedFiles`: co-change pairs and missing partners, per-file
 * bug-inducing rates, and the usable bug links. Only rows strictly before the cutoff are read.
 */
export async function historyAt(
  tx: TenantTx,
  repoId: string,
  asOf: AsOf,
  changedFiles: readonly string[],
  config: CochangeConfig = DEFAULT_COCHANGE_CONFIG,
): Promise<HistoryView> {
  return (await readAt(tx, repoId, asOf, changedFiles, config)).view;
}

/**
 * `historyAt` plus the unthresholded co-change partners: what B4 needs at a PR's base (`historyInputOf`), read from
 * the store with the same strictly-before cutoff. The GitHub App's analyze-pr uses it (B6).
 */
export async function historyAtBaseFromStore(
  tx: TenantTx,
  repoId: string,
  asOf: AsOf,
  changedFiles: readonly string[],
  config: CochangeConfig = DEFAULT_COCHANGE_CONFIG,
): Promise<HistoryAtBase> {
  const { view, commits } = await readAt(tx, repoId, asOf, changedFiles, config);
  return { asOf, view, pairs: partnerPairs(commits, asOf.timestamp, changedFiles) };
}

async function readAt(
  tx: TenantTx,
  repoId: string,
  asOf: AsOf,
  changedFiles: readonly string[],
  config: CochangeConfig,
): Promise<{ view: HistoryView; commits: HistoryCommit[] }> {
  const seq = await cutoffSeqOf(tx, repoId, asOf.sha);
  // Wide enough for both the thresholded view and the partner list; each applies its exact window in pure code.
  const windowDays = Math.max(config.windowDays, BASELINE_COCHANGE.windowDays);
  const commits = await loadCommits(
    tx,
    repoId,
    { timestamp: asOf.timestamp, seq, excludeSha: asOf.sha },
    { ...config, windowDays },
  );
  const links = await loadLinks(tx, repoId, asOf, seq);
  const view = {
    ...historyView({ commits, links, asOf, changedFiles, config, cutoffSeq: seq }),
    commitCount: await countBefore(tx, repoId, asOf, seq),
  };
  return { view, commits };
}

async function countBefore(
  tx: TenantTx,
  repoId: string,
  asOf: AsOf,
  seq: number | undefined,
): Promise<number> {
  const { rows } = await tx.query<{ n: number }>(
    `SELECT count(*)::integer AS n FROM commits
     WHERE repo_id = $1 AND seq IS NOT NULL AND committed_at < to_timestamp($2) AND sha <> $3
       AND ($4::integer IS NULL OR seq < $4)`,
    [repoId, asOf.timestamp, asOf.sha, seq ?? null],
  );
  return rows[0]!.n;
}

/** Mined first-parent commits strictly before `asOf` (the repository tier at a PR's base). */
export async function commitCountAt(tx: TenantTx, repoId: string, asOf: AsOf): Promise<number> {
  return countBefore(tx, repoId, asOf, await cutoffSeqOf(tx, repoId, asOf.sha));
}

/** Stored commits an incremental run needs: recent ones (hotfix look-back) and every mined SHA (ownership). */
export async function loadPrior(
  tx: TenantTx,
  repoId: string,
  lookbackDays: number,
): Promise<{ recent: LinkCommit[]; shas: string[]; withPr: string[] } | null> {
  const state = await loadHistoryState(tx, repoId);
  if (!state) return null;
  const head = await commitTime(tx, repoId, state.headSha);
  const { rows: all } = await tx.query<{ sha: string; has_pr: boolean }>(
    `SELECT sha, (pr_number IS NOT NULL OR github_pr IS NOT NULL) AS has_pr
     FROM commits WHERE repo_id = $1 AND seq IS NOT NULL ORDER BY seq`,
    [repoId],
  );
  const { rows } = await tx.query<{
    sha: string;
    seq: number;
    t: number;
    pr_number: number | null;
    is_revert: boolean;
    counted: string[] | null;
  }>(
    `SELECT c.sha, c.seq, extract(epoch FROM c.committed_at)::double precision AS t, c.pr_number, c.is_revert,
       (SELECT array_agg(f.path ORDER BY f.path) FROM commit_files f
        WHERE f.repo_id = c.repo_id AND f.sha = c.sha AND f.counted) AS counted
     FROM commits c
     WHERE c.repo_id = $1 AND c.seq IS NOT NULL AND c.committed_at >= to_timestamp($2)
     ORDER BY c.seq`,
    [repoId, head - lookbackDays * DAY],
  );
  return {
    shas: all.map((r) => r.sha),
    withPr: all.filter((r) => r.has_pr).map((r) => r.sha),
    recent: rows.map((r) => ({
      sha: r.sha,
      seq: r.seq,
      committedAt: r.t,
      counted: r.counted ?? [],
      prNumber: r.pr_number,
      isRevert: r.is_revert,
    })),
  };
}
