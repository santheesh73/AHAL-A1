# ADR 0002 — Tree-sitter + SCIP two-tier parsing

- **Status:** Accepted
- **Date:** 2026-11-29
- **Milestone:** B0

## Context

Blast-radius quality depends on resolving calls across files, re-exports, DI and React props (PRD FR-03–05). Purely syntactic parsing leaves many references unresolved; a type-aware index is slower but far more precise.

## Decision

Parse with `web-tree-sitter` (TS/TSX/JS grammars) for fast, error-tolerant syntax, and resolve symbols type-aware with `scip-typescript` (+ `ts-morph` for targeted queries). Anything that cannot be resolved becomes an UNRESOLVED edge with a reason; nothing is guessed. The B1 resolver spike validates this (target: UNRESOLVED ≤ 15%) and will amend this ADR (`0002-resolver.md`) with measurements.

**Alternative rejected:** Tree-sitter only, which is simpler but leaves too many UNRESOLVED edges for a trustworthy blast radius.

## Consequences

- Two indexing passes per commit; incremental indexing of changed files keeps PR analysis within budget.
- `backend/core/parser` stays pure: callers pass file contents in; the worker owns checkout and I/O.
- If B1 misses the target, the approach changes before B2 starts (critical path).
