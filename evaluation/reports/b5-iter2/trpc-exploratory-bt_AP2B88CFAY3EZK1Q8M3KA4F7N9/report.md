# Backtest: trpc (EXPLORATORY)

> **Exploratory run.** The preregistration (`sha256:bf625a6b0c653f588365ec10a14a5f2015a14f8cb613c6c2d027b0077975b2e0`) is not frozen; these numbers are not an official result and may not be published as one.

Run `bt_AP2B88CFAY3EZK1Q8M3KA4F7N9` · repository https://github.com/trpc/trpc pinned at `07180f3a07094649340d864db9f5cb4a22dfbe7b` · history mined to `07180f3a07094649340d864db9f5cb4a22dfbe7b`.

## Setup

| | |
| --- | --- |
| Line | 3803 first-parent commits; evaluation window from position 2662 (last 30 %) to 2026-09-29 (60 days before the pin, 2026-11-28) |
| PRs | 271 code-changing PRs in the evaluation window, 120 with T2/T3 labels, 100 sampled (FNV order), 100 scored, 0 failed |
| Indexing | SCIP on, dependencies not installed |
| Labels | T2 (SZZ fixes) ∪ T3 (reverts / hotfixes ≤ 14 days); file level; CI failures not available offline |
| T1 | 10 PRs sampled for mutation (4 completed) |

## Results (primary: labels include the PR’s own files)

Macro average over 100 PRs. R@k = recall at k files, P@k = precision at k (percent).

| Method | R@5 | R@10 | R@25 | R@50 | R@100 | P@10 | P@25 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **ahal** | 22.5 | 29.2 | 39.1 | 45.8 | 53.0 | 14.0 | 9.4 |
| changed_files | 29.0 | 32.4 | 34.9 | 35.2 | 35.4 | 17.8 | 8.5 |
| directory | 31.5 | 36.1 | 42.5 | 48.0 | 53.6 | 19.6 | 10.5 |
| cochange | 31.1 | 36.3 | 45.0 | 50.5 | 55.5 | 20.3 | 11.5 |
| static | 30.1 | 34.9 | 38.6 | 39.9 | 42.3 | 19.3 | 9.8 |

**Stop rule** (AHAL recall@25 ≥ co-change + 5 points): AHAL 39.1, co-change 45.0, margin -5.9 points → **not met (triggered)**.

## Beyond the diff (labels and rankings without the PR’s changed files)

88 PRs have labels outside their own diff.

| Method | R@5 | R@10 | R@25 | R@50 | R@100 | P@10 | P@25 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **ahal** | 5.9 | 9.1 | 15.7 | 20.8 | 28.3 | 4.2 | 3.0 |
| changed_files | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 |
| directory | 6.9 | 8.7 | 14.5 | 23.1 | 29.3 | 4.0 | 3.0 |
| cochange | 5.4 | 12.1 | 20.8 | 27.9 | 33.4 | 6.9 | 5.0 |
| static | 4.5 | 5.6 | 7.1 | 8.8 | 11.5 | 3.2 | 1.6 |

## Where AHAL loses

- Primary recall@5: AHAL 22.5 loses to directory 31.5, cochange 31.1, static 30.1, changed_files 29.0.
- Primary recall@10: AHAL 29.2 loses to cochange 36.3, directory 36.1, static 34.9, changed_files 32.4.
- Primary recall@25: AHAL 39.1 loses to cochange 45.0, directory 42.5.
- Primary recall@50: AHAL 45.8 loses to cochange 50.5, directory 48.0.
- Primary recall@100: AHAL 53.0 loses to cochange 55.5, directory 53.6.
- Primary precision@10: AHAL 14.0 loses to cochange 20.3, directory 19.6, static 19.3, changed_files 17.8.
- Primary precision@25: AHAL 9.4 loses to cochange 11.5, directory 10.5, static 9.8.
- Beyond the diff recall@5: AHAL 5.9 loses to directory 6.9.
- Beyond the diff recall@10: AHAL 9.1 loses to cochange 12.1.
- Beyond the diff recall@25: AHAL 15.7 loses to cochange 20.8.
- Beyond the diff recall@50: AHAL 20.8 loses to cochange 27.9, directory 23.1.
- Beyond the diff recall@100: AHAL 28.3 loses to cochange 33.4, directory 29.3.
- Beyond the diff precision@10: AHAL 4.2 loses to cochange 6.9.
- Beyond the diff precision@25: AHAL 3.0 loses to cochange 5.0.

## Per tier

### T2 — SZZ fixes (84 PRs)

