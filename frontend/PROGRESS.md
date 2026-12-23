# Frontend progress

Milestone log for `frontend/` (FRONTEND-KICKOFF-CC.md §4.7). Newest entry last.

## F0 · Foundation & skeleton — done (2026-12-19)

Branch `claude/nifty-cray-86ht1u` (this session's push branch, instead of `fe/f0-foundation`).

| Phase | Status | Notes |
| --- | --- | --- |
| 1 Scaffold + toolchain | done | Vite 8, React 19, TS strict, Tailwind v4 tokens, shadcn/ui (copied from GitHub; registry host blocked), env validation, theme |
| 2 Data layer | done | openapi-fetch client + middleware (request id, CSRF, problem+json → ApiError, csrf retry, 401 redirect), query keys/retry policy, format + labels, feature hooks with spec §5.3 polling, optimistic dismiss/undo |
| 3 Mock system | done | Registry from `endpoints.json`, fixtures via `import.meta.glob`, `?mock=` + sessionStorage, `error-<status>` states, seeded 300–800 ms latency (0 in tests), `VITE_LIVE_ENDPOINTS` passthrough, Mock panel (Ctrl+Shift+M; mounted in phase 4), coverage test over every endpoint × state |
| 4 Shell + routes | done | Providers via router `Wrap`; `_authed` layout (shell skeleton, 401 → /login); S1 finished; top bar (installation + repo switchers, theme, user menu); repo frame (header, sub-nav → tab bar < 1024 px, breadcrumbs); every route with contract-built search schemas, loaders, polling, loading/empty/error, placeholder bodies tagged F1–F4; graph tab lazy-loads Cytoscape; S10 pages |
| 5 Shared components | done | RiskBadge, ScoreMeter, Uncalibrated, SourceTag, TierBadge, AnalysisStatusChip, FileLink, CopyButton, RelativeTime, ShortSha, EmptyState, ErrorState, ChartWithTable, EvidencePath, each with a test; `/__dev/components` gallery (light + dark), `notFound` outside dev |
| 6 Tests + gates | done | Route smoke tests (every route × every mock state of its endpoints, plus `error-404`/`error-500`); Playwright: sign-in flow, click-through, Mock panel, keyboard, axe on 20 route states in light + dark (0 violations); 80 review screenshots in `e2e/screenshots/F0/` |
| 7 Verify + report | done | All gates green; independent review: 2 must-fix bugs fixed with regression tests, smaller findings fixed or carried to F1–F4 (below); report below |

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

Phase 6 notes:
- `pnpm e2e` runs on the Vite dev server with mocks (`webServer`, `trace: 'off'`). In a container with a
  pre-installed Chromium set `PLAYWRIGHT_CHROMIUM_PATH=/opt/pw-browsers/chromium`; CI installs its own browser.
- `e2e/screenshots.spec.ts` is opt-in (`SCREENSHOTS=1 pnpm e2e screenshots`) so the regular run stays fast; it
  shows as skipped otherwise.
- axe runs WCAG 2.1 A/AA tags only and excludes the dev-only Mock panel (`data-dev-only`) and Query devtools.
- Fixes found by the new tests: `useRepo('')` fetched `/repos/` (now disabled without an id); prediction tab
  labels are one text node so their accessible name reads "Unresolved (3)"; `<main id="main">` takes
  `tabIndex={-1}` so the skip link moves focus; the shadcn destructive `Alert` failed AA contrast and now uses
  the `status-error` tokens (noted in `src/components/ui/README.md`).
- Prediction tab switches replace the history entry (Back returns to the PR, not the previous tab).
- Seen in screenshots, left for F1: at 375 px the repo switcher's chevron sits tight against the theme button;
  wide placeholder tables scroll sideways on phones.

Phase 7 notes (independent review, fixed):
- **401 redirect loop.** A 401 from any endpoint other than `/me` left the cached `/me` in place, so the login page
  bounced straight back to `returnTo` and looped. The router's 401 handler now marks `/me` signed out (with the
  401) before navigating, and again once an in-flight `/me` settles: loaders fetch page data alongside `/me`, so
  its late success could otherwise undo the sign-out. `/me` has `retryOnMount: false` so the login page does not
  refetch it. Tests: Vitest (E05 401 with `/me` cached) and e2e (Mock panel switches E05 to `error-401`).
- **Settings lost-update.** `useSaveSettings` read the ETag from the cache at save time; a focus refetch could
  move it on to another admin's save, so `If-Match` matched and their change was overwritten without a 412. The
  mutation now takes `{ patch, etag }` from the form's snapshot and always sends `If-Match` (test added).
- Rate-limit toasts for mutations no longer say "Retrying…" (mutations are not retried): "Try again in Ns".
- PR state filter options come from the contract's `PrStateSchema` + `all` (`PR_STATE_FILTER_OPTIONS`).
- Shell skeleton waits the 200 ms `<Delayed>` window like page skeletons.
- Repo search with no matches says so ("No repositories match your search", Clear search) instead of the
  install prompt.
- Route smoke tests now assert each state's own text (`STATE_TEXT`), not just the route heading.
- `RouterContext` moved to `src/lib/routerContext.ts`: root `pnpm depcruise` flagged a type-only cycle
  `router.tsx → routeTree.gen.ts → __root.tsx → router.tsx`.

Carried to later milestones (review findings, not F0 scope):
- F1: overview "backfilling" banner reads E06, which has no `backfilling` fixture (API request filed), so it shows
  only in tests. Repo switcher only knows the first page of E05 (label falls back to "Repositories" beyond it).
- F2: PR list keeps the previous filter's rows (`keepPreviousData`) without an "updating" indicator.
- F3: graph tab has no loading skeleton for E11 yet, and its aria-label names a List view that F3 adds.
- F4: the settings form must build `{ patch, etag }` from the E15 response it rendered; E15 can return no ETag
  (the form should then refuse to save and refetch).

## F0 report

**Gates (2026-12-19):** `pnpm install --frozen-lockfile` ✔ · `@ahal/web` lint ✔ · typecheck ✔ · test ✔ (127) ·
build ✔ · e2e ✔ (45 passed; 80 screenshot cases opt-in) · axe 0 WCAG 2.1 AA violations on 20 route states ×
light/dark · root `pnpm depcruise` ✔ · `contracts:check` ✔. Root `pnpm lint` / `pnpm typecheck` (turbo) could not
run in this container (`Exec format error` spawning tasks; infra request filed); `@ahal/web` runs them directly.

**Bundle:** initial JS (entry + modulepreloads) 209 KB gzip (budget 250 KB), CSS 16 KB gzip. Lazy: Cytoscape +
dagre (`GraphCanvas`, 155 KB gzip), MSW browser worker (165 KB) and fixtures (47 KB, mock mode only), Mock panel,
Query devtools (dev only), `/__dev/components` (never loaded in production: `beforeLoad` throws not-found first).
Recharts is installed but not imported yet (F1/F4). zod-to-openapi is not in the bundle (tree-shaken; a
`./schemas` subpath export is still requested so this does not depend on the bundler).

