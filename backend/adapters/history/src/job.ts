// Mining + storage as one job (worker processors backfill-repo / mine-history, CLI). Reads the watermark, mines only
// what is new, and stores it in the tenant's schema. If the default branch was rewritten (the stored head is no
// longer on its first-parent line) the repository's history is cleared and mined again in full.
import { withTenant, type DbClient, type TenantTx } from '@ahal/db';

import { isAncestor } from './git-history.js';
import { mineRepo, type MineOptions, type MineResult } from './miner.js';
import { DEFAULT_COCHANGE_CONFIG, type CochangeConfig } from './pure/cochange.js';
import { DEFAULT_HOTFIX_CONFIG } from './pure/links.js';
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
  cochange?: CochangeConfig;
}

export interface MineJobResult {
  mode: 'full' | 'incremental';
  /** True when an incremental run found a rewritten branch and re-mined everything. */
  rewritten: boolean;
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
    `UPDATE commits SET seq = NULL, parent_shas = NULL, authored_at = NULL, author_hash = NULL, is_bot = NULL,
       is_mass = NULL, excluded_reason = NULL, pr_number = NULL, is_revert = NULL, reverts_sha = NULL,
       fix_tier = NULL
     WHERE repo_id = $1`,
    [repoId],
  );
}

export async function runMineJob(input: MineJobInput): Promise<MineJobResult> {
  const tenant = <T>(fn: (tx: TenantTx) => Promise<T>) =>
    withTenant(input.db, input.installationId, fn);
  const base = {
    repo: input.repoPath,
    head: input.head,
    issues: input.issues,
    maxIssueLookups: input.maxIssueLookups,
    concurrency: input.concurrency,
  };

  const full = async (rewritten: boolean): Promise<MineJobResult> => {
    await tenant((tx) => setBackfillStatus(tx, input.repoId, 'running'));
    try {
      const result = await mineRepo(base);
      const pairs = await tenant(async (tx) => {
        await clearHistory(tx, input.repoId);
        await saveMined(tx, input.repoId, result);
        await setBackfillStatus(tx, input.repoId, 'done');
        return refreshHeadCochange(tx, input.repoId, input.cochange ?? DEFAULT_COCHANGE_CONFIG);
      });
      return { mode: 'full', rewritten, result, pairs };
    } catch (error) {
      await tenant((tx) => setBackfillStatus(tx, input.repoId, 'failed')).catch(() => undefined);
      throw error;
    }
  };

  if (input.mode === 'full') return full(false);

  const prior = await tenant(async (tx) => ({
    state: await loadHistoryState(tx, input.repoId),
    data: await loadPrior(tx, input.repoId, DEFAULT_HOTFIX_CONFIG.windowDays),
  }));
  if (!prior.state || !prior.data) return full(false);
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
  return { mode: 'incremental', rewritten: false, result, pairs };
}
