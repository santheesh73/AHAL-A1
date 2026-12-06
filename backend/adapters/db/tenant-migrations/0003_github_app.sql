-- B6 GitHub App (ADR 0016): repository settings and state, pull requests, analyses, and immutable predictions
-- with their graph payloads. Reports are stored as the contract's JSON (validated with Zod on the way in and out);
-- no source text is stored, only symbols, paths, SHAs and numbers.

ALTER TABLE repos
  ADD COLUMN github_repo_id bigint UNIQUE,
  -- Set when the repository is removed from the installation; no analysis runs while it is set.
  ADD COLUMN disabled_at timestamptz,
  -- Contract RepoSettings (mode, commentThreshold, …); NULL means the defaults.
  ADD COLUMN settings jsonb,
  -- First-parent commits on the default branch at the last backfill (< 500 → the low_history tier).
  ADD COLUMN commit_count integer;

-- Base snapshots stored by analyze-pr (B6: "ensure a base snapshot exists, building it if missing"). TRUE: built with
-- SCIP, which succeeded; FALSE: structural only; NULL: stored by a caller that did not say (the B2 CLI).
ALTER TABLE graph_snapshots ADD COLUMN semantic boolean;

CREATE TABLE pull_requests (
  id text PRIMARY KEY,
  repo_id text NOT NULL REFERENCES repos (id),
  number integer NOT NULL CHECK (number > 0),
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'merged', 'closed')),
  head_sha text NOT NULL,
  merged_at timestamptz,
  -- AHAL's one comment on the PR (edited in place), once posted.
  comment_id bigint,
  -- GitHub's pull_request.updated_at of the last event applied: state and head only move forward in GitHub's time,
  -- whatever order jobs run in.
  github_updated_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (repo_id, number)
);

-- One row per analysed head: the queued → running → completed/partial/over_budget/failed lifecycle (E08).
CREATE TABLE analyses (
  id bigserial PRIMARY KEY,
  pr_id text NOT NULL REFERENCES pull_requests (id),
  head_sha text NOT NULL,
  status text NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'partial', 'over_budget', 'failed', 'superseded')),
  check_run_id bigint,
  -- The queue job that created the check run: its retries (and a stalled job's restart) reuse the check.
  job_id text,
  -- The check run's conclusion once completed (neutral / action_required / skipped).
  conclusion text,
  -- Acknowledge of an action_required check (required_high mode); once only.
  acknowledged_by text,
  acknowledged_at timestamptz,
  prediction_id text,
  error text,
  timings jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (pr_id, head_sha)
);

-- Immutable: a prediction is never updated. Its ID derives from the PR and the report's inputHash, so re-analysing
-- the same inputs is an idempotent insert.
CREATE TABLE predictions (
  id text PRIMARY KEY,
  pr_id text NOT NULL REFERENCES pull_requests (id),
  head_sha text NOT NULL,
  input_hash text NOT NULL,
  weights_version text NOT NULL,
  score smallint NOT NULL CHECK (score BETWEEN 0 AND 100),
  band text NOT NULL CHECK (band IN ('low', 'medium', 'high')),
  report jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (pr_id, input_hash)
);
CREATE INDEX predictions_pr_created_idx ON predictions (pr_id, created_at DESC);

-- The E11 graph payload of a prediction, capped at 5,000 nodes.
CREATE TABLE prediction_graphs (
  prediction_id text PRIMARY KEY REFERENCES predictions (id),
  node_count integer NOT NULL CHECK (node_count BETWEEN 0 AND 5000),
  graph jsonb NOT NULL
);

-- Monthly analysis compute per repository, for the RepoSettings budget (over_budget status).
CREATE TABLE repo_usage (
  repo_id text NOT NULL REFERENCES repos (id),
  month date NOT NULL,
  compute_ms bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (repo_id, month)
);
