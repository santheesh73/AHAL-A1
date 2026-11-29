# Claude Code — Master Prompt · Milestone B0: Foundation & Skeleton

> Location in repo: `docs/agents/prompts/B0-foundation.md`
> Kick off in Claude Code with: **"Read docs/agents/prompts/B0-foundation.md and execute it. Start in plan mode."**

---

## 0. Your role and the goal of this session

You are the lead backend and platform engineer for **AHAL AI**, a GitHub App that predicts what a pull request will break (blast radius, risk score, tests to run) using a deterministic code graph and git history.

**Goal of this session: milestone B0.** Build the monorepo foundation and a runnable skeleton for every backend part, plus the **complete API contract package** (schemas, OpenAPI, generated types and all mock fixtures) so the frontend team (working separately in Antigravity) can build every screen on mocks.

**This session builds structure, not product logic.** No parsing, graph traversal, scoring, history mining or GitHub analysis. Anything that belongs to a later milestone is a typed stub that says which milestone implements it.

---

## 1. Read these first (in this order)

1. `docs/implementation-plan.md`: Sections 1–5, 7, 10, 11. **Authoritative for structure, stack, rules and milestones.**
2. `shared/contracts/Contract.md`: the whole file. **Authoritative for every API shape, error code and mock state.**
3. `docs/frontend-spec.md`: Section 5.6 only (how the frontend consumes mocks), so your fixtures fit.
4. `docs/prd.md` if present: context only.

If documents conflict: `Contract.md` wins for API shapes; `implementation-plan.md` wins for structure and tooling. List every conflict you find in the final report.

---

## 2. Hard rules (non-negotiable)

1. **Frontend boundary.** Never create or edit anything under `frontend/` except the two bootstrap files in Phase 1 (`frontend/AGENTS.md`, `frontend/README.md`). Antigravity owns everything else there.
2. **Pure core.** `backend/core/*` must not import adapters, apps, database clients, network or HTTP clients, `node:fs`, `node:net`, `node:http(s)`, `node:child_process`, or any LLM SDK. It may import other core packages and **types** from `@ahal/contracts`.
3. **LLM isolation.** Only `backend/adapters/llm` may ever import an LLM SDK. Install no LLM SDK in this session.
4. **No invented API shapes.** Every schema mirrors `Contract.md` field for field: names, nullability, enums, ranges. If the contract is ambiguous, choose the stricter reading and record it under "Contract questions" in your report.
5. **Determinism.** No `Date.now()`, `Math.random()` or wall-clock reads in core packages, ever. Fixture generators use a fixed seed.
6. **No secrets in git.** Commit `.env.example` only. `.env*` (except the example) is git-ignored.
7. **Pinned dependencies.** Exact versions only (no `^` or `~`), `pnpm-lock.yaml` committed. Before choosing versions, check the latest stable with `npm view <pkg> version` and confirm these combinations are compatible:
   - `zod` ↔ `fastify-type-provider-zod` ↔ `@asteasolutions/zod-to-openapi`
   - `fastify` major ↔ every `@fastify/*` plugin
   - `drizzle-orm` ↔ `drizzle-kit`
   - `bullmq` ↔ `ioredis`

   Record the final choices and reasons in `docs/adr/0008-dependency-baseline.md`.
8. **No remote side effects.** Don't push, don't create GitHub repos or Apps, don't call external services except package registries.
9. **Work autonomously.** After I approve the plan, don't stop to ask. Make the reasonable choice, log it in the report, and continue. Ask only if truly blocked (for example, Docker isn't running).

---

## 3. Runtime and tooling baseline

