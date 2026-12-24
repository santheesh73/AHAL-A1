# ADR 0007 — Top-level folders split by owner

- **Status:** Accepted · amended by [ADR 0023](0023-frontend-owned-by-claude-code.md) (frontend owner is now Claude Code frontend sessions)
- **Date:** 2026-11-29
- **Milestone:** B0

## Context

Two agents work in parallel: Antigravity owns the dashboard; Claude Code owns everything else. They must not collide, and the boundary must be checkable mechanically.

## Decision

Top-level folders by owner: `frontend/` (Antigravity), `backend/`, `shared/`, `evaluation/`, `infra/`, `tooling/`, `.github/` (Claude Code), `docs/` (product). `fe/*` branches may change only `frontend/` (plus `pnpm-lock.yaml` and `docs/agents/api-requests.md`); `be/*` branches may not change `frontend/` (B0 alone may add `frontend/AGENTS.md` and `frontend/README.md`). `.github/workflows/boundary.yml` enforces this.

**Alternative rejected:** A generic `apps/` + `packages/` layout, where ownership would need per-file rules.

## Consequences

- Ownership is one path prefix; the boundary check is a few lines with unit tests.
- Contract changes always flow backend → frontend via `shared/contracts` and `docs/agents/api-requests.md`.
