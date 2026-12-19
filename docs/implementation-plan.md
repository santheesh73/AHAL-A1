# AHAL AI — Implementation Plan

Nov 29, 2026

## 1. Summary

AHAL is built as one TypeScript monorepo split by owner at the top level: `frontend/` for Claude Code frontend sessions, `backend/` for Claude Code backend sessions, and `shared/contracts/` as the only seam between them. Backend sessions own the contract and the backend; frontend sessions own `frontend/` and builds against a mocked API generated from that contract, so both tracks work in parallel from week 6 and meet at private beta in week 12.

| Track | Tool | Owns | Never touches |
| --- | --- | --- | --- |
| Backend, engine, infra | Claude Code (backend sessions) | `backend/`, `shared/contracts/`, `evaluation/`, `infra/`, `tooling/`, `.github/` | `frontend/` |
| Frontend dashboard | Claude Code (frontend sessions) | `frontend/` | Everything outside `frontend/`; reads `shared/contracts/` but never edits it |
| Shared | Both (backend sessions write, frontend sessions read) | `shared/contracts/` (Contract.md, OpenAPI spec, generated types, mock fixtures) | — |
| Product docs | You | `docs/` | — |

**Four rules that keep the two agents from colliding:**

1. **Contract first.** Every new endpoint is added to the Zod schemas in `shared/contracts/` by a backend session before either side implements it. Frontend sessions requests changes in `docs/agents/api-requests.md`, never by editing the contract.
2. **One owner per top-level folder.** Frontend sessions work on `fe/*` branches touching only `frontend/`; backend sessions work on `be/*` branches and never touches `frontend/`. CI rejects a PR that crosses the boundary.
3. **Mocks before APIs.** The frontend runs entirely on MSW mocks from `shared/contracts/mocks/` until the real endpoint passes its contract test.
4. **Deterministic core stays pure.** `backend/core/*` may not import adapters, the database, network, GitHub or LLM code; dependency-cruiser fails CI if they do (PRD FR-24).

This plan implements PRD v1.0 Stage 1 (Predict). Week numbers count from project start.

## 2. Architecture

The architecture is hexagonal: a pure, deterministic core in the middle, adapters around it for git, GitHub, the database and the LLM, and two thin entry points (the API and the worker).

```text
frontend/ (React, Cloudflare Pages) ──REST /api/v1 (typed by @ahal/contracts)──┐
GitHub (webhooks, Checks API, OAuth, git) ──signed webhooks───────────────────┤
                                                                              ▼
                     backend/apps/api · Fastify (REST, webhooks, OAuth sessions)
                        │ enqueue                         │ read
                        ▼                                 ▼
              Redis · BullMQ queues               PostgreSQL 16 ◄── backend/calibration (weekly, Python)
                        │ jobs                            ▲ read / write
                        ▼                                 │
   backend/apps/worker ─────────────────────────────────────────────────────────────
   │  backend/core (pure, no I/O)            backend/adapters (the only I/O code)   │
   │  parser · graph · impact · risk   ◄──── history · outcomes · github · db · llm │
   ──────────────────────────────────────────────────────────────── │ checks + comments → GitHub
   evaluation/ + backend/apps/cli ──uses──► backend/core (offline backtests, mutation labels)
```

The API only validates, authenticates, enqueues and reads; all analysis runs in the worker, so slow repos never block HTTP. The same core packages run in the worker, the CLI and the benchmark harness, so a benchmark result describes exactly the code that runs in production.

### Request flow for one PR push

1. GitHub sends `pull_request.synchronize` → `backend/apps/api` verifies the signature, deduplicates by delivery ID and enqueues `analyze-pr` (job ID = repo + PR, so a newer push replaces the older job).
2. `backend/apps/worker` checks out the head commit into a temp directory, indexes only the changed files (`core/parser`), and applies a graph delta on top of the base commit's snapshot (`core/graph`).
3. `core/impact` computes the merged blast radius using co-change data loaded by `adapters/history` (cut off at the base commit).
4. `core/risk` scores the change with the current weights and selects tests.
5. The report is hashed and stored in `predictions` through `adapters/db`; `adapters/github` updates the check run and the single PR comment.
6. Later, the `ingest-ci` and `track-outcomes` jobs (using `adapters/outcomes`) attach outcomes to the prediction; weekly, `backend/calibration` refits weights from them.

### Key decisions (record each as an ADR in `docs/adr/`)

| # | Decision | Alternative rejected | Reason |
| --- | --- | --- | --- |
| 0001 | TypeScript monorepo with pnpm + Turborepo | Polyrepo per service | One contract, atomic changes, shared types |
| 0002 | Tree-sitter + SCIP two-tier parsing | Tree-sitter only | Type-aware resolution keeps UNRESOLVED low (gated by B1) |
| 0003 | Postgres adjacency tables for graphs | Neo4j or another graph DB | One store to operate; traversal depth is capped at 6 |
| 0004 | Separate api and worker processes over BullMQ | Analysis inside HTTP handlers | Latency isolation, retries, cancellation |
| 0005 | Zod as the source of truth for OpenAPI | Hand-written OpenAPI | Validation, types and docs can't drift |
| 0006 | Pure core enforced by dependency-cruiser | Code review only | Makes the PRD integrity rule a failing test |
| 0007 | Top-level folders split by owner (`frontend/`, `backend/`, `shared/`, …) | Generic `apps/` + `packages/` layout | Each agent fully owns its folders; the boundary check is a single path rule |

