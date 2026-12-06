# Backtest: tanstack-query (EXPLORATORY)

> **Exploratory run.** The preregistration (`sha256:bf625a6b0c653f588365ec10a14a5f2015a14f8cb613c6c2d027b0077975b2e0`) is not frozen; these numbers are not an official result and may not be published as one.

Run `bt_VC58W0RQK993PWWK30C89066QH` · repository https://github.com/TanStack/query pinned at `e7916a9e2eb695531fe3aa7bc9983e3bc734889a` · history mined to `e7916a9e2eb695531fe3aa7bc9983e3bc734889a`.

## Setup

| | |
| --- | --- |
| Line | 5736 first-parent commits; evaluation window from position 4015 (last 30 %) to 2026-09-28 (60 days before the pin, 2026-11-27) |
| PRs | 673 code-changing PRs in the evaluation window, 114 with T2/T3 labels, 100 sampled (FNV order), 100 scored, 0 failed |
| Indexing | SCIP on, dependencies not installed |
| Labels | T2 (SZZ fixes) ∪ T3 (reverts / hotfixes ≤ 14 days); file level; CI failures not available offline |
| T1 | 10 PRs sampled for mutation (0 completed) |

## Results (primary: labels include the PR’s own files)

Macro average over 100 PRs. R@k = recall at k files, P@k = precision at k (percent).

| Method | R@5 | R@10 | R@25 | R@50 | R@100 | P@10 | P@25 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **ahal** | 33.9 | 40.0 | 47.9 | 52.0 | 56.0 | 20.4 | 11.1 |
| changed_files | 32.0 | 34.1 | 34.9 | 34.9 | 34.9 | 15.4 | 6.6 |
| directory | 35.2 | 41.7 | 49.5 | 57.4 | 63.2 | 26.0 | 15.4 |
| cochange | 37.1 | 40.5 | 45.3 | 48.2 | 52.3 | 21.2 | 10.8 |
| static | 34.2 | 37.0 | 39.9 | 40.9 | 42.0 | 18.2 | 8.5 |

**Stop rule** (AHAL recall@25 ≥ co-change + 5 points): AHAL 47.9, co-change 45.3, margin 2.6 points → **not met (triggered)**.

## Beyond the diff (labels and rankings without the PR’s changed files)

82 PRs have labels outside their own diff.

| Method | R@5 | R@10 | R@25 | R@50 | R@100 | P@10 | P@25 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **ahal** | 13.3 | 16.5 | 24.7 | 30.8 | 35.8 | 10.2 | 6.8 |
| changed_files | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 |
| directory | 7.6 | 15.5 | 26.4 | 41.6 | 46.8 | 16.6 | 11.5 |
| cochange | 10.7 | 12.7 | 18.4 | 24.1 | 28.8 | 9.2 | 5.7 |
| static | 6.5 | 7.8 | 10.4 | 11.9 | 13.3 | 5.1 | 2.6 |

## Where AHAL loses

- Primary recall@5: AHAL 33.9 loses to cochange 37.1, directory 35.2, static 34.2.
- Primary recall@10: AHAL 40.0 loses to directory 41.7, cochange 40.5.
- Primary recall@25: AHAL 47.9 loses to directory 49.5.
- Primary recall@50: AHAL 52.0 loses to directory 57.4.
- Primary recall@100: AHAL 56.0 loses to directory 63.2.
- Primary precision@10: AHAL 20.4 loses to directory 26.0, cochange 21.2.
- Primary precision@25: AHAL 11.1 loses to directory 15.4.
- Beyond the diff recall@25: AHAL 24.7 loses to directory 26.4.
- Beyond the diff recall@50: AHAL 30.8 loses to directory 41.6.
- Beyond the diff recall@100: AHAL 35.8 loses to directory 46.8.
- Beyond the diff precision@10: AHAL 10.2 loses to directory 16.6.
- Beyond the diff precision@25: AHAL 6.8 loses to directory 11.5.

## Per tier

### T2 — SZZ fixes (60 PRs)

