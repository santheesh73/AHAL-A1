# API contract — gap closure

Branch `be/api-contract`, cut from the finished B10 tip.

Almost all of the API-contract kickoff was already delivered by B6 and B7. This work closes the gaps and re-verifies
the whole surface live on the local stack.

Status: **done locally.**
- E01–E16 and S01–S04 answer as Contract.md v1.5.1 says, against real Postgres and Redis.
- No route returns 501.
- API coverage is 95.5 % of lines.

## What exists, and where

| Piece | Where |
| --- | --- |
| Contract: Zod schemas, endpoint registry, OpenAPI, generated types, every mock state | `shared/contracts` (`pnpm contracts:build` / `contracts:check`) |
| E01–E04: real OAuth (user-to-server), hashed sessions, CSRF | `backend/apps/api/src/auth/`, `routes/v1/auth.ts` |
| Visibility: 404 without access, 403 for non-admin E16, cached for 5 minutes | `auth/visibility.ts`, `routes/v1/access.ts` |
| E05–E16 handlers: ETag/304, `If-Match`/412, cursors | `routes/v1/{repos,prs,predictions}.ts`, `routes/v1/util.ts` |
| S01 webhooks: signature check, dedupe, supersede, queues | `routes/webhooks.ts`, `webhooks/{plan,sink}.ts` |
| S02–S04: health, readiness, metrics | `routes/system.ts` |
| Problem+json, request IDs, rate limit, CORS, security headers | `problem.ts`, `plugins/{errors,security}.ts` |
| Tables | Public migrations 0000–0004 (installations, users, sessions, lifecycle, calibration). Tenant migrations 0001–0006 (repos with settings, pull requests, predictions with reports, `object_index` lookups, dismissals, outcomes, LLM usage) |
| Seeded mock world | `pnpm db:seed:mock-world` (`backend/adapters/db/src/mock-world.ts`): idempotent, refused in production |
| Live contract test | `backend/apps/api/test/contract.live.int.test.ts`: every mock state replayed against the real handlers, plus the authorisation matrix |

## This branch

1. **`SEED_USER_GITHUB_LOGIN`** (dev only).
   - With a real OAuth sign-in, that login (case-insensitive) also sees the seeded installation and its enabled
     repositories, as admin.
   - It is applied after the permission cache, so turning it off takes effect at once.
   - It grants nothing before the seed has run, and logs a warning at startup.
   - Config and `buildApp` both refuse it when `NODE_ENV=production`.
   - Tests: config, a unit test of the merge, and an int test (`test/seed-user.int.test.ts`). The seed user gets
     E05/E06 and E16 200; any other login gets 404.
2. **Unit tests for the pure helpers** (`test/helpers-pure.test.ts`, 39 tests):
   - cursors, ETag matching, Monday/UTC weeks across a year boundary, rates;
   - problem bodies for every error code;
   - the E11 graph filter;
   - the test-selection gate;
   - the E07 UNRESOLVED and dismissal rates (now exported, no behaviour change);
   - the E16 patch rules.
3. **Coverage.** `pnpm --filter @ahal/api test:coverage` runs the unit and integration suites in one Vitest run
   (shared `coverageRunConfig` preset) and fails under 85 % lines. `server.ts` and the barrel file are excluded.
   - Result after the review fixes: 95.5 % lines (181 tests).
   - CI's `test:int` job runs the API's integration tests through it, so they don't run twice.
4. **`API_HOST`** (default `::`, unchanged behaviour). The listen address was hard-coded to `::`, which fails with
   `EAFNOSUPPORT` on hosts without IPv6, such as this sandbox. `0.0.0.0` works there.
5. **Contract.md 1.5.1** (documentation only, no schema or meaning change):
   - the local sign-in options (§15);
   - S02–S04 ticked live (local) in the status table;
   - changelog rows put back in version order.

## Walkthrough evidence

**Setup:**
- Compose Postgres 16 and Redis 7, then `pnpm db:migrate` and `pnpm db:seed:mock-world`.
- The dev fake GitHub on :4010.
- The API via `pnpm dev`, with `API_HOST=0.0.0.0`, `GITHUB_CLIENT_ID=dev-client`, `GITHUB_CLIENT_SECRET=dev-secret`
  and the GitHub URLs at the fake.
- Sign-in walks the real OAuth code (E01 → GitHub consent → E02), with curl and a cookie jar.

**Recorded output:**
- `evaluation/reports/api-contract/walkthrough.txt` (script `walkthrough.sh`);
- `evaluation/reports/api-contract/no-501.txt`.