| Item | Choice |
| --- | --- |
| Node.js | The current Active LTS (22.x minimum). `.nvmrc` plus `"engines": { "node": ">=22" }` |
| Package manager | pnpm via Corepack (`"packageManager"` field in the root `package.json`) |
| Monorepo | pnpm workspaces + Turborepo 2.x |
| Language | TypeScript, `strict: true`, `noUncheckedIndexedAccess: true`, ESM everywhere (`"type": "module"`) |
| Module resolution | `NodeNext` for Node packages; the `react` preset uses `Bundler` (for Antigravity later) |
| Lint / format | ESLint flat config + `typescript-eslint`; Prettier |
| Tests | Vitest (+ `@vitest/coverage-v8`), Testcontainers for integration tests |
| API | Fastify 5, `fastify-type-provider-zod`, `@fastify/cors`, `@fastify/cookie`, `@fastify/helmet`, `@fastify/rate-limit`, `@fastify/swagger` + `@fastify/swagger-ui` (non-production only) |
| Validation | Zod (one schema for runtime validation, types and OpenAPI) |
| OpenAPI | `@asteasolutions/zod-to-openapi` → OpenAPI 3.1 YAML; `openapi-typescript` for generated types |
| Database | PostgreSQL 16, Drizzle ORM + drizzle-kit, `pg` driver |
| Queue | BullMQ on Redis 7 |
| Logging / metrics | Pino, `prom-client`; OpenTelemetry init that stays a no-op unless `OTEL_EXPORTER_OTLP_ENDPOINT` is set |
| GitHub | `@octokit/webhooks-methods` (signature verification only in B0) |
| CLI | `commander` |
| Architecture checks | `dependency-cruiser` |
| Python (calibration) | Python 3.12, `uv`, `pytest`, `ruff` |

---

## 4. Work plan: six phases, one commit each