## 3. Tech stack

One language (TypeScript) everywhere except calibration, which uses Python for its statistics libraries. Every choice favours boring, well-documented tools that both coding agents know well.

### Backend and engine (Claude Code)

| Layer | Choice | Why |
| --- | --- | --- |
| Runtime | Node.js 22 LTS, TypeScript (strict) | Same language as the code AHAL analyses; first-class Tree-sitter and TS compiler bindings |
| Monorepo | pnpm workspaces + Turborepo | Fast installs, cached builds, task graph across apps and packages |
| HTTP API | Fastify + `fastify-type-provider-zod` + `@fastify/swagger` | Fast, schema-first; Zod schemas validate requests and emit OpenAPI |
| Validation / types | Zod | One schema for runtime validation, types and OpenAPI |
| Queue / jobs | BullMQ on Redis 7 | Retries, backoff, job dedup by ID, cancellation of stale PR jobs |
| Database | PostgreSQL 16 | Adjacency tables for graphs, JSONB for reports; one store to operate |
| ORM / migrations | Drizzle ORM + drizzle-kit | Typed SQL, plain migrations, no runtime magic |
| GitHub | Octokit (`@octokit/app`, `@octokit/webhooks`) | Official SDK for App auth, webhooks, checks and comments |
| Syntax parsing | `web-tree-sitter` with TS/TSX/JS grammars | Incremental, fast, error-tolerant |
| Semantic resolution | `scip-typescript` + `@sourcegraph/scip` bindings, `ts-morph` for targeted queries | Type-aware symbol references (PRD FR-04) |
| Git mining | `git` CLI via `execa` | Fastest and most complete for log, blame and diff |
| Mutation testing | StrykerJS | Labels for the T1 benchmark |
| Calibration | Python 3.12, scikit-learn, pandas, uv | Logistic regression, shrinkage, reliability curves |
| LLM adapter | Thin internal interface in `backend/adapters/llm` (provider SDK behind it) | Swappable provider, one place to verify output |
| Logging / tracing | Pino + OpenTelemetry; Sentry for errors | Structured logs, per-stage timings (NFR-09) |
| Architecture checks | dependency-cruiser | Enforces the deterministic-core boundary in CI |
| Tests | Vitest, Testcontainers (Postgres, Redis), fast-check | Unit, integration and property tests |

### Frontend (Claude Code, frontend sessions)

| Layer | Choice | Why |
| --- | --- | --- |
| Framework | React 19 + Vite + TypeScript (strict) | Matches the PRD; fast dev server; static build served by a CDN |
| Routing | TanStack Router | Type-safe routes and search params (filters in the URL) |
| Server state | TanStack Query | Caching, retries, background refresh |
| API client | `openapi-typescript` + `openapi-fetch` generated from `shared/contracts` | Frontend types can never drift from the backend contract |
| UI kit | Tailwind CSS + shadcn/ui (Radix primitives) | Accessible components (WCAG 2.1 AA, NFR-10) owned in-repo |
| Graph view | Cytoscape.js (+ `cytoscape-dagre` layout) | Handles 500+ nodes, filtering, layered layouts |
| Charts | Recharts | Accuracy, dismissal and CI-savings trends |
| Mocks | MSW with fixtures from `shared/contracts/mocks` | Build the full UI before the API exists |
| Tests | Vitest + Testing Library; Playwright for end-to-end | Component and flow coverage |

### Infrastructure

| Need | Private beta | Public beta and later |
| --- | --- | --- |
| Hosting | Fly.io (or Railway): `api`, `worker` as separate processes | AWS ECS Fargate when SOC 2 work starts |
| Postgres / Redis | Managed Postgres + managed Redis on the same provider | Amazon RDS + ElastiCache |
| Frontend | Cloudflare Pages (static build) | Same |
| Job sandbox | Ephemeral working directory per job inside a locked-down worker container | One short-lived container per job |
| Secrets | Provider secret store | AWS Secrets Manager |
| CI | GitHub Actions | Same |

## 4. Folder structure

The repo is split at the top level by owner, so each agent fully owns its folders and the boundary between them is a single path rule. Owner tags in the tree: **\[FE\]** Claude Code frontend sessions, **\[CC\]** Claude Code, **\[shared\]** written by Claude Code and read by both.