**Commands:** `pnpm fe:dev` · `pnpm --filter @ahal/web test | e2e | lint | typecheck | build | gen:api`.
E2E in a container with Chromium pre-installed: `PLAYWRIGHT_CHROMIUM_PATH=/opt/pw-browsers/chromium pnpm --filter
@ahal/web e2e --trace off`; screenshots: add `SCREENSHOTS=1` and the `screenshots` filter.

**`src/` tree:**

```
src/
  components/common/   shared AHAL components (+ tests), QueryView, status pages, AppProviders
  components/ui/       shadcn/ui primitives (new-york-v4, copied; see README.md)
  features/<area>/     hooks (+ components, utils) per area: auth, repos, overview, prs, predictions, graph,
                       accuracy, settings — features never import each other
  lib/                 api (only network door), errors, query (keys, retry, stale/poll), format, labels,
                       types (generated schema aliases), env, theme, router, routerContext
  mocks/               registry, handlers, state, browser/server, MockPanel
  routes/              file routes; _authed/ (signed-in pages), -shell/ (top bar, repo frame), -dev/ (gallery),
                       -search.ts (URL schemas from contract query schemas)
  styles/              globals.css (Tailwind v4 tokens, light + dark)
  test/                Vitest setup + render helpers
  types/               ambient d.ts (cytoscape-dagre)
e2e/                   Playwright specs (flows, a11y, screenshots) + screenshots/F0/
```

**Versions:** React 19.3.1 · Vite 8.4.4 · TypeScript 5.9.3 · TanStack Router 1.171.0 (plugin 1.170.1) ·
TanStack Query 5.108.7 · openapi-fetch 0.17.0 · zod 4.6.7 · Tailwind 4.3.5 · radix-ui 1.9.1 · shadcn 4.24.1 ·
lucide-react 1.94.0 · sonner 2.0.8 · cmdk 1.1.1 · date-fns 4.4.0 · cytoscape 3.35.1 + dagre 4.1.0 · recharts
3.11.3 · react-hook-form 7.93.0 · MSW 2.15.0 · Vitest 5.1.2 · jsdom 31.3.0 · Testing Library 16.3.3 · Playwright
1.66.1 · @axe-core/playwright 4.14.1 · ESLint 10.16.0 (jsx-a11y 6.10.2 works on ESLint 10). All pinned exactly.

**Deviations from the kickoff / spec:**
1. Branch `claude/nifty-cray-86ht1u`, not `fe/f0-foundation` (the only branch this session may push).
2. Contract is v1.5 (kickoff says v1.2). E10 keeps `staleTime: Infinity`; the client honours ETag/304 and the
   dismissal mutations update the cache themselves.
3. Mock states named in the kickoff but missing as fixtures (E09 running/failed, E13 expired, E16 conflict,
   shared 409/410/412/503, E06 non-admin/backfilling) are covered by test-only MSW overrides; API requests filed.
4. MSW 2.15 (newest 2.x; 3.x exists, spec says MSW 2).
5. shadcn/ui copied from the GitHub registry at a pinned commit (`ui.shadcn.com` blocked); destructive `Alert`
   recoloured for AA contrast.
6. TierBadge, AnalysisStatusChip and EvidencePath live in `components/common` (features may not import each
   other).
7. Version downgrades for pnpm's minimum release age: TanStack Query 5.108.7, react-hook-form 7.93.0.
8. Two approved root edits: `pnpm-workspace.yaml` (`allowBuilds: msw: false`), `tooling/dependency-cruiser.cjs`
   (`tsConfig` for the `@/` alias).
9. Shell in `routes/-shell/`; signed-in pages under the pathless `_authed` layout; gallery file
   `routes/[__dev].components.tsx`.
10. ESLint `only-throw-error` allows TanStack `Redirect` / `NotFoundError` in `src/routes/**` (configured, not
    disabled). No lint, test or axe check was disabled.
11. `GitHubMark` (Octicons) since lucide 1.x has no brand icons.
12. Mock-mode sign-in / log-out switch E04 between `default` and `error-401` (no OAuth server).
13. Prediction tab switches replace the history entry.
14. The screenshot spec is opt-in (`SCREENSHOTS=1`).

**API requests** (docs/agents/api-requests.md, 2026-12-19): non-null generated types for Timestamp, Cursor,
PredictionId, Score, RiskBand · E09 history `calibrated` · E06 `non-admin` / `backfilling` fixtures · E09
running/failed, E13 expired, E16 conflict fixtures · shared error fixtures 409/410/412/503 · `./schemas` subpath
export. **Infra requests:** Playwright CI job; turbo `Exec format error` in Claude Code containers.

**Per-route status (mock mode):**

| Route | Screen | Loading | Empty | Error 403/404/500 | Low history | Backfilling | Body |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `/login` | S1 | ✔ | — | ✔ (cancelled / failed) | — | — | finished |
| `/repos` | S2 | ✔ | ✔ (none, no match) | ✔ | ✔ badge | ✔ progress | F1 table |
| `/repos/$repoId` | S3 | ✔ | ✔ no data | ✔ | ✔ tier | test-only (E06 fixture missing) | F1 cards |
| `/repos/$repoId/prs` | S4 | ✔ | ✔ | ✔ | — | — | F2 table |
| `/repos/$repoId/prs/$prNumber` | S5 | ✔ | — | ✔ | ✔ tier | — | F2 cards |
| `/predictions/$predictionId` | S6/S7 | ✔ | ✔ (tab counts) | ✔ | ✔ tier | — | F3 tabs + empty graph |
| `/repos/$repoId/accuracy` | S8 | ✔ | ✔ no backtest | ✔ | — | — | F4 cards |
| `/repos/$repoId/settings` | S9 | ✔ | — | ✔ | — | — | F4 (read-only banner) |
| not found / forbidden / crash | S10 | — | — | ✔ | — | — | finished |

Shell finished: top bar, installation switcher (hidden with one), repo switcher, theme, user menu, repo frame,
sub-nav → tab bar < 1024 px, breadcrumbs, skip link.

**F1 kickoff:** `MODE one-milestone · START F1 · GIT local-commits` — FRONTEND-KICKOFF-CC "F1 · Repos + overview" (S2 Repo list +
Overview S3 bodies on the F0 shell; start from the "Carried to later milestones" list above).

---

# F1 · Repos + overview (S2, S3) — report

Branch `claude/nifty-cray-86ht1u`. Commits: repo list, overview cards, lazy risk trend, header polish, F1 states/tests, review fixes.

## Acceptance evidence

| Criterion | Evidence |
| --- | --- |
| Every state of E04/E05/E06/E07 renders, incl. `error-404`/`error-500` | `e2e/routes.ts` F1 states (repos, backfilling, empty, low-history, backfill-failed, no-installations, 500, overview, overview-table, overview-backfilling, overview-no-data); axe 0 violations in light and dark; screenshots in `e2e/screenshots/F1/` (44, reviewed) |
| Backfill progress updates by polling, no reload | `repos.list.test.tsx` (0.4 → 0.7 with fake timers, `POLL.repos`); e2e "E05 re-requested while backfilling" |
| Null metrics never show `0`/`NaN` | `OverviewCards.test.tsx` per-null wording, no NaN, real zeros still render |
| Search and installation filter survive a reload | e2e flow; `repos.list.test.tsx` URL read on load |
| Changing the window refetches only E07 | `overview.test.tsx` (request log), e2e `?window=` flow |

