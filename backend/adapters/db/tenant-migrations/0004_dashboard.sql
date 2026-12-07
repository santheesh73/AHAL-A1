-- B7 dashboard API (ADR 0017): what the contract's Repo, PullRequestSummary and RepoSettings show that B6 did not
-- store, and the dismissals of E12/E13. Still no source text: titles, logins, URLs, reasons and a user's short note.

ALTER TABLE repos
  ADD COLUMN private boolean,
  -- The backfill's status is B3's backfill_status (none/running/done/failed → contract pending/running/completed/
  -- failed); these add what the dashboard shows about it.
  ADD COLUMN backfill_progress real CHECK (backfill_progress BETWEEN 0 AND 1),
  ADD COLUMN backfill_started_at timestamptz,
  ADD COLUMN backfill_completed_at timestamptz,
  ADD COLUMN backfill_error text,
  -- The newest pull request event (GitHub's updated_at) for the repository list's sort.
  ADD COLUMN last_activity_at timestamptz,
  ADD COLUMN settings_updated_at timestamptz,
  -- GitHub login of the user who last changed the settings (E16).
  ADD COLUMN settings_updated_by text;

ALTER TABLE pull_requests
  ADD COLUMN title text,
  ADD COLUMN html_url text,
  ADD COLUMN author_login text,
  ADD COLUMN author_avatar_url text,
  ADD COLUMN base_ref text;

-- E08's AnalysisSummary: startedAt is when the analysis started running (null while queued), completedAt when it
-- reached a final status.
ALTER TABLE analyses
  ADD COLUMN started_at timestamptz,
  ADD COLUMN completed_at timestamptz;

CREATE INDEX pull_requests_repo_updated_idx ON pull_requests (repo_id, github_updated_at DESC, id);
CREATE INDEX analyses_pr_idx ON analyses (pr_id, created_at DESC);
CREATE INDEX predictions_created_idx ON predictions (created_at);

-- "This prediction is wrong" for one affected item (E12). An undo (E13, within 24 h) sets undone_at; the row is kept
-- for the outcome export (B8). One live dismissal per user and item.
CREATE TABLE dismissals (
  id text PRIMARY KEY CHECK (id ~ '^dis_[0-9A-HJKMNP-TV-Z]{10,26}$'),
  prediction_id text NOT NULL REFERENCES predictions (id),
  item_id text NOT NULL,
  user_id text NOT NULL,
  reason text NOT NULL CHECK (reason IN ('dynamic_dispatch', 'test_only', 'generated_code', 'not_relevant', 'other')),
  note text CHECK (char_length(note) BETWEEN 1 AND 500),
  created_at timestamptz NOT NULL,
  undone_at timestamptz,
  CHECK (reason <> 'other' OR note IS NOT NULL)
);
CREATE UNIQUE INDEX dismissals_live_idx ON dismissals (prediction_id, item_id, user_id) WHERE undone_at IS NULL;
CREATE INDEX dismissals_created_idx ON dismissals (created_at);