| Folder | Owner | What lives there | Ships as |
| --- | --- | --- | --- |
| `frontend/` | Claude Code (frontend sessions) | React dashboard | Static site on Cloudflare Pages |
| `backend/` | Claude Code | API, worker, CLI, pure core, adapters, calibration | `api` + `worker` containers, weekly calibration job |
| `shared/` | Claude Code writes, both read | API contract: Zod schemas, OpenAPI, generated types, mocks, `Contract.md` | Workspace package only |
| `evaluation/` | Claude Code | Backtests, baselines, mutation labels, published reports | Runs in CI; not deployed |
| `infra/` | Claude Code | Dockerfiles, docker-compose, deploy config, scripts | — |
| `tooling/` | Claude Code | Shared tsconfig, ESLint, Vitest presets, boundary rules | — |
| `docs/` | You | PRD, this plan, ADRs, agent requests | — |

```text
ahal/
├── frontend/                              [FE] React dashboard · @ahal/web
│   ├── src/
│   │   ├── routes/                        TanStack Router file routes
│   │   │   ├── __root.tsx
│   │   │   ├── login.tsx
│   │   │   ├── repos.index.tsx                       repo list
│   │   │   ├── repos.$repoId.index.tsx               overview
│   │   │   ├── repos.$repoId.prs.index.tsx           PR list
│   │   │   ├── repos.$repoId.prs.$prNumber.tsx       PR detail + history
│   │   │   ├── repos.$repoId.accuracy.tsx
│   │   │   ├── repos.$repoId.settings.tsx
│   │   │   └── predictions.$predictionId.tsx         report + graph
│   │   ├── features/                      repos, prs, predictions, graph, accuracy, settings
│   │   │   └── <feature>/                 components/, hooks/, utils/, *.test.tsx
│   │   ├── components/ui/                 shadcn/ui components
│   │   ├── lib/
│   │   │   ├── api.ts                     openapi-fetch client (types from @ahal/contracts)
│   │   │   ├── query.ts                   TanStack Query client + query keys
│   │   │   └── csrf.ts                    CSRF header from GET /me
│   │   ├── mocks/                         MSW handlers serving shared/contracts/mocks
│   │   ├── styles/
│   │   └── main.tsx
│   ├── e2e/                               Playwright specs
│   ├── public/
│   ├── AGENTS.md, CLAUDE.md               frontend-session instructions
│   ├── index.html
│   ├── package.json
│   └── vite.config.ts
│
├── backend/                               [CC] everything that runs on servers
│   ├── apps/                              deployable entry points
│   │   ├── api/                           @ahal/api · Fastify: REST, webhooks, OAuth
│   │   │   └── src/                       routes/, plugins/, server.ts
│   │   ├── worker/                        @ahal/worker · BullMQ consumers
│   │   │   └── src/jobs/                  analyze-pr, backfill-repo, mine-history,
│   │   │                                  index-commit, ingest-ci, track-outcomes
│   │   └── cli/                           @ahal/cli · ahal analyze | backtest | index
│   ├── core/                              pure deterministic engine, no I/O
│   │   ├── parser/                        @ahal/core-parser · Tree-sitter + SCIP
│   │   ├── graph/                         @ahal/core-graph · model, deltas, traversal
│   │   ├── impact/                        @ahal/core-impact · diff → blast radius
│   │   ├── risk/                          @ahal/core-risk · score, test selection
│   │   └── fixtures/                      fixture repos + golden expected outputs
│   ├── adapters/                          the only code that touches the outside world
│   │   ├── db/                            @ahal/db · Drizzle schema, migrations, repositories
│   │   ├── github/                        @ahal/github · Octokit, check + comment renderer
│   │   ├── history/                       @ahal/history · git mining, co-change, SZZ
│   │   ├── outcomes/                      @ahal/outcomes · outcome linking
│   │   └── llm/                           @ahal/llm · provider adapter + graph verifier
│   ├── lib/
│   │   └── observability/                 @ahal/observability · logger, tracing, metrics
│   └── calibration/                       Python (uv): fit weights, reliability curves
│       ├── pyproject.toml
│       └── ahal_calibration/
│
├── shared/                                [shared] written by Claude Code, read by both
│   └── contracts/                         @ahal/contracts · the only frontend–backend boundary
│       ├── Contract.md                    human-readable API contract
│       ├── openapi.yaml                   generated from Zod, committed
│       ├── src/schemas/                   Zod schemas (source of truth)
│       ├── generated/                     openapi-typescript output for the frontend
│       └── mocks/                         JSON fixtures per endpoint and state
│
├── evaluation/                            [CC] proof of accuracy · @ahal/bench
│   ├── preregistration.md                 frozen thresholds and repos
│   ├── repos.yaml                         benchmark repos pinned to commits
│   ├── harness/                           time-cutoff replay, metrics
│   ├── baselines/                         changed-files, directory, co-change, static
│   ├── mutation/                          Stryker runner for T1 labels
│   ├── reports/                           published results
│   └── package.json
│
├── infra/                                 [CC] how it runs
│   ├── docker/                            Dockerfile.api, Dockerfile.worker, Dockerfile.calibration
│   ├── docker-compose.yml                 local Postgres, Redis, api, worker
│   ├── fly/                               fly.api.toml, fly.worker.toml
│   └── scripts/                           seed, migrate, webhook proxy
│
├── tooling/                               [CC] shared dev config
│   ├── tsconfig/                          base, node, react presets
│   ├── eslint/                            shared ESLint config
│   ├── vitest/                            shared test presets
│   └── dependency-cruiser.cjs             boundary rules
│
├── docs/                                  owned by you, read by both agents
│   ├── prd.md
│   ├── implementation-plan.md
│   ├── frontend-spec.md
│   ├── adr/
│   └── agents/                            api-requests.md, prompts/
│
├── .github/
│   ├── workflows/                         ci.yml, contracts.yml, boundary.yml, bench.yml, deploy.yml
│   └── CODEOWNERS
├── CLAUDE.md                              Claude Code instructions
├── package.json                           root scripts
├── pnpm-workspace.yaml
└── turbo.json
```

