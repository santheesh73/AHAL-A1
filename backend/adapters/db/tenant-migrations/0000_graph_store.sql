-- Per-tenant graph store (ADR 0010). Applied inside `tenant_<installation>` by migrateTenant(); every object is
-- unqualified and resolves through `SET LOCAL search_path TO tenant_<id>, public`.
-- No source text is stored: only symbol IDs, names, paths, line ranges, edge facts and hashes (hard rule 9).

CREATE TABLE repos (
  id text PRIMARY KEY,
  full_name text NOT NULL UNIQUE,
  default_branch text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Minimal commit registry (B3 extends it with history columns).
CREATE TABLE commits (
  repo_id text NOT NULL REFERENCES repos (id) ON DELETE CASCADE,
  sha text NOT NULL,
  committed_at timestamptz,
  PRIMARY KEY (repo_id, sha)
);

-- A snapshot is either full (chain_depth = 0) or a delta on `base_snapshot_id`; its rows in `symbols` / `edges`
-- carry an `op` accordingly. `loadSnapshot` replays the chain from the full snapshot.
CREATE TABLE graph_snapshots (
  id bigserial PRIMARY KEY,
  repo_id text NOT NULL REFERENCES repos (id) ON DELETE CASCADE,
  commit_sha text NOT NULL,
  base_snapshot_id bigint REFERENCES graph_snapshots (id) ON DELETE RESTRICT,
  chain_depth integer NOT NULL DEFAULT 0 CHECK (chain_depth >= 0),
  -- Totals of the reconstructed snapshot (not of the delta rows).
  symbol_count integer NOT NULL CHECK (symbol_count >= 0),
  edge_count integer NOT NULL CHECK (edge_count >= 0),
  unresolved_count integer NOT NULL CHECK (unresolved_count >= 0),
  -- sha256 (hex) of the canonical snapshot bytes, computed by the caller.
  snapshot_hash text NOT NULL CHECK (snapshot_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (repo_id, commit_sha),
  CHECK ((base_snapshot_id IS NULL) = (chain_depth = 0))
);
CREATE INDEX graph_snapshots_base_idx ON graph_snapshots (base_snapshot_id);

CREATE TABLE symbols (
  snapshot_id bigint NOT NULL REFERENCES graph_snapshots (id) ON DELETE CASCADE,
  symbol_id text NOT NULL,
  op text NOT NULL DEFAULT 'add' CHECK (op IN ('add', 'update', 'remove')),
  -- NULL for op = 'remove'.
  name text,
  kind text,
  file text,
  line_start integer,
  line_end integer,
  is_exported boolean,
  is_test boolean,
  PRIMARY KEY (snapshot_id, symbol_id),
  CHECK (op = 'remove' OR (name IS NOT NULL AND kind IS NOT NULL AND file IS NOT NULL
    AND line_start IS NOT NULL AND line_end IS NOT NULL AND is_exported IS NOT NULL AND is_test IS NOT NULL))
);
CREATE INDEX symbols_snapshot_file_idx ON symbols (snapshot_id, file);

CREATE TABLE edges (
  snapshot_id bigint NOT NULL REFERENCES graph_snapshots (id) ON DELETE CASCADE,
  src_symbol text NOT NULL,
  -- NULL for an UNRESOLVED edge (kept for visibility, never traversed).
  dst_symbol text,
  kind text NOT NULL,
  resolution text NOT NULL,
  reason text,
  line integer NOT NULL,
  op text NOT NULL DEFAULT 'add' CHECK (op IN ('add', 'remove')),
  CHECK ((resolution = 'UNRESOLVED') = (dst_symbol IS NULL))
);
-- Edge identity inside one snapshot (what core-graph's edgeKey encodes).
CREATE UNIQUE INDEX edges_identity_idx ON edges (
  snapshot_id, src_symbol, kind, (coalesce(dst_symbol, '')), line, resolution, (coalesce(reason, ''))
);
-- Reverse traversal: who depends on a symbol.
CREATE INDEX edges_snapshot_dst_idx ON edges (snapshot_id, dst_symbol);
