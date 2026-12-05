# ADR 0010 — Graph snapshots: delta chains in per-tenant schemas

- **Status:** Accepted
- **Date:** 2026-12-05
- **Milestone:** B2
- **Refines:** [ADR 0003](./0003-postgres-adjacency-graphs.md)

## Context

ADR 0003 chose Postgres adjacency tables, one schema per tenant, for the code graph. B2 has to make that concrete:
what a snapshot is, how consecutive snapshots of a repository avoid storing the whole graph again, how tenants
are isolated, and what must never be stored. A large repository has tens of thousands of edges (trpc: 8.7k symbols,
30k edges; cal.com about twice that), and a new snapshot is taken for every default-branch push.

## Decision

1. **Schema per tenant.** `createTenantSchema(installationId)` creates `tenant_<installation>` and applies the SQL
   files in `adapters/db/tenant-migrations/` inside it. `withTenant(client, installationId, fn)` runs `fn` in a
   transaction that starts with `SET LOCAL search_path TO tenant_<id>, public`. The name is validated before it is
   used and the setting is transaction-local, so a pooled connection never carries a tenant into the next job.
   A tenant whose schema does not exist is an error, not a silent fall-through to `public` (tested). Without a tenant
   scope the tenant tables do not exist (tested). `public` keeps only cross-tenant tables. Isolation is by
   `search_path` on one database role, i.e. by convention in the adapter; a role per tenant is a B9 hardening item.
2. **Snapshots are full or delta.** `graph_snapshots` has `base_snapshot_id` and `chain_depth`; a CHECK ties them
   together (`base IS NULL ⇔ depth = 0`). A *full* snapshot stores every symbol and edge with `op = 'add'`. A *delta*
   stores only the difference to its base: symbols and edges with `op = 'add' | 'update' | 'remove'`.
   `loadSnapshot` loads the full snapshot at the root of the chain and replays the deltas in order.
3. **Chains are capped at 20.** A snapshot whose base already sits at depth 20 is written as a new full snapshot.
   Loading therefore reads at most 21 snapshots. The cap bounds load time, not size. The number is a default, not a
   tuned value (the constant `MAX_DELTA_CHAIN`); the integration test checks that a delta has fewer rows than its
   full snapshot and that the chain restarts at the cap.
4. **Byte-exact round trip.** The graph model has one canonical form (`normalizeSnapshot`: symbols and edges sorted
   by code-unit order, duplicates removed; `canonicalJson`: sorted keys). `graph_snapshots.snapshot_hash` is the
   sha256 of the canonical bytes of the *reconstructed* snapshot, computed by the adapter (core stays free of
   crypto). `loadSnapshot` recomputes it and throws `corrupt` on a mismatch, so a damaged or tampered delta chain is
   never returned as a graph. The integration test stores a full snapshot and three deltas and compares canonical
   bytes of each load with its source.
5. **UNRESOLVED edges are rows.** An UNRESOLVED edge has `dst_symbol = NULL` and a `reason`; a CHECK enforces
   `resolution = 'UNRESOLVED' ⇔ dst IS NULL`. They are stored, counted (`unresolved_count`) and shown, never traversed
   (ADR 0011).
6. **No source text.** Tenant tables hold symbol IDs, names, kinds, paths, line ranges, edge facts and hashes only
   (hard rule 9 of the kickoff). A test asserts that no column name suggests text, body or snippet.
7. **Indexes.** `edges (snapshot_id, dst_symbol)` for reverse traversal, a unique identity index on edges
   (`snapshot_id, src, kind, coalesce(dst,''), line, resolution, coalesce(reason,'')`), and `symbols (snapshot_id, file)`
   for diff-to-symbol lookups.

## Alternatives considered

- **Full snapshot per commit.** Simplest and fastest to load, but every push stores the whole graph again
  (tens of thousands of rows) although a typical change touches a few files. Rejected on storage.
- **Row-level security in one schema.** One set of tables with `installation_id` on every row and RLS policies. It
  needs the setting on every statement, every index carries the extra column, and a missing policy leaks silently.
  Schema-per-tenant failed closed in the test above and cost little: one migration runner (`migrateTenant`), applied
  to each schema. **If the number of tenants makes per-schema migrations or catalog size a problem** (thousands of
  schemas), RLS is the fallback; that switch needs its own ADR and a data migration, and nothing in the graph model
  depends on the choice.
- **Edge lists as JSON blobs per snapshot.** Cheap to write, but reverse traversal would load and parse the whole
  blob; the dst index is the point of ADR 0003.
- **Persisting FileSites for incremental parsing.** Not stored in B2 (see Consequences).

## Consequences

- Loading a snapshot costs up to 21 reads of the symbol and edge tables. If that becomes the bottleneck, the next
  step is the in-memory cache already named in ADR 0003, not a new store.
- A delta is written against a base snapshot that is already stored (`baseCommitSha`); the caller may pass the base
  graph to avoid loading it, otherwise `saveSnapshot` loads it, and the two canonical forms are diffed. Deleting a snapshot that others use as a base is refused (`ON DELETE RESTRICT`).
- The hybrid PR-time refresh (ADR 0002-resolver) keeps every unchanged file's edges from the base, but the parse
  state (`FileSites`) of unchanged files is not persisted, so `indexChanged` re-parses the head tree syntactically and
  emits only the changed files (2–3 s on trpc, mostly parsing). Persisting a per-file cache would cut that; it is a
  B6 optimisation and would be stored outside the graph tables.
- A snapshot derived by `indexChanged` (base + changed files) is a function of the base as well as the head, so it
  must not be stored under the head commit's identity as if it were a full index of that commit (the table keeps
  `UNIQUE (repo_id, commit_sha)`). Only full indexes of default-branch commits are stored; PR-time heads are computed
  on demand. `saveSnapshot` refuses a supplied base that differs from the stored one.
- `commits` is a minimal registry here; B3 extends it with history columns in a later tenant migration. Tenant
  migrations are append-only and applied per schema, in file order, idempotently.