### Workspaces and root scripts

```yaml
# pnpm-workspace.yaml
packages:
  - frontend
  - backend/apps/*
  - backend/core/*
  - backend/adapters/*
  - backend/lib/*
  - shared/*
  - evaluation
  - tooling/*
  - "!backend/core/fixtures"
```

| Root script | Runs |
| --- | --- |
| `pnpm dev` | Frontend, API and worker together (Turborepo) |
| `pnpm fe:dev` | Frontend only, on mocks (`VITE_API_MODE=mock`) |
| `pnpm be:dev` | API + worker against `infra/docker-compose.yml` services |
| `pnpm contracts:build` | Regenerate OpenAPI and types, validate mocks |
| `pnpm bench --repo <name>` | Backtest one benchmark repo |

### Dependency rules

| From | May import | Must not import |
| --- | --- | --- |
| `frontend/` | `@ahal/contracts` (types and mocks) | Anything in `backend/` or `evaluation/` |
| `backend/core/*` | Other core packages, `@ahal/contracts` types | Adapters, apps, database, network, file system side effects, LLM SDKs |
| `backend/adapters/*` | Core, contracts, `backend/lib` | Apps |
| `backend/apps/*` | Adapters, core, contracts, `backend/lib` | `frontend/` |
| `evaluation/` | Core, `adapters/history`, contracts | Apps, `frontend/` |
| `shared/contracts/` | `zod` only | Everything else |

`tooling/dependency-cruiser.cjs` enforces this table in CI, and `boundary.yml` blocks any `fe/*` branch that changes files outside `frontend/`.

## 5. Frontend–backend contract

The contract is the only thing the two tracks share, and it lives in `shared/contracts/`. A backend session writes Zod schemas in `shared/contracts/src/schemas`, generates `openapi.yaml` and the TypeScript types, commits example responses to `shared/contracts/mocks/`, and keeps `shared/contracts/Contract.md` (the human-readable spec) in step. Frontend sessions import the generated types from `@ahal/contracts` and serves the mocks through MSW.

### Contract workflow

1. Claude Code adds or changes a Zod schema and route signature, runs `pnpm contracts:build` (regenerates `openapi.yaml` and `generated/`, validates every mock against its schema) and updates `Contract.md` in the same PR.
2. CI job `contracts.yml` fails if `openapi.yaml` is stale or any mock is invalid, and flags breaking changes with `oasdiff`.
3. The change merges to `main` with a `contracts` label; a frontend session pulls and runs `pnpm --filter @ahal/web gen:api`.
4. When the real endpoint lands, a contract test in `backend/apps/api` replays every mock request and validates the live response against the same schema.
5. The frontend switches that endpoint from mock to real by setting `VITE_API_MODE=live`.

### Dashboard API (v1)

All routes under `/api/v1`, JSON, cookie session from GitHub OAuth; errors use RFC 9457 problem+json.

| Method | Path | Returns | Used by |
| --- | --- | --- | --- |
| GET | `/auth/github/login` | Redirect to GitHub OAuth | Login page |
| GET | `/auth/github/callback` | Sets session, redirects to `/repos` | — |
| POST | `/auth/logout` | 204 | Header menu |
| GET | `/me` | User, installations | App shell |
| GET | `/repos` | Repos with tier, backfill status, last activity | Repo list |
| GET | `/repos/{repoId}/overview` | Risk distribution, dismissal rate, CI minutes saved, UNRESOLVED rate, recall@k | Repo overview |
| GET | `/repos/{repoId}/prs?state&band&cursor` | Paginated PRs with latest prediction summary | PR list |
| GET | `/predictions/{predictionId}` | Full report: score + terms, top items, tests, gaps, UNRESOLVED, tier, evidence links | Prediction page |
| GET | `/predictions/{predictionId}/graph?depth&source` | Nodes and edges for Cytoscape | Graph view |
| POST | `/predictions/{predictionId}/items/{itemId}/dismissals` | 201 with dismissal record | "Wrong" control |
| GET | `/repos/{repoId}/accuracy` | Backtest results vs baselines, live recall and dismissal trend | Accuracy page |
| GET / PATCH | `/repos/{repoId}/settings` | Mode, comment threshold, enforced tests, LLM summary toggle, budget | Settings page |

