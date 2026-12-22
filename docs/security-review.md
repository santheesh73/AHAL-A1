# Security review — private beta (B9)

**Date:** 2026-12-10, container scan 2026-12-18 · **Scope:** `backend/` (api, worker, cli, adapters, lib), `infra/`, dependencies and container
images. `frontend/` is out of scope (owned by Antigravity).

**Result:** zero open high or critical findings in code and dependencies. Six high-or-above findings were fixed in
this milestone (F-1 critical/high dependencies, F-2 tenant migrations, F-8 worker crash under load, F-10 incomplete
deletion, F-13 image packages, F-14 worker image without git); the rest pass or are accepted with a reason. F-8 to
F-12 came from the load test and the independent review, F-13 and F-14 from the container scan. **One condition:** the
OS-package part of F-13 and all of F-14 are fixed in the Dockerfiles but could not be built here (the Debian mirror is
blocked in this environment); the CI `images` job builds both images and fails on any fixable high or critical
finding, so its first green run closes them.

Severity follows CVSS-style buckets: critical, high, medium, low, info.

## Findings

| ID | Severity | Finding | Status |
| --- | --- | --- | --- |
| F-1 | critical / high | `cross-spawn` 7.0.6 (ReDoS; one critical, two high advisories) and `minimatch` < 11.0.10 (one low) reached the production install through the shared eslint tooling package. | **Fixed** — `pnpm-workspace.yaml` overrides to `cross-spawn` 7.1.2 and `minimatch` 11.0.12. `pnpm security:audit` (`--prod --audit-level high`) now reports none and runs in CI. |
| F-2 | high (integrity) | Tenant migrations ran only when a tenant schema was created, so a new tenant migration never reached existing tenants (e.g. `0006_llm_usage`), and code would query missing columns. | **Fixed** — `migrateAllTenants` runs in the migrate bin (Fly `release_command`) for every live tenant. Int test: a dropped column is reapplied, and a second run is a no-op. |
| F-8 | high (availability) | Every analysis created a new tree-sitter parser, loading both grammars into the one WASM module with no way to unload them (~3.4 MiB and function-table slots per analysis). The B9 load test crashed the worker process after ~16 minutes (`RuntimeError: table index is out of bounds`); a repro crashes after ~800 analyses. Any tenant pushing PRs would eventually take every worker down. | **Fixed** — one shared parser per process (`sharedParser`, `adapters/indexer`); regression test; the full load run re-done with process RSS reported. Residual: a WASM abort still ends the whole process; Fly restarts it and BullMQ returns stalled jobs to the queue. |
| F-10 | high (privacy) | A purge deleted the database rows but left repository mirrors (full git clones, i.e. source) on every worker but the one that handled the uninstall, and left dead letters holding PR titles and author logins indefinitely. | **Fixed** — every worker prunes its mirrors of retired repositories hourly (`retiredRepoIds`); a purge drops the installation's dead letters; dead letters no longer store PR display fields. Unit and int tests. |
| F-13 | high | Container scan (trivy 0.58.2, DB of 2026-12-18) of both images: 22 high in `tar` 7.5.22, bundled inside the base image's npm (`/usr/local/lib/node_modules/npm`); 5 high with a Debian fix (`libc6`/`libc-bin` CVE-2026-136270, `libzstd1` CVE-2026-124851, `login.defs`/`passwd` CVE-2026-150246); 48 high with no fix released (util-linux, systemd libs, ncurses, sqlite, perl-base). No critical. Our own Node dependencies: none. | **Fixed** — npm and corepack are removed from both runtime images (nothing runs them), rescanned: Node.js 0. The runtime stage runs `apt-get upgrade`, and the base image is pinned by digest (2026-12-17 build). **Accepted:** the 48 unfixed OS findings (none reachable from a Node process that runs no shell input; trivy `--ignore-unfixed` in CI; bump the digest when Debian ships fixes). Verification of the upgrade: CI `images` job (see Result). |
| F-14 | high (availability) | The worker image had no `git`. Every checkout (`adapters/indexer/src/git.ts`) would fail in production, so every PR would get a neutral "analysis failed" check. Local runs and the E2E harness use the host's git, so no test caught it. | **Fixed** — the worker runtime installs `git` and `ca-certificates`; `pnpm security:images` (CI `images` job) asserts `git --version` in the image. Built here without the apt step only, so verification is the first CI run. |
| F-3 | medium | Log redaction covered only `authorization`/`cookie` headers; a future `log.info({ token })` would leak. | **Fixed** — pino redaction now covers `token`, `accessToken`, `refreshToken`, `access_token`, `refresh_token`, `privateKey`, `clientSecret`, `client_secret`, `secret`, `password` at the top level and one level down. Unit test. |
| F-4 | medium | A route registered without an auth class would be served silently. | **Fixed** — the API refuses to register a route that carries no contract endpoint (which fixes its auth class), unless it is the CORS preflight or a non-production docs route. A test pins the production route table to exactly the contract endpoints. |
| F-9 | medium (availability) | An `analyze-pr` job that BullMQ fails itself (stalled too often: a worker crashed or was OOM-killed mid-job) never runs its own error path, so its check run can stay `in_progress`; a repository that requires the check cannot merge until the next push. | **Accepted for beta, mitigated** — `JobsDeadLettered` alerts; runbook `dead-letters.md` step 4 (`ahal reprocess` completes a fresh check). Follow-up: complete the stored check from the dead-letter hook. |
| F-11 | medium (availability) | The analysis deadline was checked only before the analysis started; the head index, history and report were unbounded. Retention ran a whole class in one transaction (long locks). The sweep lock was not released on a crash (next try ~24 h later). | **Fixed** — deadline checked between every stage; retention commits each batch (20 snapshots, 5,000 rows); the lock is released on error. Tests. |
| F-12 | low | `ahal data delete --even-if-installed` left the App installed, so every later push retried 5 times, dead-lettered and paged. The worker metrics port and API listened on IPv4 only, unreachable over Fly's IPv6 private network. | **Fixed** — jobs of deleted installations are skipped (`skipDeletedInstallations`, test); both listen on `::`. |
| F-5 | low | `/metrics` (S04) relies on `TRUST_PROXY` being set correctly for its private-network rule; a misconfigured proxy setting could expose metrics (no customer data: counters and latencies only). | **Accepted, mitigated** — test proves a spoofed `X-Forwarded-For` from a proxy address is refused. Recommendation: set `METRICS_TOKEN` in production (runbook `deploy.md`). |
| F-6 | moderate (dev only) | `pnpm audit` (all deps) reports 5 moderate advisories, all in dev-only tooling: `drizzle-kit` → `esbuild` 0.18.20 (dev-server CORS), `testcontainers` → `archiver` → `glob` 10.5.0 / `minimatch` 9.0.9. | **Accepted** — never installed in images (`pnpm deploy --prod`), never run against untrusted input or exposed on a network. Revisit when upstreams release. |
| F-7 | info | Deletion confirmation e-mail is not sent (no e-mail service). | **Accepted (owner decision)** — `DeletionNotifier` logs `deletion_confirmation`; an e-mail service is an owner decision (paid service). |

