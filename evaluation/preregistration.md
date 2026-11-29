# AHAL benchmark preregistration

> **Status: DRAFT – NOT FROZEN.** Nothing below is binding until the sign-off section is completed and the
> SHA-256 of this file is recorded. Every published backtest reports `preregistrationHash` (Contract.md E14).
>
> Pre-filled from the implementation plan (§7, §10) and Contract.md. **PRD Section 9 was not available when
> this draft was written**; every item marked `TODO(PRD §9)` must be checked against it before freezing.

## 1. Question

Does AHAL's ranked blast radius find the code a PR actually breaks better than simple baselines, at the
same review budget (top-k items)?

## 2. Ground-truth tiers

| Tier | Source | How a label is produced | Notes |
| --- | --- | --- | --- |
| T1 | Mutation testing | StrykerJS mutants on the changed symbols; a symbol is "affected" when a test covering it kills the mutant (`evaluation/mutation`) | Highest precision; synthetic. TODO(PRD §9) |
| T2 | CI and revert outcomes | Failing CI in the next 10 commits, reverts and hotfixes linked to the PR (`adapters/outcomes`) | Real, noisy. TODO(PRD §9) |
| T3 | SZZ bug links | Bug-inducing commits found by SZZ on later fixes (`adapters/history`) | Widest coverage; noisiest; SZZ audit ≥ 90% (B3). TODO(PRD §9) |

## 3. Replay protocol

- Time-cutoff replay: for each PR, the graph, history and weights use only data that predates its base commit.
- PR sample: TODO(PRD §9) — proposed 200 merged PRs per repo, excluding bot-only and mass-change commits.

## 4. Metrics

| Metric | Definition |
| --- | --- |
| recall@k | Fraction of labelled affected items found in the top k (k = 10, 25) |
| precision@k | Fraction of the top k that are labelled affected (k = 10, 25) |
| Recall-vs-budget curve | recall@k for k = 5, 10, 25, 50, 100 |
| Test-selection recall | Fraction of failing tests included in the selected set |
| CI time saved | 1 − (selected test time / full suite time) |
| Calibration (ECE) | Expected calibration error of risk bands vs outcomes (B10) |

## 5. Baselines

`changed_files`, `directory`, `cochange`, `static` (Contract.md `BaselineMethod`), each implemented in
`evaluation/baselines`, evaluated with the same cutoff and labels as `ahal`.

## 6. Proposed thresholds (to confirm before freezing)

| Gate | Threshold | Source |
| --- | --- | --- |
| UNRESOLVED rate after the resolver spike | ≤ 15% | Plan §7 (B1) |
| Enforced test selection eligible | test-selection recall ≥ 0.95 | Contract.md E14 example |
| Calibration | ECE ≤ 0.05 on held-out data | Plan §7 (B10) |
| Regression gate on `backend/core/*` changes | > 2 pts drop in recall@25 blocks merge | Plan §10 |
| AHAL vs best baseline | TODO(PRD §9) | — |

## 7. Stop rule

TODO(PRD §9). Proposed: if AHAL does not beat the best baseline on recall@25 on at least 2 of 3 benchmark
repos, stop and write a change-of-approach ADR before further engine work.

## 8. Benchmark repositories

Listed and pinned in [`repos.yaml`](./repos.yaml). Currently: _none chosen_.

| Name | URL | Commit | Reason |
| --- | --- | --- | --- |
| | | | |

## 9. Sign-off

| Role | Name | Date | Signature |
| --- | --- | --- | --- |
| Product owner | | | |
| Engineering | | | |

Frozen SHA-256 of this file: _not frozen_
