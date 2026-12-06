# Backtest: cal-com (EXPLORATORY)

> **Exploratory run.** The preregistration (`sha256:bf625a6b0c653f588365ec10a14a5f2015a14f8cb613c6c2d027b0077975b2e0`) is not frozen; these numbers are not an official result and may not be published as one.

Run `bt_YDCRAY7YTPGKKPFPV2DPNHN3P9` · repository https://github.com/calcom/cal.com pinned at `ae027bb70e694e2d2c44569f398d6cbcee0389b1` · history mined to `ae027bb70e694e2d2c44569f398d6cbcee0389b1`.

## Setup

| | |
| --- | --- |
| Line | 14548 first-parent commits; evaluation window from position 10183 (last 30 %) to 2026-09-14 (60 days before the pin, 2026-11-13) |
| PRs | 3264 code-changing PRs in the evaluation window, 1459 with T2/T3 labels, 10 sampled (FNV order), 10 scored, 0 failed |
| Indexing | SCIP on, dependencies not installed |
| Labels | T2 (SZZ fixes) ∪ T3 (reverts / hotfixes ≤ 14 days); file level; CI failures not available offline |
| T1 | 10 PRs sampled for mutation (0 completed) |

## Results (primary: labels include the PR’s own files)

Macro average over 10 PRs. R@k = recall at k files, P@k = precision at k (percent).

| Method | R@5 | R@10 | R@25 | R@50 | R@100 | P@10 | P@25 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **ahal** | 46.6 | 47.8 | 59.3 | 63.3 | 64.9 | 10.0 | 6.0 |
| changed_files | 51.6 | 51.6 | 51.6 | 51.6 | 51.6 | 10.0 | 4.0 |
| directory | 51.6 | 52.8 | 56.8 | 56.8 | 60.8 | 11.0 | 5.2 |
| cochange | 52.8 | 56.1 | 61.3 | 63.3 | 64.9 | 13.0 | 6.4 |
| static | 51.6 | 52.8 | 52.8 | 52.8 | 52.8 | 11.0 | 4.4 |

**Stop rule** (AHAL recall@25 ≥ co-change + 5 points): AHAL 59.3, co-change 61.3, margin -2.0 points → **not met (triggered)**.

## Beyond the diff (labels and rankings without the PR’s changed files)

7 PRs have labels outside their own diff.

| Method | R@5 | R@10 | R@25 | R@50 | R@100 | P@10 | P@25 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **ahal** | 0.0 | 6.1 | 16.8 | 20.4 | 22.9 | 4.3 | 3.4 |
| changed_files | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 |
| directory | 2.0 | 2.0 | 9.2 | 9.2 | 16.3 | 1.4 | 1.7 |
| cochange | 7.6 | 11.2 | 16.8 | 20.4 | 22.9 | 5.7 | 3.4 |
| static | 2.0 | 2.0 | 2.0 | 2.0 | 2.0 | 1.4 | 0.6 |

## Where AHAL loses

- Primary recall@5: AHAL 46.6 loses to cochange 52.8, changed_files 51.6, directory 51.6, static 51.6.
- Primary recall@10: AHAL 47.8 loses to cochange 56.1, directory 52.8, static 52.8, changed_files 51.6.
- Primary recall@25: AHAL 59.3 loses to cochange 61.3.
- Primary precision@10: AHAL 10.0 loses to cochange 13.0, directory 11.0, static 11.0.
- Primary precision@25: AHAL 6.0 loses to cochange 6.4.
- Beyond the diff recall@5: AHAL 0.0 loses to cochange 7.6, directory 2.0, static 2.0.
- Beyond the diff recall@10: AHAL 6.1 loses to cochange 11.2.
- Beyond the diff precision@10: AHAL 4.3 loses to cochange 5.7.

## Per tier

### T2 — SZZ fixes (8 PRs)

| Method | R@5 | R@10 | R@25 | R@50 | R@100 | P@10 | P@25 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **ahal** | 43.2 | 44.8 | 54.2 | 54.2 | 56.1 | 10.0 | 5.5 |
| changed_files | 49.5 | 49.5 | 49.5 | 49.5 | 49.5 | 10.0 | 4.0 |
| directory | 49.5 | 51.0 | 51.0 | 51.0 | 51.0 | 11.3 | 4.5 |
| cochange | 51.0 | 52.6 | 54.2 | 54.2 | 56.1 | 12.5 | 5.5 |
| static | 49.5 | 51.0 | 51.0 | 51.0 | 51.0 | 11.3 | 4.5 |

