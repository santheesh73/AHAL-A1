-- Backtest runs (B5, ADR 0015). Applied inside `tenant_<installation>` like 0000. What E14 `/accuracy` serves (B7):
-- the run's `Backtest` object plus per-method summaries. Only metrics, hashes and identities — no source text.

CREATE TABLE backtest_runs (
  id text PRIMARY KEY CHECK (id ~ '^bt_[0-9A-HJKMNP-TV-Z]{10,26}$'),
  repo_id text NOT NULL REFERENCES repos (id) ON DELETE CASCADE,
  -- sha256 of evaluation/preregistration.md at run time.
  prereg_hash text NOT NULL CHECK (prereg_hash ~ '^sha256:[0-9a-f]{64}$'),
  -- Official runs need a frozen, hash-locked preregistration; everything else is exploratory.
  official boolean NOT NULL,
  status text NOT NULL CHECK (status IN ('running', 'completed', 'failed')),
  label_tiers text[] NOT NULL,
  pr_count integer NOT NULL CHECK (pr_count >= 0),
  -- The E14 `Backtest` object (methods, recall curve, test selection).
  metrics jsonb NOT NULL,
  -- Per-method summaries: beyond-the-diff, per tier, stop rule.
  baselines jsonb NOT NULL,
  report_url text,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'completed') = (completed_at IS NOT NULL))
);
CREATE INDEX backtest_runs_repo_idx ON backtest_runs (repo_id, official, completed_at DESC);
