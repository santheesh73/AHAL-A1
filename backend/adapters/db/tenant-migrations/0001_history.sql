-- History mining (B3, ADR 0012/0013). Applied inside `tenant_<installation>` like 0000.
-- No commit messages, no author identities, no source text: only SHAs, times, paths, counts and flags.
-- Every read of these tables takes an explicit `asOf` (hard rule 5); see @ahal/history store.

ALTER TABLE repos ADD COLUMN backfill_status text NOT NULL DEFAULT 'none'
  CHECK (backfill_status IN ('none', 'running', 'done', 'failed'));

-- Mined commits of the default branch's first-parent line. Commits registered by the graph store (0000) may have
-- no history columns (seq IS NULL) until they are mined.
ALTER TABLE commits
  ADD COLUMN seq integer CHECK (seq >= 0),
  ADD COLUMN parent_shas text[],
  ADD COLUMN authored_at timestamptz,
  ADD COLUMN is_bot boolean,
  ADD COLUMN is_mass boolean,
  ADD COLUMN excluded_reason text
    CHECK (excluded_reason IN ('bot', 'mass', 'whitespace_only', 'no_counted_files')),
  -- PR number from the subject (`(#n)` squash, `Merge pull request #n`).
  ADD COLUMN pr_number integer,
  -- PR found through GitHub for a bug-inducing commit without one in its subject (SZZ step 4; cache across runs).
  ADD COLUMN github_pr integer,
  ADD COLUMN is_revert boolean,
  ADD COLUMN reverts_sha text,
  ADD COLUMN fix_tier text CHECK (fix_tier IN ('linked_issue', 'referenced_issue', 'keyword')),
  ADD CONSTRAINT commits_mined_complete CHECK (seq IS NULL OR (committed_at IS NOT NULL
    AND parent_shas IS NOT NULL AND authored_at IS NOT NULL AND is_bot IS NOT NULL
    AND is_mass IS NOT NULL AND is_revert IS NOT NULL));
CREATE UNIQUE INDEX commits_repo_seq_idx ON commits (repo_id, seq) WHERE seq IS NOT NULL;
CREATE INDEX commits_repo_time_idx ON commits (repo_id, committed_at) WHERE seq IS NOT NULL;

-- Files of each mined commit (source for co-change and per-file history at any cutoff).
CREATE TABLE commit_files (
  repo_id text NOT NULL,
  sha text NOT NULL,
  path text NOT NULL,
  old_path text,
  change char(1) NOT NULL CHECK (change IN ('A', 'M', 'D', 'R', 'C', 'T')),
  -- NULL for binary files.
  added integer CHECK (added >= 0),
  deleted integer CHECK (deleted >= 0),
  whitespace_only boolean NOT NULL,
  -- Matched an exclude glob (lockfile, generated).
  excluded boolean NOT NULL,
  -- Counts for mining: not excluded, not whitespace-only, and the commit itself is not excluded.
  counted boolean NOT NULL,
  PRIMARY KEY (repo_id, sha, path),
  FOREIGN KEY (repo_id, sha) REFERENCES commits (repo_id, sha) ON DELETE CASCADE
);
CREATE INDEX commit_files_path_idx ON commit_files (repo_id, path);

-- Co-change pairs over the 24-month window ending at (and including) the mined head: a dashboard read model.
-- Predictions never read this table; they recompute from commit_files at their own cutoff.
CREATE TABLE cochange_pairs (
  repo_id text NOT NULL REFERENCES repos (id) ON DELETE CASCADE,
  window_end_sha text NOT NULL,
  file_a text NOT NULL,
  file_b text NOT NULL,
  support integer NOT NULL CHECK (support > 0),
  commits_a integer NOT NULL CHECK (commits_a >= support),
  confidence double precision NOT NULL CHECK (confidence > 0 AND confidence <= 1),
  PRIMARY KEY (repo_id, window_end_sha, file_a, file_b)
);

-- Fix → bug-inducing commit links. `known_at` = when the link became knowable (fix commit time, or the bug label's
-- application time when later): a read at `asOf` uses only links with known_at < asOf.timestamp.
CREATE TABLE bug_links (
  repo_id text NOT NULL,
  fix_sha text NOT NULL,
  inducing_sha text NOT NULL,
  method text NOT NULL CHECK (method IN ('szz', 'revert', 'hotfix')),
  confidence text NOT NULL CHECK (confidence IN ('high', 'medium', 'low')),
  files text[] NOT NULL,
  issue_numbers integer[] NOT NULL DEFAULT '{}',
  known_at timestamptz NOT NULL,
  PRIMARY KEY (repo_id, fix_sha, inducing_sha, method),
  FOREIGN KEY (repo_id, fix_sha) REFERENCES commits (repo_id, sha) ON DELETE CASCADE,
  CHECK (fix_sha <> inducing_sha)
);
CREATE INDEX bug_links_inducing_idx ON bug_links (repo_id, inducing_sha);

-- Mining watermark and last-run figures (one row per repository).
CREATE TABLE history_state (
  repo_id text PRIMARY KEY REFERENCES repos (id) ON DELETE CASCADE,
  head_sha text NOT NULL,
  head_seq integer NOT NULL CHECK (head_seq >= 0),
  -- Stage timings (ms) and counts of the last run, for observability.
  last_run jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