**Non-dashboard endpoints (backend only):** `POST /webhooks/github` (signature-verified), `GET /healthz`, `GET /readyz`, `GET /metrics` (internal).

**Full specification:** `shared/contracts/Contract.md` (E01–E16, S01–S04) is authoritative. It adds three endpoints not listed above: `GET /repos/{repoId}`, `GET /repos/{repoId}/prs/{prNumber}` and `DELETE /dismissals/{dismissalId}`.

### Core report shape (abridged)

```ts
type PredictionReport = {
  id: string; prId: string; headSha: string; inputHash: string;
  tier: 'full' | 'standard' | 'low-history';
  risk: { score: number; band: 'low' | 'medium' | 'high'; calibrated: boolean;
          terms: { name: RiskTerm; value: number; contribution: number }[] };
  items: { id: string; kind: 'function' | 'export' | 'route' | 'component' | 'job' | 'file';
           symbol: string; file: string; line: number; depth: number;
           source: 'STATIC' | 'HISTORY' | 'BOTH'; evidence: Evidence[] }[];
  tests: { selected: string[]; command: string; estMinutesSaved: number };
  testGaps: { symbol: string; file: string; line: number }[];
  unresolved: { count: number; byReason: Record<UnresolvedReason, number> };
  summary?: { text: string; verified: true };
};
```

## 6. Data model

Postgres 16, one schema per tenant (installation) for isolation, plus a shared `public` schema for installations and users. No source code text is stored (PRD Section 8).

| Table | Key columns | Purpose |
| --- | --- | --- |
| `installations` (public) | id, github\_installation\_id, account\_login, plan, created\_at, deleted\_at | One per GitHub App install; maps to a tenant schema |
| `users` (public) | id, github\_user\_id, login, avatar\_url | Dashboard users (OAuth) |
| `repos` | id, github\_repo\_id, full\_name, default\_branch, tier, backfill\_status, settings jsonb | Repo config and status |
| `commits` | repo\_id, sha, parent\_shas, committed\_at, author\_hash, is\_bot, is\_mass | Git metadata for mining |
| `graph_snapshots` | repo\_id, commit\_sha, base\_snapshot\_id, created\_at | A versioned graph; deltas point to a base |
| `symbols` | snapshot\_id, symbol\_id, name, kind, file, line\_start, line\_end, is\_exported, is\_test | Nodes |
| `edges` | snapshot\_id, src\_symbol, dst\_symbol, kind (call/import/route/render), resolution (SEMANTIC/SYNTACTIC/UNRESOLVED), reason | Edges; indexed on (snapshot\_id, dst\_symbol) for reverse traversal |
| `cochange_pairs` | repo\_id, file\_a, file\_b, support, confidence, window\_end\_sha | History coupling |
| `bug_links` | repo\_id, fix\_sha, inducing\_sha, files, method (szz/revert/hotfix) | Outcome labels and history terms |
| `coverage_maps` | repo\_id, commit\_sha, test\_id, file, lines int4range\[\] | Per-test coverage for selection |
| `pull_requests` | id, repo\_id, number, base\_sha, head\_sha, state, merged\_at, merge\_sha | PR state |
| `predictions` | id, pr\_id, head\_sha, input\_hash, weights\_version, score, band, report jsonb, created\_at | Every report, immutable |
| `prediction_items` | id, prediction\_id, rank, kind, symbol, file, line, depth, source | Flattened top items for queries and dismissals |
| `outcomes` | id, prediction\_id, type (ci\_fail/revert/hotfix/szz/error), ref, files, observed\_at | What actually happened |
| `dismissals` | id, prediction\_item\_id, user\_id, reason\_code, note, created\_at | "Wrong" feedback |
| `calibration_runs` | id, scope (pooled/repo), weights jsonb, ece, reliability jsonb, created\_at | Versioned weights |
| `backtest_runs` | id, repo\_id, prereg\_hash, metrics jsonb, baselines jsonb, report\_url | Published accuracy |
| `audit_log` | id, actor, action, target, created\_at | Admin actions (PRD Section 8) |

**Redis** holds only BullMQ queues (`analyze-pr`, `backfill`, `mine-history`, `index-commit`, `ingest-ci`, `track-outcomes`) and short-lived locks; nothing in Redis is a source of truth.

## 7. Backend plan (Claude Code)

Eleven milestones, each one Claude Code session or a short series of them, each ending in a merged PR with green CI. The engine comes first because the resolver spike (B1) can change the approach.

