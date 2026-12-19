# backend/calibration (Python, uv)

Fits AHAL's risk-score weights from labelled outcomes (B10, [ADR 0020](../../docs/adr/0020-calibration-and-llm-summary.md)):
a pooled logistic fit, per-repository empirical-Bayes shrinkage towards it, and held-out reliability curves and ECE.
Only dependency: numpy (pinned in `uv.lock`).

```bash
uv sync                                   # Python 3.12 + numpy + dev tools (pytest, ruff)
pnpm calibration:test                     # uv run pytest && uv run ruff check .

# 1. Rows: a benchmark dataset (one JSON line per PR, analysed as of its base) …
node backend/apps/cli/dist/bin.js backtest --calibration --repo trpc --clone <full clone> --mined mined.json --prs 300 --out data/
# … or live outcomes (B8 export → rows; closed windows only)
node backend/apps/cli/dist/bin.js outcomes export --out outcomes.jsonl --closed-only
uv run ahal-calibration convert-outcomes --in outcomes.jsonl --out data/live.rows.jsonl

# 2. Fit on the `fit` split, evaluate on the held-out `evaluation` split only
uv run ahal-calibration fit --in data/trpc.rows.jsonl --in data/cal-com.rows.jsonl --out weights.json --report report.md
uv run ahal-calibration reliability --weights weights.json

# 3. Publish (DATABASE_URL); the worker picks up active weights within 5 minutes
node backend/apps/cli/dist/bin.js calibration publish --in weights.json [--activate] [--allow-uncalibrated]
# --activate only activates calibrated entries (ECE ≤ 0.05 on ≥ 50 held-out rows)
node backend/apps/cli/dist/bin.js calibration list
```

## Row format (v1, canonical JSONL)

`{v:1, repo, sha, split: "fit"|"evaluation", terms: {fan_in…size: normalized 0–1}, score, weightsVersion, label: 0|1,
labelSources: {szz, revert, hotfix}}`. A label of 1 means the change later needed a fix (an SZZ-attributed bug fix, a
revert or a hotfix) within the maturity window. The input digest (sha256 of the sorted canonical lines) names the
weights version, so the same rows give a byte-identical `weights.json`.

## The model

- **Score** = round(100 · sigmoid(β₀ + Σ βᵢ · normalizedᵢ)), 0 when no term has signal: core's own formula
  (`backend/core/risk`), evaluated exactly as core rounds it.
- **Fit:** Newton MAP logistic regression, flat prior on the intercept, ridge 1 on the term weights, term weights
  constrained ≥ 0 (a term may not lower risk).
- **Per repository** (≥ 50 positive fit rows): the MAP fit with a Gaussian prior centred on the pooled weights; the
  prior precision is estimated from the spread of the per-repository fits, with a variance floor of 0.25.
- **Reliability:** 10 equal-count bins on the held-out split; ECE = Σ nᵦ/N · |observed − predicted|, with a seeded
  1,000-resample bootstrap interval. `calibrated` = ECE ≤ 0.05 on ≥ 50 held-out rows.
