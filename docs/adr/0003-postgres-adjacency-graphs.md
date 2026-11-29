# ADR 0003 — Postgres adjacency tables for graphs

- **Status:** Accepted
- **Date:** 2026-11-29
- **Milestone:** B0

## Context

Each repo has versioned code graphs (snapshots + deltas). Queries are reverse traversals from changed symbols with a depth cap of 6, plus co-change lookups. The product also needs relational data (installations, PRs, predictions, outcomes).

## Decision

Store graphs in PostgreSQL 16 as adjacency tables (`symbols`, `edges` indexed on `(snapshot_id, dst_symbol)`), one schema per tenant. Traversal runs in the worker over loaded adjacency (or recursive CTEs), capped at depth 6.

**Alternative rejected:** Neo4j or another graph database, which would add a second store to operate, back up and secure.

## Consequences

- One database to run, back up (7-day PITR) and isolate per tenant.
- Bounded depth keeps traversal cost predictable; very large graphs rely on deltas and indexes.
- If traversal becomes a bottleneck, an in-memory graph cache in the worker is the next step, not a new store.
