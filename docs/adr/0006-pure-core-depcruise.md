# ADR 0006 — Pure core enforced by dependency-cruiser

- **Status:** Accepted
- **Date:** 2026-11-29
- **Milestone:** B0

## Context

PRD FR-24: the prediction engine must be deterministic and auditable — same inputs, byte-identical report — and must not depend on network, database, git or LLM calls.

## Decision

`tooling/dependency-cruiser.cjs` encodes the plan §4 dependency table as forbidden rules: `core-is-pure` (no adapters/apps/lib or I/O built-ins), `core-no-io-packages`, `core-contracts-types-only`, `llm-sdk-isolated` (LLM SDKs only in `backend/adapters/llm`), `contracts-leaf`, `frontend-contracts-only`, `evaluation-allowed-deps`, `no-circular`, `not-to-unresolvable`. `pnpm depcruise` runs in CI.

**Alternative rejected:** Code review only, which does not scale across two agents and many PRs.

## Consequences

- The integrity rule is a failing test, shown failing in B0 for a core → `@ahal/db` import and an `openai` import outside `adapters/llm`.
- Determinism is lint-enforced too: ESLint forbids `Date.now()`, `new Date()`, `Math.random()`, `performance.now()`,
  `process.hrtime` and `crypto.randomUUID` in `backend/core/**/src`.
- New I/O packages must be added to the forbidden list when introduced.
