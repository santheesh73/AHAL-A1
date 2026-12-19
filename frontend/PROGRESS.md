# Frontend progress

Milestone log for `frontend/` (FRONTEND-KICKOFF-CC.md §4.7). Newest entry last.

## F0 · Foundation & skeleton — in progress

Branch `claude/nifty-cray-86ht1u` (this session's push branch, instead of `fe/f0-foundation`).

| Phase | Status | Notes |
| --- | --- | --- |
| 1 Scaffold + toolchain | done | Vite 8, React 19, TS strict, Tailwind v4 tokens, shadcn/ui (copied from GitHub; registry host blocked), env validation, theme |
| 2 Data layer | next | |
| 3 Mock system | — | |
| 4 Shell + routes | — | |
| 5 Shared components | — | |
| 6 Tests + gates | — | |
| 7 Verify + report | — | |

Root changes approved by the owner during phase 1: `pnpm-workspace.yaml` `allowBuilds: msw: false`;
`tooling/dependency-cruiser.cjs` resolves the `@/` alias through `frontend/tsconfig.json`.
Version deviations: `@tanstack/react-query*` and `eslint-plugin-query` 5.108.7, `react-hook-form` 7.93.0
(the newest releases are younger than pnpm's minimum release age).