### Findings of 2026-12-22 (security layers and guardrails, [ADR 0022](./adr/0022-guardrails.md))

| ID | Severity | Finding | Status |
| --- | --- | --- | --- |
| F-15 | medium | The LLM verifier checked names and numbers only. A sentence naming nothing false could still call a high risk "low", say "safe to merge" or tell the reviewer to skip tests, and a PR author can steer the model through file and symbol names. | **Fixed** — input and output guardrails (`adapters/llm/src/guardrails.ts`); a closed vocabulary for summary sentences; adversarial tests with a model that obeys the injection. |
| F-16 | medium | LLM budget bypass: an answer without `usage`, and every failed or timed-out call, cost 0 tokens; the check before a call ignored the prompt. The response body was unbounded and redirects were followed. | **Fixed** — estimates for missing usage, failed calls charged what they may have cost, prompt counted, 64 KB cap, `redirect: 'error'`. Tests. |
| F-17 | medium | On live dashboard routes the session check ran before the rate limiter, so refused requests (401, 403) were never counted. A signed sign-in state sent as the session cookie also bought a fresh bucket per request. | **Fixed** — authentication moved to `preParsing`, still before body parsing and validation. Sign-in is keyed by IP, and only a session ID's shape selects a session bucket. Tests. |
| F-18 | medium | Log redaction worked by field name only: a token or connection URL inside an error message was logged. | **Fixed** — every finished log line is scrubbed by value. Tests, including nested causes. |
| F-19 | medium (availability) | A database connection closed by Postgres while idle or checked out emitted an unhandled `error`, which ends the process. No statement or idle-transaction limit. | **Fixed** — listeners in `createDb`; API 15 s / 15 s, worker 5 min idle in transaction. Int tests. |
| F-20 | medium (CI) | Script injection: `boundary.yml` spliced the PR's branch name, and `bench.yml` an input, into a shell script. Impact limited: read-only token, no secrets. | **Fixed** — passed through `env`; zizmor lints workflows in CI. |
| F-21 | low | No second check behind the CSRF token, no tighter limit on sign-in or writes, no default cache policy. | **Fixed** — `Origin` check, 20/min per IP on sign-in, 60/min per session on each write endpoint, `no-store` by default. |
| F-22 | low | Stored GitHub tokens were decrypted without requiring the full 16-byte GCM tag. | **Fixed** — `authTagLength: 16`. Test. |
| F-23 | medium (process) | The repository is public, with secret scanning, push protection and `main` protection off. | **Open, owner** — this environment may not change repository settings; steps in [`progress/SECURITY.md`](./progress/SECURITY.md). CI scans the whole history meanwhile: no real key found. |

