# ADR 0001 — TypeScript monorepo with pnpm + Turborepo

- **Status:** Accepted
- **Date:** 2026-11-29
- **Milestone:** B0

## Context

AHAL has an API, a worker, a CLI, a pure analysis engine, adapters, a benchmark harness and a React dashboard. They share one API contract and many types, and two coding agents (Claude Code and Antigravity) change them in parallel.

## Decision

One TypeScript repository using pnpm workspaces and Turborepo 2.x. Every deployable and library is a workspace package (`@ahal/*`); Turborepo runs build, lint, typecheck and test across them with caching. Python is used only for `backend/calibration` (uv).

**Alternative rejected:** A polyrepo per service, which would need a published contract package, versioned releases and cross-repo PRs for every API change.

## Consequences

- A contract change, its backend implementation and the mocks land atomically in one PR.
- Types flow from `@ahal/contracts` to every package without publishing.
- One lockfile and one CI pipeline; Turborepo keeps CI fast by caching unchanged packages.
- The repo grows large over time; tooling must stay strict about package boundaries (ADR 0006, 0007).