| # | Milestone | Weeks | Key tasks | Done when | PRD refs |
| --- | --- | --- | --- | --- | --- |
| B0 | Monorepo scaffold + contracts skeleton | 1 | pnpm + Turborepo with the workspaces in Section 4; presets in `tooling/`; `infra/docker-compose.yml` (Postgres, Redis); CI with lint, typecheck, test; `tooling/dependency-cruiser.cjs` rules; `shared/contracts` with first schemas, mocks and `Contract.md`; root `CLAUDE.md` | `pnpm ci` green; `pnpm be:dev` runs api + worker; contracts build validates mocks | FR-24 |
| B1 | Resolver spike | 1–2 | Tree-sitter parse + scip-typescript index on 3 OSS TS repos in a scratch script under `backend/core/parser`; measure UNRESOLVED rate by reason | Report in `docs/adr/0002-resolver.md`; UNRESOLVED ≤ 15% or a written change of approach | FR-03–05 |
| B2 | Graph store + impact engine | 2–4 | `backend/core/parser`, `core/graph` (deltas, reverse traversal, depth cap 6), `core/impact` (hunks → symbols → classified affected set); Drizzle tables in `adapters/db`; `ahal analyze` in `backend/apps/cli` | ≥ 10 golden fixture diffs in `backend/core/fixtures` pass (re-exports, DI, React props, barrel files); property tests on traversal | FR-06, 10, 11 |
| B3 | History miner + SZZ | 3–5 | `backend/adapters/history`: co-change with noise filters, revert/hotfix detection, SZZ, strict before-base-commit cutoff | Synthetic-history unit tests; SZZ audit ≥ 90% on 100 samples; backfill ≤ 15 min / 50k commits | FR-07–09, NFR-02 |
| B4 | Risk score + test selection | 5–6 | `backend/core/risk`: terms, v0 weights, bands; static test reachability; coverage union; Jest/Vitest command; Nx/Turbo narrowing; test gaps | Fixture assertions; deterministic output for identical inputs (input hash) | FR-12–14, 16–18, NFR-07 |
| B5 | Backtest + mutation bench | 6–9 | `evaluation/harness` (time-cutoff replay, recall@k, precision@k, curves); 4 baselines in `evaluation/baselines`; Stryker runner in `evaluation/mutation`; `evaluation/preregistration.md` | Published report in `evaluation/reports` on 3 repos, with methodology and failures | Section 9 |
| B6 | GitHub App | 7–10 | Webhook route in `backend/apps/api` (signature check, dedup); `analyze-pr` job in `backend/apps/worker` with cancel-on-new-push; `adapters/github`: neutral check run + single comment updated in place; low-risk silence; installation + backfill flow | End-to-end on own repo: check within 90 s p95; comment edits, never duplicates | FR-01, 02, US-01–06, NFR-01, 05 |
| B7 | Dashboard REST API | 8–11 | Routes in `shared/contracts/Contract.md` (E01–E16); GitHub OAuth sessions; tenant scoping; contract tests replay every mock | All contract tests green; the frontend switches to live mode | US-07, 08, 10 |
| B8 | Outcome tracker | 9–11 | `adapters/outcomes` + worker jobs `ingest-ci` (Actions results, next 10 commits) and `track-outcomes` (14-day window, SZZ, reverts); dismissals | 100% of predictions linked to outcomes in staging | FR-22, 23 |
| B9 | Hardening for private beta | 11–12 | Load test (NFR-06); budget caps; parse timeouts; error → neutral check; metrics and alerts via `backend/lib/observability`; data deletion on uninstall; deploy config in `infra/`; security review | All P0 FRs and NFRs pass; private beta gate met | NFR-01–11, US-12 |
| B10 | Calibration + LLM summary | 13–18 | `backend/calibration` (Python): pooled prior, per-repo shrinkage, reliability curves; weights versioning; optional LLM summary in `adapters/llm` with graph verifier | ECE ≤ 0.05 on held-out data; verifier drops 100% of seeded fake symbols | FR-15, 21 |

After B10: coverage recording Action (FR-19), enforced test-selection Action (US-09), Python parser, and Stage 2 ingestion follow the public-beta plan.

## 8. Frontend plan (Claude Code, frontend sessions)

The frontend starts in week 6, once B0 has shipped the contracts package and the first mocks. Until B7 lands, every screen runs on MSW mocks, so the frontend sessions are never blocked by the backend.

| # | Milestone | Weeks | Screens and tasks | Done when |
| --- | --- | --- | --- | --- |
| F0 | Frontend scaffold + app shell | 6 | Vite + React 19 + TS strict in `frontend/`; Tailwind + shadcn/ui; TanStack Router/Query; generated client from `@ahal/contracts`; MSW wired to `shared/contracts/mocks`; layout, nav, login page, theme (light/dark) | `pnpm fe:dev` runs fully on mocks; Lighthouse accessibility ≥ 95 |
| F1 | Repos + overview | 7–8 | Repo list (tier badge, backfill progress); repo overview cards (risk distribution, dismissal rate, CI minutes saved, UNRESOLVED rate) | Renders every mock state: empty, backfilling, low-history, error |
| F2 | PR list + prediction page | 8–10 | PR table with band filter in URL; PR detail with prediction history; prediction page mirroring the PR comment spec (header, top 5, tests + copy command, gaps, UNRESOLVED breakdown, evidence links to GitHub) | Matches PRD Section 6 spec item by item; deep links work |
| F3 | Blast-radius graph | 9–10 | Cytoscape view with dagre layout; filters for depth and STATIC/HISTORY/BOTH; node click shows evidence; collapse beyond top-N | 500-node mock loads ≤ 3 s (NFR-03); keyboard-navigable list fallback |
| F4 | Feedback + settings | 10–11 | "Wrong" dialog with reason codes (optimistic update, 24-hour undo); settings form: mode, comment threshold, enforced tests (disabled until gate passes), LLM summary toggle, budget | Form validation from Zod schema; optimistic updates roll back on error |
| F5 | Accuracy page + live switch | 11–12 | Backtest vs baselines (recall@k bars, recall-vs-budget curve), live dismissal trend; switch each endpoint to live as B7 contract tests pass | All screens work against staging API; Playwright smoke suite green |
| F6 | Public beta polish | 13–20 | Trends over time, empty and error states review, WCAG 2.1 AA audit, performance budget (JS ≤ 250 KB gzip initial), onboarding checklist | Accessibility audit passes; Core Web Vitals green |

