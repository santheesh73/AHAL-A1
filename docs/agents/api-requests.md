# API change requests (frontend → backend)

Claude Code frontend sessions (or anyone) request contract changes here instead of editing `shared/contracts/`.
Claude Code reviews this table weekly and turns accepted requests into contract PRs (Contract.md §16).

**Status values:** `requested` · `accepted` · `rejected` (with reason) · `in contract` (version) · `live`

| Date | Requested by | Endpoint / field | Reason | Screen | Status |
| --- | --- | --- | --- | --- | --- |
| _YYYY-MM-DD_ | _Claude Code (frontend)_ | _e.g. E08 `PullRequestSummary.labels`_ | _Why the screen needs it_ | _e.g. PR list (F2)_ | _requested_ |
| 2026-12-19 | Claude Code (frontend) | Generated OpenAPI types (`generated/openapi.d.ts`): `Timestamp`, `Cursor`, `PredictionId`, `Score`, `RiskBand` | They come out as `string \| null` / nullable while the Zod schemas are non-null, so the UI must guard values the API never sends as null. Emit non-null types where the schema is non-null. | All (F0 data layer) | requested |
| 2026-12-19 | Claude Code (frontend) | E09 `predictions[]` history entries: add `calibrated` | A history badge cannot show "uncalibrated", and the product rule says it must never be hidden. | PR detail (F2) | requested |
| 2026-12-19 | Claude Code (frontend) | E06 mock fixtures: `non-admin` (`permissions.canAdmin: false`) and `backfilling` states | The Settings read-only banner and the repo backfill banner read E06; today they are covered by test overrides only, not by the Mock panel. | Settings (F4), repo shell (F1) | requested |
| 2026-12-19 | Claude Code (frontend) | Mock fixtures E09 `running` / `failed`, E13 `expired`, E16 `conflict` | Listed as states in FRONTEND-KICKOFF-CC but missing from `shared/contracts/mocks`; their UI paths are tested with test-only MSW overrides. | PR detail (F2), prediction (F3), settings (F4) | requested |
| 2026-12-19 | Claude Code (frontend) | Shared error fixtures `mocks/errors/409`, `410`, `412`, `503` | Dismiss conflict (409), undo window passed (410), settings ETag mismatch (412) and maintenance (503) have UI handling but no fixture to switch to in the Mock panel. | Prediction (F3), settings (F4), all | requested |
| 2026-12-19 | Claude Code (frontend) | `@ahal/contracts` subpath export `./schemas` (schemas, ids, endpoints without `openapi.ts`) | The root export re-exports `openapi.ts` (zod-to-openapi). Vite tree-shakes it out of the F0 bundle today (checked), but a schemas-only entry keeps that from depending on bundler behaviour. Low priority. | All | requested |
| 2026-12-20 | Claude Code (frontend) | E04 mock fixture `multiple-installations` (2+ installations) | The repo-list installation filter and the top-bar switcher only render with more than one installation; no fixture has that, so they are covered by test overrides only, not by the Mock panel. | Repo list (F1) | requested |
| 2026-12-20 | Claude Code (frontend) | API server (not an endpoint): `app.listen({ host: '::' })` in `apps/api/src/server.ts` | Fails with `EAFNOSUPPORT` in containers without IPv6 (Claude Code cloud containers), so the API cannot start for F5's live run. Add an `API_HOST` setting (default `::`) or fall back to `0.0.0.0`. F5 works around it with a dev-only preload in `frontend/scripts/live-stack.sh`. | Go live (F5) | requested |
| 2026-12-22 | Claude Code (frontend) | E07 (or E14): weekly CI-minutes-saved series, e.g. `ciMinutesSavedByWeek: { weekStart, minutes: number \| null }[]` | PRD US-10 asks for CI time saved over time. E07 has only a window total (`ciMinutesSaved`) and E14 only a backtest percentage, so the overview cannot draw the trend. The F6 overview shows dismissal and UNRESOLVED trends today and will add this one when it exists. | Repo overview (F6) | requested |
| 2026-12-22 | Claude Code (frontend) | E10 `commentUrl`: fill it in after the PR comment is posted, and define null as "no comment link", not "low risk" | The worker saves the report before it posts the comment (`backend/apps/worker/src/jobs/analyze-pr.ts`) and never sets the field, so S6 shows "No comment posted (low risk)" although a comment exists. `docs/frontend-spec.md` §8 fixes that text; with a null that has other causes (`commentThreshold`) it should be neutral, e.g. "No PR comment". | Report (S6) | requested |
| 2026-12-22 | Claude Code (frontend) | E01/E02: on `invalid_oauth_state`, `bad_request`, `unavailable` and `rate_limited`, redirect to `{WEB_ORIGIN}/login?error=<code>` instead of returning JSON | These are full-page navigations, so the user is left on raw JSON at the API's address with no way back. The login page already shows "Sign-in failed. Try again." for any `error`. | Login (S1) | requested |
| 2026-12-22 | Claude Code (frontend) | `503 unavailable` on E01-E16: send `Retry-After` | Contract.md §3 points to it, but the dashboard routes do not send it. The app now waits for it (up to 10 s, then shows the error with Retry). | All | requested |

## Infra requests (frontend → repo owners, F0)

- **Playwright in CI:** add a job running `pnpm --filter @ahal/web e2e` (installs Chromium; uploads `frontend/playwright-report` on failure). F0 does not edit `.github/`.
- **Live e2e in CI (F5):** done: `.github/workflows/frontend-e2e.yml`, job `live` (pull requests, pushes to main, nightly).
- **Performance budgets in CI (F6):** done: same workflow, job `perf` (nightly and on demand; not on pull requests, because timings depend on the runner's CPU).
- **turbo in Claude Code containers:** `pnpm lint` / `pnpm typecheck` fail with `Exec format error (os error 8)` when turbo spawns package tasks; per-package `pnpm run <task>` works. Root CI could not be run end to end here.
