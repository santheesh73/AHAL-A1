# evaluation/reports

Published benchmark reports (methodology, results, failures), one folder per backtest run, plus the earlier
milestones' measurement folders (`b1-resolver`, `b2-analyze`, `b3-history`, `b4-report`).

## Backtest runs (B5, ADR 0015)

`ahal backtest` (or `pnpm bench`) writes `<repo>-<official|exploratory>[-fit]-<runId>/`:

| File | Content | Deterministic |
| --- | --- | --- |
| `report.md` | setup, results per method (primary and beyond the diff), stop rule, where AHAL loses, per tier, T1, failures, methodology | yes |
| `prs.json` | per PR: labels per tier, top 100 files per method, metrics, B4 `inputHash`, T1 outcome | yes, apart from T1 outcomes (wall time, Stryker timeouts) |
| `prs.csv` | one row per PR and method: recall and precision at 10 and 25 | yes |
| `accuracy.json` | the Contract E14 `Backtest` object (validated with `BacktestSchema`) | yes, apart from `completedAt` |
| `timings.json` | per-PR replay and T1 wall times | no |

- **Exploratory runs.** Every B5 run is exploratory. The preregistration is not frozen, so these numbers are not
  an official result.
- **B5 runs in this folder** ([`docs/progress/B5.md`](../../docs/progress/B5.md) has the results):
  - `b5-iter1/`: the three 100-PR evaluation runs of B4 as shipped (iteration 1);
  - `b5-iter2/`: the same samples after iteration 2 (weak co-change partners appended, ADR 0014 amendment); the
    trpc and tanstack-query runs also hold the 10-PR T1 (Stryker) sample;
  - `b5-t1/`: the cal.com T1 sample, run on its own (10 PRs) with corepack pointed at the npm registry.
- **One hand edit.** In `b5-iter2/` the T1 `error` strings of trpc and tanstack-query were cleaned after the run:
  colour codes removed and the throwaway checkout's local path replaced with `<worktree>`. The runner now does
  this itself (`redact`, `tail` in `evaluation/mutation/runner.ts`). T1 outcomes are not part of the run ID.
- These folders are tool output and are excluded from Prettier, so they keep the bytes `ahal backtest` wrote
  (apart from the edit above) and a re-run can be compared with them directly.

Uses only `backend/core/*`, `@ahal/history` and `@ahal/contracts` (dependency-cruiser `evaluation-allowed-deps`);
the I/O driver is `backend/apps/cli/src/backtest.ts`.