**Design rules for the frontend sessions:** show evidence before opinion (file:line links everywhere); never hide UNRESOLVED; label scores "uncalibrated" when `calibrated: false`; risk bands use colour plus a text label (never colour alone).

## 9. Build timeline

| Week | Backend (Claude Code, backend sessions) | Frontend (Claude Code, frontend sessions) |
| --- | --- | --- |
| 1 | B0 Scaffold + contracts · B1 Resolver spike starts | — |
| 2 | B1 Resolver spike · B2 Graph + impact starts | — |
| 3–4 | B2 Graph + impact · B3 History miner starts | — |
| 5 | B3 History miner · B4 Risk + test selection | — |
| 6 | B4 · B5 Backtest + mutation starts | F0 Scaffold + shell |
| 7–8 | B5 · B6 GitHub App · B7 Dashboard API starts (wk 8) | F1 Repos + overview · F2 starts (wk 8) |
| 9–10 | B5 ends (wk 9) · B6 ends (wk 10) · B7 · B8 Outcome tracker | F2 PR list + report · F3 Graph · F4 starts (wk 10) |
| 11–12 | B7, B8 end (wk 11) · B9 Hardening | F4 Feedback + settings · F5 Accuracy + go live |
| **End of 12** | **Private beta** | **Private beta** |
| 13–18 | B10 Calibration + LLM summary | F6 Public beta polish (to wk 20) |

The critical path runs B1 → B2 → B4 → B6 → B9. A slip in the resolver spike (B1) moves everything after it, so it gets the first two weeks with no other work. The frontend has slack: it depends only on B0's contracts until B7 lands in weeks 8–11.

## 10. Testing, CI/CD and deployment

### Test pyramid

| Level | Scope | Tooling | Gate |
| --- | --- | --- | --- |
| Unit + property | `backend/core/*`, `adapters/history`, `adapters/outcomes` | Vitest, fast-check | ≥ 90% line coverage on `backend/core/*` |
| Golden fixtures | `backend/core/fixtures` → exact expected blast radius, score terms, tests | Vitest snapshot of canonical JSON | Any diff fails CI; updates need a reviewed `fixtures:update` |
| Integration | `backend/apps/api` + `worker` against real Postgres/Redis | Testcontainers | Required on every PR |
| Contract | Every request in `shared/contracts/mocks` replayed against the live API | Vitest + Zod | Required before a frontend endpoint goes live |
| Architecture | `backend/core/*` purity, no LLM SDK outside `adapters/llm`, `frontend/` imports only `@ahal/contracts` | dependency-cruiser | Required on every PR |
| Frontend | `frontend/` components, routes, flows | Vitest + Testing Library, Playwright, axe | Required for `frontend/` PRs |
| Benchmark | `evaluation/` backtest + mutation on pinned repos | `@ahal/bench` | Weekly + on `backend/core/*` changes; regression > 2 pts recall@25 blocks merge |
| Load | 20k checks/day profile | k6 | Before private and public beta |

### CI workflows (GitHub Actions)

- `ci.yml`: install (pnpm cache) → lint → typecheck → unit → integration → architecture checks; Turborepo runs only affected workspaces.
- `contracts.yml`: on changes to `shared/contracts/`, regenerate OpenAPI and types, fail if stale, validate mocks, post an `oasdiff` breaking-change report.
- `boundary.yml`: path check — a PR from an `fe/*` branch may only change `frontend/`; a `be/*` PR may not change `frontend/`.
- `bench.yml`: scheduled weekly and on `backend/core/*` changes; posts the recall@k delta as a PR comment.
- `deploy.yml`: on merge to `main` → build images from `infra/docker` → run migrations → deploy staging → smoke tests → manual promote to production. `frontend/` deploys separately to Cloudflare Pages.

### Environments

| Env | Purpose | GitHub App | Data |
| --- | --- | --- | --- |
| Local | Development | Separate dev App via smee.io webhook proxy | docker-compose; seeded fixture repos |
| Staging | Integration, design-partner previews | Staging App installed on own repos | Managed Postgres/Redis, synthetic + own data |
| Production | Beta customers | Production App | Per-tenant schemas, encrypted, backups daily with 7-day point-in-time recovery |

### Deployment units