## Checklist

Each item: **pass** (evidence), **fixed** (finding), or **accepted** (reason).

### Authentication and authorisation per endpoint — pass (F-4 fixed)

| Class | Endpoints | Evidence |
| --- | --- | --- |
| public | S02 `/healthz`, S03 `/readyz`, E01 login, E02 callback | `test/system.test.ts`, `test/auth.int.test.ts` |
| webhook HMAC | S01 `/webhooks/github` | `test/webhooks.test.ts`: missing/wrong signature → 401, constant-time compare, raw-body verification |
| Actions OIDC (B11) | S05 `POST /actions/coverage`, S06 `GET /actions/selected-tests` | `test/oidc.test.ts`, `test/actions.int.test.ts`, worker `actions.e2e.int.test.ts`: bad signature, `alg`, `iss`, `aud`, expiry → 401; unknown, disabled or suspended repository → 404; S05 from a non-default branch or a `sha` other than the token's → 409; S06 for another PR → 404 |
| metrics | S04 `/metrics` | `METRICS_TOKEN` bearer or private network; XFF spoof test in `test/system.test.ts` |
| session | E03–E16 reads | `test/contract.live.int.test.ts`: 401 without session, 404 (not 403) for repos the user cannot see, so existence does not leak |
| session + CSRF | E04 logout, E12–E16 writes | `X-CSRF-Token` constant-time compare → 403 `csrf_failed`; tests in `test/contract.live.int.test.ts` |
| admin | operator actions | CLI only (`ahal data delete`, `dlq`, `reprocess`), never HTTP; needs `DATABASE_URL`/`REDIS_URL` |

Every route must be classified (`assertRouteClassified` in `apps/api/src/app.ts`; `test/route-inventory.test.ts`).
Repo visibility is re-checked against GitHub per session (permission cache, B7).

### Input limits — pass