### T3 — reverts and hotfixes within 14 days (4 PRs)

| Method | R@5 | R@10 | R@25 | R@50 | R@100 | P@10 | P@25 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **ahal** | 55.0 | 55.0 | 90.0 | 100.0 | 100.0 | 7.5 | 6.0 |
| changed_files | 80.0 | 80.0 | 80.0 | 80.0 | 80.0 | 10.0 | 4.0 |
| directory | 80.0 | 80.0 | 90.0 | 90.0 | 100.0 | 10.0 | 6.0 |
| cochange | 80.0 | 85.0 | 95.0 | 100.0 | 100.0 | 12.5 | 7.0 |
| static | 80.0 | 80.0 | 80.0 | 80.0 | 80.0 | 10.0 | 4.0 |

### T1 — mutation (10 PRs)

No T1 test labels (no PR completed mutation with a killed mutant).

| PR | Status | Mutants | Killed | Survived | No coverage | Killing tests | Selected | Note |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `15cb687307` | failed | 0 | 0 | 0 | 0 | 0 | 0 | stryker: exit 1: Error: Something went wrong in the initial test run / 06:27:03 (4926) ERROR DryRunExecutor One or more  |
| `f8614f11ff` | failed | 0 | 0 | 0 | 0 | 0 | 3 | stryker: exit 1: Error: Something went wrong in the initial test run / 06:32:06 (13795) ERROR DryRunExecutor One or more |
| `d78ed21a9f` | failed | 0 | 0 | 0 | 0 | 0 | 0 | stryker: exit 1: Error: Something went wrong in the initial test run / 06:36:13 (20945) ERROR DryRunExecutor One or more |
| `81bd8033a9` | failed | 0 | 0 | 0 | 0 | 0 | 0 | install: exit 1: ➤ YN0028: │ The lockfile would have been modified by this install, which is explicitly forbidden. / ➤ Y |
| `8b83d39ac3` | failed | 0 | 0 | 0 | 0 | 0 | 0 | stryker: exit 1: Error: Something went wrong in the initial test run / 06:41:36 (27551) ERROR DryRunExecutor One or more |
| `b512ceb217` | failed | 0 | 0 | 0 | 0 | 0 | 0 | stryker: exit 1: Error: Something went wrong in the initial test run / 06:45:59 (2914) ERROR DryRunExecutor One or more  |
| `c2cf55f10c` | failed | 0 | 0 | 0 | 0 | 0 | 0 | stryker: exit 1: Error: Something went wrong in the initial test run / 06:50:21 (8633) ERROR DryRunExecutor One or more  |
| `90f97c3c92` | failed | 0 | 0 | 0 | 0 | 0 | 3 | stryker: exit 1: Error: Something went wrong in the initial test run / 06:55:17 (17522) ERROR DryRunExecutor One or more |
| `25857c07e1` | failed | 0 | 0 | 0 | 0 | 0 | 2 | stryker: exit 1: Error: Something went wrong in the initial test run / 07:00:45 (23221) ERROR DryRunExecutor One or more |
| `3c0fc2e88b` | failed | 0 | 0 | 0 | 0 | 0 | 5 | install: exit 1: ➤ YN0028: │ The lockfile would have been modified by this install, which is explicitly forbidden. / ➤ Y |

## Failures

- None.

## Methodology

- A PR is a first-parent commit; its base is the commit before it on the line. Predictions use only the base snapshot, the diff and history strictly before the base (hard rule 5; leakage-tested).
- Every method ranks distinct TS/JS files; all are compared at the same k. Baselines: changed files (by lines changed); directory proximity; co-change partners (as of the base, by confidence then support); static impact (by depth). AHAL: the B4 report graph in rank order.
- Labels: files touched by later fixes attributed to the PR (SZZ, keyword tiers), and by reverts / hotfixes within 14 days. See ADR 0015 and `evaluation/preregistration.md`.
- Replayed with `ahal backtest --repo cal-com --prs 10 --mutation 10`.

