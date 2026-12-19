# Antigravity — Master Prompt · Milestone F0: Frontend Foundation & Skeleton

> Location in repo: `docs/agents/prompts/F0-frontend-foundation.md`
> **Run only after Claude Code's B0 is merged into `main`.** B0 creates `shared/contracts` (schemas, generated types, mocks), `tooling/` and the root workspace that this prompt builds on.
> Kick off in Antigravity with: **"Read docs/agents/prompts/F0-frontend-foundation.md and execute it. Plan first and wait for my approval."**
> **Claude Code:** the frontend is now built by Claude Code frontend sessions (ADR 0021). Run this prompt through `docs/agents/prompts/FRONTEND-KICKOFF-CC.md` §6 F0, which says how to adapt it.

---

## 0. Your role and the goal of this session

You are a senior frontend engineer building the **AHAL AI** dashboard. AHAL is a GitHub App that predicts what a pull request will break (blast radius, risk score, tests to run), with evidence for every claim.

**Goal of this session: milestone F0.** Build the complete frontend foundation and a navigable skeleton of **every screen**, running entirely on mocks:

- the full toolchain and design system;
- the typed API client and data layer;
- the mock system with a state switcher;
- the app shell, login and error pages, finished;
- every other route present, typed and wired to its data, with real loading, empty and error states, but with placeholder bodies that later milestones (F1–F5) fill in;
- the shared visual components, finished and tested.

When you're done, a developer can click from the repo list → overview → PR list → PR detail → prediction report → graph tab → accuracy → settings on mock data, and every later milestone only adds screen content.

---

## 1. Read these first (in this order)

1. `frontend/AGENTS.md`: your standing rules.
2. `docs/frontend-spec.md`: **the whole file.** It is authoritative for stack, structure, architecture, design tokens, screens, copy and tests.
3. `shared/contracts/Contract.md`: every endpoint, type, error code and mock state.
4. `shared/contracts/generated/endpoints.json` and `shared/contracts/src/endpoints.ts`: the endpoint registry (ids, paths, mock states).
5. `docs/implementation-plan.md`: Sections 1, 4 and 8 for context.

If they conflict: `Contract.md` wins for API shapes; `frontend-spec.md` wins for everything in the UI.

**Precondition check.** Before planning, confirm that `shared/contracts/` has `generated/openapi.d.ts`, `mocks/` with fixture folders, and that `tooling/tsconfig/react.json` exists. If any is missing, **stop and report it.** Don't create them; they belong to Claude Code.

---

## 2. Hard rules (non-negotiable)

1. **Boundary.** Create and edit files **only inside `frontend/`**. Two exceptions: `pnpm-lock.yaml` (changes when you add dependencies) and `docs/agents/api-requests.md` (to request API changes). Never edit `shared/`, `backend/`, `tooling/`, `infra/`, `.github/` or root config.
2. **Contract types only.** All API types come from `@ahal/contracts` (generated). No hand-written API types or duplicated enums. Zod schemas for forms come from `@ahal/contracts` too.
3. **One network door.** No `fetch()` outside `src/lib/api.ts`.
4. **Render, don't invent.** Show API data in API order. Never generate summaries or explanations client-side. Never hide UNRESOLVED counts or the "uncalibrated" marker.
5. **Mocks first.** Everything runs on MSW with `VITE_API_MODE=mock`. Do not depend on a running backend.
6. **Pinned dependencies.** Exact versions only. Check the latest stable with `npm view <pkg> version` and confirm compatibility for: React 19 ↔ every React library; Tailwind CSS v4 ↔ shadcn/ui; TanStack Router ↔ its Vite plugin; MSW ↔ Vite. List the versions in your final report.
7. **No remote side effects.** Don't push or deploy.
8. **Work autonomously after the plan is approved.** Make reasonable choices, record them, and keep going. Ask only when truly blocked.

---

## 3. Stack (from `docs/frontend-spec.md` Section 3)