Gates: lint, typecheck clean; Vitest 147; Playwright 62; `pnpm depcruise` clean. Recharts chunk 121 KB gzip (lazy); main `index` chunk 69.8 KB gzip.

## Independent review: fixed
- Backfill banner said "Still indexing" for a failed import → now only while pending/running (test added).
- Overview empty state hid the UNRESOLVED line → shown there too.
- "Clear search" dropped `installationId` → keeps it.
- Header backfill live region is always mounted.
- CI card wording is now "{rate} vs run-all" (no composed sentence).

## Known gaps / deviations
- No E04 fixture with 2+ installations: filter is Vitest-only (API request filed).
- No E06 `backfilling` fixture: banner is test-only (F0 request).
- Static mocks cannot tick progress in the Mock panel.
- Not unit-tested: search debounce, Load more, failed-status tooltip text (e2e/screenshots only).
- At 375 px History and Last activity are folded under the repo name (columns hidden).
- Stretched-link rows verified in Chromium only.

## Open questions
- Overview empty-state link `https://docs.ahal.dev/install` is in neither the spec nor the contract; confirm the URL.

## Next
MODE one-milestone · START F2 · GIT local-commits

---

# F2 · PR list + PR detail + report (S4, S5, S6 except Graph) — report

Branch `claude/nifty-cray-86ht1u`. Commits: PR list, PR detail, report panels and tabs, F2 states/tests, review fixes.

## Acceptance evidence

| Criterion | Evidence |
| --- | --- |
| Matches PRD §6 / spec S6 item by item | header, warnings banner (status line + one line per warning), risk panel, summary (only when non-null), Affected / Tests / Test gaps / Unresolved tabs; `report.test.tsx`, `prediction.report.test.tsx`; screenshots `e2e/screenshots/F2/` (92, reviewed) |
| All 7 terms in API order | `RiskPanel` test compares labels to `risk.terms` order; zero contribution shown muted |
| Unresolved count in the tab label even at 0 | route test (`Unresolved (0)`), e2e flow |
| "Uncalibrated" wherever a score shows when `calibrated` is false | `RiskBadge` in PR rows, latest-analysis card, risk panel; tests in `pr.detail.test.tsx`, `prediction.report.test.tsx`. Not possible in PR history: E09 entries carry no flag (API request from F0) |
| Every E08/E09/E10 mock state renders | route smoke `STATE_TEXT` for E08 default/empty/mixed-status, E09 default, E10 all 8 states; axe 0 violations in light and dark for all F2 route states (incl. 404/500) |
| Deep links and `?tab=` survive a reload | route test + e2e (`tab=tests` after reload); S4 filters survive reload and back/forward (e2e) |
| S4 rows in queued/running update by polling | `prs.list.test.tsx` (queued → result, fake timers, `POLL.prs`); e2e re-request with `E08:mixed-status` |
| S5 card switches to the result without reload | `pr.detail.test.tsx` (running → result) |
| Copy copies the exact command and announces "Copied" | `report.test.tsx` (clipboard) + e2e with clipboard permissions |

Gates: lint, typecheck clean; Vitest 191; Playwright 104; `pnpm depcruise` clean. Main `index` chunk 69.8 KB gzip (unchanged).

## Independent review: fixed
- Report re-mounted when the repo frame appeared (lost expanded rows / focus) → `RepoFrame` now takes an optional repo and keeps children in place (test fails on the old code).
- Partial / over-budget status line was dropped when warnings existed → always shown first; warning keys no longer collide.
- `calibrated ?? false` guessed "uncalibrated" for a null → passes the API value (the contract guarantees it whenever a score exists).
- Search boxes (PR list and repo list) could overwrite keystrokes typed while the debounced URL write landed → sync only on external URL changes.
- PR list announces when in-flight analyses finish; Undo keeps the Actions column so focus has a place; `aria-controls` only while expanded.
- Tests tab uses hours for ≥ 120 min saved.
- Tests added: Undo calls E13 and clears the marker, banner status line, no-remount.

## Deviations (agreed / known)
- **Mark as wrong + DismissDialog deferred to F4** (user decision). F2 shows "Marked wrong · reason" with a working **Undo**; the Actions column appears only when an item is dismissed.
- Affected table shows the kind as a text label, not an icon.
- "Time saved not estimated" is shown when `estMinutesSaved` is null (copy not in the spec).
- The top-bar repo switcher reads "Repositories" on the report page (no `$repoId` in the URL); the repo frame and breadcrumbs name the repo.
- PR list below 640 px folds Risk and counts under the title (the Risk cell is rendered twice, one copy `display:none`; unit tests use `getAll*`).
- Optional per-push score line on S5 (P2) not built.

## Known gaps
- E09 has only `default`: S5 running/failed/null states are covered by test overrides (F0 API request).
- Static mocks cannot tick in the Mock panel; polling is evidenced by Vitest and e2e re-requests.

## Next
MODE one-milestone · START F3 · GIT local-commits

---

# F3 · Blast-radius graph (S7, NFR-03) — report

Branch `claude/nifty-cray-86ht1u`. Commits: graph canvas, URL controls, list view and node details; F3 states/e2e/perf/screenshots; review fixes.

## Acceptance evidence

| Criterion | Evidence |
| --- | --- |
| E11 `large` (500 nodes) interactive within 3 s | e2e `E11 large … interactive within 3 s`: from the Graph tab click to a node tap selecting it (URL `node=`). Measured **1.8–2.0 s** (1826, 1808, 1833, 2004 ms; single worker, this container). Dagre, no animation above 200 nodes, `textureOnViewport`, `hideEdgesOnViewport` |
| Filters refetch E11 and keep the selection while the node exists | `graph.test.tsx`: depth + sources write the URL and refetch with `depth=4&source=STATIC,BOTH`; the selection survives a refetch and clears when the node is gone (override, since the mocks ignore depth/source). e2e: refetch with the new `source`, selection kept, all params survive a reload |
| List view shows the same nodes as the canvas and works by keyboard | `graph.test.tsx`: rows equal `graph.nodes` in API order; search marks matches (all rows kept, as the canvas only dims); sort and select by keyboard; focus to the details heading and back to the row on close. e2e keyboard-only flow |
| Edge styles differ by line style, not colour alone | `graphStyle.test.ts`; e2e on `E11:large` reads Cytoscape styles: static solid, history dashed, UNRESOLVED dotted. List view names UNRESOLVED dependencies in text |
| Spec S7 node encoding | shape by kind, 24–56 px by `riskContribution`, changed filled and bold label, public thick outline, test gap dashed warning outline; labels from zoom 0.6 or hover/selected (`graphStyle.test.ts`) |
| Truncation banner | "Showing {n} of {total} nodes. Lower the depth or filter sources to focus." (`role="status"`), test for `E11:truncated` |
| States | smoke `STATE_TEXT` for E11 small/large/truncated/error-500; skeleton, error with retry, empty depth/source message; axe 0 violations, light and dark, for 7 graph states |

Gates: lint, typecheck clean; Vitest 207; Playwright 123; `pnpm depcruise` clean. Initial JS 205 KB gzip (budget 250). Cytoscape + dagre stay in the lazy `GraphCanvas` chunk: 156 KB gzip. Screenshots `e2e/screenshots/F3/` (28, reviewed).