- `backend/apps/api` (Fastify) — 2+ instances behind the provider's load balancer.
- `backend/apps/worker` (BullMQ) — autoscaled on queue depth; each job in its own temp directory, cleaned on completion.
- `backend/calibration` — weekly scheduled job.
- `frontend/` — static build on Cloudflare Pages; the API runs on its own subdomain with CORS limited to the frontend origin.

## 11. Agent working rules

Copy these into the repo in B0. They are the standing instructions each agent reads before every session.

### `CLAUDE.md` (repo root, for Claude Code)

```markdown
# AHAL AI — Claude Code instructions

## What this is
AHAL predicts a PR's blast radius, risk and tests from the repo's code graph and git history.
Spec: docs/prd.md. Plan: docs/implementation-plan.md. API: shared/contracts/Contract.md.

## Repo map
frontend/              Owned by Claude Code frontend sessions (frontend/CLAUDE.md). Backend sessions never edit it.
backend/apps/          api (Fastify), worker (BullMQ), cli
backend/core/          pure engine: parser, graph, impact, risk (+ fixtures/)
backend/adapters/      db, github, history, outcomes, llm — the only I/O code
backend/lib/           observability and shared server utilities
backend/calibration/   Python (uv) weight fitting
shared/contracts/      Zod schemas, openapi.yaml, generated types, mocks, Contract.md
evaluation/            backtests, baselines, mutation, reports
infra/  tooling/  docs/  .github/

## Hard rules
1. backend/core/* is pure: no imports from adapters or apps, no db, network, fs side effects or LLM SDKs.
2. Nothing is guessed. If a call can't be resolved, emit an UNRESOLVED edge with a reason.
3. Only backend/adapters/llm may import an LLM SDK. Every LLM sentence is verified against the graph or dropped.
4. Contract first: edit Zod schemas in shared/contracts, run `pnpm contracts:build`, and commit openapi.yaml, generated types, mocks and Contract.md together.
5. History used for a PR's prediction must predate its base commit.
6. Same inputs → byte-identical report. No Date.now() or randomness in core.

## Commands
pnpm i | pnpm be:dev | pnpm test | pnpm test:int | pnpm lint | pnpm typecheck
pnpm contracts:build | pnpm fixtures:update | pnpm bench --repo <name>
docker compose -f infra/docker-compose.yml up -d

## Definition of done
Tests added; golden fixtures updated only with a reason in the PR; CI green; ADR written for any architecture change.
```

### `frontend/CLAUDE.md` and `frontend/AGENTS.md` (for Claude Code frontend sessions)

Keep both files identical; Claude Code reads `CLAUDE.md`.

```markdown
# AHAL frontend — Claude Code (frontend sessions) instructions

## Scope
Work only inside frontend/. Never edit shared/contracts, backend/ or any other folder.
Need an API change? Write it in docs/agents/api-requests.md and stop.
API reference (read-only): shared/contracts/Contract.md.
Screen spec (read-only): docs/frontend-spec.md.

## Stack
React 19, Vite, TypeScript strict, TanStack Router + Query, Tailwind + shadcn/ui,
Cytoscape.js (graph), Recharts (charts), MSW (mocks), Vitest + Testing Library, Playwright.

## Data
Use only the generated client in src/lib/api.ts (types from @ahal/contracts).
No hand-written API types. No fetch() outside lib/api.ts.
Develop against MSW mocks from shared/contracts/mocks (VITE_API_MODE=mock) until the endpoint is marked live in Contract.md.

## Product rules
- Evidence before opinion: every affected item links to file:line on GitHub.
- Never hide UNRESOLVED counts. Show "uncalibrated" when calibrated is false.
- Risk bands use colour + text label. WCAG 2.1 AA. Keyboard-navigable graph fallback.
- Every screen handles loading, empty, error, low-history and backfilling states.

## Commands
pnpm fe:dev
pnpm --filter @ahal/web test | e2e | gen:api | lint | typecheck

## Done when
Screen matches docs/frontend-spec.md, all mock states render, tests pass, axe reports no violations.
```

### Session prompts (one per milestone)

Start each session with a scoped prompt. Examples:

- **Claude Code, B2:** "Implement milestone B2 from docs/implementation-plan.md. Build backend/core/graph and backend/core/impact as pure packages. Add the 10 golden fixtures in backend/core/fixtures. Don't touch frontend/. Stop when `pnpm test` and the architecture check pass, and summarise what remains."
- **Claude Code (frontend), F2:** "Implement milestone F2 in frontend/: PR list, PR detail and prediction page, using the generated client and MSW mocks only. Follow frontend/AGENTS.md, endpoints E08–E10 in shared/contracts/Contract.md, and the PR comment spec in docs/prd.md Section 6. Cover every mock state."

### Coordination loop

1. Weekly: review `docs/agents/api-requests.md`; Claude Code turns accepted requests into contract changes.
2. Each contract change: a frontend session regenerates the client the same day (`pnpm --filter @ahal/web gen:api`).
3. Each backend milestone: update the endpoint status table in `shared/contracts/Contract.md` (mock / live).
