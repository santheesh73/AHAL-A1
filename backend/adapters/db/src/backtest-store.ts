// Backtest runs (B5, ADR 0015): written by `ahal backtest --store`, read by E14 (B7). The JSON columns are validated
// with the contract schema on the way in and out (Zod at every DB JSON boundary).
import { BacktestSchema, type Backtest } from '@ahal/contracts';

import type { TenantTx } from './tenant.js';

export interface SaveBacktestRunInput {
  repoId: string;
  backtest: Backtest;
  official: boolean;
  /** Per-method summaries beyond E14 (beyond-the-diff, per tier, stop rule). */
  baselines: unknown;
}

/** Upsert by run ID (a run ID is a hash of the run's identity, so re-running replaces the same row). */
export async function saveBacktestRun(tx: TenantTx, input: SaveBacktestRunInput): Promise<void> {
  const b = BacktestSchema.parse(input.backtest);
  await tx.query(
    `INSERT INTO backtest_runs (id, repo_id, prereg_hash, official, status, label_tiers, pr_count, metrics, baselines,
                               report_url, completed_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, pr_count = EXCLUDED.pr_count,
       metrics = EXCLUDED.metrics, baselines = EXCLUDED.baselines, report_url = EXCLUDED.report_url,
       completed_at = EXCLUDED.completed_at`,
    [
      b.runId,
      input.repoId,
      b.preregistrationHash,
      input.official,
      b.status,
      b.labelTiers,
      b.prCount,
      JSON.stringify(b),
      JSON.stringify(input.baselines),
      b.reportUrl,
      b.completedAt,
    ],
  );
}

/** The latest completed run of a repository (official only unless asked), as the contract's `Backtest`. */
export async function latestBacktestRun(
  tx: TenantTx,
  repoId: string,
  options: { includeExploratory?: boolean } = {},
): Promise<{ backtest: Backtest; official: boolean } | null> {
  const { rows } = await tx.query<{ metrics: unknown; official: boolean }>(
    `SELECT metrics, official FROM backtest_runs
     WHERE repo_id = $1 AND status = 'completed' AND (official OR $2)
     ORDER BY completed_at DESC, id
     LIMIT 1`,
    [repoId, options.includeExploratory === true],
  );
  const row = rows[0];
  return row ? { backtest: BacktestSchema.parse(row.metrics), official: row.official } : null;
}
