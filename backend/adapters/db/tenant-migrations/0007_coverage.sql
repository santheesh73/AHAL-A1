-- B11 (ADR 0021): per-test line coverage uploaded by the coverage-recorder GitHub Action (S05). Repo-relative paths
-- and line numbers only, never source. Kept 12 months (data lifecycle, like CI data).
CREATE TABLE coverage_uploads (
  id text PRIMARY KEY CHECK (id ~ '^cov_[0-9A-HJKMNP-TV-Z]{10,26}$'),
  repo_id text NOT NULL REFERENCES repos (id),
  -- The default-branch commit the tests ran on (the OIDC token's sha claim).
  commit_sha text NOT NULL CHECK (commit_sha ~ '^[0-9a-f]{40}$'),
  runner text NOT NULL CHECK (runner IN ('vitest', 'jest')),
  -- The GitHub Actions run that uploaded it (OIDC run_id claim), for audit.
  run_id bigint,
  entries integer NOT NULL CHECK (entries >= 0),
  uploaded_at timestamptz NOT NULL
);
CREATE INDEX coverage_uploads_repo_idx ON coverage_uploads (repo_id, uploaded_at DESC);

-- One row per (test file, source file): `ranges` is the flat list [start1, end1, start2, end2, …] of 1-based,
-- inclusive, sorted, non-overlapping executed line ranges.
CREATE TABLE coverage_entries (
  upload_id text NOT NULL REFERENCES coverage_uploads (id) ON DELETE CASCADE,
  test_file text NOT NULL,
  file text NOT NULL,
  ranges integer[] NOT NULL CHECK (cardinality(ranges) >= 2 AND cardinality(ranges) % 2 = 0),
  PRIMARY KEY (upload_id, file, test_file)
);
