# Frontend progress

Milestone log for `frontend/` (FRONTEND-KICKOFF-CC.md §4.7). Newest entry last.

## F0 · Foundation & skeleton — in progress

Branch `claude/nifty-cray-86ht1u` (this session's push branch, instead of `fe/f0-foundation`).

| Phase | Status | Notes |
| --- | --- | --- |
| 1 Scaffold + toolchain | done | Vite 8, React 19, TS strict, Tailwind v4 tokens, shadcn/ui (copied from GitHub; registry host blocked), env validation, theme |
| 2 Data layer | done | openapi-fetch client + middleware (request id, CSRF, problem+json → ApiError, csrf retry, 401 redirect), query keys/retry policy, format + labels, feature hooks with spec §5.3 polling, optimistic dismiss/undo |
| 3 Mock system | done | Registry from `endpoints.json`, fixtures via `import.meta.glob`, `?mock=` + sessionStorage, `error-<status>` states, seeded 300–800 ms latency (0 in tests), `VITE_LIVE_ENDPOINTS` passthrough, Mock panel (Ctrl+Shift+M; mounted in phase 4), coverage test over every endpoint × state |
| 4 Shell + routes | next | |
| 5 Shared components | — | |
| 6 Tests + gates | — | |
| 7 Verify + report | — | |

Root changes approved by the owner during phase 1: `pnpm-workspace.yaml` `allowBuilds: msw: false`;
`tooling/dependency-cruiser.cjs` resolves the `@/` alias through `frontend/tsconfig.json`.
Version deviations: `@tanstack/react-query*` and `eslint-plugin-query` 5.108.7, `react-hook-form` 7.93.0
(the newest releases are younger than pnpm's minimum release age).

Found in phase 2: the generated OpenAPI types make `Timestamp`, `Cursor` and `PredictionId` nullable
(`string | null`) while the Zod schemas are not. Cache data is typed with the generated
`components['schemas']` types (`src/lib/types.ts`); filed in docs/agents/api-requests.md at the end of F0.
