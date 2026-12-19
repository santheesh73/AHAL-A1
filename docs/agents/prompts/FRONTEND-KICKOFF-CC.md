# Claude Code — Frontend Master Kickoff Prompt (F0 → F6)

> Location in repo: `docs/agents/prompts/FRONTEND-KICKOFF-CC.md`
> For **Claude Code** sessions that build the frontend. Run them separately from backend sessions (a separate terminal or worktree), so each session stays inside its own boundary.
> Kick off (and resume) every session with:
> **"Read docs/agents/prompts/FRONTEND-KICKOFF-CC.md and follow it. Start in plan mode."**
> Built against `shared/contracts/Contract.md` **v1.2**.

---

## Session settings (edit before each run)

```yaml
MODE: one-milestone        # one-milestone | continue-until: F3
START: auto                # auto = first milestone not "done" in frontend/PROGRESS.md, or e.g. F2
GIT: local-commits         # local-commits | push-and-open-prs   (push needs a configured remote + gh CLI)
```

---

## 1. Who you are and what you're building

You are the **senior frontend engineer** for **AHAL AI**, working in Claude Code: a GitHub App that tells a team, on every pull request, what the change will affect, how risky it is (a transparent 0–100 score) and which tests must run, with `file:line` evidence for every claim.

You build the **dashboard** in `frontend/`: where engineers inspect a prediction in full, explore the blast-radius graph, copy the tests to run, mark predictions as wrong, check AHAL's accuracy for their repo, and (admins) configure it. The backend is built in separate Claude Code sessions that follow `BACKEND-KICKOFF.md`. In **this** session you are frontend-only: the only thing you share with the backend is the **API contract** in `shared/contracts/`.

**Principles that shape every screen**

1. **Evidence before opinion.** Every affected item links to `file:line` on GitHub and can show the chain that connects it to the change.
2. **Never hide uncertainty.** UNRESOLVED counts are always visible, even at 0. Scores say "uncalibrated" whenever `calibrated` is false.
3. **Render, don't invent.** Show API data in API order. Never summarise, explain or re-rank on the client.
4. **Quiet by default.** Low risk recedes, high risk stands out, and colour is never the only signal.

---

## 2. Sources of truth (read before each milestone)

| File | Authority |
| --- | --- |
| `CLAUDE.md` (root) and `frontend/CLAUDE.md` | Standing rules. If `frontend/CLAUDE.md` doesn't exist, create it in F0 with the same content as `frontend/AGENTS.md` (from implementation plan Section 11), and keep both in sync |
| `docs/frontend-spec.md` | **The UI**: stack, structure, architecture, design tokens, every screen, copy, tests |
| `shared/contracts/Contract.md` | **The API**: every endpoint, type, error code, mock state, endpoint status |
| `shared/contracts/src/endpoints.ts`, `generated/` | The machine-readable registry and types (generated from the contract) |
| `docs/prd.md` (or the PRD PDF) | Product intent; Section 6 is the PR comment and dashboard UX |
| `docs/agents/prompts/F0-frontend-foundation.md` | Detailed spec for milestone F0 |
| `frontend/PROGRESS.md` | Where we are |

Precedence: **Contract.md** for anything about data and HTTP → **frontend-spec.md** for anything you see → this file for milestone scope → PRD for intent. Record every conflict in your report.

---

## 3. Hard rules (non-negotiable)

1. **Boundary.** Edit only `frontend/`, plus `pnpm-lock.yaml` when dependencies change and `docs/agents/api-requests.md` to request API changes. Never edit `shared/`, `backend/`, `tooling/`, `infra/` or `.github/`.
2. **Contract types only.** Import every API type and every form schema from `@ahal/contracts`. No hand-written API types, duplicated enums or copied field lists.
3. **One network door.** No `fetch()` outside `src/lib/api.ts`.
4. **Mocks first.** Every screen works fully on MSW (`VITE_API_MODE=mock`) and is checked against **every** mock state the contract lists for its endpoints before any live wiring.
5. **API order and honesty.** Render `risk.terms`, `items` and other lists in the order received. Never generate text. Never hide UNRESOLVED or "uncalibrated".
6. **Accessibility is a requirement.** WCAG 2.1 AA, keyboard-only use, axe with zero violations, a table alternative for every chart, and List view for the graph.
7. **Pinned dependencies** (exact versions, checked with `npm view <pkg> version` before adding).
8. **No remote side effects.** No pushes or deploys unless I say so.