## Independent review: fixed
- Theme switch left the canvas in the old colours (the `dark` class was set in a passive effect after the canvas read the CSS variables) → ThemeProvider sets the class in a layout effect; e2e toggles the theme with the graph open.
- Node details sat below the canvas below 1536 px → they overlay the right 320 px of the canvas from `md` up (List view: above the table); e2e checks the position at 1280 px.
- List view filtered rows on search while the canvas only dims → every row stays, matches get a "Match" tag.
- Closing details dropped focus → focus returns to the opener (List view row) or the graph area; a `?node=` deep link no longer steals focus.
- List view did not show UNRESOLVED edges → each parent lists its edge kind and "UNRESOLVED" in text; also public/test-gap flags next to the name. The canvas label counts the edges actually drawn.
- An earlier layout kept animating under a new one → previous layout is stopped (also on unmount).
- Depth slider refetched at every step → commits 200 ms after the last step; the search debounce no longer restarts on parent re-renders.
- Unchecking the last source re-checked all → the last checked box is disabled.
- Label zoom threshold now 0.6 exactly; item nodes outside the report's top 50 items say so instead of showing nothing.

## Deviations (agreed / known)
- **Mark as wrong + DismissDialog deferred to F4** (user decision in F2). Node details show "Marked wrong · reason" with a working **Undo**.
- At 1280 px the details overlay covers part of the canvas (the canvas column is ~660 px next to the risk panel); close it or pan to see behind.
- `E11:large` fits into a tall, narrow column: dagre puts ~100 nodes in each of 6 depth ranks. Zoom, search or lower the depth to focus.
- Parents beyond three fold into "+N more" (`<details>`, keyboard reachable).
- `window.__ahalCy` is exposed in dev/mock builds only (for e2e), never in production.

## Known gaps
- E11 mocks ignore `depth` and `source`, so shrinking results are covered by test overrides only. No mock has dangling edges or `isPlaceholderData` timing; both are handled in code.
- Canvas keyboard navigation is not offered; the List view is the keyboard and screen-reader path (spec S7).

## Next
MODE one-milestone · START F4 · GIT local-commits

---

# F4 · Feedback + settings (S9, DismissDialog, §5.4) — report

Branch `claude/nifty-cray-86ht1u`. Commits: DismissDialog + Mark as wrong; S9 settings form, save, error paths, unsaved guard; F4 states/e2e/axe/screenshots; review fixes + this report.

## Acceptance evidence

| Criterion | Evidence |
| --- | --- |
| E12 every state (`created`, `conflict`, errors) | `dismiss.test.tsx`: reason body sent, optimistic "Marked wrong · reason", focus to Undo, toast with Undo; 409 keeps it dismissed under `existingDismissalId` and Undo deletes that one; 500 rolls back with focus on Mark as wrong. e2e keyboard-only mark → Undo |
| E13 every state | Undo clears optimistically; 410 restores the mark and toasts "Undo window has passed"; 404 keeps it cleared (the dismissal is gone); Mark as wrong is `aria-disabled` while E13 is in flight |
| DismissDialog rules | reasons in contract order and required (focus to the first radio, error described on the group); note required for Other, 1–500 chars, counter "n / 500", trimmed note sent. Form schema pipes into `CreateDismissalRequestSchema` |
| E15 every state (`default`, `non-admin`) | `settings.test.tsx`: values, threshold preview, usage meters, last-updated line; non-admin read-only (fieldset disabled, banner, no Save/Discard); `enforceTestSelectionEligible: false` disables the switch with the E14 reason and a link to Accuracy |
| E16 every state incl. `gate-not-met` | 409 `gate_not_met` → server detail inline on the switch, focused, `aria-invalid`; 412 → "Settings changed" dialog, Reload loads the other change (a failed reload keeps the dialog and the edits); 422 maps `errors[].path` to fields (unknown paths → form alert); 403 resets to the stored values and goes read-only |
| Saving sends only changed fields + If-Match | `diffPatch.test.ts`; request log in Vitest and e2e: `{commentThreshold:45}` with `If-Match: "settings-repo_01JD8Y6Q3W-v3"`; budget with only its changed key; no If-Match when E15 had no ETag; Discard after a background refetch shows the newer values and saves with their ETag |
| Optimistic updates roll back on error | E12 500 rollback, E13 410 restore (Vitest) |
| Unsaved-changes guard | TanStack Router `useBlocker` + AlertDialog "Discard unsaved changes?" [Stay] [Discard changes]; `beforeunload` while dirty (Vitest + e2e) |
| States | smoke + axe 0 violations, light and dark: settings, settings-not-eligible, -dirty, -invalid, -gate-not-met, -unsaved-dialog, -500, dismiss-dialog, prediction-dismissed |

Gates: lint, typecheck clean; Vitest 233 (38 files); Playwright 142 + 1 (the F3 500-node timing test failed once under 4 workers at full load, then passed 3/3 alone at 5.5–6.8 s wall time per test); `pnpm depcruise` clean (574 modules). Initial JS 205.6 KB gzip (budget 250); settings route chunk 6.9 KB gzip. Screenshots `e2e/screenshots/F4/` (36, reviewed).

## Independent review: fixed
- Discard after a background refetch reset to the old base and ETag (next save → false 412) → Discard moves to the newest settings seen.
- A missing ETag was sent as `If-Match: ""` → no header when E15 has none.
- Server and field errors were not announced or focused → `setError(…, { shouldFocus })`, field refs on the threshold input and switches, errors in `aria-live` text; DismissDialog describes the error on the radio group and focuses its first radio.
- 403 left the unsaved edits on a read-only form → resets to the stored values first.
- Mark as wrong could race an in-flight Undo → `aria-disabled` while E13 runs.
- Undo 404 restored a dismissal that no longer exists → stays cleared.
- A failed Reload in the 412 dialog silently reset the form → keeps the dialog open, toasts the error; after a successful reload focus goes to the form.
- LLM summary switch had no error description → `aria-invalid` + described by its error and help; slider carries the same invalid/description as the number input.
- Nits: token-budget copy chosen from the error, not the toggle; an error on a field the form does not show sets a form alert instead of a silent no-op; read-only (no banner) while E06 loads; `SettingsEntry` declared once.

## Deviations (agreed / known)
- No E16 412, E13 410 or E06 non-admin fixtures: covered by test overrides; already requested (docs/agents/api-requests.md rows 13 and 15), so no new rows.
- F2/F3 screenshots were not regenerated, although the Affected table now always has the Actions column (Mark as wrong).
- Read-only uses `<fieldset disabled>` (controls are skipped by Tab); the banner and an sr-only legend say why.
- Character counter counts the trimmed note (what is sent).

## Known gaps
- The 500-node timing test is sensitive to CPU load when run with 4 workers in this container.

## Next
MODE one-milestone · START F5 · GIT local-commits

---

# F5 · Accuracy + go live (S8, Contract §15) — report

Branch `claude/nifty-cray-86ht1u`. Commits: S8 accuracy page; go live (live default, local stack, live e2e); review fixes + this report.

## Acceptance evidence

