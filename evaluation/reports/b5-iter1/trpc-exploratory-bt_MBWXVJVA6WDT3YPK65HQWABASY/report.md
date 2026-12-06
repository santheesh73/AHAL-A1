# Backtest: trpc (EXPLORATORY)

> **Exploratory run.** The preregistration (`sha256:1cde1cec2fc484b5c548956913394076531a7eafdf12ca46d6a8bd4606bc766c`) is not frozen; these numbers are not an official result and may not be published as one.

Run `bt_MBWXVJVA6WDT3YPK65HQWABASY` · repository https://github.com/trpc/trpc pinned at `07180f3a07094649340d864db9f5cb4a22dfbe7b` · history mined to `07180f3a07094649340d864db9f5cb4a22dfbe7b`.

## Setup

| | |
| --- | --- |
| Line | 3803 first-parent commits; evaluation window from position 2662 (last 30 %) to 2026-09-29 (60 days before the pin, 2026-11-28) |
| PRs | 271 code-changing PRs in the window, 120 with T2/T3 labels, 100 sampled (FNV order), 100 scored, 0 failed |
| Indexing | SCIP on, dependencies not installed |
| Labels | T2 (SZZ fixes) ∪ T3 (reverts / hotfixes ≤ 14 days); file level; CI failures not available offline |
| T1 | 0 PRs sampled for mutation (0 completed) |

## Results (primary: labels include the PR’s own files)

Macro average over 100 PRs. R@k = recall at k files, P@k = precision at k (percent).

| Method | R@5 | R@10 | R@25 | R@50 | R@100 | P@10 | P@25 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **ahal** | 22.3 | 28.7 | 36.4 | 41.4 | 44.7 | 13.6 | 8.9 |
| changed_files | 29.0 | 32.4 | 34.9 | 35.2 | 35.4 | 17.8 | 8.5 |
| directory | 31.5 | 36.1 | 42.5 | 48.0 | 53.6 | 19.6 | 10.5 |
| cochange | 31.1 | 36.3 | 45.0 | 50.5 | 55.5 | 20.3 | 11.5 |
| static | 30.1 | 34.9 | 38.6 | 39.9 | 42.3 | 19.3 | 9.8 |

**Stop rule** (AHAL recall@25 ≥ co-change + 5 points): AHAL 36.4, co-change 45.0, margin -8.6 points → **not met (triggered)**.

## Beyond the diff (labels and rankings without the PR’s changed files)

88 PRs have labels outside their own diff.

| Method | R@5 | R@10 | R@25 | R@50 | R@100 | P@10 | P@25 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **ahal** | 5.5 | 7.6 | 10.8 | 12.8 | 15.7 | 3.5 | 2.5 |
| changed_files | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 |
| directory | 6.9 | 8.7 | 14.5 | 23.1 | 29.3 | 4.0 | 3.0 |
| cochange | 5.4 | 12.1 | 20.8 | 27.9 | 33.4 | 6.9 | 5.0 |
| static | 4.5 | 5.6 | 7.1 | 8.8 | 11.5 | 3.2 | 1.6 |

## Where AHAL loses

- Primary recall@5: AHAL 22.3 loses to directory 31.5, cochange 31.1, static 30.1, changed_files 29.0.
- Primary recall@10: AHAL 28.7 loses to cochange 36.3, directory 36.1, static 34.9, changed_files 32.4.
- Primary recall@25: AHAL 36.4 loses to cochange 45.0, directory 42.5, static 38.6.
- Primary recall@50: AHAL 41.4 loses to cochange 50.5, directory 48.0.
- Primary recall@100: AHAL 44.7 loses to cochange 55.5, directory 53.6.
- Primary precision@10: AHAL 13.6 loses to cochange 20.3, directory 19.6, static 19.3, changed_files 17.8.
- Primary precision@25: AHAL 8.9 loses to cochange 11.5, directory 10.5, static 9.8.
- Beyond the diff recall@5: AHAL 5.5 loses to directory 6.9.
- Beyond the diff recall@10: AHAL 7.6 loses to cochange 12.1, directory 8.7.
- Beyond the diff recall@25: AHAL 10.8 loses to cochange 20.8, directory 14.5.
- Beyond the diff recall@50: AHAL 12.8 loses to cochange 27.9, directory 23.1.
- Beyond the diff recall@100: AHAL 15.7 loses to cochange 33.4, directory 29.3.
- Beyond the diff precision@10: AHAL 3.5 loses to cochange 6.9, directory 4.0.
- Beyond the diff precision@25: AHAL 2.5 loses to cochange 5.0, directory 3.0.

## Per tier

### T2 — SZZ fixes (84 PRs)

| Method | R@5 | R@10 | R@25 | R@50 | R@100 | P@10 | P@25 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **ahal** | 23.2 | 30.7 | 40.1 | 45.3 | 48.6 | 14.2 | 9.2 |
| changed_files | 31.9 | 35.3 | 38.3 | 38.6 | 38.8 | 18.4 | 8.9 |
| directory | 33.6 | 38.4 | 44.7 | 50.0 | 55.8 | 20.1 | 10.7 |
| cochange | 34.2 | 39.6 | 47.4 | 52.9 | 58.0 | 20.8 | 11.6 |
| static | 33.5 | 38.5 | 42.9 | 44.1 | 46.4 | 20.2 | 10.2 |

### T3 — reverts and hotfixes within 14 days (52 PRs)

| Method | R@5 | R@10 | R@25 | R@50 | R@100 | P@10 | P@25 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **ahal** | 16.8 | 25.7 | 38.3 | 43.9 | 48.0 | 9.8 | 7.1 |
| changed_files | 27.8 | 33.3 | 37.2 | 37.2 | 37.2 | 15.0 | 7.3 |
| directory | 31.0 | 36.6 | 45.2 | 50.2 | 54.4 | 16.2 | 8.7 |
| cochange | 30.1 | 37.5 | 47.8 | 53.5 | 59.7 | 17.1 | 9.5 |
| static | 28.6 | 34.8 | 39.8 | 41.0 | 44.2 | 15.8 | 8.0 |

### T1 — mutation (0 PRs)

No T1 test labels (no PR completed mutation with a killed mutant).

## Failures

- None.

## Methodology

- A PR is a first-parent commit; its base is the commit before it on the line. Predictions use only the base snapshot, the diff and history strictly before the base (hard rule 5; leakage-tested).
- Every method ranks distinct TS/JS files; all are compared at the same k. Baselines: changed files (by lines changed); directory proximity; co-change partners (as of the base, by confidence then support); static impact (by depth). AHAL: the B4 report graph in rank order.
- Labels: files touched by later fixes attributed to the PR (SZZ, keyword tiers), and by reverts / hotfixes within 14 days. See ADR 0015 and `evaluation/preregistration.md`.
- Replayed with `ahal backtest --repo trpc --prs 100`.