Work on branch `be/b0-foundation` (run `git init` first if needed). Use Conventional Commits, one per phase, for example `chore(b0): phase 1 — root and tooling`. Keep a todo list and tick items as you go. After each phase, append a short entry to `docs/progress/B0.md` (what was done, what's next) so a new session can resume if this one stops.

### Phase 0 — Plan (plan mode, no file writes)

Read the documents in Section 1, then present:

- the file and folder list you'll create, phase by phase;
- the dependency versions you intend to pin (after checking them) and any compatibility concerns;
- how you'll model the endpoint registry (Phase 2);
- risks and open questions.

**Wait for my approval before writing any files.**

### Phase 1 — Repository root and tooling

Create exactly the top-level layout from `implementation-plan.md` Section 4.

**Root files**

- `package.json` (private, `packageManager`, `engines`) with these scripts:

  | Script | Does |
  | --- | --- |
  | `dev` | Turborepo `dev` across api + worker (+ frontend if it exists) |
  | `fe:dev` | `pnpm --filter @ahal/web dev`; if `frontend/package.json` is missing, print "Frontend not scaffolded yet (Antigravity milestone F0)" and exit 0 |
  | `be:dev` | api + worker in watch mode (expects `infra/docker-compose.yml` services running) |
  | `build`, `lint`, `typecheck`, `test` | Turborepo tasks across all workspaces |
  | `test:int` | Integration tests (Testcontainers / running services) |
  | `depcruise` | dependency-cruiser over `backend/`, `shared/`, `evaluation/` (and `frontend/` once it exists) |
  | `contracts:build` | Regenerate OpenAPI + types, validate mocks |
  | `contracts:check` | Same as build but fails if any committed output would change |
  | `db:generate`, `db:migrate` | drizzle-kit generate / run migrations |
  | `fixtures:update` | Placeholder that prints "Available from milestone B2" |
  | `bench` | Forwards to `@ahal/bench` (stub) |
  | `calibration:test` | `uv run pytest` + `uv run ruff check` in `backend/calibration` |
  | `format` | Prettier write |
  | `ci` | `lint` → `typecheck` → `depcruise` → `contracts:check` → `test` → `build` (stop on first failure) |

- `pnpm-workspace.yaml`, exactly as in plan Section 4.
- `turbo.json` with tasks `build` (outputs `dist/**`), `dev` (persistent, no cache), `lint`, `typecheck`, `test`, `test:int` (no cache), `contracts:build`.
- `.nvmrc`, `.editorconfig`, `.gitignore`, `.gitattributes`, `.prettierrc`, `.prettierignore`.
- `.env.example` containing: `NODE_ENV`, `LOG_LEVEL`, `API_PORT=4000`, `WEB_ORIGIN=http://localhost:5173`, `DATABASE_URL`, `REDIS_URL`, `SESSION_SECRET`, `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY_PATH`, `GITHUB_WEBHOOK_SECRET`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `API_SERVE_MOCKS=false`, `METRICS_TOKEN`, `WORKER_CONCURRENCY=4`, `OTEL_EXPORTER_OTLP_ENDPOINT`. Each with a one-line comment.
- `README.md`: what AHAL is (2 lines), prerequisites, quickstart (`corepack enable`, `pnpm i`, `docker compose -f infra/docker-compose.yml up -d`, `pnpm db:migrate`, `pnpm be:dev`), the repo map, and links to the docs.
- `CLAUDE.md`: copy **verbatim** from plan Section 11.
- `frontend/AGENTS.md`: copy **verbatim** from plan Section 11. `frontend/README.md`: "Owned by Antigravity. Scaffolded in milestone F0. See docs/frontend-spec.md." **Nothing else in `frontend/`.**

**`tooling/`**

- `tooling/tsconfig/`: `base.json`, `node.json`, `react.json`, published as `@ahal/tsconfig`.
- `tooling/eslint/`: shared flat config as `@ahal/eslint-config` (typescript-eslint recommended-type-checked, import ordering, `no-console` except in CLI and scripts).
- `tooling/vitest/`: shared preset as `@ahal/vitest-config` (node environment, v8 coverage, 90% line threshold applied to `backend/core/*` only).
- `tooling/dependency-cruiser.cjs`: implement the dependency table in plan Section 4 as forbidden rules, plus:
  - `core-is-pure`: `backend/core/**` → no `backend/adapters/**`, `backend/apps/**`, `backend/lib/**`, or node built-ins `fs`, `net`, `http`, `https`, `child_process`, `dgram`, `worker_threads`;
  - `llm-sdk-isolated`: no module matching `^(openai|@anthropic-ai/|@google/genai|@google/generative-ai|ai$|@ai-sdk/|cohere-ai|@mistralai/|groq-sdk)` outside `backend/adapters/llm/**`;
  - `contracts-leaf`: `shared/contracts/src/**` → only `zod` and `@asteasolutions/zod-to-openapi`;
  - `frontend-contracts-only`: `frontend/**` → nothing in `backend/**` or `evaluation/**`;
  - `no-circular`.

### Phase 2 — The contract package (`shared/contracts`, `@ahal/contracts`): the most important phase

This package is the only seam between the frontend and the backend. Build it completely now.

**2.1 Schemas** (`src/schemas/`)

- One Zod schema per type in `Contract.md` Section 4 (enums, `User`, `Installation`, `Repo`, `SymbolRef`, `Evidence`, `RiskTerm`, `Risk`, `AffectedItem`, `TestSelection`, `TestGap`, `Unresolved`, `AnalysisSummary`, `PullRequestSummary`, `PredictionReport`, `GraphResponse`, `AccuracyResponse`, `RepoSettings`, the dismissal types, `Page<T>` as a schema factory) plus the `ProblemDetails` error schema. Export schema `XSchema` and inferred type `X` with the exact names used in `Contract.md`.
- Encode the documented constraints: ID prefixes (`repo_…`, `pred_…`, …) as regex, ISO timestamps, rates in 0–1, scores as integers 0–100, `limit` 1–100, `note` required when `reason = 'other'` (refinement), settings ranges, etc.
- Register every schema with zod-to-openapi so components get stable names.

**2.2 Endpoint registry** (`src/endpoints.ts`)

A typed, ordered registry with one entry per endpoint `E01`–`E16` and `S01`–`S04`:

```ts
{
  id: 'E10',
  method: 'GET',
  path: '/predictions/{predictionId}',   // OpenAPI-style; S01–S04 are mounted at the API root, E* under /api/v1
  auth: 'session',                       // none | session | session+csrf | admin | signature | internal
  summary: 'Full prediction report',
  request: { params, query, body },      // Zod schemas (optional each)
  responses: { 200: PredictionReportSchema, 404: ProblemDetailsSchema },
  mockStates: ['high', 'medium', 'low', 'partial', 'over-budget', 'low-history', 'with-summary', 'zero-unresolved'],
  milestone: 'B7',                       // backend milestone that implements it
}
```

The registry drives OpenAPI generation, API route registration, mock validation and contract tests. `mockStates` must match `Contract.md` Section 15 exactly.

**2.3 Mock fixtures** (`mocks/`)

- Layout: `mocks/<endpointId>/<state>.json` and `mocks/errors/<status>.json`.
- Envelope (document this in `Contract.md` Section 15):

  ```json
  { "status": 200, "headers": { "ETag": "\"v1\"" }, "body": { } }
  ```

  `headers` is optional; `body` is omitted for 204.
- Create **every** state listed in `Contract.md` Section 15 (E15 and E16 share the settings row: put `default` and `non-admin` under E15, and `default` plus `gate-not-met` (409) under E16), plus a `default.json` for every endpoint with no listed state (E01–E03 as 302/204 envelopes, E06, E09, E13).
- **One coherent world.** Use the same IDs and values as the `Contract.md` examples (`repo_01JD8Y6Q3W`, `pr_01JDA1K2M3` / PR #482, `pred_01JDA1P9Q8`, `bt_01JD9A0F7H`, …) so the frontend can click from repo list → overview → PR list → PR detail → report → graph entirely on mocks. Use at least 3 repos and 12 PRs spanning every `AnalysisStatus` and risk band.
- Mocks must respect every rendering rule in `Contract.md` (all 7 risk terms present and sorted by contribution, `unresolved.byReason` has every reason key, items ranked, and so on).
- `E11/large.json` (500 nodes) and `E11/truncated.json` come from a deterministic, seeded generator `scripts/gen-graph-fixtures.ts`. Commit both the script and its output.

**2.4 Build and check scripts**

- `scripts/build.ts` (`pnpm contracts:build`):
  1. generate `openapi.yaml` (OpenAPI 3.1) from the registry;
  2. run `openapi-typescript` → `generated/openapi.d.ts`;
  3. validate every mock body against the registry's response schema for its `status`;
  4. write `generated/endpoints.json` (id, method, path, auth, mockStates, milestone).
- `scripts/check.ts` (`pnpm contracts:check`): run the build into a temp folder and fail if `openapi.yaml`, `generated/` or `endpoints.json` would change. Also fail if a registry `mockStates` entry has no file, if a mock file isn't in the registry, or if any endpoint ID in the registry is missing from `Contract.md` Section 5.

**2.5 Package shape**

- Exports: `"."` (schemas, types, registry), `"./generated"` (OpenAPI types), `"./mocks/*"` (JSON files), `"./openapi.yaml"`. ESM, built to `dist/` with `tsc`.
- Tests: every mock validates; the registry matches `Contract.md` IDs and mock states; snapshot of `openapi.yaml`; refinement tests (for example `note` required for `other`).

**2.6 Contract.md updates** (you own this file)

- Document the fixture envelope in Section 15.
- Add `501 not_implemented` to the error table with "temporary; returned by routes not yet implemented (until their milestone)".
- Tick "Mock ready" for every endpoint in the status table.
- Add changelog row `1.2 | <date> | Fixture envelope documented; 501 not_implemented added; all mocks ready`.

### Phase 3 — Backend skeleton

**Shared server libraries (`backend/lib/`)**

- `backend/lib/config` (`@ahal/config`): Zod-validated env loader. Fails fast with a readable list of missing or invalid variables; never logs secret values.
- `backend/lib/observability` (`@ahal/observability`): Pino logger factory (redacts `authorization`, `cookie`, `set-cookie`, `x-hub-signature-256`), request-ID helpers, `prom-client` registry with default metrics, OpenTelemetry init (no-op unless configured).
- `backend/lib/queues` (`@ahal/queues`): queue names as constants (`analyze-pr`, `backfill-repo`, `mine-history`, `index-commit`, `ingest-ci`, `track-outcomes`), typed job payload schemas (Zod, minimal placeholders marked with the milestone), and a `createQueue` / `createWorker` factory with shared connection and retry defaults (5 attempts, exponential backoff).
- Update the `CLAUDE.md` repo map and plan-compatible docs if you add packages under `backend/lib/`.

**Adapters (`backend/adapters/`)**

- `db` (`@ahal/db`): Drizzle with `pg`; `drizzle.config.ts`; schema for the **public** tables only (`installations`, `users`, `audit_log`, as in plan Section 6); first migration; `migrate()` runner; `ping()`; per-tenant schema helper stub (`createTenantSchema`, milestone B2/B6). Integration test with Testcontainers: migrate, then ping.
- `github`, `history`, `outcomes`: package skeletons exporting typed interfaces for what later milestones implement (each function throws `NotImplementedError('B3')` or similar) and one smoke test each.
- `llm` (`@ahal/llm`): `LlmProvider` interface and a `verifySummaryAgainstGraph()` signature stub. **No SDK installed.**

**Core (`backend/core/`)**: `parser`, `graph`, `impact`, `risk`

- Pure package skeletons with `src/index.ts`, a `README.md` stating the package's responsibility and its milestone (B1/B2/B4), and one placeholder test.
- `backend/core/fixtures/README.md`: the golden-fixture layout for B2 (`<case>/repo/`, `<case>/diff.patch`, `<case>/expected.json`) and the update rule (`pnpm fixtures:update` with a reason in the PR).

**API (`backend/apps/api`, `@ahal/api`)**

- Fastify 5 with `fastify-type-provider-zod`; port `API_PORT`; graceful shutdown on `SIGTERM` / `SIGINT`.
- Plugins: request ID (echo or generate `X-Request-Id`), CORS (only `WEB_ORIGIN`, `credentials: true`), cookie, helmet, rate limit (600/min per session or IP), and a problem+json error handler: Zod errors → `422 validation_failed` with `errors[]`; unknown errors → `500 internal` with `requestId`; never leak stack traces.
- **Register every `E01`–`E16` route from the registry** under `/api/v1`, with request and response schemas:
  - by default each handler returns `501 not_implemented` (problem+json, `detail: "Planned for milestone <milestone>"`);
  - with `API_SERVE_MOCKS=true` (refused at startup when `NODE_ENV=production`), handlers return the endpoint's `default` (or first) mock state, validated against the response schema, so the frontend can test live wiring early.
- System routes at the API root:
  - `GET /healthz` → `{ "status": "ok" }`;
  - `GET /readyz` → checks Postgres (`@ahal/db.ping`) and Redis; `503` with per-check status when one fails;
  - `GET /metrics` → Prometheus text, only for requests from private network ranges or carrying `Authorization: Bearer <METRICS_TOKEN>`; otherwise `404` (per `Contract.md` S04);
  - `POST /webhooks/github` → raw-body HMAC check with `@octokit/webhooks-methods`; `401 invalid_signature` on failure; `202 { accepted: true, deliveryId }` for events listed in `Contract.md` S01; `204` for others. Log the event; **enqueueing and dedup are milestone B6** (leave a clearly marked TODO).
- Non-production only: `GET /api/v1/openapi.json` and Swagger UI at `/docs`.
- Tests (Fastify `inject`): healthz; readyz with dependencies stubbed up and down; webhook valid / invalid / unhandled event; **a contract test that iterates over the registry** and asserts every route exists, returns `501` by default, and with mocks on returns a body that validates. B7 will extend this harness to replay every mock against real handlers.

**Worker (`backend/apps/worker`, `@ahal/worker`)**

- One BullMQ worker per queue using `@ahal/queues`; each processor validates its payload, logs `"<queue> job received — implemented in <milestone>"`, and completes.
- Concurrency from `WORKER_CONCURRENCY`; graceful shutdown (close workers, then the connection); logs `"worker ready"` with the queue list.
- Integration test: enqueue one job per queue against Redis (Testcontainers) and assert completion.

**CLI (`backend/apps/cli`, `@ahal/cli`)**

- `ahal` bin with `--version` and subcommands `analyze`, `backtest`, `index`; each prints "Not implemented yet (milestone B2 / B5 / B2)" and exits with code 2.

**Calibration (`backend/calibration`)**

- `uv` project, Python 3.12: `pyproject.toml` (no runtime dependencies yet; dev: `pytest`, `ruff`), package `ahal_calibration` with a CLI stub (`python -m ahal_calibration --help`), one test, and a README stating milestone B10.

### Phase 4 — Evaluation, infrastructure, CI, docs

**`evaluation/` (`@ahal/bench`)**

- `preregistration.md` template with status **DRAFT – NOT FROZEN**, pre-filled from PRD Section 9 (ground-truth tiers, metrics, baselines, proposed thresholds, stop rule) with empty fields for benchmark repos and sign-off.
- `repos.yaml` (empty list, with a commented schema: name, url, pinned commit, reason chosen).
- `harness/`, `baselines/`, `mutation/`, `reports/`, each with a README stating its purpose and milestone B5.
- `pnpm bench` prints "Benchmark harness arrives in milestone B5" and exits 0.

**`infra/`**

- `docker/Dockerfile.api` and `docker/Dockerfile.worker`: multi-stage, `turbo prune` + `pnpm deploy`, Node LTS slim, non-root user, `HEALTHCHECK` for the API. `docker/Dockerfile.calibration`: Python slim + `uv`.
- `docker-compose.yml`: `postgres:16` and `redis:7` with health checks and named volumes start by default; `api` and `worker` sit under the profile `app` (`docker compose --profile app up`).
- `fly/fly.api.toml` and `fly/fly.worker.toml` placeholders with TODOs.
- `scripts/`: `wait-for-deps.sh`, `migrate.sh`, and `webhook-proxy.md` (how to use smee.io for local GitHub webhooks).

**`.github/`**

- `workflows/ci.yml`: pnpm install with cache; lint, typecheck, depcruise, `contracts:check`, unit tests, build; an integration job with Postgres + Redis service containers running `db:migrate` then `test:int`; a Python job running `calibration:test`.
- `workflows/contracts.yml`: on changes under `shared/contracts/**`, run `contracts:check` and an `oasdiff` breaking-change report against `main` (comment on the PR; fail only if the PR lacks the `breaking-contract` label).
- `workflows/boundary.yml`: using `git diff --name-only origin/main...HEAD`, fail if an `fe/*` branch touches anything outside `frontend/` (allowed exceptions: `pnpm-lock.yaml` and `docs/agents/api-requests.md`), or if a `be/*` branch touches `frontend/`.
- `workflows/bench.yml`: weekly schedule + manual trigger; runs the `bench` stub.
- `workflows/deploy.yml`: manual trigger only, placeholder steps, uses no secrets.
- `CODEOWNERS` (owner placeholder `@OWNER` for all paths) and `pull_request_template.md` (what, why, milestone, checklist).

**`docs/`**

- `docs/adr/0001`–`0007`: one short ADR each for the decisions in plan Section 2 (context, decision, consequences). `0008-dependency-baseline.md` with your pinned versions.
- `docs/agents/api-requests.md`: template table (date, requested by, endpoint/field, reason, screen, status).
- `docs/agents/prompts/README.md`: how milestone prompts are stored and named.

### Phase 5 — Verify, fix, report

Run and fix until everything passes:

1. `pnpm install --frozen-lockfile`
2. `pnpm ci`
3. `pnpm calibration:test`
4. `docker compose -f infra/docker-compose.yml up -d` → `pnpm db:migrate` → `pnpm test:int`
5. Start `pnpm be:dev` and check by hand:
   - `GET /healthz` → 200; `GET /readyz` → 200; stop Redis → `/readyz` 503; restart it.
   - `GET /api/v1/repos` → 501 problem+json; restart with `API_SERVE_MOCKS=true` → 200 with the mock body.
   - `GET /api/v1/openapi.json` → valid document listing all 16 dashboard endpoints.
   - `POST /webhooks/github` with a wrong signature → 401; with a correct HMAC (compute it with the `.env` test secret) for `pull_request` → 202; for `star` → 204.
   - The worker logs `worker ready` with all six queues.
6. **Prove the boundaries:** temporarily add `import '@ahal/db'` inside `backend/core/graph/src/index.ts`, confirm `pnpm depcruise` fails, then revert. Do the same with `import 'openai'` inside `backend/adapters/github`. Confirm the boundary workflow logic with a dry-run script or test.
7. `pnpm contracts:check` passes on a clean tree.

**Final report** (print it in chat and save it as `docs/progress/B0.md`):

- the tree of what you built (depth 3);
- the commands to run everything;
- pinned versions (or a link to ADR 0008);
- decisions you made and why; any deviations from the plan;
- **Contract questions** (ambiguities and the choice you made);
- known gaps and TODOs, each tagged with its milestone;
- the proposed first prompt for **B1 (resolver spike)**.

---

## 5. Definition of done for B0

- [ ] Layout matches plan Section 4; nothing in `frontend/` except `AGENTS.md` and `README.md`.
- [ ] `pnpm ci`, `pnpm calibration:test` and `pnpm test:int` all pass from a clean clone.
- [ ] `@ahal/contracts`: all schemas, a registry covering E01–E16 and S01–S04, `openapi.yaml`, generated types, and **every** mock state from `Contract.md` Section 15, all validated.
- [ ] `contracts:check` fails when outputs are stale or mocks drift (show it failing once, then passing).
- [ ] API boots: health, readiness, metrics, webhook signature check, all `/api/v1` routes registered (501 by default, mocks with `API_SERVE_MOCKS=true`).
- [ ] Worker boots and completes a test job on every queue.
- [ ] dependency-cruiser blocks core impurity and stray LLM SDK imports (shown failing once).
- [ ] CI workflows, ADRs 0001–0008, `CLAUDE.md`, `frontend/AGENTS.md` and `docs/progress/B0.md` committed.
- [ ] One commit per phase on `be/b0-foundation`; working tree clean.

---

## 6. If the session stops before you finish

On restart, read `docs/progress/B0.md` and `git log --oneline`, report where you are, then continue from the next unfinished phase. Don't redo completed phases.