| Criterion | Evidence |
| --- | --- |
| S8 layout items 1–6 | Backtest card (status, PRs, label tiers, completed, report link, preregistration fingerprint with tooltip + Copy), Recall vs baselines (grouped bars R@10/R@25, AHAL primary, baselines muted), Recall vs budget (one line per method from `recallCurve`), test-selection tiles, live trends (dismissal rate with gaps for null weeks, UNRESOLVED rate), gate card. `accuracy.test.tsx` (9) |
| Every chart has a table alternative | `ChartWithTable` on all four charts; baselines table shows all four metrics (R@10, R@25, P@10, P@25); null weeks read "—". Vitest reads each table; e2e toggles one by keyboard and checks focus |
| Baseline labels match the PRD | `BASELINE_METHOD_LABEL` (AHAL, Co-change only, Static only, Directory proximity, Changed files only), asserted in API order in the table test |
| States | `E14/default`, `no-backtest` (empty state **plus** gate and live trends: the UNRESOLVED rate is never hidden), `not-eligible`, running (status line, 30 s polling), failed (alert), empty trends, 500. Axe 0 violations light and dark for 5 accuracy states; screenshots `e2e/screenshots/F5/` (20, reviewed) |
| All screens work against the local API with real sign-in, CSRF and If-Match | `scripts/live-stack.sh` (Postgres 16 + Redis, `pnpm db:seed:mock-world`, fake GitHub, real API). `e2e/live.spec.ts` (`@live-only`): OAuth redirect → session cookie (`HttpOnly`, `SameSite=Lax`) → back to `returnTo`, log out ends it; E12 POST 201 and E13 DELETE 204 carry the `X-CSRF-Token` from `/me`, the dismissal survives a reload; two tabs → the second save gets the **real 412** and Reload shows the other change. Walk-through of every screen in live mode: no app errors |
| Playwright passes on mocks and against the seeded API | Mocks: **151 passed** (`pnpm e2e`, 3 workers; 244 skipped = screenshots opt-in + `@live-only`). Live: **67 passed** (`pnpm e2e:live`, 1 worker), twice in a row (each run reseeds first) |
| Differences between live and mock | Listed below |

Gates: lint, typecheck clean; Vitest 243 (39 files); `pnpm depcruise` clean. Initial JS 205.6 KB gzip (budget 250, unchanged); accuracy route chunk 3.2 KB gzip; the S8 Recharts code adds 7.1 KB gzip on top of the shared Recharts chunk (lazy).

## Go live
- **Mode default:** builds use `VITE_API_MODE=live` (env.ts default). The dev server, Vitest and `pnpm e2e` stay on mocks unless the mode is set (vite.config.ts pins `mock` for `serve` only). An empty `VITE_API_MODE=` counts as unset.
- **Endpoints:** every endpoint (E01–E16) is Live (local) in Contract §15 and was exercised live through the screens and the live suite. The per-endpoint `VITE_LIVE_ENDPOINTS` passthrough still works for partial setups, but I validated all at once in full live mode rather than one endpoint at a time.
- **Live e2e tagging:** tests that need a non-seeded MSW state, the Mock panel, review screenshots or that store data in an axe state are `@mock-only` (9 flow tests, the non-default-state axe checks, all screenshots). Tests opened with `E10:high` / `E11:small` run live unchanged because the seed serves those for `pred_01JDA1P9Q8`. Tests that change data restore it, and global setup reseeds the mock world first.

## Live vs mock differences
1. **ETag:** live is opaque (`"BAGd5…"`), mock is readable (`"settings-repo_01JD8Y6Q3W-v3"`). The app treats it as opaque; the e2e now reads it from the response.
2. **412 / 410 / 409:** live returns them for real (412 shown in `live.spec.ts`). On mocks they need test overrides (no fixtures; requested in F0).
3. **Latency:** the live API answers in a few ms, while mocks add 300–800 ms. This exposed an axe timing issue (a toast measured mid-fade failed contrast). Axe now waits for finite animations.
4. **Sign-in:** live goes through OAuth redirects (fake GitHub here) and a cookie; mock sign-in flips E04 locally.
5. **Persistence:** live dismissals and settings persist across reloads and tests; mock state resets per load.
6. **Avatars:** `avatars.githubusercontent.com` is blocked in this container, so avatar images fall back. Nothing to fix in the app.
7. **Signed-out first load:** both modes request `/me` and the page's first endpoint before redirecting to login (one extra 401). Unchanged.
8. **API start-up:** the API listens on `::` only and cannot start without IPv6. `live-stack.sh` preloads a dev-only shim (`scripts/ipv4-listen.mjs`); an `API_HOST` setting is requested in docs/agents/api-requests.md.

## Independent review: fixed
- `VITE_API_MODE=` (copied `.env.example`) failed env validation in builds → empty means unset; `.env.example` comments the line out; test added.
- No backtest hid the gate and the UNRESOLVED trend → both stay under the empty state.
- R@10 vs R@25 differed only in lightness (legend swatches identical) → each bar label names its metric (`@10 49%`).
- Live tests restored data only on success → global setup reseeds before every run (reads the DATABASE_URL `live-stack.sh` writes to `e2e/live/.stack.env`).
- `live-stack.sh`:
  - children are started in their own process groups and stopped as groups (checked: nothing left after Ctrl-C);
  - busy ports are refused;
  - "ready" only once the API process is alive and healthy;
  - `docker compose up --wait`;
  - safe empty-array expansion;
  - the Postgres stop command is an array;
  - its own temp folder is removed on exit.
- The mock e2e no longer reuses a running dev server (it may be live).
- Live trends sub-charts are `h4` under the section's `h3` (`ChartWithTable` `headingLevel`).
- The failed-backtest note no longer claims more than the contract says.
- The router plugin ignores `*.test.tsx` in `src/routes` (11 build warnings gone).

## Deviations (agreed / known)
- Live e2e skips `@mock-only` tests (user decision); the mock run keeps every test.
- The baselines chart uses horizontal bars (method names did not fit under vertical bars at 375 px).
- Recall vs budget uses an evenly spaced, categorical k axis (5, 10, 25, 50, 100) to match the table.
- Not changed: the preregistration tooltip shows on hover or focus only, and `ChartWithTable` has both `aria-pressed` and a changing label (F1 component; both work).
- The "running" Vitest checks the polling interval option, not a second request.

## Known gaps
- No staging deploy (Contract §15): staging columns are unchecked, so the live run is local only.
- The F3 500-node timing test is CPU-sensitive. It passed in the 3-worker run; with 4 workers it failed once (F4 and here) and passed alone.
- `live-stack.sh` needs Linux for the no-Docker path (`runuser`, `getent`, Postgres 16 binaries).

## Infra requests
- CI job for `pnpm --filter @ahal/web e2e:live` with Postgres + Redis + the seeded world (added to docs/agents/api-requests.md).
- API `API_HOST` setting (IPv6-less containers), requested in docs/agents/api-requests.md.

## Next
MODE one-milestone · START F6 · GIT local-commits

---

# F6 · Polish: trends, onboarding, copy, a11y, performance (spec §11, §12, §16) — report

Branch `claude/nifty-cray-86ht1u`. Commits:
- overview trends;
- Get started card;
- virtualisation;
- data-analytics;
- copy review;
- a11y audit;
- performance budgets;
- review fixes + this report.