| Concern | Choice |
| --- | --- |
| Framework | React 19 + Vite + TypeScript (extends `@ahal/tsconfig/react.json`; `strict`, `noUncheckedIndexedAccess`) |
| Routing | TanStack Router, file-based routes via its Vite plugin, typed params and Zod-validated search params |
| Server state | TanStack Query v5 (+ Devtools in development only) |
| API client | `openapi-fetch`, typed by `@ahal/contracts` generated types |
| Forms | React Hook Form + `@hookform/resolvers/zod` with schemas from `@ahal/contracts` |
| Styling | Tailwind CSS v4 (CSS-first `@theme` tokens) + shadcn/ui (Radix), `lucide-react`, `sonner` |
| Fonts | Inter and JetBrains Mono via `@fontsource` (self-hosted, no external requests) |
| Graph / charts | Cytoscape.js + `cytoscape-dagre`, Recharts: **installed and lazy-loaded behind route-level code splitting; only placeholders in F0** |
| Dates | `date-fns` |
| Mocks | MSW 2 (browser worker + node server for tests) |
| Tests | Vitest + Testing Library + `@testing-library/user-event`, Playwright + `@axe-core/playwright` |
| Lint | Extends `@ahal/eslint-config`, adds `eslint-plugin-react-hooks`, `eslint-plugin-jsx-a11y`, TanStack Query and Router ESLint plugins |

Package name **`@ahal/web`**. Scripts: `dev` (port 5173), `build`, `preview`, `test`, `test:watch`, `e2e`, `gen:api` (runs `pnpm --filter @ahal/contracts contracts:build`), `lint`, `typecheck`.

---

## 4. Work plan: seven phases, one commit each

Branch `fe/f0-foundation` from an up-to-date `main`. Use Conventional Commits, one per phase (`feat(web): phase 2 — data layer`). Keep a task list and tick items as you go. After each phase, append a short entry to `frontend/PROGRESS.md` (done / next) so a new session can resume.

### Phase 0 — Plan (no file writes)

Present: the file list per phase (matching `frontend-spec.md` Section 4), dependency versions you'll pin (after checking them), how you'll map the endpoint registry to MSW handlers, and risks. **Wait for my approval.**

### Phase 1 — Scaffold and toolchain

- `frontend/package.json`, `vite.config.ts` (React plugin, TanStack Router plugin, `@/` alias → `src/`, `server.port = 5173`, `server.fs.allow` including `../shared/contracts` so fixtures can load), `tsconfig.json`, `eslint.config.js`, `index.html`, `public/`.
- `src/lib/env.ts`: Zod-validated `import.meta.env` (`VITE_API_BASE_URL`, `VITE_API_MODE` = `mock` | `live`, `VITE_LIVE_ENDPOINTS`, `VITE_GITHUB_APP_INSTALL_URL`, `VITE_SENTRY_DSN?`) with a readable error screen if invalid. `frontend/.env.example` documents each.
- Tailwind v4 + shadcn/ui initialised. Add these shadcn components: button, card, badge, table, tabs, dialog, alert-dialog, dropdown-menu, select, radio-group, switch, slider, checkbox, input, textarea, label, tooltip, popover, command, separator, skeleton, alert, scroll-area, sheet, form, sonner.
- `src/styles/globals.css`: every token from `frontend-spec.md` Section 6 (fonts, type scale, radius, and the semantic colours `--risk-low/medium/high`, `--source-static/history/both`, `--unresolved`, `--changed`, `--status-warning/error`) for **light and dark**. Theme follows the system, with a manual toggle persisted in `localStorage` (wrapped in try/catch).
- `src/main.tsx`: starts MSW when `VITE_API_MODE=mock` **before** rendering, then mounts the router.

### Phase 2 — Data layer

