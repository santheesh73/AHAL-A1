# AHAL frontend — Claude Code (frontend sessions) instructions

> frontend/CLAUDE.md and frontend/AGENTS.md hold the same text; change both together.
> Session kickoff: docs/agents/prompts/FRONTEND-KICKOFF-CC.md.

## Scope
Work only inside frontend/. Never edit shared/contracts, backend/ or any other folder.
Need an API change? Write it in docs/agents/api-requests.md and stop.
API reference (read-only): shared/contracts/Contract.md.
Screen spec (read-only): docs/frontend-spec.md.

## Stack
React 19, Vite, TypeScript strict, TanStack Router + Query, Tailwind + shadcn/ui,
Cytoscape.js (graph), Recharts (charts), MSW (mocks), Vitest + Testing Library, Playwright.

## Data
Use only the generated client in src/lib/api.ts (types from @ahal/contracts).
No hand-written API types. No fetch() outside lib/api.ts.
Develop against MSW mocks from shared/contracts/mocks (VITE_API_MODE=mock) until the endpoint is marked live in Contract.md.

## Product rules
- Evidence before opinion: every affected item links to file:line on GitHub.
- Never hide UNRESOLVED counts. Show "uncalibrated" when calibrated is false.
- Risk bands use colour + text label. WCAG 2.1 AA. Keyboard-navigable graph fallback.
- Every screen handles loading, empty, error, low-history and backfilling states.

## Commands
pnpm fe:dev
pnpm --filter @ahal/web test | e2e | gen:api | lint | typecheck
frontend/scripts/live-stack.sh, then pnpm --filter @ahal/web e2e:live   (F5: real API on the seeded mock world)
pnpm --filter @ahal/web e2e:perf   (F6: spec §12 budgets on a throttled production build; PERF_API=live uses the live stack, PERF_CPU=2 a stress run)

## Done when
Screen matches docs/frontend-spec.md, all mock states render, tests pass, axe reports no violations.
