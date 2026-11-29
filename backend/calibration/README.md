# backend/calibration (Python, uv)

Weekly job that refits AHAL's risk-score weights from prediction outcomes: pooled prior, per-repo
shrinkage, reliability curves and ECE, with versioned weights written back to Postgres.

**Milestone: B10.** In B0 this is a runnable skeleton (CLI stub + one test). No runtime dependencies yet;
scikit-learn and pandas arrive in B10.

```bash
uv sync                               # Python 3.12 + dev tools (pytest, ruff), pinned in uv.lock
uv run python -m ahal_calibration --help
pnpm calibration:test                 # uv run pytest && uv run ruff check .
```
