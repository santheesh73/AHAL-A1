# ADR 0021 — GitHub Actions authenticated by Actions OIDC, coverage as additive test-selection evidence

- Status: accepted (B11, 2026-12-19)
- Deciders: backend agent; the owner chose a new top-level `actions/` folder, GitHub OIDC, additive endpoints S05/S06
  (contract 1.6) and a local end-to-end run with the real GitHub run left to them

## Context

B11 (FR-19, US-09) has two parts:

- **Coverage.** Record which source lines each test file executes, so test selection can find tests that static
  reachability misses (dynamic imports, registries, DI).
- **Enforcement.** Let a customer's CI run only AHAL's selected tests once the repository has proved it can be
  trusted to.

Core already accepted coverage (`TestSelectionConfig.coverage`, `via: coverage | both`, `coverage_stale`). Nothing
produced or delivered it, and no endpoint answered a CI job.

## Decisions

1. **Two Actions in a new top-level `actions/` package**:
   - `coverage-recorder` runs nightly on the default branch. It runs each test file alone with JSON coverage and
     reduces istanbul output to executed line ranges.
   - `select-tests` runs on `pull_request`.

   They are written with Node built-ins only (`fetch`, `zlib`, `child_process`). There is no `@actions/*` or other
   runtime dependency, and they import only *types* from `@ahal/contracts` (enforced by depcruise rules). `dist/` is
   committed because GitHub runs Actions from the repository; CI fails on a stale `dist/` (`pnpm actions:check`).
   `runs.using: node24`.

2. **Authentication is the job's own GitHub Actions OIDC token, not an AHAL-issued secret.**
   - The API verifies RS256 against the issuer's JWKS with `node:crypto`: no JOSE library.
   - The JWKS is cached for 1 hour. It is fetched at most once a minute, counting failed attempts too, so an issuer
     outage cannot turn every request into a fetch. A malformed key is skipped, not fatal.
   - It checks `iss`, `aud` (default `ahal`, so a token minted for another service is refused), `exp`/`nbf`/`iat` with
     60 s skew, and a 16 KB token cap.

   `repository_id` (signed by GitHub, never the mutable name) maps to an enabled repository of a served installation:
   - not deleted or suspended;
   - looked up through `object_index`, filled on first use, with a fallback scan of the served tenants.

   Any GitHub repository can mint a valid token for this audience, so an unknown `repository_id` must stay cheap:
   - the per-repository rate limit is keyed by the token's `repository_id` and checked before any database work;
   - a miss is remembered for 2 minutes;
   - tenant scans are capped at 60 per API instance per minute;
   - S05 checks the token in `onRequest`, before the 10 MB body is read.

   Customers store no secret. Rotating or revoking access is installing or uninstalling the App.

3. **S05 `POST /actions/coverage` accepts uploads from the default branch only.**
   - The token's `ref` must be `refs/heads/<default>`, its `event_name` `push`, `schedule` or `workflow_dispatch`
     (`pull_request_target` also carries the default branch's ref), and the body's `sha` must equal the token's
     `sha`; otherwise 409. A PR job, including a same-repository PR, cannot write coverage.
   - At least one entry. The recorder uploads nothing for an empty, mostly failed or timed-out run, so a broken
     night never replaces good coverage.
   - The body is paths and line ranges only, never source. Caps: 10 MB gzip in and out (bomb-safe
     `maxOutputLength`), 200k entries, 10k ranges per entry, and repository-relative paths with no `..`.
   - At most 30 uploads per repository per hour.
   - Kept 12 months (B9 retention sweep).

4. **S06 `GET /actions/selected-tests` answers only for the PR the token's run is for.** The `ref` must be
   `refs/pull/<n>/merge|head` and the event `pull_request*`; any other PR answers 404.
   - **`selected`** only when all of these hold:
     - the repository's `enforceTestSelection` is on;
     - the dashboard gate holds (`enforceTestSelectionEligible`: a completed backtest with recall ≥ 0.95);
     - a completed, non-partial prediction exists for exactly that head;
     - the runner is known;
     - at least one file is selected.
   - **`pending`** while the analysis is queued or running.
   - **`all`**, with a reason, otherwise.

   The Action turns every error, missing token (fork PRs) and timeout into `all`, so **it never fails the customer's
   build**.

5. **Coverage only adds tests, and only coverage from the past is used.** The worker walks the base commit's ancestry
   nearest first (`git rev-list`, up to 2 000 commits) and takes the upload of the first commit that has one (the
   latest upload if a commit was recorded more than once). Hard rule 5 holds, and the choice depends on history and
   the stored uploads, not on the order uploads arrived in. A database error while reading coverage fails the job,
   which is retried, rather than silently dropping coverage from one run's report (as for weights, ADR 0020). It is marked stale (`coverage_stale`) when more than 14 days older than the base. Core
   unions coverage-selected tests with static ones, so a bad upload can add tests but never remove a statically
   reachable one.

6. **Rate limits are in memory per API instance.** At beta scale (one or two instances) the effective limit is at
   most 2× the stated one. A shared limiter is deferred until there are more instances.

## Consequences

- Golden fixtures are unchanged: core did not change.
- Coverage reduction over-approximates (a multi-line statement counts all its lines). This errs toward more tests,
  which is safe for recall.
- A token is a bearer credential for its lifetime (GitHub: minutes). Anyone holding one can make the calls that run
  could make: an upload for that commit, or a read of that PR's selection. See `docs/security-review.md` §B11.
- The real GitHub run (App installed on a sample repository, API reachable over HTTPS) is the owner's step:
  [`docs/actions.md`](../actions.md).
