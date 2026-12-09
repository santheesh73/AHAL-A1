-- B8 outcome tracker (ADR 0018): GitHub Actions results, and what happened after a PR merged. Identifiers, times and
-- conclusions only: no logs, test output, messages or stack traces (they can quote source).

ALTER TABLE pull_requests
  -- pull_request.merge_commit_sha when merged: the commit the merge put on the base branch.
  ADD COLUMN merge_commit_sha text CHECK (merge_commit_sha ~ '^[0-9a-f]{40}$');

-- One row per workflow run; a re-run (higher attempt) replaces the earlier attempt's row and its jobs and tests.
CREATE TABLE ci_runs (
  id bigint PRIMARY KEY,
  repo_id text NOT NULL REFERENCES repos (id),
  workflow_name text NOT NULL,
  head_sha text NOT NULL CHECK (head_sha ~ '^[0-9a-f]{40}$'),
  head_branch text,
  event text NOT NULL,
  attempt integer NOT NULL CHECK (attempt >= 1),
  -- GitHub's conclusion (success, failure, cancelled, timed_out, skipped, neutral, action_required, stale,
  -- startup_failure); null only if GitHub reported none.
  conclusion text,
  -- Run on the repository's default branch (post-merge CI) rather than a pull request's head.
  on_default_branch boolean NOT NULL,
  pr_numbers integer[] NOT NULL DEFAULT '{}',
  started_at timestamptz,
  completed_at timestamptz,
  duration_ms bigint CHECK (duration_ms >= 0),
  -- What became of the run's JUnit reports: none found, parsed, artifacts expired, over the size limits, unreadable.
  tests_status text NOT NULL CHECK (tests_status IN ('none', 'parsed', 'expired', 'too_large', 'error')),
  ingested_at timestamptz NOT NULL
);
CREATE INDEX ci_runs_head_idx ON ci_runs (repo_id, head_sha);
CREATE INDEX ci_runs_default_completed_idx ON ci_runs (repo_id, completed_at) WHERE on_default_branch;

CREATE TABLE ci_jobs (
  id bigint PRIMARY KEY,
  run_id bigint NOT NULL REFERENCES ci_runs (id) ON DELETE CASCADE,
  name text NOT NULL,
  conclusion text,
  started_at timestamptz,
  completed_at timestamptz,
  duration_ms bigint CHECK (duration_ms >= 0)
);
CREATE INDEX ci_jobs_run_idx ON ci_jobs (run_id);

-- One row per JUnit test case of a run. `file` is the repo-relative test file when the report names one.
CREATE TABLE ci_tests (
  run_id bigint NOT NULL REFERENCES ci_runs (id) ON DELETE CASCADE,
  ord integer NOT NULL CHECK (ord >= 0),
  repo_id text NOT NULL REFERENCES repos (id),
  file text,
  suite text NOT NULL,
  name text NOT NULL,
  status text NOT NULL CHECK (status IN ('passed', 'failed', 'error', 'skipped')),
  duration_ms bigint NOT NULL CHECK (duration_ms >= 0),
  PRIMARY KEY (run_id, ord)
);
CREATE INDEX ci_tests_repo_file_idx ON ci_tests (repo_id, file) WHERE file IS NOT NULL;

-- The 14-day outcome window of a merged PR, for the prediction of its last analysed head. Closed only when the data
-- for the window is complete (history mined past closes_at); the daily completeness check reports overdue windows.
CREATE TABLE outcome_windows (
  prediction_id text PRIMARY KEY REFERENCES predictions (id),
  pr_id text NOT NULL UNIQUE REFERENCES pull_requests (id),
  merge_sha text NOT NULL CHECK (merge_sha ~ '^[0-9a-f]{40}$'),
  merged_at timestamptz NOT NULL,
  closes_at timestamptz NOT NULL,
  closed_at timestamptz,
  -- False when the PR's merged head was never analysed and the window belongs to an earlier head's prediction.
  head_matches boolean NOT NULL,
  -- Why an open window past closes_at cannot close yet (shown by the completeness check); null once closed.
  pending_reason text,
  CHECK (closes_at > merged_at)
);
CREATE INDEX outcome_windows_open_idx ON outcome_windows (closes_at) WHERE closed_at IS NULL;

-- What happened, per window: CI failures (on the predicted head, or on the merge commit and the next 10 default-
-- branch commits), and reverts, hotfixes and SZZ-attributed fixes of the PR's commits within the window. Derived:
-- re-linking a window replaces its rows.
CREATE TABLE outcomes (
  prediction_id text NOT NULL REFERENCES outcome_windows (prediction_id) ON DELETE CASCADE,
  type text NOT NULL CHECK (type IN ('ci_fail', 'revert', 'hotfix', 'szz', 'error')),
  phase text NOT NULL CHECK (phase IN ('pr_head', 'post_merge')),
  -- Workflow run ID (ci_fail) or fix commit SHA (revert, hotfix, szz).
  ref text NOT NULL,
  files text[] NOT NULL DEFAULT '{}',
  observed_at timestamptz NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}',
  PRIMARY KEY (prediction_id, type, ref)
);
