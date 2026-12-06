# evaluation/reports

Published benchmark reports (methodology, results, failures), one folder per backtest run, plus the earlier
milestones' measurement folders (`b1-resolver`, `b2-analyze`, `b3-history`, `b4-report`).

## Backtest runs (B5, ADR 0015)

`ahal backtest` (or `pnpm bench`) writes `<repo>-<official|exploratory>[-fit]-<runId>/`:

| File | Content | Deterministic |
| --- | --- | --- |
| `report.md` | setup, results per method (primary and beyond the diff), stop rule, where AHAL loses, per tier, T1, failures, methodology | yes |
| `prs.json` | per PR: labels per tier, top 100 files per method, metrics, B4 `inputHash`, T1 outcome | yes |
| `prs.csv` | one row per PR and method: recall and precision at 10 and 25 | yes |
| `accuracy.json` | the Contract E14 `Backtest` object (validated with `BacktestSchema`) | yes, apart from `completedAt` |
| `timings.json` | per-PR replay and T1 wall times | no |

- **Exploratory runs.** Every B5 run is exploratory. The preregistration is not frozen, so these numbers are not
  an official result.
- **B5 runs in this folder:**
  - `*-bt_*` folders from iteration 1 (B4 as shipped);
  - iteration-2 folders (weak co-change partners appended).
  - [`docs/progress/B5.md`](../../docs/progress/B5.md) says which is which.

Uses only `backend/core/*`, `@ahal/history` and `@ahal/contracts` (dependency-cruiser `evaluation-allowed-deps`);
the I/O driver is `backend/apps/cli/src/backtest.ts`.
