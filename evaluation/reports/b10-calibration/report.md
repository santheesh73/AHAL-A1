# B10 calibration run

Input: 900 rows from cal-com, tanstack-query, trpc (sha256 `9d563ddc0972af4e…`). Fit on the `fit` split; every number below is on the held-out `evaluation` split, measured on core's own score (rounded, 0 without signal).

Target: ECE ≤ 0.05 on at least 50 held-out rows. Interval: 95 % bootstrap.

| Weights | Held-out n | Positives | ECE | 95 % interval | Calibrated |
| --- | ---: | ---: | ---: | --- | --- |
| v0-handset (today) | 270 | 101 | 13.1 % | 10.8 % to 19.8 % | no |
| `pooled-21d505d8` | 270 | 101 | 15.7 % | 12.8 % to 22.1 % | no |
| `repo-cal-com-21d505d8` | 90 | 42 | 14.0 % | 12.4 % to 26.1 % | no |
| `repo-tanstack-query-21d505d8` | 90 | 12 | 25.6 % | 21.4 % to 32.4 % | no |
| `repo-trpc-21d505d8` | 90 | 47 | 22.2 % | 15.1 % to 30.1 % | no |

Pooled weights per repository (held out):

| Repo | n | Positives | ECE |
| --- | ---: | ---: | ---: |
| cal-com | 90 | 42 | 12.8 % |
| tanstack-query | 90 | 12 | 24.9 % |
| trpc | 90 | 47 | 23.2 % |

## Coefficients

| Weights | β₀ | fan_in | depth | public_surface | test_gap | history | uncertainty | size |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | 
| v0-handset | -3 | 1.2 | 0.8 | 1.5 | 1 | 1.2 | 0.6 | 0.7 |
| `pooled-21d505d8` | -3.022 | 0.722 | 0.000 | 0.214 | 0.516 | 1.670 | 0.932 | 1.855 |
| `repo-cal-com-21d505d8` | -2.886 | 0.548 | 0.000 | 0.078 | 0.620 | 1.842 | 0.827 | 2.108 |
| `repo-tanstack-query-21d505d8` | -3.051 | 0.830 | 0.136 | 0.144 | 0.484 | 1.649 | 0.892 | 1.977 |
| `repo-trpc-21d505d8` | -3.318 | 0.736 | 0.000 | 0.382 | 0.442 | 1.938 | 0.864 | 1.915 |

## Reliability: `v0-handset`

| Bin | n | Predicted range | Mean predicted | Observed |
| ---: | ---: | --- | ---: | ---: |
| 1 | 27 | 6.0 % to 13.0 % | 10.9 % | 7.4 % |
| 2 | 27 | 13.0 % to 18.0 % | 14.8 % | 18.5 % |
| 3 | 27 | 18.0 % to 23.0 % | 20.2 % | 18.5 % |
| 4 | 27 | 23.0 % to 31.0 % | 26.9 % | 29.6 % |
| 5 | 27 | 31.0 % to 46.0 % | 38.7 % | 37.0 % |
| 6 | 27 | 47.0 % to 60.0 % | 53.3 % | 22.2 % |
| 7 | 27 | 61.0 % to 74.0 % | 66.0 % | 33.3 % |
| 8 | 27 | 75.0 % to 83.0 % | 79.1 % | 51.9 % |
| 9 | 27 | 84.0 % to 92.0 % | 88.0 % | 74.1 % |
| 10 | 27 | 92.0 % to 97.0 % | 94.2 % | 81.5 % |

## Reliability: `pooled-21d505d8`

| Bin | n | Predicted range | Mean predicted | Observed |
| ---: | ---: | --- | ---: | ---: |
| 1 | 27 | 8.0 % to 23.0 % | 16.2 % | 29.6 % |
| 2 | 27 | 23.0 % to 30.0 % | 26.6 % | 7.4 % |
| 3 | 27 | 31.0 % to 37.0 % | 34.1 % | 14.8 % |
| 4 | 27 | 38.0 % to 43.0 % | 40.2 % | 25.9 % |
| 5 | 27 | 44.0 % to 49.0 % | 46.0 % | 11.1 % |
| 6 | 27 | 50.0 % to 56.0 % | 53.0 % | 33.3 % |
| 7 | 27 | 57.0 % to 64.0 % | 60.7 % | 44.4 % |
| 8 | 27 | 64.0 % to 71.0 % | 66.7 % | 48.1 % |
| 9 | 27 | 71.0 % to 81.0 % | 75.2 % | 74.1 % |
| 10 | 27 | 82.0 % to 92.0 % | 85.7 % | 85.2 % |

## Reliability: `repo-cal-com-21d505d8`

| Bin | n | Predicted range | Mean predicted | Observed |
| ---: | ---: | --- | ---: | ---: |
| 1 | 9 | 12.0 % to 31.0 % | 21.9 % | 22.2 % |
| 2 | 9 | 32.0 % to 42.0 % | 38.9 % | 11.1 % |
| 3 | 9 | 42.0 % to 49.0 % | 45.4 % | 11.1 % |
| 4 | 9 | 49.0 % to 55.0 % | 51.9 % | 33.3 % |
| 5 | 9 | 55.0 % to 62.0 % | 58.6 % | 55.6 % |
| 6 | 9 | 63.0 % to 67.0 % | 64.9 % | 55.6 % |
| 7 | 9 | 68.0 % to 75.0 % | 71.3 % | 66.7 % |
| 8 | 9 | 75.0 % to 80.0 % | 77.3 % | 55.6 % |
| 9 | 9 | 80.0 % to 88.0 % | 84.9 % | 66.7 % |
| 10 | 9 | 89.0 % to 93.0 % | 91.0 % | 88.9 % |

