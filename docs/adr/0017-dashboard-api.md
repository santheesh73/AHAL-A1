# ADR 0017 — Dashboard API: sessions, user tokens, a cached visibility map, an object index, ETags

- Status: accepted (B7, 2026-12-07)
- Deciders: backend agent; owner approved the B7 plan (contract wording fixes only, "Live (local)" status, no
  staging deploy)

## Context

B7 makes E01–E16 (`shared/contracts/Contract.md`) live so the frontend can switch from mocks to the API. These
endpoints need:

- a login through the AHAL GitHub App (user-to-server OAuth);
- a browser session with CSRF protection;
- a per-user answer to "which repositories may this user see" that matches GitHub (App installed **and** at least
  read access), cached for 5 minutes;
- prediction and dismissal routes whose paths carry no repository, although each repository's data lives in its
  installation's tenant schema (ADR 0010);
- `ETag` / `304` on every `GET`.

## Decisions

### 1. Sessions: a random ID in a signed cookie, only its hash in the database

- The `ahal_session` cookie holds 32 random bytes, signed with `SESSION_SECRET` (`@fastify/cookie`). `HttpOnly`,
  `Secure`, `SameSite=Lax`, path `/`.
- `public.sessions` stores `sha256(id)`, never the ID: a database leak gives no usable sessions.
- Expiry is 14 days, sliding. `last_seen_at` / `expires_at` are written at most once an hour per session, so reads
  do not turn into writes.
- The CSRF token (32 hex characters) is per session, returned by `GET /me`, compared in constant time.
- Logout deletes the row (and with it the user's tokens) and clears the cookie.

### 2. GitHub user tokens: stored, encrypted, refreshed on demand

- The App issues expiring user tokens (8 h) with single-use refresh tokens (6 months). Both are stored in the
  session row, sealed with AES-256-GCM. The key is `HKDF-SHA256(SESSION_SECRET, info "github-user-token/v1")`, so the
  database alone yields no GitHub access. Format `v1.<iv>.<tag>.<ciphertext>`.
- A token with under 60 s left is refreshed before use. Refreshes are single-flight per session within a process,
  and across instances they run under the session row's lock (`SELECT … FOR UPDATE`): an instance that waited finds
  the new token stored and uses it, so the single-use refresh token is never spent twice.
- A GitHub `401` or a refused refresh ends the session → `401 unauthenticated`. Revoking the App's authorisation on
  GitHub therefore logs the user out at the next permission lookup.

### 3. Visibility: two GitHub listings per user, cached 5 minutes in Redis

- `GET /user/installations` and `GET /user/installations/{id}/repositories` (user token) return exactly the
  repositories that have the App installed and that the user can access, each with `permissions`. They are
  intersected with installations registered in AHAL and not uninstalled.
- `canAdmin` = `admin` or `maintain`.
- The result is cached as `ahal:perm:<userId>` for 300 s. Login drops the cache.
- Everything repository-scoped (E06–E16) is reachable only through this map: not visible → `404 not_found`, the
  same answer as for an ID that does not exist. E16 without `canAdmin` → `403 forbidden`.
- **Deviation from the kickoff**, which named `GET /repos/{owner}/{repo}` per repository: the listings give every
  permission in a few calls, instead of one GitHub call per row of E05.

### 4. Object index for path IDs without a repository

`public.object_index` maps `pred_…` and `dis_…` IDs to `(installation_id, repo_id)`. It is written in the same
transaction as the prediction (`savePrediction`) or dismissal. E10–E13 look the ID up, then apply the same
visibility check on the repository. An ID that is unknown and an ID in a repository the user cannot see both give
`404`.

### 5. Ordering of checks

Authentication (and CSRF on `POST` / `PATCH` / `DELETE`) runs in the route's `onRequest` hook, before Fastify
validates the request. An anonymous or forged request is answered `401` / `403 csrf_failed` and never learns which
inputs would be valid. Then validation (`422`; `404` for a malformed ID in the
path, since Contract 1.7), then authorisation inside the handler (`404` / `403`).

### 6. ETags and caching

- Every live `GET` sends `Cache-Control: private, no-cache` and an `ETag`; a matching `If-None-Match` gives `304`.
- The default ETag is a SHA-256 of the response body. E10's body includes the caller's dismissals, so its ETag
  changes after E12 / E13 (the contract said "cache forever"; corrected in 1.4).
- Settings (E15 / E16) use a two-part strong ETag `"<version>.<body>"`. `version` hashes `(repoId, settings,
  updatedAt)`; `body` hashes the whole response. A revalidating `GET` sees usage and eligibility changes (the body
  part changes), while E16's `If-Match` compares only the version, so a `PATCH` does not fail just because usage
  moved. E16 locks the repository row (`FOR UPDATE`) while it compares `If-Match`, checks the test-selection gate,
  writes, and records the `audit_log` row in the same transaction.

### 7. Cursors

Opaque base64url JSON holding the last row's sort key and ID (E05: last activity, name, ID; E08: update time or risk
score, ID). A cursor that does not decode or does not match the requested sort is `422 validation_failed` on
`cursor`.

### 8. Mock world and fake GitHub for local work

`pnpm db:seed:mock-world` writes the contract fixtures' own installation, repositories, PRs, reports, graphs,
backtest and settings into a database (idempotent; refused when `NODE_ENV=production`).
`pnpm --filter @ahal/api dev:fake-github` serves a fake GitHub OAuth and REST API that logs in as the mock user.
The live API then serves what the mocks show, through the real OAuth code path: there is no login backdoor in the
API.

## Consequences

- **Request logs redact** the query values of `code`, `state` and token parameters (`@ahal/observability`).
- **The rate limit** keys on the session only for a correctly signed cookie; otherwise on the client IP.
- **Permissions lag by up to 5 minutes**: access granted or removed on GitHub shows after the cache expires or the
  user logs in again.
- **User tokens are stored** (encrypted, deleted on logout or expiry). Without them every cache miss would need a new
  OAuth round trip.
- **Proven locally, not against real GitHub.** Token, refresh and listing shapes come from GitHub's documentation;
  the real run (`docs/github-app.md`) should include a login.
- **Computed fields** (E07, E14 `live`) come from stored predictions and backtests, so they will not equal the
  mocks' illustrative numbers. `ciMinutesSaved` stays `null` until CI data exists (B8).
- Dismissals are kept when undone (`undone_at`), for B8's outcome export.

## Alternatives considered

- **JWT sessions (stateless).** Rejected: logout and revocation would need a deny-list anyway, and the GitHub token
  would have to live in the cookie.
- **No stored user token; re-authorise on each cache miss.** Rejected: a redirect to GitHub every 5 minutes.
- **`GET /repos/{owner}/{repo}` per repository** (as the kickoff named). Rejected for the cost on E05; same
  permissions.
- **Repository ID in E10–E13 paths.** Rejected: a breaking contract change. The object index keeps the paths.
- **Validation before authentication** (Fastify's default order). Rejected: it tells anonymous callers about the
  input schema and gives `422` where the contract promises `401`.
