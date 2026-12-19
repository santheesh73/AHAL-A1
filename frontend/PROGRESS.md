# Frontend progress

Milestone log for `frontend/` (FRONTEND-KICKOFF-CC.md §4.7). Newest entry last.

## F0 · Foundation & skeleton — in progress

Branch `claude/nifty-cray-86ht1u` (this session's push branch, instead of `fe/f0-foundation`).

| Phase | Status | Notes |
| --- | --- | --- |
| 1 Scaffold + toolchain | done | Vite 8, React 19, TS strict, Tailwind v4 tokens, shadcn/ui (copied from GitHub; registry host blocked), env validation, theme |
| 2 Data layer | done | openapi-fetch client + middleware (request id, CSRF, problem+json → ApiError, csrf retry, 401 redirect), query keys/retry policy, format + labels, feature hooks with spec §5.3 polling, optimistic dismiss/undo |
| 3 Mock system | done | Registry from `endpoints.json`, fixtures via `import.meta.glob`, `?mock=` + sessionStorage, `error-<status>` states, seeded 300–800 ms latency (0 in tests), `VITE_LIVE_ENDPOINTS` passthrough, Mock panel (Ctrl+Shift+M; mounted in phase 4), coverage test over every endpoint × state |
| 4 Shell + routes | done | Providers via router `Wrap`; `_authed` layout (shell skeleton, 401 → /login); S1 finished; top bar (installation + repo switchers, theme, user menu); repo frame (header, sub-nav → tab bar < 1024 px, breadcrumbs); every route with contract-built search schemas, loaders, polling, loading/empty/error, placeholder bodies tagged F1–F4; graph tab lazy-loads Cytoscape; S10 pages |
| 5 Shared components | done | RiskBadge, ScoreMeter, Uncalibrated, SourceTag, TierBadge, AnalysisStatusChip, FileLink, CopyButton, RelativeTime, ShortSha, EmptyState, ErrorState, ChartWithTable, EvidencePath, each with a test; `/__dev/components` gallery (light + dark), `notFound` outside dev |
| 6 Tests + gates | next | |
| 7 Verify + report | — | |

Root changes approved by the owner during phase 1: `pnpm-workspace.yaml` `allowBuilds: msw: false`;
`tooling/dependency-cruiser.cjs` resolves the `@/` alias through `frontend/tsconfig.json`.
Version deviations: `@tanstack/react-query*` and `eslint-plugin-query` 5.108.7, `react-hook-form` 7.93.0
(the newest releases are younger than pnpm's minimum release age).

Found in phase 2: the generated OpenAPI types make `Timestamp`, `Cursor` and `PredictionId` nullable
(`string | null`) while the Zod schemas are not. Cache data is typed with the generated
`components['schemas']` types (`src/lib/types.ts`); filed in docs/agents/api-requests.md at the end of F0.

Phase 4 notes:
- Shell lives in `src/routes/-shell/` (router-ignored): it needs data from several features, and features may not import each other.
- Authed routes sit under the pathless `_authed` layout (`src/routes/_authed/…`); the spec's file names are kept inside it.
- ESLint: `only-throw-error` allows TanStack's `Redirect` / `NotFoundError` in `src/routes/**` (configured, not disabled).
- lucide-react 1.x has no brand icons; `GitHubMark` is the MIT Octicons mark.
- Mock-mode sign-in / log-out switch E04 between `default` and `error-401` (no OAuth server in mock mode).
- Generated types also make `Score` and `RiskBand` nullable; `RiskBadge` renders "—" for null.
- E09 history entries have no `calibrated` flag, so their badges cannot show "uncalibrated" (API request).
- No E06 `non-admin` / `backfilling` fixture: the settings read-only banner and the overview backfill banner read E06,
  so in mocks they are covered by test overrides only (API request).

Phase 5 notes:
- Shared components the spec places in a feature folder (TierBadge, AnalysisStatusChip, EvidencePath) live in
  `components/common`, since features may not import each other (spec §4 conventions).
- Labels follow spec §6.3: TierBadge "Standard history", AnalysisStatusChip "Analysing…".
- `FileLink` takes `target`, not `ref` (React 19 reserves `ref`).
- Gallery route file is `routes/[__dev].components.tsx` (brackets escape the leading underscores).
