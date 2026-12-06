# Backtest: cal-com (EXPLORATORY)

> **Exploratory run.** The preregistration (`sha256:bf625a6b0c653f588365ec10a14a5f2015a14f8cb613c6c2d027b0077975b2e0`) is not frozen; these numbers are not an official result and may not be published as one.

Run `bt_6XPRPD2YAFVHHJ84JCBEWZ134N` · repository https://github.com/calcom/cal.com pinned at `ae027bb70e694e2d2c44569f398d6cbcee0389b1` · history mined to `ae027bb70e694e2d2c44569f398d6cbcee0389b1`.

## Setup

| | |
| --- | --- |
| Line | 14548 first-parent commits; evaluation window from position 10183 (last 30 %) to 2026-09-14 (60 days before the pin, 2026-11-13) |
| PRs | 3264 code-changing PRs in the window, 1459 with T2/T3 labels, 100 sampled (FNV order), 100 scored, 0 failed |
| Indexing | SCIP on, dependencies not installed |
| Labels | T2 (SZZ fixes) ∪ T3 (reverts / hotfixes ≤ 14 days); file level; CI failures not available offline |
| T1 | 0 PRs sampled for mutation (0 completed) |

## Results (primary: labels include the PR’s own files)

Macro average over 100 PRs. R@k = recall at k files, P@k = precision at k (percent).

| Method | R@5 | R@10 | R@25 | R@50 | R@100 | P@10 | P@25 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **ahal** | 27.0 | 31.1 | 36.8 | 39.3 | 40.3 | 15.6 | 9.0 |
| changed_files | 27.0 | 30.0 | 32.3 | 32.5 | 32.5 | 14.6 | 7.1 |
| directory | 29.0 | 34.0 | 39.1 | 42.9 | 46.5 | 17.7 | 9.4 |
| cochange | 29.8 | 34.8 | 40.7 | 45.6 | 50.7 | 19.6 | 11.0 |
| static | 27.2 | 31.4 | 35.4 | 36.5 | 37.4 | 16.1 | 8.3 |

**Stop rule** (AHAL recall@25 ≥ co-change + 5 points): AHAL 36.8, co-change 40.7, margin -3.9 points → **not met (triggered)**.

## Beyond the diff (labels and rankings without the PR’s changed files)

84 PRs have labels outside their own diff.

| Method | R@5 | R@10 | R@25 | R@50 | R@100 | P@10 | P@25 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **ahal** | 4.9 | 7.7 | 9.7 | 12.0 | 12.9 | 5.7 | 3.6 |
| changed_files | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 |
| directory | 4.9 | 7.3 | 12.9 | 17.9 | 21.9 | 5.0 | 4.0 |
| cochange | 7.5 | 10.5 | 16.0 | 21.8 | 28.6 | 9.2 | 6.0 |
| static | 1.9 | 4.3 | 6.1 | 7.2 | 8.2 | 3.8 | 2.1 |

## Where AHAL loses

- Primary recall@5: AHAL 27.0 loses to cochange 29.8, directory 29.0, static 27.2, changed_files 27.0.
- Primary recall@10: AHAL 31.1 loses to cochange 34.8, directory 34.0, static 31.4.
- Primary recall@25: AHAL 36.8 loses to cochange 40.7, directory 39.1.
- Primary recall@50: AHAL 39.3 loses to cochange 45.6, directory 42.9.
- Primary recall@100: AHAL 40.3 loses to cochange 50.7, directory 46.5.
- Primary precision@10: AHAL 15.6 loses to cochange 19.6, directory 17.7, static 16.1.
- Primary precision@25: AHAL 9.0 loses to cochange 11.0, directory 9.4.
- Beyond the diff recall@5: AHAL 4.9 loses to cochange 7.5.
- Beyond the diff recall@10: AHAL 7.7 loses to cochange 10.5.
- Beyond the diff recall@25: AHAL 9.7 loses to cochange 16.0, directory 12.9.
- Beyond the diff recall@50: AHAL 12.0 loses to cochange 21.8, directory 17.9.
- Beyond the diff recall@100: AHAL 12.9 loses to cochange 28.6, directory 21.9.
- Beyond the diff precision@10: AHAL 5.7 loses to cochange 9.2.
- Beyond the diff precision@25: AHAL 3.6 loses to cochange 6.0, directory 4.0.

## Per tier

### T2 — SZZ fixes (72 PRs)

| Method | R@5 | R@10 | R@25 | R@50 | R@100 | P@10 | P@25 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **ahal** | 29.7 | 34.5 | 39.8 | 42.0 | 42.8 | 14.0 | 8.7 |
| changed_files | 30.1 | 33.9 | 36.2 | 36.4 | 36.4 | 14.2 | 7.0 |
| directory | 32.4 | 38.0 | 41.5 | 43.0 | 46.2 | 16.8 | 8.7 |
| cochange | 31.9 | 36.6 | 42.0 | 45.3 | 48.3 | 17.5 | 9.7 |
| static | 30.4 | 34.9 | 39.4 | 40.5 | 41.0 | 15.7 | 8.2 |

### T3 — reverts and hotfixes within 14 days (66 PRs)

| Method | R@5 | R@10 | R@25 | R@50 | R@100 | P@10 | P@25 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **ahal** | 32.8 | 36.7 | 42.3 | 45.7 | 48.7 | 14.2 | 7.1 |
| changed_files | 33.7 | 37.1 | 40.6 | 40.8 | 40.8 | 12.4 | 5.6 |
| directory | 37.2 | 43.6 | 50.6 | 55.1 | 58.7 | 16.7 | 8.2 |
| cochange | 37.1 | 44.9 | 51.7 | 56.4 | 62.4 | 17.6 | 9.2 |
| static | 33.7 | 38.2 | 42.6 | 43.6 | 45.1 | 13.0 | 6.4 |

### T1 — mutation (0 PRs)

No T1 test labels (no PR completed mutation with a killed mutant).

## Failures

- None.

## Methodology

- A PR is a first-parent commit; its base is the commit before it on the line. Predictions use only the base snapshot, the diff and history strictly before the base (hard rule 5; leakage-tested).
- Every method ranks distinct TS/JS files; all are compared at the same k. Baselines: changed files (by lines changed); directory proximity; co-change partners (as of the base, by confidence then support); static impact (by depth). AHAL: the B4 report graph in rank order.
- Labels: files touched by later fixes attributed to the PR (SZZ, keyword tiers), and by reverts / hotfixes within 14 days. See ADR 0015 and `evaluation/preregistration.md`.
- Replayed with `ahal backtest --repo cal-com --prs 100`.

