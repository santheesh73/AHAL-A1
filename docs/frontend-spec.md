# AHAL AI — Frontend Specification (v1)

> **Status:** Draft v1.0 · 2026-11-29
> **Audience:** Claude Code frontend sessions (and any frontend developer) working in `frontend/`. Originally written for Antigravity; see ADR 0021.
> **Location in repo:** `docs/frontend-spec.md`
> **Read with:** `shared/contracts/Contract.md` (API, field names, errors) · `docs/prd.md` Section 6 (UX; the PRD is committed as `docs/AHAL-AI-PRD-v1.0.pdf`) · `frontend/CLAUDE.md` = `frontend/AGENTS.md` (working rules).
> **Scope:** Stage 1 (Predict) dashboard. Everything here is buildable on mocks before the backend exists.

---

## Contents

1. [What you are building](#1-what-you-are-building)
2. [Ground rules](#2-ground-rules)
3. [Tech stack and setup](#3-tech-stack-and-setup)
4. [Folder structure and conventions](#4-folder-structure-and-conventions)
5. [App architecture](#5-app-architecture)
6. [Design system](#6-design-system)
7. [App shell and navigation](#7-app-shell-and-navigation)
8. [Screens](#8-screens)
9. [Shared components](#9-shared-components)
10. [Errors, loading and empty states](#10-errors-loading-and-empty-states)
11. [Formatting and copy](#11-formatting-and-copy)
12. [Accessibility and performance](#12-accessibility-and-performance)
13. [Testing](#13-testing)
14. [Milestones](#14-milestones)
15. [Definition of done](#15-definition-of-done)
16. [Open questions](#16-open-questions)

---

## 1. What you are building

AHAL predicts what a pull request will break. Its main surface is a GitHub check and PR comment (built by the backend). The **dashboard** is where engineers go deeper:

- see every affected symbol with the evidence behind it,
- explore the blast radius as a graph,
- copy the tests to run,
- mark predictions as wrong,
- check how accurate AHAL is for their repo,
- and (admins) configure AHAL per repo.

**Product principles that shape the UI**

1. **Evidence before opinion.** Every affected item links to `file:line` on GitHub and can show the chain of calls that connects it to the change.
2. **Never hide uncertainty.** UNRESOLVED counts are always visible, even when `0`. Scores are labelled "uncalibrated" until calibration is published.
3. **Quiet by default.** Low-risk work recedes; high-risk work stands out. Colour is never the only signal.
4. **Deterministic output.** The UI never invents, summarises or re-ranks data. It renders what the API returns, in the order returned.

---

## 2. Ground rules

| Rule | Detail |
| --- | --- |
| Scope | Edit only `frontend/`. Never edit `shared/contracts/`, `backend/` or any other folder. |
| API changes | Need a field or endpoint? Add a request to `docs/agents/api-requests.md` and continue on mocks. |
| Types | Import all API types from `@ahal/contracts` (generated). No hand-written API types. |
| Network | No `fetch()` outside `src/lib/api.ts`. |
| Mocks first | Build every screen on MSW mocks from `shared/contracts/mocks/`. Switch endpoints to live only when `Contract.md` marks them live. |
| Ordering | Render `risk.terms`, `items` and other lists in API order. Never re-sort unless the user picks a sort. |
| Text generation | Never generate summaries or explanations client-side. Show `summary` only when the API returns it. |

---

## 3. Tech stack and setup

| Concern | Choice |
| --- | --- |
| Framework | React 19 + Vite + TypeScript (`strict: true`, `noUncheckedIndexedAccess: true`) |
| Routing | TanStack Router (file-based routes, typed search params) |
| Server state | TanStack Query v5 |
| API client | `openapi-fetch` with types from `@ahal/contracts` (`openapi-typescript` output) |
| Forms | React Hook Form + `@hookform/resolvers/zod` using Zod schemas exported by `@ahal/contracts` |
| UI | Tailwind CSS + shadcn/ui (Radix primitives), `lucide-react` icons, `sonner` toasts |
| Graph | Cytoscape.js + `cytoscape-dagre` (lazy-loaded) |
| Charts | Recharts (lazy-loaded with the accuracy route) |
| Dates | `date-fns` |
| Mocks | MSW 2 |
| Tests | Vitest + Testing Library, Playwright, `@axe-core/playwright` |

### Commands

```bash
pnpm fe:dev                         # dev server on mocks (http://localhost:5173)
pnpm --filter @ahal/web test        # unit + component tests
pnpm --filter @ahal/web e2e         # Playwright
pnpm --filter @ahal/web gen:api     # regenerate client types after a contract change
pnpm --filter @ahal/web lint
pnpm --filter @ahal/web typecheck
pnpm --filter @ahal/web build
```

### Environment variables

| Variable | Example | Purpose |
| --- | --- | --- |
| `VITE_API_BASE_URL` | `http://localhost:4000` | API origin (paths add `/api/v1`) |
| `VITE_API_MODE` | `mock` \| `live` | `mock` = MSW serves everything; `live` = real API |
| `VITE_LIVE_ENDPOINTS` | `E04,E05,E06` | In `mock` mode, these endpoint IDs pass through to the real API (gradual switch-over) |
| `VITE_GITHUB_APP_INSTALL_URL` | `https://github.com/apps/ahal-ai/installations/new` | "Install the GitHub App" button |
| `VITE_SENTRY_DSN` | — | Optional error reporting |

---

## 4. Folder structure and conventions

```text
frontend/
├── src/
│   ├── routes/                              file-based routes (TanStack Router)
│   │   ├── __root.tsx                       providers, error + not-found boundaries
│   │   ├── index.tsx                        redirect → /repos
│   │   ├── login.tsx
│   │   ├── repos.index.tsx                  S2 repo list
│   │   ├── repos.$repoId.tsx                repo layout (sub-nav, repo header)
│   │   ├── repos.$repoId.index.tsx          S3 overview
│   │   ├── repos.$repoId.prs.index.tsx      S4 PR list
│   │   ├── repos.$repoId.prs.$prNumber.tsx  S5 PR detail
│   │   ├── repos.$repoId.accuracy.tsx       S8 accuracy
│   │   ├── repos.$repoId.settings.tsx       S9 settings
│   │   └── predictions.$predictionId.tsx    S6 prediction report (+ S7 graph tab)
│   ├── features/
│   │   ├── auth/            useMe, useRequireAuth, LoginButton
│   │   ├── repos/           RepoTable, RepoHeader, BackfillProgress, TierBadge
│   │   ├── overview/        OverviewCards, RiskTrendChart, WindowSelect
│   │   ├── prs/             PrTable, PrFilters, AnalysisStatusChip, PredictionHistory
│   │   ├── predictions/     RiskPanel, AffectedTable, EvidencePath, TestsPanel,
│   │   │                    TestGapsPanel, UnresolvedPanel, SummaryCard, DismissDialog
│   │   ├── graph/           BlastRadiusGraph, GraphControls, NodeDetails, GraphListView
│   │   ├── accuracy/        MethodsChart, RecallCurveChart, LiveTrends, GateCard
│   │   └── settings/        SettingsForm, UsageMeters
│   │   (each feature: components/, hooks/, utils/, *.test.tsx)
│   ├── components/
│   │   ├── ui/              shadcn/ui primitives (generated, lightly themed)
│   │   └── common/          RiskBadge, ScoreMeter, SourceTag, FileLink, CopyButton,
│   │                        EmptyState, ErrorState, Uncalibrated, RelativeTime, ShortSha
│   ├── lib/
│   │   ├── api.ts           openapi-fetch client + middleware (CSRF, errors, request id)
│   │   ├── query.ts         QueryClient + query key factory
│   │   ├── errors.ts        ApiError class, problem+json parsing, code → UI mapping
│   │   ├── format.ts        numbers, percentages, durations, dates
│   │   └── env.ts           typed env access
│   ├── mocks/
│   │   ├── browser.ts       MSW worker setup
│   │   ├── handlers.ts      one handler per endpoint, serving shared/contracts/mocks
│   │   ├── state.ts         active mock state per endpoint
│   │   └── MockPanel.tsx    dev-only state switcher
│   ├── styles/globals.css   Tailwind layers + design tokens
│   └── main.tsx
├── e2e/                     Playwright specs
├── public/
├── AGENTS.md
├── index.html
├── package.json             name: @ahal/web
└── vite.config.ts
```

**Conventions**

- Files: components `PascalCase.tsx`, hooks `useThing.ts`, utilities `camelCase.ts`.
- Import alias `@/` → `frontend/src/`.
- A feature may import from `components/`, `lib/` and its own folder; features never import each other's internals (export what's shared through `components/common`).
- One component per file; colocate its test as `Component.test.tsx`.
- No default exports except route files.

---

## 5. App architecture

### 5.1 Data flow

```
Route loader / component
   └── useQuery(queryKeys.x(...))         TanStack Query cache
         └── api.GET('/repos/{repoId}')   openapi-fetch (typed by @ahal/contracts)
               └── middleware: credentials, CSRF, X-Request-Id, problem+json → ApiError
                     └── MSW (mock mode) or real API (live mode)
```

- Server data lives only in TanStack Query. **No global client store.** Filters, tabs and graph controls live in the URL (typed search params). Ephemeral UI state (open dialogs) stays in components.
- Route loaders call `queryClient.ensureQueryData` so navigation shows cached data immediately.

### 5.2 API client (`src/lib/api.ts`)

- `createClient<paths>({ baseUrl: VITE_API_BASE_URL + '/api/v1', credentials: 'include' })`.
- Middleware:
  - Adds `X-CSRF-Token` (from the cached `GET /me`) to every `POST`, `PATCH`, `DELETE`.
  - Adds `X-Request-Id` (UUID v4) to every request.
  - Converts non-2xx responses into `ApiError { status, code, detail, requestId, errors? }` from the RFC 9457 body.
  - On `403 csrf_failed`: refetch `/me` once and retry the request once.
  - On `401 unauthenticated`: clear the query cache and redirect to `/login?returnTo=<current path>`.

### 5.3 Query keys and caching

| Data | Endpoint | Query key | `staleTime` | Polling |
| --- | --- | --- | --- | --- |
| Current user | E04 | `['me']` | 5 min | — |
| Repo list | E05 | `['repos', { installationId, q }]` (infinite) | 60 s | Every 10 s while any repo has `backfill.status` `pending`/`running` |
| Repo | E06 | `['repo', repoId]` | 60 s | Every 10 s while backfilling |
| Overview | E07 | `['overview', repoId, window]` | 60 s | — |
| PR list | E08 | `['prs', repoId, filters]` (infinite) | 30 s | Every 15 s while any visible row is `queued`/`running` |
| PR detail | E09 | `['pr', repoId, prNumber]` | 30 s | Every 10 s while latest analysis is `queued`/`running` |
| Prediction | E10 | `['prediction', predictionId]` | `Infinity` (immutable) | — |
| Graph | E11 | `['graph', predictionId, depth, sources, limit]` | `Infinity` | — |
| Accuracy | E14 | `['accuracy', repoId]` | 5 min | Every 30 s while `backtest.status = 'running'` |
| Settings | E15 | `['settings', repoId]` | 0 | — |

Polling stops when the tab is hidden (`refetchIntervalInBackground: false`).

### 5.4 Mutations

| Action | Endpoint | Behaviour |
| --- | --- | --- |
| Mark item wrong | E12 | Optimistic: set `item.dismissed` in `['prediction', id]`. On error, roll back and show the error. On success, toast with **Undo**. |
| Undo dismissal | E13 | Optimistic: clear `item.dismissed`. `410` → toast "Undo window has passed" and restore. |
| Save settings | E16 | Not optimistic. Send `If-Match` with the ETag from E15. On `200`, replace the cache. |
| Log out | E03 | Clear cache, go to `/login`. |

### 5.5 Authentication

1. `__root.tsx` loads `GET /me`. While loading, show the shell skeleton.
2. `401` → `/login?returnTo=…`.
3. Login button sets `window.location` to `{API}/api/v1/auth/github/login?returnTo=<path>`.
4. After GitHub, the API redirects back to the web app at `returnTo` with the session cookie set.
5. `/login?error=access_denied` → show "Sign-in was cancelled" above the button.
6. `me.installations` empty → repo list shows the install state (S2).

### 5.6 Mocks

- MSW handlers serve JSON from `shared/contracts/mocks/<endpointId>/<state>.json`.
- **Selecting a state:** URL `?mock=E10:partial,E05:empty` (persisted to `sessionStorage`), or the dev-only **Mock panel** (bottom-right, `Ctrl+Shift+M`) listing each endpoint and its states. Default state is `default.json` (or the first file).
- Handlers simulate latency (300–800 ms random, fixed seed in tests) so loading states are visible.
- `VITE_LIVE_ENDPOINTS` endpoints bypass MSW (`passthrough()`).
- Every screen must be checked against **every** mock state listed in `Contract.md` Section 15.

---

## 6. Design system

### 6.1 Foundations

| Token | Value |
| --- | --- |
| Font | Inter (UI), JetBrains Mono (code, symbols, SHAs) |
| Type scale | 12 / 14 (body) / 16 / 20 / 24 / 30 px |
| Spacing | 4 px base (Tailwind default) |
| Radius | 8 px cards, 6 px inputs, full for badges |
| Layout | Content max width 1440 px; 24 px page padding |
| Themes | Light and dark, following the system setting, with a manual toggle in the user menu |

### 6.2 Semantic colours

Define as CSS variables in `globals.css` (light / dark). Text on tinted backgrounds must meet WCAG AA (4.5:1).

| Token | Meaning | Light | Dark |
| --- | --- | --- | --- |
| `--risk-low` | Low band | emerald-700 on emerald-50 | emerald-300 on emerald-950 |
| `--risk-medium` | Medium band | amber-800 on amber-50 | amber-300 on amber-950 |
| `--risk-high` | High band | red-700 on red-50 | red-300 on red-950 |
| `--source-static` | STATIC edge/item | sky-700 | sky-300 |
| `--source-history` | HISTORY edge/item | violet-700 | violet-300 |
| `--source-both` | BOTH | teal-700 | teal-300 |
| `--unresolved` | UNRESOLVED | zinc-600 | zinc-400 |
| `--changed` | Changed symbol (graph) | blue-600 | blue-400 |
| `--status-warning` | Partial, over budget, low history | amber-700 | amber-300 |
| `--status-error` | Failed | red-700 | red-300 |

**Colour is never the only signal:** risk badges always include the band word, source tags always include the text `STATIC`/`HISTORY`/`BOTH`, and graph styles also differ by line style and shape.

### 6.3 Core visual components

| Component | Spec |
| --- | --- |
| `RiskBadge` | Pill: `High · 72`. Band colour; adds `Uncalibrated` marker (dotted underline + tooltip) when `calibrated` is false. Sizes `sm` (tables), `lg` (headers). |
| `ScoreMeter` | Horizontal 0–100 bar with band thresholds at 30 and 65 marked; filled to `score`; numeric value and band word beside it. |
| `SourceTag` | Small outlined tag: `STATIC`, `HISTORY`, `BOTH`. |
| `TierBadge` | `Full history`, `Standard history`, `Low history` (warning style) with tooltip explaining the tier. |
| `AnalysisStatusChip` | `Queued`, `Analysing…` (spinner), `Completed`, `Partial` (warning), `Over budget` (warning), `Failed` (error). |
| `FileLink` | Monospace `path/to/file.ts:88`, opens `ref.url` in a new tab; long paths truncate from the left with full path in a tooltip. |

---

## 7. App shell and navigation

```
┌──────────────────────────────────────────────────────────────────────┐
│ AHAL  [Installation ▾]  [Repo ▾]                    [theme] [avatar ▾]│  top bar
├──────────────┬───────────────────────────────────────────────────────┤
│ Overview     │  Breadcrumbs: team-ragnarok / storefront / PR #482      │
│ Pull requests│                                                         │
│ Accuracy     │  Page content                                           │
│ Settings     │                                                         │
└──────────────┴───────────────────────────────────────────────────────┘
```

- **Top bar:** logo (links to `/repos`), installation switcher (hidden if only one), repo switcher (searchable, from E05), theme toggle, user menu (GitHub login, Log out).
- **Repo sub-nav** (inside `/repos/$repoId/*` and on the prediction page once its `repoId` is known): Overview, Pull requests, Accuracy, Settings. Settings shows a lock icon when `permissions.canAdmin` is false.
- **Repo header** (top of every repo page): `fullName`, `TierBadge`, private/public icon, backfill progress if not completed, link to the repo on GitHub.
- Below 1024 px the sub-nav collapses into a tab bar under the repo header.

---

## 8. Screens

Each screen lists: route, endpoints, layout, states, interactions and acceptance criteria. Field names refer to `Contract.md` types.

### S1 · Login — `/login`

**Endpoints:** none directly (E01 via full-page redirect).

**Layout:** centred card: logo, one line ("See what a pull request will break before you merge it."), **Sign in with GitHub** button, small note: "AHAL requests read-only access."

**States:** `?error=access_denied` → inline alert "Sign-in was cancelled. Try again." Any other `error` → "Sign-in failed. Try again."

**Acceptance**
- [ ] Button navigates to `{API}/api/v1/auth/github/login?returnTo=<returnTo or /repos>`.
- [ ] Already signed-in users visiting `/login` are redirected to `/repos`.

---

### S2 · Repo list — `/repos`

**Endpoints:** E04 (installations), E05 (`installationId`, `q`, paging).

**Layout:** page title "Repositories", search box (debounced 300 ms, `?q=`), installation filter if more than one. Table:

| Column | Source |
| --- | --- |
| Repository | `fullName` + private/public icon |
| History | `TierBadge` from `tier` |
| Status | `backfill` → "Ready" / progress bar `progress` with "Indexing history…" / "Failed" with `error` tooltip |
| Last activity | `lastActivityAt` relative time, "—" if null |

Row click → `/repos/$repoId`. "Load more" button when `nextCursor` is non-null.

**States**

| State | Mock | UI |
| --- | --- | --- |
| Normal | `E05/default` | Table |
| No installations | `E04/no-installations` | Empty state: "Install AHAL on GitHub to get started" + button to `VITE_GITHUB_APP_INSTALL_URL` |
| No repos | `E05/empty` | Empty state: "No repositories yet. Add repositories to the AHAL GitHub App." + same button |
| Backfilling | `E05/backfilling` | Progress bars; polling on (5.3) |
| Low history | `E05/low-history` | Warning `TierBadge` |
| Backfill failed | `E05/backfill-failed` | Error status with message |

**Acceptance**
- [ ] Search and installation filter are reflected in the URL and survive reload.
- [ ] Progress updates without a page reload while backfilling.

---

### S3 · Repo overview — `/repos/$repoId`

**Endpoints:** E06, E07 (`window`).

**Layout**
1. Repo header (Section 7). Window selector `7d | 30d | 90d` (`?window=`, default `30d`).
2. **Four stat cards:**
   - **Predictions:** `predictions.total` with a small band split bar (`byBand.low/medium/high`) and counts.
   - **Dismissal rate:** `dismissalRate` as %; "Not enough data" when null. Helper text: "Share of shown items marked wrong".
   - **CI minutes saved:** `ciMinutesSaved.total` and `percentVsRunAll`; label "estimated" when `enforced` is false; "No CI data yet" when null.
   - **Accuracy:** `accuracy.recallAt25` as "64% recall@25" + `Uncalibrated` marker; "Backtest pending" when null. Links to S8.
3. **UNRESOLVED rate** line under the cards: "9% of call edges could not be resolved", with an info tooltip (copy in Section 11).
4. **Risk trend:** stacked bar chart by `weekStart` (low/medium/high) from `riskTrend`, with a "View as table" toggle.
5. **High-risk PRs** shortcut: link to `/repos/$repoId/prs?band=high`.

**States:** `E07/default`, `E07/backfilling` (banner "Still indexing history: numbers are partial"), `E07/no-data` (empty state with link to install docs). 404 → not-found page.

**Acceptance**
- [ ] Null metrics show their specific empty wording, never `0` or `NaN`.
- [ ] Changing the window refetches only E07.

---

### S4 · Pull requests — `/repos/$repoId/prs`

**Endpoints:** E08.

**Filters (URL search params):** `state` (Open / Merged / Closed / All; default Open), `band` (multi-select Low/Medium/High), `status` (multi-select), `q` (search, debounced), `sort` (`updated` default, `risk`).

**Table**

| Column | Source / rendering |
| --- | --- |
| Pull request | `#number title` (title truncates to 1 line), author avatar + login below in muted text |
| Risk | `RiskBadge` from `latestAnalysis.score/band/calibrated`; see status rules below |
| Affected | `itemsTotal` |
| Tests | `testsSelected` |
| Gaps | `testGaps` (warning colour if > 0) |
| Unresolved | `unresolved` |
| Status | `AnalysisStatusChip` |
| Updated | relative `updatedAt` |

**Status rules for the Risk column**

| `latestAnalysis` | Risk cell |
| --- | --- |
| `null` | "Not analysed" (muted) |
| `queued` / `running` | `AnalysisStatusChip`, no score |
| `completed` | `RiskBadge` |
| `partial` | `RiskBadge` + warning icon (tooltip: "Some code could not be analysed") |
| `over_budget` | `RiskBadge` (structural only) + "Over budget" chip |
| `failed` | "Analysis failed" (error) |

Row click → `/repos/$repoId/prs/$prNumber`. Ctrl/Cmd-click opens in a new tab (rows are real links). "Load more" for paging.

**States:** `E08/default`, `E08/empty` ("No pull requests match these filters" + "Clear filters"), `E08/mixed-status` (every status renders correctly).

**Acceptance**
- [ ] All filters are in the URL; back/forward restores them.
- [ ] Rows in `queued`/`running` update to their result without reload (polling).

---

### S5 · PR detail — `/repos/$repoId/prs/$prNumber`

**Endpoints:** E09.

**Layout**
1. Header: `#number title`, state badge (Open/Merged/Closed), author, base branch, link "View on GitHub".
2. **Latest analysis card:** large `RiskBadge`, counts (affected, tests, gaps, unresolved), `AnalysisStatusChip`, button **Open report** → `/predictions/$predictionId`.
3. **Prediction history:** list of `predictions` (newest first): short `headSha`, `RiskBadge`, status, created time. Each row links to its report. If more than one, show a small line of score per push (optional, P2).

**States:** latest `queued`/`running` → card shows status and polls; `failed` → error card with "AHAL could not analyse this push"; 404 → not-found.

**Acceptance**
- [ ] When the latest analysis finishes, the card switches to the result without reload.

---

### S6 · Prediction report — `/predictions/$predictionId`

**Endpoints:** E10 (report), E11 (graph tab), E12/E13 (dismissals).

This page mirrors the PR comment (PRD Section 6) with full detail. Prediction data is immutable; cache forever.

**Layout**

1. **Header:** `PR #prNumber` (link to S5) · repo name · `ShortSha(headSha)` · created time · `TierBadge` · links "Check run" (`checkRunUrl`) and "PR comment" (`commentUrl`, or muted "No comment posted (low risk)" when null).
2. **Warnings banner** (if `warnings` non-empty): one line per warning `message`, warning style. `status = 'partial'` or `'over_budget'` also shows here.
3. **Risk panel** (left on ≥1280 px, top otherwise):
   - `ScoreMeter` with `RiskBadge lg`.
   - `Uncalibrated` note when `risk.calibrated` is false, plus `weightsVersion` in muted text.
   - **Terms list in API order:** for each term: name (human label, Section 11), horizontal bar of `contribution` (points out of the score), `explanation` text. Terms with `contribution = 0` are shown muted, not hidden.
4. **Summary card** (only if `summary` non-null): text + muted line "Generated from computed results and checked against the code graph."
5. **Tabs** (`?tab=` in URL; default `affected`):

   **Affected (`itemsTotal`)**
   - Table of `items` in rank order: Rank · kind icon · symbol (`FileLink` + symbol name) · Depth · `SourceTag` · "Public" marker if `isPublicSurface` · "Changed" marker if `isChanged` · actions.
   - Row expands to show `EvidencePath`: the chain `from → to` for each evidence entry, with `edgeKind`, `resolution` and, for co-change, `support` and `confidence` ("changed together in 34 commits, 81% of the time").
   - Actions: **Mark as wrong** (opens `DismissDialog`); if `dismissed` is set, show "Marked wrong · {reason}" with **Undo**.
   - If `itemsTotal > items.length`: footer "Showing top {items.length} of {itemsTotal}. Open the graph to see all."

   **Tests (`tests.selectedCount`)**
   - Command box with `tests.command` in monospace and `CopyButton`.
   - Stats: `selectedCount` of `totalTestFiles` test files; `estMinutesSaved` ("~11.5 min saved"); `narrowedFrom` badge ("Narrowed within Turborepo affected set").
   - List of `selected` with `via` tag (`static`, `coverage`, `both`).

   **Test gaps (`testGaps.length`)**
   - List of symbols with `FileLink` and kind. Empty: "Every changed symbol is reached by at least one test."

   **Unresolved (`unresolved.count`)**
   - Explanation copy (Section 11).
   - Bar list of `byReason` (only reasons > 0, sorted by API key order).
   - `samples` list: `FileLink` + reason label.
   - Count `0`: "AHAL resolved every call in this change." (Tab still visible.)

   **Graph** → S7.

**States:** `E10/high`, `medium`, `low`, `partial`, `over-budget`, `low-history`, `with-summary`, `zero-unresolved`. 404 → not-found.

**Acceptance**
- [ ] Terms render in API order with all 7 present.
- [ ] Unresolved count is visible in the tab label even when 0.
- [ ] "Uncalibrated" appears wherever the score appears when `calibrated` is false.
- [ ] Copy button copies the exact `command` and announces "Copied" to screen readers.
- [ ] Tab is in the URL; reloading keeps it.

---

### S7 · Blast-radius graph — `/predictions/$predictionId?tab=graph`

**Endpoints:** E11 (`depth`, `source`, `limit`).

**Layout:** controls bar on top, canvas filling the remaining height (min 560 px), node details panel on the right (320 px) when a node is selected.

**Controls (URL params):** depth slider 1–6 (`?depth=`, default 6) · source checkboxes STATIC / HISTORY / BOTH (`?source=`) · search box (highlights matching nodes) · Fit · Zoom in/out · **List view** toggle (`?view=list`).

**Rendering (Cytoscape + dagre, left → right, changed symbols on the left)**

| Element | Style |
| --- | --- |
| Changed node (`isChanged`) | Filled `--changed`, bold label |
| Node size | 24–56 px, scaled by `riskContribution` |
| Node shape by `kind` | route = diamond, component = round-rectangle, job = hexagon, file = rectangle, others = ellipse |
| Public surface | Thick outline |
| Test gap (`hasTestGap`) | Dashed `--status-warning` outline |
| STATIC edge | Solid, `--source-static` |
| HISTORY edge | Dashed, `--source-history` |
| UNRESOLVED (`resolution = 'UNRESOLVED'`) | Dotted, `--unresolved` |
| Labels | `label`, shown at zoom ≥ 0.6 or on hover/selection |

**Node details panel:** label, `FileLink`, kind, depth, source, flags, and (for item nodes, `id` starting with `item_`) the evidence and the **Mark as wrong** action.

**Truncation:** when `truncated` is true, banner "Showing {nodes.length} of {totalNodes} nodes. Lower the depth or filter sources to focus."

**List view (accessible fallback):** table of nodes (label, kind, depth, source, file link, parents), sortable, keyboard navigable. Always available; it is the screen-reader path.

**Performance:** lazy-load Cytoscape only when the tab opens; animations off above 200 nodes; 500-node mock (`E11/large`) interactive within 3 s.

**States:** `E11/small`, `E11/large`, `E11/truncated`; loading skeleton; error state with retry.

**Acceptance**
- [ ] Depth and source filters refetch E11 and keep the selected node if it still exists.
- [ ] Edge styles differ by line style, not only colour.
- [ ] List view exposes the same nodes as the canvas.

---

### S8 · Accuracy — `/repos/$repoId/accuracy`

**Endpoints:** E14.

**Layout**
1. **Backtest card:** status, `prCount` PRs, `labelTiers`, `completedAt`, link to `reportUrl`, `preregistrationHash` (monospace, copyable) with tooltip "Fingerprint of the thresholds fixed before the test ran".
2. **Recall vs baselines:** grouped bar chart of `recallAt10` and `recallAt25` per method (AHAL highlighted, baselines muted). Method labels: AHAL, Co-change only, Static only, Directory proximity, Changed files only. "View as table" toggle shows all four metrics.
3. **Recall vs budget:** line chart from `recallCurve` (x = k, y = recall), one line per method.
4. **Test selection:** `testSelection.recall` and `ciTimeSavedPercent` as stat tiles.
5. **Live trends:** two small line charts: dismissal rate by week (gaps where `rate` is null) and UNRESOLVED rate by week.
6. **Gate card:** "Enforced test selection: Eligible" (success) or "Not yet eligible" + `gates.reason`.

**States:** `E14/default`; `E14/no-backtest` (empty state: "AHAL runs a backtest after it finishes indexing history."); `backtest.status = 'running'` (progress state, polling); `E14/not-eligible`.

**Acceptance**
- [ ] Every chart has a table alternative.
- [ ] Baseline labels match the PRD names.

---

### S9 · Settings — `/repos/$repoId/settings`

**Endpoints:** E15 (read, keep `ETag`), E16 (save), E06 (`permissions.canAdmin`).

**Form** (React Hook Form + Zod schema from `@ahal/contracts`):

| Field | Control | Rules / help text |
| --- | --- | --- |
| `mode` | Radio: **Advisory** ("Never blocks merges") / **Required for High** ("High-risk PRs need one reviewer to acknowledge AHAL's report") | |
| `commentThreshold` | Slider 0–100 + number input | Preview: "PRs scoring below {n} get a check but no comment." |
| `enforceTestSelection` | Switch | Disabled when `enforceTestSelectionEligible` is false, with the reason from E14 `gates.reason` and a link to S8 |
| `llmSummary` | Switch | Help: "Sends computed facts (symbol names, file paths, scores) to the LLM provider. Never source code." Requires `budget.llmTokensPerMonth` > 0 (inline error) |
| `budget.computeMinutesPerMonth` | Number input | 60–100,000 |
| `budget.llmTokensPerMonth` | Number input | 0–50,000,000 |
| `usage` | Read-only meters | "212 of 600 compute minutes used this month" |

Footer: last updated by `updatedBy.login` at `updatedAt`; **Save changes** (disabled until dirty); **Discard**.

**Non-admin** (`canAdmin` false or `E15/non-admin`): whole form read-only, banner "Only repo admins and maintainers can change settings."

**Errors**

| Response | UI |
| --- | --- |
| `409 gate_not_met` | Inline error on the switch with `detail` |
| `412 precondition_failed` | Dialog: "Someone else changed these settings. Reload to see their changes." [Reload] (your edits are discarded) |
| `422 validation_failed` | Map `errors[].path` to fields |
| `403 forbidden` | Switch the form to read-only + banner |

Leaving the page with unsaved changes asks for confirmation.

**Acceptance**
- [ ] Client validation matches server rules (same Zod schema).
- [ ] Saving sends only changed fields and `If-Match`.

---

### S10 · Not found and errors

- **Not found** (unknown route or `404 not_found`): "We couldn't find that. It may not exist or you may not have access." + link to `/repos`.
- **Forbidden** (`403 forbidden` on a page load): "You don't have access to this repository on GitHub."
- **Crash** (render error boundary): "Something went wrong" + **Reload** + `requestId` if available.

---

## 9. Shared components

| Component | Used in | Notes |
| --- | --- | --- |
| `DismissDialog` | S6, S7 | Reasons (radio): Dynamic dispatch, Test-only change, Generated code, Not relevant, Other. Note textarea required for Other (1–500 chars, counter). Submit → E12. `409` → "You already marked this" and sync state. |
| `EvidencePath` | S6, S7 | Vertical chain of `FileLink` steps with edge labels (`calls`, `imports`, `routes to`, `renders`, `changes with`). Resolution shown as a small tag; UNRESOLVED steps in `--unresolved`. |
| `CopyButton` | S6, S8 | Copies text; button label changes to "Copied" for 2 s; `aria-live="polite"`. |
| `RelativeTime` | Everywhere | "5 min ago"; absolute local time in a tooltip and `title`. |
| `ShortSha` | S5, S6 | First 7 chars, monospace, copy on click. |
| `EmptyState` | Everywhere | Icon, title, one sentence, optional action. |
| `ErrorState` | Everywhere | Title, `detail` for 4xx or generic text for 5xx, **Retry**, `requestId` in small text. |
| `Uncalibrated` | Every score | Dotted-underline word "uncalibrated" with tooltip (Section 11). |
| `ChartWithTable` | S3, S8 | Wraps a Recharts chart with a "View as table" toggle rendering the same data. |

---

## 10. Errors, loading and empty states

### Loading

- Use skeletons shaped like the final content; never a full-page spinner after the first load.
- Show skeletons only after 200 ms (avoid flashes on fast responses).
- Background refetches never replace content with skeletons.

### Error code → UI

| `code` | UI |
| --- | --- |
| `unauthenticated` | Redirect to `/login?returnTo=…` |
| `forbidden` | Forbidden page (page load) or read-only + banner (settings) |
| `csrf_failed` | Silent retry once (5.2); then toast "Your session changed. Reload the page." |
| `not_found` | Not-found page |
| `conflict` | Inline message from `detail` |
| `gate_not_met` | Inline on the related control |
| `undo_window_expired` | Toast "Undo window has passed" |
| `precondition_failed` | Reload dialog (S9) |
| `validation_failed` | Field errors |
| `rate_limited` | Toast "Too many requests. Retrying in {Retry-After}s" + automatic retry |
| `internal`, `unavailable` | `ErrorState` with Retry and `requestId` |

Queries retry up to 2 times for `5xx` and network errors (exponential backoff), never for `4xx`.

---

## 11. Formatting and copy

### Formatting

| Value | Format | Example |
| --- | --- | --- |
| Score | Integer | `72` |
| Rate (0–1) | Percent, 0 decimals; 1 decimal below 10% unless whole | `18%`, `9%`, `9.4%` |
| Minutes | Integer with separators; hours when ≥ 120 | `1,840 min` → `30.7 h` |
| Counts | `Intl.NumberFormat` | `1,204` |
| Time | Relative (`date-fns`), absolute in tooltip in the user's locale and time zone | `5 min ago` |
| SHA | 7 chars | `9f2c4e1` |
| Duration | `durationMs` → seconds with 1 decimal | `36.1 s` |

### Labels

| API value | Label |
| --- | --- |
| `fan_in` | Dependents |
| `depth` | Propagation depth |
| `public_surface` | Public surface |
| `test_gap` | Test gap |
| `history` | History |
| `uncertainty` | Unresolved calls |
| `size` | Change size |
| `low_history` | Low history |
| `dynamic_import` / `eval` / `computed_call` / `untyped_any` / `parse_timeout` / `unsupported_syntax` | Dynamic import / eval / Computed call / Untyped (any) / Parse timeout / Unsupported syntax |
| `required_high` | Required for High |

### Standard copy

- **Uncalibrated tooltip:** "This score uses starting weights. It becomes calibrated once AHAL publishes a backtest showing scores match real outcomes."
- **UNRESOLVED explanation:** "Calls AHAL couldn't trace from the code alone, such as dynamic imports. AHAL shows them instead of guessing, and they raise the risk score."
- **Tier tooltips:** Full history: "2,000+ commits of history." Standard: "500–2,000 commits." Low history: "Under 500 commits. AHAL uses code structure only, without history."
- **STATIC / HISTORY / BOTH tooltip:** "STATIC: found in the code. HISTORY: these files usually change together. BOTH: found both ways."

Tone: plain, specific, no exclamation marks, no blame ("AHAL couldn't…", not "You failed to…").

---

## 12. Accessibility and performance

### Accessibility (WCAG 2.1 AA)

- All interactive elements reachable and operable by keyboard; visible focus ring.
- Tables use real `<table>` markup; expandable rows use `aria-expanded`.
- Tabs, dialogs, menus, switches and sliders come from Radix (shadcn) with correct roles.
- Every chart has a table alternative; the graph has List view.
- Status changes (polling results, copy, save) are announced via `aria-live="polite"`.
- Respect `prefers-reduced-motion` (no animated transitions, graph animations off).
- Axe reports zero violations on every screen in CI.

### Performance budgets

| Budget | Target |
| --- | --- |
| Initial JS (gzip) | ≤ 250 KB |
| Route chunks | Graph (Cytoscape) and charts (Recharts) lazy-loaded |
| LCP on repo list (cable, mid-range laptop) | ≤ 2.0 s |
| Graph, 500 nodes | Interactive ≤ 3 s |
| Long tables | Virtualise above 200 rows |

### Responsiveness

Designed for ≥ 1280 px; fully usable at 1024 px; at 375 px all pages are readable (graph shows List view by default).

---

## 13. Testing

| Level | What | Tool |
| --- | --- | --- |
| Unit | `lib/format.ts`, `lib/errors.ts`, query key factory, label maps | Vitest |
| Component | `RiskBadge`, `ScoreMeter`, `RiskPanel` (term order), `AffectedTable` (expand, dismissed state), `DismissDialog` (validation), `SettingsForm` (rules, read-only) | Vitest + Testing Library + MSW |
| Mock-state coverage | Each screen rendered against every state in `Contract.md` Section 15 | Vitest (table-driven) |
| End-to-end | Flows below, on mocks in CI and against staging before release | Playwright |
| Accessibility | Axe on every route and every mock state | `@axe-core/playwright` |

**Playwright flows**

1. Signed out → `/repos` redirects to `/login` → sign in (mock) → lands on `/repos`.
2. Repo list → overview → PR list filtered to High → PR detail → report → expand evidence → copy test command.
3. Mark an item wrong (Other + note) → toast → Undo.
4. Graph tab → depth 2 → STATIC only → select node → List view shows same nodes.
5. Settings as admin: change threshold → save; enable enforced tests when not eligible → inline 409; simulate 412 → reload dialog.
6. Settings as non-admin: read-only.
7. Accuracy with no backtest → empty state.

---

## 14. Milestones

Weeks count from project start (see `docs/implementation-plan.md`). The backend contract package lands in week 1; this work starts in week 6.

| # | Milestone | Weeks | Screens / work | Done when |
| --- | --- | --- | --- | --- |
| F0 | Scaffold + app shell | 6 | Vite, Tailwind, shadcn, Router, Query, API client + middleware, MSW + Mock panel, shell, S1, S10, theme | `pnpm fe:dev` runs fully on mocks; Lighthouse accessibility ≥ 95 |
| F1 | Repos + overview | 7–8 | S2, S3, repo header, sub-nav | All S2/S3 mock states render |
| F2 | PRs + report | 8–10 | S4, S5, S6 (all tabs except Graph) | Matches PRD Section 6 item by item; all E08–E10 states |
| F3 | Graph | 9–10 | S7 incl. List view | 500-node mock ≤ 3 s; list view parity |
| F4 | Feedback + settings | 10–11 | `DismissDialog`, undo, S9 | All settings error paths handled |
| F5 | Accuracy + go live | 11–12 | S8; switch endpoints to live as they're marked live | All screens work against staging; Playwright suite green |
| F6 | Public beta polish | 13–20 | Trends, empty/error copy review, AA audit, performance budget | Audit passes; budgets met |

---

## 15. Definition of done

A screen or component is done when:

- [ ] It matches this spec and PRD Section 6.
- [ ] It renders every relevant mock state from `Contract.md` Section 15 without errors.
- [ ] Loading, empty and error states are implemented with the copy above.
- [ ] Filters, tabs and view options live in the URL.
- [ ] It uses only `@ahal/contracts` types and the shared API client.
- [ ] Unit/component tests are added; Playwright flows that touch it pass.
- [ ] Axe reports no violations; it works by keyboard alone.
- [ ] `lint`, `typecheck` and `build` pass; no new bundle-budget breach.

---

## 16. Open questions

| # | Question | Default until decided |
| --- | --- | --- |
| 1 | Product analytics (e.g. "test command copied", "graph opened") to measure the PRD north-star metric: which tool, and does it need an API endpoint? | No analytics in v1; add `data-analytics` attributes on key actions so they can be wired later |
| 2 | Brand: logo, product colour, typeface licence | Inter + neutral zinc palette, text logo "AHAL" |
| 3 | PR list paging: "Load more" or numbered pages? | "Load more" |
| 4 | Should the prediction page show a diff of risk between pushes? | Not in v1 (S5 history list only) |
| 5 | Mobile scope beyond read-only? | Read-only |