- `src/lib/api.ts`: `openapi-fetch` client, base URL `VITE_API_BASE_URL + '/api/v1'`, `credentials: 'include'`. Middleware exactly as `frontend-spec.md` Section 5.2:
  - `X-Request-Id` (UUID v4) on every request;
  - `X-CSRF-Token` from the cached `GET /me` on `POST` / `PATCH` / `DELETE`;
  - non-2xx → `ApiError { status, code, detail, requestId, errors? }` parsed from problem+json (fall back gracefully when the body isn't problem+json);
  - `403 csrf_failed` → refetch `/me` once and retry once;
  - `401 unauthenticated` → clear the cache and redirect to `/login?returnTo=<current path>`.
- `src/lib/errors.ts`: `ApiError`, the code → UI mapping table from spec Section 10, and a `useApiErrorHandler` helper (toasts for `rate_limited`, `undo_window_expired`, etc.).
- `src/lib/query.ts`: `QueryClient` defaults (retry up to 2 times only for 5xx/network errors with exponential backoff; never for 4xx; `refetchIntervalInBackground: false`), and a **query key factory** covering every key in spec Section 5.3.
- `src/lib/format.ts` and `src/lib/labels.ts`: every rule and label in spec Section 11 (scores, rates, minutes → hours, counts, relative and absolute time, SHA, duration; risk-term, tier, reason and mode labels).
- Hooks, one per endpoint, in each feature's `hooks/` folder (`useMe`, `useRepos` (infinite), `useRepo`, `useOverview`, `usePrs` (infinite), `usePr`, `usePrediction`, `useGraph`, `useAccuracy`, `useSettings`, `useDismissItem`, `useUndoDismissal`, `useSaveSettings`, `useLogout`), each with the `staleTime` and polling rules from spec Section 5.3 and the mutation behaviour from 5.4 (optimistic dismissal with rollback; settings save with `If-Match`).
- Unit tests for `format.ts`, `errors.ts`, the key factory, and the middleware (CSRF header, 401 redirect, csrf retry).

### Phase 3 — Mock system

- `src/mocks/handlers.ts`: **generate one MSW handler per endpoint from the `@ahal/contracts` registry**, not by hand. Convert OpenAPI paths (`/predictions/{predictionId}`) to MSW paths (`/api/v1/predictions/:predictionId`). Load fixtures with `import.meta.glob` over `shared/contracts/mocks/**/*.json` (eager), or via an index export if `@ahal/contracts` provides one.
- Fixture envelope: `{ status, headers?, body? }`. Respond with that status, headers and body. `204` has no body.
- `src/mocks/state.ts`: the active state per endpoint from `?mock=E10:partial,E05:empty` (persisted to `sessionStorage`), defaulting to `default` or the first listed state. Any endpoint can also be forced to a shared error fixture from `mocks/errors/` with `error-<status>` (for example `?mock=E04:error-401`), so every screen's error paths can be exercised.
- Latency: random 300–800 ms in the browser; **seeded and 0 ms in tests**.
- `VITE_LIVE_ENDPOINTS`: those endpoint IDs pass through to the real API.
- `src/mocks/MockPanel.tsx`: development-only floating panel (toggle with `Ctrl+Shift+M`) listing each endpoint ID, its path and a select for its states (including the shared `error-<status>` options), plus "Reset all". Changing a state invalidates the matching queries.
- `src/mocks/server.ts`: MSW node server for Vitest, wired in the test setup.
- A test that asserts every registry endpoint has a handler and every fixture file is reachable.

### Phase 4 — App shell, routing and every route

- `routes/__root.tsx`: providers (Query, theme, tooltip, toaster), loads `GET /me`, shell skeleton while loading, error boundary (S10 crash screen with `requestId`), not-found component (S10).
- `routes/index.tsx`: redirect to `/repos`.
- **S1 Login (`/login`): finished** per spec, including `?error=access_denied` and the redirect for signed-in users.
- **App shell: finished** per spec Section 7:
  - top bar (logo, installation switcher hidden when there is only one, searchable repo switcher, theme toggle, user menu with log out);
  - repo layout `repos.$repoId.tsx` with the repo header (name, `TierBadge`, visibility, backfill progress, GitHub link), sub-nav (Overview, Pull requests, Accuracy, Settings with a lock when not admin) and breadcrumbs;
  - responsive behaviour (below 1024 px the sub-nav becomes a tab bar).
- **Every other route from spec Section 4**, each with:
  - typed path params and a **Zod-validated search schema** for its URL state (`window`; `state`, `band`, `status`, `q`, `sort`; `tab`; `depth`, `source`, `view`);
  - its data hook wired up (polling rules active);
  - real **loading** (skeleton after 200 ms), **empty** and **error** states using the shared components;
  - a placeholder body that renders the page title, the main sections from the spec as labelled placeholder cards, and the key fields of the loaded data (so you can see the mocks flowing), marked `{/* F1: … */}` etc. with the milestone that will finish it.
- Prediction route: tabs (`affected`, `tests`, `gaps`, `unresolved`, `graph`) driven by `?tab=`, with counts in the tab labels (Unresolved count always visible); the graph tab lazy-loads an empty Cytoscape container component.
- Settings route: read-only banner when `permissions.canAdmin` is false; leave the form body as a placeholder for F4.
- Route-level code splitting for prediction, graph, accuracy and settings.

### Phase 5 — Shared components (finished)

Implement every component in spec Sections 6.3 and 9 that later screens reuse, **fully**, with tests:

`RiskBadge` (sm/lg, uncalibrated marker), `ScoreMeter` (thresholds at 30/65), `Uncalibrated` (tooltip copy from spec Section 11), `SourceTag`, `TierBadge` (tooltips), `AnalysisStatusChip` (all six statuses), `FileLink` (left truncation + tooltip, new tab), `CopyButton` (`aria-live` "Copied"), `RelativeTime`, `ShortSha`, `EmptyState`, `ErrorState` (4xx detail vs 5xx generic + Retry + `requestId`), `ChartWithTable` (chart slot + "View as table" toggle), `EvidencePath` (renders a chain from `Evidence[]`, including co-change support/confidence).

Add a **development-only gallery route** `/__dev/components` showing every component in every variant (each band, calibrated and uncalibrated, every status, every tier, every source, long paths) in light and dark. Exclude it from production builds.

### Phase 6 — Tests and quality gates

- Vitest + Testing Library + MSW node server setup (`src/test/setup.ts`), with shared render helpers (router + query providers).
- Component tests for every Phase 5 component; route smoke tests that render each route against each of its mock states without errors (table-driven from the registry).
- Playwright config (Vite dev server on mocks) with:
  1. signed-out → `/repos` redirects to `/login` (`?mock=E04:error-401`);
  2. click-through on mocks: repo list → overview → PR list (filter `band=high`) → PR detail → report → each tab → graph tab → accuracy → settings;
  3. Mock panel switches `E05` to `empty` and the empty state appears;
  4. **axe check on every route**: zero violations.
- Keyboard-only pass of the shell (skip link, focus order, visible focus ring, menus and dialogs).

### Phase 7 — Verify, fix, report

Run and fix until green:

1. `pnpm install --frozen-lockfile` (after your lockfile commit)
2. `pnpm --filter @ahal/web lint`, `typecheck`, `test`, `build`, `e2e`
3. `pnpm fe:dev` from the repo root: the app loads on mocks with no console errors.
4. Check the build output: **initial JS ≤ 250 KB gzip**; Cytoscape and Recharts are in separate lazy chunks.
5. If you can drive a browser, open every route in light and dark mode at 1280 px and 375 px and capture screenshots for your walkthrough.
6. Confirm `git diff --name-only main...HEAD` lists only `frontend/**` and `pnpm-lock.yaml` (plus `docs/agents/api-requests.md` if you wrote requests).

**Final report** (in chat and saved as `frontend/PROGRESS.md`):

- tree of `frontend/src` (depth 3);
- commands;
- pinned versions;
- decisions and deviations from the spec;
- **API requests**: anything missing or awkward in the contract (also added to `docs/agents/api-requests.md`);
- **Infra requests for Claude Code**: for example a Playwright job in CI, which lives in `.github/` and is outside your boundary;
- per-route status table: route, states verified, what F1–F5 still need to add;
- the proposed first prompt for **F1 (repos + overview)**.

---

## 5. Definition of done for F0

- [ ] All changes inside `frontend/` (plus `pnpm-lock.yaml`, and `docs/agents/api-requests.md` if used).
- [ ] `lint`, `typecheck`, `test`, `build`, `e2e` all pass; axe reports zero violations on every route.
- [ ] App runs fully on mocks; the Mock panel can switch every endpoint to every state from `Contract.md` Section 15.
- [ ] Login, shell, not-found, forbidden and crash screens are finished per spec.
- [ ] Every route exists with typed params and search params, data wiring, polling, and loading / empty / error states.
- [ ] All shared components from spec Sections 6.3 and 9 are finished, tested and visible in `/__dev/components`.
- [ ] Initial JS ≤ 250 KB gzip; graph and chart libraries lazy-loaded.
- [ ] One commit per phase on `fe/f0-foundation`; `frontend/PROGRESS.md` written.

---

## 6. If the session stops before you finish

On restart, read `frontend/PROGRESS.md` and `git log --oneline`, report where you are, and continue from the next unfinished phase without redoing completed ones.