| Method | R@5 | R@10 | R@25 | R@50 | R@100 | P@10 | P@25 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **ahal** | 27.2 | 34.1 | 41.9 | 44.8 | 47.5 | 23.8 | 13.2 |
| changed_files | 25.3 | 26.2 | 26.8 | 26.8 | 26.8 | 15.5 | 6.5 |
| directory | 29.8 | 35.4 | 43.2 | 49.3 | 54.4 | 31.8 | 19.3 |
| cochange | 31.0 | 33.7 | 38.7 | 42.0 | 45.1 | 23.8 | 12.3 |
| static | 27.2 | 28.7 | 32.5 | 33.1 | 33.6 | 19.5 | 9.1 |

### T3 — reverts and hotfixes within 14 days (55 PRs)

| Method | R@5 | R@10 | R@25 | R@50 | R@100 | P@10 | P@25 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **ahal** | 44.1 | 50.1 | 58.4 | 63.5 | 68.3 | 13.8 | 7.0 |
| changed_files | 45.4 | 50.2 | 51.1 | 51.3 | 51.3 | 14.4 | 6.3 |
| directory | 46.3 | 53.8 | 59.9 | 68.0 | 73.8 | 15.8 | 8.2 |
| cochange | 48.4 | 53.7 | 57.2 | 59.8 | 64.3 | 15.8 | 7.6 |
| static | 47.4 | 52.6 | 54.6 | 56.3 | 58.1 | 15.1 | 6.9 |

### T1 — mutation (10 PRs)

No T1 test labels (no PR completed mutation with a killed mutant).

| PR | Status | Mutants | Killed | Survived | No coverage | Killing tests | Selected | Note |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `4cfd8a70fe` | no_mutants | 0 | 0 | 0 | 0 | 0 | 1 | no changed non-test function, method or class |
| `d9b2ca7051` | no_mutants | 0 | 0 | 0 | 0 | 0 | 100 | no changed non-test function, method or class |
| `a89aab9755` | failed | 0 | 0 | 0 | 0 | 0 | 128 | stryker: exit 1: Error: Something went wrong in the initial test run / [91m03:48:11 (1825) ERROR DryRunExecutor[39m On |
| `c8e1bde575` | no_mutants | 0 | 0 | 0 | 0 | 0 | 2 | no changed non-test function, method or class |
| `a62f695b4e` | no_mutants | 0 | 0 | 0 | 0 | 0 | 6 | no changed non-test function, method or class |
| `8fbfc14d42` | failed | 0 | 0 | 0 | 0 | 0 | 0 | stryker: exit 1: ConfigError: Please correct this configuration error and try again. / [91m03:53:13 (3580) ERROR Option |
| `4913802895` | failed | 0 | 0 | 0 | 0 | 0 | 26 | stryker: exit 1: Error: Something went wrong in the initial test run / [91m03:55:05 (5077) ERROR DryRunExecutor[39m On |
| `29e80d9f79` | failed | 0 | 0 | 0 | 0 | 0 | 27 | stryker: exit 1: Error: Something went wrong in the initial test run / [91m03:56:31 (6485) ERROR DryRunExecutor[39m On |
| `0da5ce88fc` | no_mutants | 0 | 0 | 0 | 0 | 0 | 2 | no changed non-test function, method or class |
| `4731c07216` | no_mutants | 0 | 0 | 0 | 0 | 0 | 0 | no changed non-test function, method or class |

## Failures

- None.

## Methodology

- A PR is a first-parent commit; its base is the commit before it on the line. Predictions use only the base snapshot, the diff and history strictly before the base (hard rule 5; leakage-tested).
- Every method ranks distinct TS/JS files; all are compared at the same k. Baselines: changed files (by lines changed); directory proximity; co-change partners (as of the base, by confidence then support); static impact (by depth). AHAL: the B4 report graph in rank order.
- Labels: files touched by later fixes attributed to the PR (SZZ, keyword tiers), and by reverts / hotfixes within 14 days. See ADR 0015 and `evaluation/preregistration.md`.
- Replayed with `ahal backtest --repo tanstack-query --prs 100 --mutation 10`.

