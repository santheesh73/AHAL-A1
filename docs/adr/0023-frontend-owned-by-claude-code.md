# ADR 0023 — Claude Code frontend sessions own `frontend/`

- Status: accepted (2026-12-19) · renumbered from 0021 on 2026-12-24, because
  [ADR 0021](0021-github-actions-oidc.md) had the same number
- Deciders: the owner
- Amends: [ADR 0007](0007-owner-split-layout.md)

## Context

ADR 0007 split the repo by owner: Antigravity owned `frontend/`; Claude Code owned everything else. The owner has
decided to build the dashboard with Claude Code as well, in sessions kept apart from the backend sessions.

## Decision

`frontend/` is owned by **Claude Code frontend sessions**, which start from
`docs/agents/prompts/FRONTEND-KICKOFF-CC.md` and read `frontend/CLAUDE.md` (kept identical to `frontend/AGENTS.md`).
Backend sessions start from `docs/agents/prompts/BACKEND-KICKOFF.md`. The path boundary from ADR 0007 is unchanged:

- frontend sessions change only `frontend/` (plus `pnpm-lock.yaml` and `docs/agents/api-requests.md`);
- backend sessions never change `frontend/`;
- contract changes still flow backend → frontend through `shared/contracts` and `docs/agents/api-requests.md`.

`.github/workflows/boundary.yml` keeps enforcing this for `fe/*` and `be/*` branches.

## Consequences

- Living docs (root `CLAUDE.md`, `README.md`, implementation plan, `Contract.md`, kickoff prompts) name frontend
  sessions instead of Antigravity. Progress reports and milestone prompts whose session already ran keep their
  original wording as history.
- One tool on both sides, but the session separation still matters: a session never works across the boundary.