## Reliability: `repo-tanstack-query-21d505d8`

| Bin | n | Predicted range | Mean predicted | Observed |
| ---: | ---: | --- | ---: | ---: |
| 1 | 9 | 8.0 % to 21.0 % | 15.4 % | 0.0 % |
| 2 | 9 | 22.0 % to 25.0 % | 23.4 % | 0.0 % |
| 3 | 9 | 25.0 % to 29.0 % | 26.9 % | 11.1 % |
| 4 | 9 | 29.0 % to 33.0 % | 31.1 % | 0.0 % |
| 5 | 9 | 33.0 % to 37.0 % | 35.7 % | 22.2 % |
| 6 | 9 | 39.0 % to 41.0 % | 39.7 % | 22.2 % |
| 7 | 9 | 41.0 % to 44.0 % | 42.4 % | 33.3 % |
| 8 | 9 | 45.0 % to 54.0 % | 48.3 % | 0.0 % |
| 9 | 9 | 55.0 % to 62.0 % | 57.6 % | 0.0 % |
| 10 | 9 | 62.0 % to 80.0 % | 68.8 % | 44.4 % |

## Reliability: `repo-trpc-21d505d8`

| Bin | n | Predicted range | Mean predicted | Observed |
| ---: | ---: | --- | ---: | ---: |
| 1 | 9 | 7.0 % to 17.0 % | 11.8 % | 77.8 % |
| 2 | 9 | 18.0 % to 28.0 % | 24.3 % | 11.1 % |
| 3 | 9 | 28.0 % to 39.0 % | 34.4 % | 11.1 % |
| 4 | 9 | 40.0 % to 45.0 % | 43.3 % | 33.3 % |
| 5 | 9 | 46.0 % to 54.0 % | 50.9 % | 22.2 % |
| 6 | 9 | 55.0 % to 61.0 % | 58.3 % | 44.4 % |
| 7 | 9 | 61.0 % to 65.0 % | 63.0 % | 44.4 % |
| 8 | 9 | 65.0 % to 73.0 % | 68.2 % | 77.8 % |
| 9 | 9 | 73.0 % to 81.0 % | 77.2 % | 100.0 % |
| 10 | 9 | 82.0 % to 86.0 % | 83.9 % | 100.0 % |

## Gap analysis: why ECE ≤ 0.05 is not met

**Result.** Held-out ECE is 15.7 % for the pooled fit and 14.0–25.6 % per repository, against the 5 % target. The
hand-set v0 weights score 13.1 % on the same rows. **Nothing is calibrated**, so nothing is activated: production keeps
`v0-handset` with `calibrated: false`, which is what the contract says until a curve passes.

**Main cause: the labels are not stationary between the fit and evaluation periods.**

| Repo | Fit positives | Held-out positives | SZZ-labelled (fit → held out) | Hotfix-labelled (fit → held out) |
| --- | ---: | ---: | ---: | ---: |
| cal-com | 61 % | 47 % | 50 % → 34 % | 38 % → 26 % |
| tanstack-query | 46 % | 13 % | 39 % → 9 % | 24 % → 6 % |
| trpc | 50 % | 52 % | 44 % → 42 % | 18 % → 24 % |

- **Right-censoring of SZZ labels.** The SZZ label counts a later bug fix at any time before the pinned commit, so the
  oldest (fit) PRs had years to collect one while the newest (held-out) PRs had months. Hotfix and revert labels use
  a fixed 14-day horizon, but SZZ does not.
- **Real drift.** tanstack-query's hotfix rate, which has a fixed horizon, also fell (24 % → 6 %). The held-out period
  is calmer. Its v0 score also fell (39.5 → 27.4), so part of this drift is visible to the model.
- **Consequence.** A model fitted to a 46–61 % base rate over-predicts on a 13–52 % one. The reliability tables show
  it: the pooled fit predicts 26–46 % in bins that observe 7–26 %.
- **Sample size.** 90 held-out PRs per repository gives 9 PRs per bin. The bootstrap intervals are 10–17 points wide,
  so even a well-calibrated model would often miss 5 % per repository. The pooled 270 rows are a fairer test, and it
  misses that too.

**What would close it (follow-ups, owner decides):**

1. **A fixed label horizon for SZZ** (for example a fix within 90 days of merge), the same for every PR, so old and
   new PRs are labelled alike. Changing the label definition changes the B5 preregistration's T2 tier, so it needs
   your approval. Then re-run the dataset (about 2 h on these 3 repositories).
2. **Live outcomes (B8 export) for per-repository refits.** Their windows are closed and equally long by
   construction (`convert-outcomes`), which removes the censoring.
3. **A recency-weighted or rolling fit** if drift remains after (1). The fitter currently weights all fit rows
   equally.

**What this run does prove.**
- The pipeline works end to end on real data: 900 PRs analysed as of their base commits with SCIP, 0 failures; a
  deterministic fit; held-out evaluation only; publish to `calibration_runs` with `calibrated` re-derived.
- The fitted weights agree on direction across the three repositories:
  - `history` and `size` matter most (1.6–2.1);
  - `depth` adds nothing beyond fan-in (0);
  - `public_surface` matters far less than v0 assumed (0.08–0.38 against 1.5).

  That is useful input for a hand-set v0.1, but not a calibration claim.

**Data.** The 900 rows (sha256 `9d563ddc0972af4e…`) are derived from public repositories at the pins in
`evaluation/repos.yaml`. They stay in the build scratchpad and are re-creatable with
`ahal backtest --calibration --prs 300` per repository.