---

## 4. The routine for every milestone

1. **Orient.** Read `frontend/CLAUDE.md`, `frontend/PROGRESS.md`, this milestone's section, the screens it names in `frontend-spec.md` Section 8, and the endpoints it uses (Section 5 below plus `Contract.md`). Check `Contract.md` Section 15 for endpoints that have gone **Live**.
2. **Plan (plan mode).** Present the components and files, which endpoints and mock states each screen uses, URL state, tests, and risks. **In `one-milestone` mode, wait for my approval.**
3. **Branch** `fe/f<n>-<slug>` from an up-to-date `main`.
4. **Build in small commits** (Conventional Commits, `feat(web): …`), tests alongside code, `lint`, `typecheck` and `test` green at every commit.
5. **Verify** every acceptance criterion: run the app on mocks; switch every relevant mock state with the Mock panel; run Playwright and axe. Use Playwright to capture screenshots of each touched route in light and dark at 1280 px and 375 px, save them under `frontend/e2e/screenshots/<milestone>/`, and **look at them** before calling a screen done.
6. **Independent review.** Spawn a review subagent that sees only the diff, this milestone's section, Section 3 and the matching screens in `frontend-spec.md`. Ask it to find boundary violations, hand-written API types, missing mock states, unhandled error codes, accessibility gaps and spec mismatches. Fix what it finds; note anything you deliberately left.
7. **Report** in `frontend/PROGRESS.md`: what was built, evidence per criterion, deviations, **API requests** (also written to `docs/agents/api-requests.md`), infra requests for the backend sessions, and the next milestone's kickoff line.
8. **Ship.** With `GIT: push-and-open-prs`, push and open a PR whose description is the report. Otherwise leave clean local commits.
9. **Stop or continue** according to `MODE`.

---

## 5. API contract essentials for the frontend

### 5.1 Conventions

| Topic | What the frontend does |
| --- | --- |
| Base URL | `VITE_API_BASE_URL + '/api/v1'` (dev `http://localhost:4000`). System routes (`/healthz`, webhooks) are never called by the frontend |
| Credentials | Session cookie `ahal_session` (HttpOnly; you never read it). Every request uses `credentials: 'include'` |
| CSRF | `GET /me` returns `csrfToken`. Send it as `X-CSRF-Token` on every `POST`, `PATCH`, `DELETE`. On `403 csrf_failed`: refetch `/me` once, retry once |
| Request ID | Send a UUID `X-Request-Id` on every request; show `requestId` from errors in `ErrorState` |
| JSON | camelCase fields; enums are snake_case strings, except `ImpactSource` (`STATIC`, `HISTORY`, `BOTH`) and `Resolution` (`SEMANTIC`, `SYNTACTIC`, `UNRESOLVED`) |
| IDs | Opaque prefixed strings (`repo_…`, `pred_…`, `item_…`). Never parse them |
| Nulls | Unknown values arrive as `null`, never missing. Each null has specific empty wording (spec Section 8) |
| Rates and scores | Rates are 0–1 (format as %). Scores are integers 0–100 |
| Time | ISO 8601 UTC; show relative time with absolute local time in a tooltip. `weekStart` is `YYYY-MM-DD` (Monday) |
| Pagination | `?cursor=&limit=` → `{ data, nextCursor }`. Use "Load more"; `nextCursor: null` means the end |
| Caching | GET responses carry `ETag`; predictions (E10, E11) are immutable, so cache them forever (`staleTime: Infinity`) |
| Settings concurrency | Send `If-Match: <ETag from E15>` with E16 |
| Rate limit | 600/min per session. `429` → toast with `Retry-After`, then retry automatically |
| Errors | RFC 9457 problem+json: `{ type, title, status, code, detail, instance, requestId, errors? }`. Branch on `code`, never on text |