| Check | Result |
| --- | --- |
| S02 `/healthz`, S03 `/readyz`, S04 `/metrics` (private network) | 200, 200, 200 |
| E04 signed out | 401 `application/problem+json`, with `requestId` |
| E01 → consent → E02 | 302 to GitHub, then 302 to `WEB_ORIGIN/repos`; E04 200 as `shreekumar-b`, 1 installation, 3 repos |
| E05 → E06 → E07 (`30d`) → E08 → E09 | 200 each |
| E10, then again with `If-None-Match` | 200 with ETag and `Cache-Control: private, no-cache`, then 304 |
| E11 `depth=2&source=STATIC` | 200: 32 nodes, 25 edges, max depth 2; every non-changed node is STATIC |
| E14, E15 | 200, 200 |
| E12 without `X-CSRF-Token` | 403 `csrf_failed` |
| E12, then the same item again | 201, then 409 `conflict` with `existingDismissalId` |
| E13, then again | 204, then 404 |
| E16 with `If-Match`, then the stale tag | 200, then 412 `precondition_failed` |
| E16 `llmSummary: true` with 0 tokens | 422 `validation_failed` with `errors[]` |
| E16 `enforceTestSelection: true` on a non-eligible repository | 409 `gate_not_met` (admin repo); 403 `forbidden` (read-only repo) |
| E06 on an unknown or invisible repository | 404 `not_found` |
| S01 bad signature / good signature / same delivery again | 401 / 202 `accepted` / 200 `duplicate` |
| `/api/v1/openapi.json` | 200: 19 paths, 20 operations (E01–E16 and S01–S04) |
| No 501 | Every E endpoint called signed out: 302 (E01), 400 (E02 without a code), 401 for the rest. None is 501 |
| E03, then E04 | 204, then 401 |

## Contract §15 status

| Endpoint | Mock ready | Live (local) | Live (staging) |
| --- | --- | --- | --- |
| E01–E16 | ☑ | ☑ (contract test and this walkthrough) | ☐ (no staging deploy yet) |
| S01–S04 | n/a | ☑ | ☐ |

## Contract questions

The kickoff and Contract.md differ in four places. The contract wins (kickoff rule 1), so nothing was changed:

1. **E10/E11 caching.**
   - The kickoff asks for `private, max-age=31536000, immutable`.
   - The contract (v1.4+) has `private, no-cache` plus ETag/304, because E10's ETag covers the caller's dismissals.
     An immutable cache would show a stale dismissal state.
   - Kept as in the contract.
2. **ID length.**
   - The kickoff says 26-character ULIDs.
   - The contract's fixtures use 10 characters (`pred_01JDA1P9Q8`), and `common.ts` accepts 10–26. New dismissal IDs
     are 26 characters.
   - Tightening it would invalidate every fixture, so it was kept.
3. **Table names.**
   - The kickoff lists `prediction_items` and `repo_settings`.
   - The schema stores items inside the prediction report, uses `object_index` for ID lookups, and keeps settings on
     `repos` (plan §6).
   - Kept, per "add, never rename".
4. **Local sign-in.** The fake GitHub and the seed-user switch are both documented; the frontend may use either.

## Frontend notes

- **Local live mode:**
  - `pnpm db:seed:mock-world`;
  - `pnpm --filter @ahal/api dev:fake-github`;
  - run the API with the four GitHub variables pointing at it.
- **Or, with a test OAuth App,** set `SEED_USER_GITHUB_LOGIN=<your login>`.
- The live responses deep-equal the mock fixtures for every entity endpoint, so the UI built on MSW mocks shows the
  same data live.
- **Mutations** need `X-CSRF-Token` (from E04).
- **Conditional requests:** E16 takes `If-Match` (optional; a stale tag is 412). E10 and E11 honour `If-None-Match`.

## Verification

- `pnpm run ci` green.
- `pnpm test:int` green.
- `pnpm --filter @ahal/api test:coverage`: 95.5 % lines.
- `pnpm contracts:build`: only `info.version` changes (1.5.0 → 1.5.1); the package version and Contract.md header say 1.5.1 too.
- The walkthrough above.
- **Independent review:** no blockers; 3 should-fix and 5 nits.
  - **Fixed:**
    - the contract package version and the Contract.md header now say 1.5.1;
    - a test for the GitHub-outage 503 (the session survives and recovers);
    - a test that the seed grant never enters the permission cache;
    - a failed grant lookup now logs a warning instead of a 500;
    - a test of `buildApp`'s production guard;
    - a redundant alias removed.
  - **Left, both pre-existing:**
    - the gate reason rounds 0.949 to "0.95 < 0.95";
    - suspended installations are not excluded from visibility, the same as for GitHub-reported ones.

## Follow-ups

| Item | Owner / milestone |
| --- | --- |
| *Live (staging)* column: run the contract test against a deployed environment | Owner (staging deploy, B9 gate) |
| A real GitHub OAuth App sign-in (outside the fake) | Owner, with `docs/github-app.md` §4 |
| Branch coverage of `webhooks/plan.ts` (66 %) and `routes/v1/auth.ts` (67 %) | Next API change |