## Acceptance evidence

| Criterion | Evidence |
| --- | --- |
| Trends over time | S3 "Trends over time": weekly dismissal rate (with items shown) and UNRESOLVED rate from E14 `liveTrends`. Chart + "View as table", gaps / "—" for null weeks. An E14 error shows only in that section. `overview.test.tsx`. Weekly CI-minutes-saved series requested (docs/agents/api-requests.md, 2026-12-22); no UI until it exists |
| Onboarding | "Get started" card on S3. Six steps from data the app already reads: E04 installed, E06 backfill, E14 backtest, E08 completed or partial analysis, E15 `updatedBy`, E14 gate. Each step shows text status (Done / To do / Couldn't check) and a link to the screen that completes it ("Ask a repo admin" for non-admins). Dismiss and all-done are remembered per repo in localStorage; after that the card makes no requests. Focus moves to the Overview heading on dismiss. `onboarding.test.tsx` (8) |
| Copy review vs §11 | `lib/copy.test.ts` parses §11 (label table, Uncalibrated tooltip, UNRESOLVED explanation, STATIC/HISTORY/BOTH tooltip, tier tooltips) and compares it with `lib/labels.ts` word for word. Every quoted §11 string was found in source. The templated ones were checked by hand. No copy needed changing |
| WCAG 2.1 AA audit | Table below. Axe 0 violations on every route state × light/dark × 1280/1024/375 |
| Initial JS ≤ 250 KB gzip | **206.3 KB** (python gzip -9 over the scripts in `dist/index.html`; F5 205.6 KB; react-virtual +0.7 KB). Cytoscape, Recharts and every route stay lazy |
| LCP ≤ 2 s on the repo list; CLS ≤ 0.1; INP ≤ 200 ms | Measurements below. Met on mocks and on the live API, at CPU ×1 and ×2 |
| Long tables virtualised above 200 rows | `components/common/useVirtualRows.tsx` (`@tanstack/react-virtual` 3.15.4, window scroller, real `<table>` with `aria-hidden` spacer rows). `aria-rowcount` / `aria-rowindex` give the full count. The focused row and the row whose details are open stay rendered (by id, so a poll or re-sort keeps focus). Used in the graph List view and the PR list (after Load more). Vitest (5 + PR list) and e2e: 500 nodes → < 120 rows rendered, Tab past the window, scroll to row 499, close the details of row 480 → focus back on its row |
| §16 defaults | Below, each decided by default |

Gates: lint, typecheck clean; Vitest **265** (43 files); `pnpm depcruise` clean; build clean.
E2E:
- mock: **437 passed** (`pnpm e2e`, 3 workers; 260 skipped = screenshots opt-in + `@live-only`);
- live (`live-stack.sh`): **178 passed**, re-run after the last fixes;
- perf: 4 passed (mock), 2 passed + 1 skipped (live; the graph check needs mocks);
- screenshots `e2e/screenshots/F6/`: **16** (Get started, trends tables, trends 500, 500-node list; light/dark × 1280/375; reviewed — the 375 px step wrap was fixed).

## Performance (spec §12)
`pnpm --filter @ahal/web e2e:perf`:
- Production build served with `vite preview`, Chromium.
- Throttled with CDP to the spec's "cable": 5 Mbps down, 1 Mbps up, 28 ms RTT.
- CPU ×1 by default; PERF_CPU=2 for a stress run.
- Cold load, median of 5.

| Measure | Budget | Mock ×1 | Mock ×2 | Live ×1 | Live ×2 |
| --- | --- | --- | --- | --- | --- |
| Repo list LCP | ≤ 2000 ms | 1704 | 1884 | 840 | 996 |
| Repo list CLS | ≤ 0.1 | 0 | 0 | 0 | 0 |
| Repo list INP (search box) | ≤ 200 ms | 40 | 80 | 40 | 88 |
| Graph 500 nodes interactive after opening the tab | ≤ 3000 ms | 1318 | 2252 | — | — |
| Graph 500 nodes, cold deep link (whole page load; no spec budget) | — | 3230 | 4052 | — | — |
| CLS: overview / report / accuracy | ≤ 0.1 | 0 / 0.001 / 0 | 0 / 0.001 / 0 | 0 / 0.001 / 0 | 0 / 0.001 / 0 |
| CLS: overview with the Get started card | ≤ 0.1 | 0 | 0 | — | — |

Notes on how much these numbers prove:
- **Latency:** mock numbers include MSW's seeded 300–800 ms latency per request and about 450 ms (at ×2) to download and start MSW itself, which live builds do not ship. `/me` and the page's data are requested in parallel. Live numbers do not include real network distance beyond the throttle.
- **CPU:** ×1 is this container's CPU. ×2 (Chromium's "mid-tier mobile" factor is 4) is the closer stand-in for a mid-range laptop.
- **Noise near the limit:** mock ×2 repo-list LCP first read 2068 ms (median of 3), just over budget. No code change fixed it: longer runs of the same page gave 1904 ms (11 runs, one over 2000) and 1884 ms (5 runs), so the spec now uses 5. Downloading route chunks while MSW starts was tried and dropped, because it did not help (1968 ms).
- **Graph timing:** it starts after the report page has loaded and been idle for 1 s, because the Cytoscape chunk is preloaded on idle. The deep-link row has no such head start: it times app, MSW, report, graph chunk, data and layout from navigation.
- **"Interactive":** the canvas is visible and the main thread has answered a click on it. Layout of graphs over 200 nodes is synchronous (no animation), so this is after layout; it does not check that a node was hit.

Fixes found by measuring:
- **Report page CLS 0.26 → 0.001:** the repo frame column appeared late; it now keeps its space with skeletons while pending.
- **500-node graph 3.6 s → 1.3 s:**
  - the Cytoscape chunk is preloaded when the report is idle;
  - graph data is prefetched on Graph-tab hover or focus;
  - dagre ranks graphs above 200 nodes with `longest-path`. Layout went 1626 → 1024 ms at ×2; network simplex is kept for small graphs.
- **The Get started card would push the overview down when it appeared:** the overview body waits (skeleton) until the card knows whether it shows, and its reads start in the route loader (overview LCP 2.4 → 1.8 s on mocks).

## WCAG 2.1 AA audit (`e2e/a11y.spec.ts`)

| Check | Result |
| --- | --- |
| Axe (wcag2a/aa, 21a/aa) every route state × light/dark × 1280/1024/375 | 0 violations. Fixed: settings form overflow at 375 (grid `minmax(0,1fr)`, fieldset `min-w-0`); wide tables at 375 become a focusable "… (scrolls sideways)" region only while they overflow (scrollable-region-focusable). Every app table has a name (`aria-label` or `<caption>`; the PR, affected and repository tables gained one), so the region is named after it |
| Reflow at 320 px (1.4.10), 8 pages | No page-level horizontal scroll |
| Keyboard sweep, 7 pages | Skip link first. Every stop shows an indicator that focus adds: focused vs unfocused computed outline, painted box-shadow and visible border must differ, after transitions finish. Checked by removing a ring on purpose, which fails. No stop repeats (no traps). Tab panels gained a focus ring |
| Keyboard scrolling of wide tables at 375 | Arrow keys scroll the focused region |
| Reduced motion (2.3.3) | No animation over 20 ms, no `.animate-spin` |
| Esc closes dialogs and returns focus; graph list fallback | Covered since F3/F4 (flows.spec) and still green |