- **Webhook body:** 25 MiB (GitHub's own cap), raw string parsing for HMAC. Other routes: Fastify's default 1 MiB.
- **Query and pagination:** Zod-validated, page sizes capped by the contract.
- **CI artifacts:** zip entry count, per-entry and total uncompressed bytes capped (`adapters/outcomes/src/zip.ts`);
  download stops at `maxBytes` (`too_large`).
- **JUnit XML:** own parser; DOCTYPE rejected, so no entity expansion (XXE/billion-laughs impossible); names cut at
  500 characters.
- **Source files:** per-file caps (2 MB read, 1 MB semantic), per-analysis byte budget (`ANALYSIS_MAX_SOURCE_BYTES`,
  changed files read first; files beyond it are not parsed, a `parse_timeout` warning lists them and the analysis is
  `partial`, so their call sites are reported as unseen rather than silently dropped), analysis deadline
  (`ANALYSIS_DEADLINE_MS`, checked before and between stages; SCIP gets the remaining time), compute budget per
  repo per month.
- **Rate limit:** 600 requests/minute per signed session (hashed) or per IP; forged cookies fall back to the IP bucket.
  Sign-in 20/minute per IP, each write endpoint 60/minute per session. Counted per API instance, in memory.

### SSRF — pass

- The only outbound hosts are the configured GitHub web/API URLs and, when `LLM_PROVIDER=groq`, `GROQ_API_URL`
  (fixed by config, not by any request). Config rejects non-HTTPS URLs except localhost
  (`lib/config`), so tokens never travel in clear.
- Artifact downloads use `redirect: manual`: the token goes only to the API origin; the storage redirect must be
  HTTPS and is followed without the token (`adapters/github/src/client.ts`).
- No user-supplied URLs are fetched. Avatar URLs are returned only when they are `https://` (else a GitHub default).

### Injection — pass

- **SQL:** parameterised queries throughout; tenant schema names come from a validated installation ID and are
  quoted (`quoteSchema` rejects anything else before a connection is taken).
- **Shell:** git and SCIP run with `execFile` argv, never a shell; the installation token reaches git only through
  `GIT_CONFIG_*` environment variables, never argv or remote URLs (so not in `ps` or git config on disk).
- **Paths:** repository files are read with `readInside` (realpath check, no escape through symlinks).
- **Markdown:** check-run and PR comment text is escaped by the renderer (snapshot tests). B10: the LLM summary
  reaches the comment only after `verifySummaryAgainstGraph` (every name, path and number must be in the report or
  graph; URLs, `@mentions` and `#123` references drop the sentence), and then through the same escaping.

### Secrets — pass (F-3 fixed)

- Secrets come from env or files only (`GITHUB_APP_PRIVATE_KEY_PATH`; on Fly a `[[files]]` secret). `.env` files
  are git-ignored; `.env.example` holds placeholders only.
- GitHub user tokens are stored AES-256-GCM encrypted; session cookies are signed, and the database stores only the
  session ID's SHA-256.
- Logs redact auth headers, cookies and token/secret/password fields (test).
- No source text is stored in the database: snapshots hold symbols and edges; CI ingestion keeps test names and
  durations only. Source exists only in worker-local git mirrors and per-job worktrees (pruned on deletion, F-10).

### Sessions — pass

- Cookie `httpOnly`, `secure` in production, `sameSite: lax`, signed; sliding expiry.
- CSRF token per session on every state-changing request; CORS allows only `WEB_ORIGIN` with credentials.
- `helmet` security headers on every response.

### Token scopes — pass

- App permissions as approved in `docs/github-app.md` (checks rw, pull requests rw, contents r, metadata r, issues r,
  actions r; no organisation permissions). The local fake GitHub enforces them on every call.
- Installation tokens are minted per job and scoped to the one repository being analysed.
- Dashboard login uses the App's user-to-server OAuth (no `scope` parameter): the token acts only within the App's permissions and the user's own access; repository visibility comes from GitHub's own answer.

### Data lifecycle — fixed (F-10)

Deletion 30 days after uninstall or on operator request: tenant schema, public rows, dead letters, and every worker's
mirrors within the hour; retention 12/24 months in per-batch transactions; tombstone and append-only
`installation_purges` without names. See `docs/data-lifecycle.md`, ADR 0019,
`adapters/db/src/lifecycle-store.int.test.ts`, `apps/cli/test/ops-data.int.test.ts`.

### Dependencies — fixed (F-1), accepted (F-6)

- `pnpm security:audit` → `No known vulnerabilities found` (prod, high and above). In CI.
- All dependencies pinned to exact versions; GitHub Actions pinned to commit SHAs; Docker images pinned to tags.

### Container images — see below

`pnpm security:images` (`infra/scripts/images-scan.sh`, CI job `images`) builds `Dockerfile.api` and
`Dockerfile.worker`, asserts git in the worker image, and runs trivy 0.58.2 with `--severity HIGH,CRITICAL
--ignore-unfixed --exit-code 1`.

Run here on 2026-12-18 (DB updated 2026-12-18), with two environment workarounds that leave the runtime image otherwise
identical: the proxy CA added to the build stages only, and the `apt-get` step left out because `deb.debian.org` is
blocked here.

| Image | Before (2026-12-10 base, npm present) | After (pinned base, npm removed, no apt step) |
| --- | --- | --- |
| api | OS 49 high, Node.js 22 high (`tar` in npm), 0 critical | OS 53 high (5 fixable, 48 unfixed), Node.js 0, 0 critical |
| worker | same, and no `git` | same as api; `git` needs the apt step |

The 5 fixable OS findings are expected to clear with `apt-get upgrade`; the CI job confirms it (F-13, F-14).

### Third-party data flow: the LLM summary (B10)

- **Off by default, twice:** the worker sends nothing unless `LLM_PROVIDER=groq` is configured, and then only for
  repositories whose `llmSummary` setting is on (default off), within their monthly token budget.
- **What is sent to Groq** (`summaryRequest`): the risk score and band, each term's points and explanation, the top 10
  affected items' short symbol names, file paths, kinds and depths, test-selection counts, the untested-change and
  unresolved-call counts, and warning codes. **Never source text**, diffs, commit messages, PR titles or author names.
- **What comes back** is kept only through the verifier (hard rule 3) and stored in the prediction's `summary`. A
  provider outage, timeout (the request is aborted) or error leaves `summary: null`; the report always ships.
- **The key** comes from `GROQ_API_KEY` or `GROQ_API_KEY_FILE`, travels only in the Authorization header over HTTPS,
  is in `SECRET_VARS`, and never appears in errors (they name the HTTP status only) or logs (auth headers redacted).
- **Owner checks before enabling:** Groq's data-retention terms for API inputs, and the chosen `GROQ_MODEL`. Real
  Groq calls were not made from the build environment (host not reachable); a staging check is pending.

### GitHub Actions endpoints and OIDC (B11) — pass

S05 and S06 are reached from customers' CI jobs. They are authenticated with the job's GitHub Actions OIDC token
([ADR 0021](./adr/0021-github-actions-oidc.md)).

| Threat | Mitigation | Evidence |
| --- | --- | --- |
| Forged token | RS256 only (`alg` checked before verifying), keys from the configured issuer's JWKS (https, http only for localhost), `iss` exact match, 16 KB cap | `test/oidc.test.ts` |
| Token meant for another service replayed to AHAL | `aud` must be `ACTIONS_OIDC_AUDIENCE` (default `ahal`; GitHub's default audience is refused) | `test/oidc.test.ts`, e2e wrong-audience case |
| Replay of a captured AHAL token within its lifetime (minutes) | It allows only what its run could do: an upload for that commit on the default branch, or a read of that PR's selection. Tokens are never logged (route logs carry the repository, run ID and counts) | `routes/actions.ts`; redaction test |
| Another repository, or a renamed one | Tenant found by the signed `repository_id`, never by name; only served installations (not deleted or suspended) and enabled repositories | `test/actions.int.test.ts` (suspended, disabled, moved installation) |
| PR or fork poisoning coverage | S05 only from `push`/`schedule`/`workflow_dispatch` runs on `refs/heads/<default>` (not `pull_request_target`), with the body's `sha` equal to the token's; fork PRs get no OIDC token at all | `test/actions.int.test.ts`, e2e 409 case |
| Poisoned coverage hiding tests | Coverage only adds tests to the static selection (core union), and only uploads for the base or its ancestors are used (hard rule 5) | e2e "after the base" case; `core/risk` tests |
| Reading another PR's selection | S06 requires the token's `ref` to be that PR's `refs/pull/<n>/…` and a `pull_request*` event. The `sha` query is not tied to the token (its `sha` is the merge commit), so a run can read any head of its own PR only | `test/actions.int.test.ts`, e2e |
| Oversized or hostile body | 10 MB raw and decompressed (gzip `maxOutputLength`: no bomb), 200k entries, 10k ranges, path rules (no absolute paths, `..` or NUL) → 400/422 | `test/actions.int.test.ts` (gzip bomb) |
| Abuse | 30 uploads and 600 selection reads per repository per hour, keyed by the token's `repository_id` before any database work, `Retry-After` on 429 (in memory per instance; ADR 0021 §6) | `test/actions.int.test.ts` |
| Tenant-scan amplification: a valid token from any repository not set up with AHAL | Misses cached 2 minutes; at most 60 tenant scans per instance per minute; S05 authenticates before reading the body | `test/actions.int.test.ts` (anonymous 11 MB body → 401; cached 404) |
| Issuer outage amplification | JWKS fetched at most once a minute, failures included; malformed keys skipped | `test/oidc.test.ts` |
| Test code minting AHAL tokens during coverage runs | The recorder removes `ACTIONS_ID_TOKEN_REQUEST_URL`/`_TOKEN` from the test processes' environment | `actions/src/coverage-recorder/main.ts` |
| Shell injection through selected file names | Docs pass `files-json` through `env:` to an argv call, never spliced into `run:` | `docs/actions.md` |
| Source exposure | Uploads hold paths and line ranges only; the Action never sends file contents | `actions/test/istanbul.test.ts`; schema is strict |
| Breaking the customer's build | `select-tests` maps every failure to `mode=all`; `coverage-recorder` only warns | `actions/test/*.test.ts` |