| Method | R@5 | R@10 | R@25 | R@50 | R@100 | P@10 | P@25 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **ahal** | 23.4 | 31.3 | 41.4 | 47.9 | 55.2 | 14.6 | 9.6 |
| changed_files | 31.9 | 35.3 | 38.3 | 38.6 | 38.8 | 18.4 | 8.9 |
| directory | 33.6 | 38.4 | 44.7 | 50.0 | 55.8 | 20.1 | 10.7 |
| cochange | 34.2 | 39.6 | 47.4 | 52.9 | 58.0 | 20.8 | 11.6 |
| static | 33.5 | 38.5 | 42.9 | 44.1 | 46.4 | 20.2 | 10.2 |

### T3 — reverts and hotfixes within 14 days (52 PRs)

| Method | R@5 | R@10 | R@25 | R@50 | R@100 | P@10 | P@25 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **ahal** | 16.8 | 25.9 | 42.3 | 49.1 | 56.0 | 10.0 | 7.6 |
| changed_files | 27.8 | 33.3 | 37.2 | 37.2 | 37.2 | 15.0 | 7.3 |
| directory | 31.0 | 36.6 | 45.2 | 50.2 | 54.4 | 16.2 | 8.7 |
| cochange | 30.1 | 37.5 | 47.8 | 53.5 | 59.7 | 17.1 | 9.5 |
| static | 28.6 | 34.8 | 39.8 | 41.0 | 44.2 | 15.8 | 8.0 |

### T1 — mutation (10 PRs)

Structural labels (files on the path from a killing test to the mutant):

| Method | R@5 | R@10 | R@25 | R@50 | R@100 | P@10 | P@25 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **ahal** | 75.0 | 100.0 | 100.0 | 100.0 | 100.0 | 45.0 | 18.0 |
| changed_files | 56.3 | 68.8 | 68.8 | 68.8 | 68.8 | 20.0 | 8.0 |
| directory | 56.3 | 68.8 | 75.0 | 75.0 | 81.3 | 20.0 | 10.0 |
| cochange | 56.3 | 68.8 | 75.0 | 81.3 | 87.5 | 20.0 | 10.0 |
| static | 56.3 | 68.8 | 81.3 | 100.0 | 100.0 | 20.0 | 12.0 |

Test-selection recall 75.0 % over 4 PRs; CI time saved 71.5 %.

| PR | Status | Mutants | Killed | Survived | No coverage | Killing tests | Selected | Note |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `6c2e9b3d18` | ok | 298 | 144 | 30 | 124 | 11 | 115 |  |
| `110e2d34b2` | no_mutants | 0 | 0 | 0 | 0 | 0 | 8 | no changed non-test function, method or class |
| `deed81c1b2` | failed | 0 | 0 | 0 | 0 | 0 | 96 | stryker: exit 1: Error: Something went wrong in the initial test run / [91m21:37:35 (26493) ERROR DryRunExecutor[39m O |
| `6ab0f06e28` | failed | 0 | 0 | 0 | 0 | 0 | 98 | stryker: exit 1: [91m21:39:44 (560) ERROR DryRunExecutor[39m One or more tests failed in the initial test run: / [91m |
| `72af4afd70` | no_mutants | 0 | 0 | 0 | 0 | 0 | 106 |  |
| `39fa527399` | ok | 11 | 9 | 1 | 1 | 1 | 0 |  |
| `8ff4ef82b3` | no_mutants | 0 | 0 | 0 | 0 | 0 | 0 | no changed non-test function, method or class |
| `aac35fbdc5` | ok | 29 | 23 | 4 | 2 | 2 | 2 |  |
| `fb9fe87fd4` | ok | 502 | 7 | 0 | 495 | 2 | 4 |  |
| `4e548cff00` | failed | 0 | 0 | 0 | 0 | 0 | 0 | stryker: exit 1: [91m21:58:24 (25860) ERROR Stryker[39m No tests were executed. Stryker will exit prematurely. Please  |

## Failures

- None.

## Methodology

- A PR is a first-parent commit; its base is the commit before it on the line. Predictions use only the base snapshot, the diff and history strictly before the base (hard rule 5; leakage-tested).
- Every method ranks distinct TS/JS files; all are compared at the same k. Baselines: changed files (by lines changed); directory proximity; co-change partners (as of the base, by confidence then support); static impact (by depth). AHAL: the B4 report graph in rank order.
- Labels: files touched by later fixes attributed to the PR (SZZ, keyword tiers), and by reverts / hotfixes within 14 days. See ADR 0015 and `evaluation/preregistration.md`.
- Replayed with `ahal backtest --repo trpc --prs 100 --mutation 10`.