## Copy (spec §11)
| Source | Checked against | Result |
| --- | --- | --- |
| `RISK_TERM_LABEL`, `UNRESOLVED_REASON_LABEL`, tier / mode labels | §11 label table | Equal (Vitest) |
| `COPY.uncalibratedTooltip`, `unresolvedExplanation`, `sourceTooltip` | §11 standard copy | Equal (Vitest) |
| `TIER_TOOLTIP` | §11 tier tooltips | Equal (Vitest) |
| Empty / error / toast strings on every screen | §11 tone (plain, sentence case, no blame, no "!") | Read by hand; no changes |

## §16 open questions: decided by default
1. **Analytics:** no tracking code. `data-analytics` attributes are on key actions, with names from one list (`lib/analytics.ts`); a test checks every name is used and no raw strings exist. The actions: sign in/out, copy test command, open graph, mark as wrong, undo, save settings, load more, view as table, copy fingerprint, onboarding step and dismiss.
2. **Brand:** Inter + neutral zinc, text logo "AHAL" (already in place since F0).
3. **PR list paging:** "Load more" (since F2).
4. **Risk diff between pushes:** not built (S5 history list only).
5. **Mobile:** read-only scope is recorded. Pages are readable at 375 px (axe + reflow above). Write actions are not hidden on phones, because the spec only fixes the scope and asks for no UI.

## Independent review: fixed
- **Graph List view lost the opener row's focus** after the node details closed (the row had scrolled out and unmounted). The selected row, and the last one, stay rendered; e2e added, and checked to fail when the pin is removed.
- **Get started:**
  - claimed "To do" when E14/E08/E15 failed → "Couldn't check" (test with E14 500);
  - "Review the settings" linked non-admins to a read-only page → "Ask a repo admin";
  - partial analyses now count;
  - the card kept fetching (and polling E08) after it was dismissed or complete → no requests once hidden; complete is remembered;
  - its arrival shifted the page → the overview waits for it, and a CLS run covers the new-repo state.
- **Virtualiser pinned the focused row by index:** a poll or re-sort could move focus to another row. It now tracks keys (`getItemKey` = id), so size estimates follow rows too.
- **Focus-indicator e2e was near vacuous** (shadcn controls carry a box-shadow at rest). It now compares focused vs unfocused, only counts painted shadows, and lets transitions finish. Checked with a removed ring.
- **Unnamed wide tables** produced duplicate "Table (scrolls sideways)" regions → PR, affected and repository tables are named.
- **Expanded "+N more" collapsed** when a virtualised row scrolled out → open state lifted to the list.
- **Virtualiser tests** gained geometry checks (spacers + rows = total, body lower on the page) and pinning.
- **Perf caveats:** the CPU factor and the idle preload are stated above; a cold deep link is now timed too, and the CLS pages use medians.

## Deviations (agreed / known)
- **Find-in-page:** in tables over 200 rows it only finds rendered rows. The list search box (graph `q`, PR filters) is the way to find off-screen rows.
- **Mobile read-only:** recorded, not enforced (see §16 item 5).
- **CPU factor:** the perf default is ×1; ×2 is reported as the stress run.
- **Overview load:** the overview body now waits for the card's two reads (E08 first page, E15) unless the card was already dismissed or completed.

## Fixed after the first F6 report
- **Tall List view rows:** the Parents column was squeezed to a sliver (about 110 px rows on phones). It has a fixed width now; rows average 39 px (67 at most, all 500 measured at 375 and 1280) and the virtualiser estimate matches.
- **All-null weekly trend** (S3 and S8): reads "No weeks with enough data yet." instead of empty axes. The table still lists the weeks.

## Known gaps
- **CI:** `.github/workflows/frontend-e2e.yml` runs the live e2e (pull requests, main, nightly) and the performance budgets (nightly, on demand). The mock Playwright suite is not in CI yet (requested since F0), and there is no staging deploy.
- **Weekly CI-minutes series:** waits for the API request.

## Next
All milestones F0–F6 are done. Next: staging deploy (infra), the mock Playwright suite in CI, and the open API requests.

## After F6 · API contract audit: High findings (2026-12-22)
- **Failed log out (E03):** the app went to `/login` whatever the outcome, then straight back in, with no message. It now leaves only on `204` or `401`; any other error keeps the page and says "Could not sign you out. Try again."
- **Another user signs in from a second tab (E04):**
  - The first tab kept the previous user's data, and a write refused with `csrf_failed` was repeated as the new user.
  - `/me` is now checked whenever the tab becomes visible again. If the user changed, the cache is cleared and the page reloads (since 2026-12-23; before that, in place with a notice).
  - The refused write is not repeated.
  - Checked on the live local stack with two sessions for two users (one manual run; the committed tests use fixtures).
- **Lockfile:** nothing to change here; `main` already has the repaired `pnpm-lock.yaml`, and this branch now contains `main`.
- **`commentUrl`:** set by the worker since contract 1.7.0; see the last section (A1).
- **Known limit:** two windows side by side do not trigger the visibility check. The change is noticed at the next `/me` fetch or write.

## API contract audit: Medium findings (2026-12-22)
- **412 on settings (E16):** Reload loads the new settings and puts the user's unsaved changes back on top. If someone else changed the same field, a note says what they saved. The next save sends only the user's own fields with the new ETag. **Deviation:** `docs/frontend-spec.md` §8 S9 still says "your edits are discarded"; the audit brief asked to reload without losing input.
- **Double Undo (E13):** a second undo of the same dismissal (double click, or the row and the toast) is ignored while the first runs.
- **`Retry-After` on 503:** queries wait for it, up to 30 s (first 10 s). A longer wait shows the error with Retry instead of a long skeleton.
- **Unknown enum values:** labels fall back to the raw value, and an unknown analysis status gets a neutral icon instead of crashing the page.
- **Unknown settings fields (E15):** the form checks only what Save would send, so a new field or mode no longer blocks saving.
- **Failed refetch over cached data:** 403/404 removes the cached data and shows the status page (or the error, in a section). Other errors keep the data and show a small notice with Retry.
- **Delivered by the API in contract 1.7.0:** sign-in failures as a redirect, `Retry-After` on 503, `calibrated` on E09 history entries.
- **E11** is cached for good (spec §5.3). E10 no longer is; see the last section (A1).

## API audit fixes on contract 1.7.0 (2026-12-23)
Prompt: FRONTEND-AUDIT-FIXES (built against `main` d1c8326). Only `frontend/` changed; no new dependency. This section
replaces what the two sections above say about the 503 wait, the user switch, `commentUrl`, `calibrated` and E10 caching.