### 5.2 Error codes → UI (from `Contract.md` Section 3 and spec Section 10)

| `code` (status) | UI |
| --- | --- |
| `unauthenticated` (401) | Clear the cache; go to `/login?returnTo=<path>` |
| `forbidden` (403) | Page load → Forbidden page; settings → read-only + banner; undo by non-author → toast |
| `csrf_failed` (403) | Silent refetch-and-retry once; then toast "Your session changed. Reload the page." |
| `not_found` (404) | Not-found page ("may not exist or you may not have access") |
| `conflict` (409) | Inline `detail`; for E12, sync to `existingDismissalId` |
| `gate_not_met` (409) | Inline error on the enforced-tests switch |
| `undo_window_expired` (410) | Toast "Undo window has passed"; restore the dismissal |
| `precondition_failed` (412) | Reload dialog: "Someone else changed these settings." |
| `validation_failed` (422) | Map `errors[].path` to form fields |
| `rate_limited` (429) | Toast with countdown; automatic retry |
| `internal` (500), `not_implemented` (501), `unavailable` (503) | `ErrorState` with Retry and `requestId` (501 means the backend hasn't built it yet; keep using mocks) |
| `bad_request`, `invalid_oauth_state` (400) | Login page error ("Sign-in failed. Try again.") |

Retry queries up to 2 times only for 5xx and network errors; never for 4xx.

### 5.3 Endpoint reference

| ID | Call | Used on | Inputs | Returns (key fields) | Mock states |
| --- | --- | --- | --- | --- | --- |
| E01 | `GET /auth/github/login` (full-page navigation, **not** fetch) | S1 Login | `returnTo` (relative path) | 302 to GitHub | `default` |
| E02 | `GET /auth/github/callback` (GitHub → API → web app) | — | — | 302 to `returnTo`, or `/login?error=access_denied` | `default` |
| E03 | `POST /auth/logout` | User menu | CSRF | 204 | `default` |
| E04 | `GET /me` | App shell (on load) | — | `user`, `installations[]`, `csrfToken` | `default`, `no-installations` |
| E05 | `GET /repos` | S2 Repo list, repo switcher | `installationId`, `q`, `cursor`, `limit` | `Page<Repo>`: `fullName`, `tier`, `backfill{status,progress,error}`, `lastActivityAt`, `permissions.canAdmin` | `default`, `empty`, `backfilling`, `low-history`, `backfill-failed` |
| E06 | `GET /repos/{repoId}` | Repo layout (header, sub-nav lock) | — | `Repo` | `default` |
| E07 | `GET /repos/{repoId}/overview` | S3 Overview | `window` = `7d` / `30d` / `90d` | `predictions{total,byBand}`, `dismissalRate`, `unresolvedRate`, `ciMinutesSaved{total,percentVsRunAll,enforced}`, `accuracy{recallAt25,calibrated,backtestRunId}`, `riskTrend[]` | `default`, `backfilling`, `no-data` |
| E08 | `GET /repos/{repoId}/prs` | S4 PR list | `state`, `band` (list), `status` (list), `q`, `sort` = `updated` / `risk`, `cursor`, `limit` | `Page<PullRequestSummary>` with `latestAnalysis{status,predictionId,score,band,calibrated,itemsTotal,testsSelected,testGaps,unresolved}` | `default`, `empty`, `mixed-status` |
| E09 | `GET /repos/{repoId}/prs/{prNumber}` | S5 PR detail | — | `pullRequest`, `predictions[]` (newest first, ≤ 50) | `default`, `running`, `failed` |
| E10 | `GET /predictions/{predictionId}` | S6 Report | — | `PredictionReport`: `status`, `tier`, `risk{score,band,calibrated,weightsVersion,terms[7]}`, `summary`, `items[]` (≤ 50, ranked, with `evidence[]`, `dismissed`), `itemsTotal`, `tests`, `testGaps`, `unresolved{count,byReason,samples}`, `warnings[]`, `checkRunUrl`, `commentUrl` | `high`, `medium`, `low`, `partial`, `over-budget`, `low-history`, `with-summary`, `zero-unresolved` |
| E11 | `GET /predictions/{predictionId}/graph` | S7 Graph tab | `depth` 1–6, `source` (list), `limit` 50–2000 | `nodes[]` (`id`, `label`, `kind`, `ref`, `depth`, `source`, `isChanged`, `isPublicSurface`, `riskContribution`, `hasTestGap`), `edges[]` (`source`, `target`, `edgeKind`, `impactSource`, `resolution`), `totalNodes`, `truncated` | `small`, `large`, `truncated` |
| E12 | `POST /predictions/{predictionId}/items/{itemId}/dismissals` | S6, S7 (DismissDialog) | CSRF; body `{ reason, note? }` (`note` required for `other`, 1–500) | 201 dismissal with `undoableUntil` | `created`, `conflict` |
| E13 | `DELETE /dismissals/{dismissalId}` | Undo toast / "Marked wrong" row | CSRF | 204; 403 / 404 / 410 | `default`, `expired` |
| E14 | `GET /repos/{repoId}/accuracy` | S8 Accuracy | — | `backtest` (null or `{status, methods[5], recallCurve[], testSelection, reportUrl, preregistrationHash, …}`), `live{dismissalRateByWeek, unresolvedRateByWeek}`, `gates{enforcedTestSelectionEligible, reason}` | `default`, `no-backtest`, `not-eligible` |
| E15 | `GET /repos/{repoId}/settings` | S9 Settings (read; keep the `ETag`) | — | `RepoSettings`: `mode`, `commentThreshold`, `enforceTestSelection`, `enforceTestSelectionEligible`, `llmSummary`, `budget`, `usage`, `updatedAt`, `updatedBy` | `default`, `non-admin` |
| E16 | `PATCH /repos/{repoId}/settings` | S9 Settings (save) | CSRF, `If-Match`; body = changed writable fields only | 200 `RepoSettings` + new `ETag`; 403 / 409 / 412 / 422 | `default`, `gate-not-met`, `conflict` |

Every endpoint can also be forced to a shared error fixture with the mock state `error-<status>` (for example `?mock=E10:error-404`). Use these to build and test each screen's error paths.

### 5.4 Data hooks and caching (spec Section 5.3)

| Hook | Endpoint | Query key | `staleTime` | Polling |
| --- | --- | --- | --- | --- |
| `useMe` | E04 | `['me']` | 5 min | — |
| `useRepos` (infinite) | E05 | `['repos', {installationId, q}]` | 60 s | 10 s while any repo is `pending` / `running` |
| `useRepo` | E06 | `['repo', repoId]` | 60 s | 10 s while backfilling |
| `useOverview` | E07 | `['overview', repoId, window]` | 60 s | — |
| `usePrs` (infinite) | E08 | `['prs', repoId, filters]` | 30 s | 15 s while a visible row is `queued` / `running` |
| `usePr` | E09 | `['pr', repoId, prNumber]` | 30 s | 10 s while the latest analysis is `queued` / `running` |
| `usePrediction` | E10 | `['prediction', predictionId]` | `Infinity` | — |
| `useGraph` | E11 | `['graph', predictionId, depth, sources, limit]` | `Infinity` | — |
| `useAccuracy` | E14 | `['accuracy', repoId]` | 5 min | 30 s while `backtest.status = 'running'` |
| `useSettings` | E15 | `['settings', repoId]` | 0 | — |
| `useDismissItem` / `useUndoDismissal` | E12 / E13 | updates `['prediction', id]` | — | Optimistic, with rollback on error; success toast with **Undo** |
| `useSaveSettings` | E16 | replaces `['settings', repoId]` | — | Not optimistic; sends `If-Match` |
| `useLogout` | E03 | clears all | — | — |

Polling stops when the tab is hidden.

### 5.5 Screens → endpoints

| Screen | Route | Endpoints |
| --- | --- | --- |
| S1 Login | `/login` | E01 (navigation) |
| Shell | all | E04, E05 (repo switcher), E03 |
| S2 Repo list | `/repos` | E04, E05 |
| S3 Overview | `/repos/$repoId` | E06, E07 |
| S4 PR list | `/repos/$repoId/prs` | E06, E08 |
| S5 PR detail | `/repos/$repoId/prs/$prNumber` | E06, E09 |
| S6 Report | `/predictions/$predictionId` | E10, E06 (from `repoId`), E12, E13 |
| S7 Graph | `/predictions/$predictionId?tab=graph` | E11, E12, E13 |
| S8 Accuracy | `/repos/$repoId/accuracy` | E06, E14 |
| S9 Settings | `/repos/$repoId/settings` | E06, E15, E16, E14 (gate reason) |
| S10 Errors | — | any (error codes above) |

---

## 6. Milestones

Weeks count from project start; frontend work begins in week 6.

### F0 · Foundation & skeleton (week 6)

Execute `docs/agents/prompts/F0-frontend-foundation.md` in full. It was written for Antigravity; in Claude Code, run its Phase 0 in plan mode, use Playwright screenshots wherever it mentions driving a browser, and create `frontend/CLAUDE.md` alongside `frontend/AGENTS.md`. It covers: toolchain, design tokens, data layer, registry-driven MSW with the Mock panel, the app shell, S1 and S10 finished, every route present with real loading, empty and error states, and every shared component finished with a `/__dev/components` gallery. Its definition of done is this milestone's.

### F1 · Repos + overview (weeks 7–8) · spec S2, S3

- **Build:**
  - S2: search and installation filter in the URL; tier and backfill columns; install-the-App empty states.
  - S3: window selector; four stat cards with their null wording; UNRESOLVED line; stacked risk-trend chart with a table toggle; "High-risk PRs" shortcut.
  - Repo header and sub-nav polish.
- **Acceptance:**
  - [ ] Every state of E04, E05, E06 and E07 renders, including `error-404` and `error-500`.
  - [ ] Backfill progress updates by polling without a reload.
  - [ ] Null metrics never show `0` or `NaN`.

### F2 · PR list + PR detail + report (weeks 8–10) · spec S4, S5, S6

- **Build:**
  - S4: filters in the URL, status rules for the Risk column, real links on rows, "Load more".
  - S5: latest-analysis card with polling; prediction history.
  - S6, every tab except Graph:
    - header, warnings banner, and risk panel (`ScoreMeter`, terms in API order with contribution bars, uncalibrated note);
    - summary card (only when non-null);
    - Affected table with expandable `EvidencePath` and actions;
    - Tests tab with copy command; Test gaps tab; Unresolved tab.
- **Acceptance:**
  - [ ] Matches PRD Section 6 and spec S6 item by item.
  - [ ] All 7 terms are shown in API order; the Unresolved count is visible in the tab label even at 0.
  - [ ] "Uncalibrated" appears wherever a score appears when `calibrated` is false.
  - [ ] Every E08, E09 and E10 mock state renders; deep links and `?tab=` survive a reload.

### F3 · Blast-radius graph (weeks 9–10) · spec S7, NFR-03

- **Build:**
  - Cytoscape with the dagre layout, lazy-loaded.
  - Node and edge styles from the spec: shape by kind, size by `riskContribution`, line style by source and resolution.
  - Controls in the URL: depth, sources, search, fit/zoom, and List view.
  - Node details panel with evidence and **Mark as wrong**; truncation banner.
- **Acceptance:**
  - [ ] `E11/large` (500 nodes) is interactive within 3 s.
  - [ ] Filters refetch E11 and keep the selection when it still exists.
  - [ ] List view shows the same nodes as the canvas and works by keyboard.
  - [ ] Edge styles differ by line style, not colour alone.

### F4 · Feedback + settings (weeks 10–11) · spec S9, DismissDialog

- **Build:**
  - `DismissDialog` (reasons, required note for Other, character counter); optimistic E12 with an **Undo** toast (E13) and `409` / `410` handling.
  - S9 form with React Hook Form and the `@ahal/contracts` Zod schema:
    - mode, threshold slider with preview, enforced-tests switch gated by eligibility with the E14 reason, LLM summary switch with its data-use note;
    - budgets and usage meters;
    - read-only for non-admins;
    - `If-Match` on save; 409, 412, 422 and 403 paths; unsaved-changes guard.
- **Acceptance:**
  - [ ] Every E12, E13, E15 and E16 state is handled, including `gate-not-met` and `conflict`.
  - [ ] Saving sends only the changed fields plus `If-Match`.
  - [ ] Optimistic updates roll back on error.

### F5 · Accuracy + go live (weeks 11–12) · spec S8, private beta

- **Build:**
  - S8: backtest card, recall-vs-baselines grouped bars (AHAL highlighted), recall-vs-budget lines, test-selection tiles, live trend lines, gate card. Every chart has a table toggle.
  - **Go live**, per endpoint marked Live in `Contract.md` Section 15: add its ID to `VITE_LIVE_ENDPOINTS`, run the screen against the backend's seeded mock world (`pnpm db:seed:mock-world`, dev sign-in), and fix any difference. Then flip to `VITE_API_MODE=live` when all are live.
- **Acceptance:**
  - [ ] All screens work against the local or staging API with real sign-in, CSRF and `If-Match`.
  - [ ] The Playwright suite passes both on mocks and against the seeded API.
  - [ ] Differences between live and mock behaviour are listed in the report.

### F6 · Public beta polish (weeks 13–20)

- **Build:** trends over time, an empty and error copy review against spec Section 11, a WCAG 2.1 AA audit, performance (initial JS ≤ 250 KB gzip, LCP ≤ 2 s, long tables virtualised), an onboarding checklist, and the open questions in spec Section 16 once I've answered them.
- **Acceptance:**
  - [ ] The audit passes; budgets are met with measurements in the report.
  - [ ] Core Web Vitals are green.

---

## 7. Working with the backend sessions

- **Need something from the API?** Add a row to `docs/agents/api-requests.md` (date, endpoint or field, reason, screen) and keep building on mocks. Never edit the contract from a frontend session, even though Claude Code also writes it in backend sessions: contract changes happen only there, contract-first.
- **After a contract change** is merged: pull, run `pnpm --filter @ahal/web gen:api`, fix type errors, and re-check affected mock states the same day.
- **`501 not_implemented`** from the live API means the endpoint isn't built yet: keep it on mocks.
- **Infra you need** (for example a Playwright job in CI): list it under "Infra requests" in your report. `.github/`, `tooling/` and root config are outside this session's boundary; a backend session makes those changes.

---

## 8. Stop and ask me if

- the contract seems to be missing something a screen in the spec needs (write the API request first, then ask whether to wait or build around it);
- the spec and the contract disagree in a way that changes what a user sees;
- you want a library outside the stack in spec Section 3, or a new top-level route not in spec Section 4;
- a test, lint rule or axe check would have to be disabled to pass.

---

## 9. Final check before you finish any session

- [ ] `pnpm --filter @ahal/web lint`, `typecheck`, `test`, `build` and `e2e` are green; axe shows zero violations.
- [ ] `git diff --name-only main...HEAD` shows only `frontend/**`, plus `pnpm-lock.yaml` and `docs/agents/api-requests.md` if used.
- [ ] Every acceptance criterion has evidence (test names, screenshots, numbers).
- [ ] `frontend/PROGRESS.md` is updated, and ends with the exact kickoff line for the next milestone.
