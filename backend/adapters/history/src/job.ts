// Mining + storage as one job (worker processors backfill-repo / mine-history, CLI). Reads the watermark, mines only
// what is new, and stores it in the tenant's schema. If the default branch was rewritten (the stored head is no
// longer on its first-parent line) the repository's history is cleared and mined again in full.
import { withTenant, type DbClient, type TenantTx } from '@ahal/db';

import { isAncestor, resolveCommit } from './git-history.js';
import { mineRepo, type MineOptions, type MineResult } from './miner.js';
import { DEFAULT_COCHANGE_CONFIG, type CochangeConfig } from './pure/cochange.js';
import type { FilterConfig } from './pure/filters.js';
import { DEFAULT_HOTFIX_CONFIG, type HotfixConfig } from './pure/links.js';
import {
  loadHistoryState,
  loadPrior,
  refreshHeadCochange,
  saveMined,
  setBackfillStatus,
} from './store.js';

export interface MineJobInput {
  db: DbClient;
  installationId: string;
  repoId: string;
  /** Local clone with the default branch's history (from the job's checkout provider). */
  repoPath: string;
  /** Default-branch head to mine up to. */
  head: string;
  /** `full` ignores the watermark (backfill-repo); `incremental` continues from it (mine-history). */
  mode: 'full' | 'incremental';
  issues?: MineOptions['issues'];
  maxIssueLookups?: number;
  concurrency?: number;
  filters?: FilterConfig;
  hotfix?: HotfixConfig;
  cochange?: CochangeConfig;
  /**
   * Whether this run writes `repos.backfill_status` (default true: CLI and B3 jobs). The worker passes false: it
   * records the dashboard's backfill state itself (B7), once per job rather than once per attempt.
   */
  trackStatus?: boolean;
}

export interface MineJobResult {
  mode: 'full' | 'incremental';
  /** True when an incremental run found a rewritten branch and re-mined everything. */
  rewritten: boolean;
  /** True when `head` is older than the stored head (an out-of-order job): nothing was mined or changed. */
  stale: boolean;
  result: MineResult;
  pairs: number;
}

/** Drops a repository's mined history (not its graph snapshots). */
export async function clearHistory(tx: TenantTx, repoId: string): Promise<void> {
  await tx.query('DELETE FROM bug_links WHERE repo_id = $1', [repoId]);
  await tx.query('DELETE FROM commit_files WHERE repo_id = $1', [repoId]);
  await tx.query('DELETE FROM cochange_pairs WHERE repo_id = $1', [repoId]);
  await tx.query('DELETE FROM history_state WHERE repo_id = $1', [repoId]);
  await tx.query(
    `UPDATE commits SET seq = NULL, parent_shas = NULL, authored_at = NULL, is_bot = NULL,
       is_mass = NULL, excluded_reason = NULL, pr_number = NULL, github_pr = NULL, is_revert = NULL,
       reverts_sha = NULL, fix_tier = NULL
     WHERE repo_id = $1`,
    [repoId],
  );
}

const emptyResult = (): MineResult => ({
  commits: [],
  fixes: new Map(),
  links: [],
  prLookups: new Map(),
  stats: {
    commits: 0,
    excluded: {},
    fixes: { linked_issue: 0, referenced_issue: 0, keyword: 0 },
    links: { szz: 0, revert: 0, hotfix: 0 },
    blamedFiles: 0,
    szzSkippedFiles: 0,
    szzFailedFixes: 0,
    issueLookups: 0,
    issueError: null,
  },
  timings: { logMs: 0, parentsMs: 0, classifyMs: 0, szzMs: 0, totalMs: 0 },
});

/**
 * One mining job. Jobs of the same repository are serialised with a Postgres advisory lock held for the whole job
 * (mining included), so concurrent or out-of-order `mine-history` / `backfill-repo` jobs cannot interleave; a job
 * whose head is older than the stored head changes nothing. Needs a pool of at least two connections.
 */
export async function runMineJob(input: MineJobInput): Promise<MineJobResult> {
  const lock = await input.db.pool.connect();
  const key = `ahal-history:${input.installationId}:${input.repoId}`;
  try {
    await lock.query('SELECT pg_advisory_lock(hashtext($1))', [key]);
    return await mineLocked(input);
  } finally {
    await lock.query('SELECT pg_advisory_unlock(hashtext($1))', [key]).catch(() => undefined);
    lock.release();
  }
}

async function mineLocked(job: MineJobInput): Promise<MineJobResult> {
  const input = { ...job, head: await resolveCommit(job.repoPath, job.head) };
  const tenant = <T>(fn: (tx: TenantTx) => Promise<T>) =>
    withTenant(input.db, input.installationId, fn);
  const track = input.trackStatus ?? true;
  const status = (tx: TenantTx, st: 'running' | 'done' | 'failed') =>
    track ? setBackfillStatus(tx, input.repoId, st) : Promise.resolve();
  const base = {
    repo: input.repoPath,
    head: input.head,
    issues: input.issues,
    maxIssueLookups: input.maxIssueLookups,
    concurrency: input.concurrency,
    filters: input.filters,
    hotfix: input.hotfix,
  };

  const full = async (rewritten: boolean): Promise<MineJobResult> => {
    await tenant((tx) => status(tx, 'running'));
    try {
      const result = await mineRepo(base);
      const pairs = await tenant(async (tx) => {
        await clearHistory(tx, input.repoId);
        await saveMined(tx, input.repoId, result);
        await status(tx, 'done');
        return refreshHeadCochange(tx, input.repoId, input.cochange ?? DEFAULT_COCHANGE_CONFIG);
      });
      return { mode: 'full', rewritten, stale: false, result, pairs };
    } catch (error) {
      await tenant((tx) => status(tx, 'failed')).catch(() => undefined);
      throw error;
    }
  };

  const prior = await tenant(async (tx) => ({
    state: await loadHistoryState(tx, input.repoId),
    data: await loadPrior(tx, input.repoId, (input.hotfix ?? DEFAULT_HOTFIX_CONFIG).windowDays),
  }));
  // An out-of-order job (its head is behind the stored head) must not move the watermark back.
  if (
    prior.state &&
    prior.state.headSha !== input.head &&
    (await isAncestor(input.repoPath, input.head, prior.state.headSha))
  )
    return { mode: input.mode, rewritten: false, stale: true, result: emptyResult(), pairs: 0 };
  if (input.mode === 'full' || !prior.state || !prior.data) return full(false);
  if (!(await isAncestor(input.repoPath, prior.state.headSha, input.head))) return full(true);

  const result = await mineRepo({
    ...base,
    since: { sha: prior.state.headSha, seq: prior.state.headSeq },
    prior: prior.data,
  });
  // The new commits must continue the stored first-parent line; otherwise the branch was rewritten.
  if (result.commits.length > 0 && result.commits[0]!.parents[0] !== prior.state.headSha)
    return full(true);
  const pairs = await tenant(async (tx) => {
    await saveMined(tx, input.repoId, result);
    return result.commits.length > 0
      ? refreshHeadCochange(tx, input.repoId, input.cochange ?? DEFAULT_COCHANGE_CONFIG)
      : 0;
  });
  return { mode: 'incremental', rewritten: false, stale: false, result, pairs };
}