### Findings
| Finding | What changed | Proved by |
| --- | --- | --- |
| CI | Route tests load their route chunks in `beforeAll`. Measured: the split report route took 1.2 s of the first test, the mocked graph canvas 1 ms | `src/test/routes.ts`; `graph.test.tsx` 10 times in a row |
| A1 | "No PR comment". E10 goes stale after 60 s and is asked every 15 s while a report younger than 5 minutes has no link; not in hidden tabs, not after 403/404. A dismissal or undo in flight survives a refetch | `usePrediction.test.tsx`, `prediction.report.test.tsx` |
| A2 | Every failed log out except 401 keeps the page and says "Could not sign you out. Try again." | `session.test.tsx` (204, 401, 429, 500, `csrf_failed`, network error) |
| A3 | Another user from `/me`: cache cleared, page reloaded, the write never repeated. The "unsaved changes" prompt is skipped, or Cancel would keep the first user's form | `api.test.ts`, `session.test.tsx`, `live.spec.ts` (two real sessions) |
| A5 | 412: new dialog text; Reload keeps the edits; the note is at the field both people changed | `settings.test.tsx` (same field, other field, same value, second 412) |
| A6 | One undo per dismissal, across the row and the toast, also after it succeeded | `dismissals.test.tsx` (double click, row + toast, E13 failing) |
| A7 | 503 waits for `Retry-After` up to 30 s; longer: the error with "Try again in about N minutes." | `query.test.ts`, `ErrorState.test.tsx` (5 s, 3600 s, no header) |
| A8 | Unknown enum values: raw text in a neutral style, everywhere a map is keyed by an API enum | `unknown-values.test.tsx`, component tests |
| A9 | The settings form checks only the fields that Save would send | `settings.test.tsx` |
| A11 | A refetch that gives 403/404 replaces the content, and the repository frame around a report. Other failures keep it with a notice, also for the repository details | `QueryView.test.tsx`, `shell.test.tsx`, `prediction.report.test.tsx` |
| A12 | "uncalibrated" in the PR history | `pr.detail.test.tsx` |
| A14 | Requests end after 30 s as `network_error`, not retried by themselves. After a write without an answer: dismiss/undo refetch the report, settings compare with E15, log out asks `/me` | `api.test.ts`, `usePrediction.test.tsx`, `settings.test.tsx`, `session.test.tsx` |
| A15 | `lib/url.ts`: links only for `https:`, else plain text. Also the PR link on S5, which the prompt did not list | `url.test.ts`, `FileLink.test.tsx`, `prediction.report.test.tsx`, `pr.detail.test.tsx` |
| A16 | The note wraps and scrolls; dialogs stay inside the window | `flows.spec.ts` (500 characters, 375 and 1280 px) |
| A17, A18 | 409 refetches the report. A stored dismissal, undo or settings save refreshes overview and accuracy | `usePrediction.test.tsx`, `dismissals.test.tsx`, `useSaveSettings.test.tsx` |
| A19 | `__AHAL_MOCKS__` guards every mock import; live builds drop the mocks and the MSW worker, and fail if a mock gets in | `vite.config.ts` (the build itself) |
| A20 | Search inputs stop at 200 characters; a longer `?q=` is cut to 200 (repositories, pull requests, graph) | `-search.test.ts`, list tests |
| A21 | Graph nodes are looked up in `report.items`; the note uses `!node.isChanged` (Contract.md E11: every unchanged node is an item) | `NodeDetails.test.tsx` |
| A23 | A first load refused with 4xx is not repeated as the page mounts; opened later, it is | `query.test.ts`, `session.test.tsx` |
| A4, A10, A13 | Nothing to change. `pnpm install --frozen-lockfile` works; `/login?error=` with the three codes, and the real callback with a bad `state`, show "Sign-in failed. Try again."; `/repos/abc` shows Not found | checked by hand on the live stack |

### Spec wording to update (`docs/frontend-spec.md`)
1. **§8, S6 header:** `"PR comment" (commentUrl, or muted "No PR comment" when null)`
2. **§5.3, E10:** `staleTime` 60 s; polling: `15 s while commentUrl is null and the report is less than 5 minutes old`
3. **§8, S9, the 412 row:** `Dialog: "Someone else changed these settings. Reload to see their changes. Your edits are kept." [Reload] (your edits go back on top of the new settings; a field both people changed shows what the other person saved)`
4. **§10, `unavailable`:** `Wait for Retry-After up to 30 s, then retry. Longer: ErrorState with "Try again in about N minutes." and Retry`
5. **§10, background refetch:** `403 or 404 replaces the content with the Forbidden or Not-found page. Other errors keep the content with a small notice and Retry`

### Checks (final code, `762a766`)
| Check | Result |
| --- | --- |
| `lint`, `typecheck`, `build` | pass |
| `test` | 344 passed |
| `graph.test.tsx` 10 times in a row | 10 passed |
| `e2e:live` on the seeded API of the merged `main` | 182 passed |
| `e2e` (mocks) | 439 passed, 260 skipped (screenshots only, opt-in) |
| `e2e:perf` (throttled production build) | 4 passed, the 500-node graph included |
| Live production build | no `mockServiceWorker.js`, no MSW or mock chunk |
| By eye and axe (at `bd7fb79`; no screen changed since) | report, Mark as wrong, PR history, settings conflict, graph list, sign-in error: light and dark, 375 and 1280 px, no violations |
| 30 s limit in real Chromium (at `bd7fb79`; that code is unchanged) | a response whose body never ends shows the error with Retry after 30.7 s, asked once |

**A test close to its limit:** "E11 large (500 nodes) is interactive within 3 s" measures wall-clock time on the unbuilt dev
server. It passed in the final run, but took 3.3 s in an earlier one with two browser suites running at once, and can fail
on a busy machine. Alone: `main` 2.5–3.2 s (1 of 10 runs over 3 s, mean 2.74 s), this branch 2.5–3.1 s (1 of 15 over; mean
2.84 s in the 10 runs taken in turn with `main`). The difference is smaller than the spread, so a small slowdown is neither
shown nor ruled out. The limit was not changed.

### Not verified
- Browsers other than Chromium.
- The comment link appearing on a real PR: the link and the polling were tested with fixtures, not with a real worker posting a comment.
- CI on GitHub, because nothing was pushed.

### Independent review
A separate agent checked the diff against the prompt. Fixed, each with a test that fails without the fix:
- Marking a second item cancelled the report check of the first (after a 409 or timeout), which then kept a wrong reason or hung.
- After a save that timed out but was stored, the next edit said "Someone else saved …" about the user's own value.
- The toast's Undo after a successful row Undo ended in "Not found".
- Two labels showed "undefined" for unknown values.
- The repository frame stayed around a report that was no longer accessible.

A second look at those fixes found two more, also fixed with tests: when one failing refetch checked two timed-out dismissals
(or the browser was offline), an item stayed pending and the toast claimed that the report shows what is saved; and an undo
was ignored if its ID had been undone before.

Fixed without a test of its own: the timeout no longer depends on how a browser names an aborted body read.

### Left as it is
- **Long 503 while polling:** screens that already show data keep asking every 10–30 s, whatever `Retry-After` says.
- **"Load more" that fails** shows the general "Couldn't load the latest data" notice at the top, not a message at the button.
- **The refetch notice** appears together with its live region, which some screen readers do not announce.
- **A3** discards the first user's unsaved edits without asking. That is intended: they must not be saved as the second user.
- **A1** measures 5 minutes with the browser's clock.
- **Commits:** the first versions of A2, A3, A5–A9 and A11 were pushed earlier in two combined commits; everything since is one commit per finding or group.
