# AHAL AI — Claude Code instructions

## What this is
AHAL predicts a PR's blast radius, risk and tests from the repo's code graph and git history.
Spec: docs/prd.md. Plan: docs/implementation-plan.md. API: shared/contracts/Contract.md.

## Repo map
frontend/              Owned by Claude Code frontend sessions (frontend/CLAUDE.md). Backend sessions never edit it.
backend/apps/          api (Fastify), worker (BullMQ), cli
backend/core/          pure engine: parser, graph, impact, risk (+ fixtures/: golden cases; `pnpm fixtures:update` renders expected.json and expected-report.json)
backend/adapters/      db, github, history, indexer, outcomes, llm — the only I/O code
backend/lib/           config, errors, observability, queues (shared server utilities)
actions/               GitHub Actions (coverage-recorder, select-tests): Node built-ins only, committed dist/
backend/calibration/   Python (uv, numpy) weight fitting: pooled + per-repo shrinkage, reliability/ECE (B10)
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
pnpm i | pnpm be:dev | pnpm test | pnpm test:int | pnpm lint | pnpm typecheck | pnpm run ci (`pnpm ci` is a pnpm built-in)
pnpm contracts:build | pnpm fixtures:update | pnpm bench --repo <name>
pnpm --filter @ahal/api test:coverage   (unit + int tests of the API in one run, ≥ 85 % lines; needs Docker; CI runs it in the test:int job)
docker compose -f infra/docker-compose.yml up -d
pnpm --filter @ahal/indexer spike --repo <name> --mode no-deps|with-deps   (B1 resolver spike; --report re-renders)
node backend/apps/cli/dist/bin.js analyze --repo <path> --base <rev> --head <rev> [--json] [--no-scip] [--install] [--repo-name owner/name] [--pr <n>] [--history mined.json]   (B2/B4; build first; --install runs the repo's package manager; --history reads history before the base commit)
node backend/apps/cli/dist/bin.js index --repo <path> --commit <rev> [--out snapshot.json]
node backend/apps/cli/dist/bin.js history backfill --repo <full clone> [--out mined.json] [--github owner/repo]   (B3; GITHUB_TOKEN optional)
node backend/apps/cli/dist/bin.js history view --in mined.json --as-of <sha> [--file <path>...]   (reads only history before --as-of)
node backend/apps/cli/dist/bin.js history audit export --in mined.json --out audit.csv [--repo-url <url>] | history audit score --in audit.csv
pnpm --filter @ahal/history bench:backfill --repo <full clone>   (end-to-end backfill timing on a throwaway Postgres)
node backend/apps/cli/dist/bin.js backtest --repo <name> --clone <full clone> --mined mined.json [--prs 100] [--mutation N] [--split evaluation|fit] [--out dir] [--official] [--store] [--no-scip] [--install]   (B5; = pnpm bench …; names from evaluation/repos.yaml; --official needs a FROZEN preregistration; --mutation runs Stryker on the first N PRs, workdir AHAL_T1_WORKDIR; --store needs DATABASE_URL; T1 behind a proxy that blocks repo.yarnpkg.com: COREPACK_NPM_REGISTRY=https://registry.npmjs.org)

pnpm --filter @ahal/worker e2e --clone <full clone> [--pin <sha>] [--pushes 20] [--no-scip] [--out dir]   (B6 local E2E: real API + workers, fake GitHub, local bare repo; p50/p95 webhook → check)
Worker GitHub App env (B6, docs/github-app.md): DATABASE_URL + GITHUB_APP_ID + GITHUB_APP_PRIVATE_KEY_PATH (all or none), GITHUB_API_URL, AHAL_WORKDIR
node backend/apps/cli/dist/bin.js outcomes export --out outcomes.jsonl [--installation inst_…] [--repo repo_…] [--closed-only]   (B8; needs DATABASE_URL; one JSON line per outcome window, schema in backend/adapters/outcomes/README.md)
node backend/apps/cli/dist/bin.js backtest --calibration --repo <name> --clone <full clone> --mined mined.json [--prs 300] [--out dir]   (B10: one JSONL row per PR, terms + label; default out evaluation/reports/b10-calibration)
cd backend/calibration && uv run ahal-calibration fit --in rows.jsonl [--in …] --out weights.json [--report report.md] | reliability --weights weights.json | convert-outcomes --in outcomes.jsonl --out rows.jsonl   (B10)
node backend/apps/cli/dist/bin.js calibration publish --in weights.json [--activate] [--allow-uncalibrated] | list | activate <version> [--allow-uncalibrated]   (B10; needs DATABASE_URL; worker uses active weights within 5 min: repo → pooled → v0)
Worker LLM env (B10, off by default): LLM_PROVIDER=groq + GROQ_MODEL (no default) + GROQ_API_KEY or GROQ_API_KEY_FILE, GROQ_API_URL, LLM_TIMEOUT_MS; only repos with llmSummary on send facts (never source); every sentence verified or dropped
pnpm db:seed:mock-world   (B7: loads the contract mocks into DATABASE_URL; refused in production)
pnpm --filter @ahal/api dev:fake-github   (B7: fake GitHub OAuth/API on :4010, logs in as the mock user)
API dashboard env (B7): GITHUB_CLIENT_ID + GITHUB_CLIENT_SECRET (both or neither) make /api/v1 live, else mocks or 501; GITHUB_OAUTH_URL, GITHUB_API_URL (http only for localhost); SEED_USER_GITHUB_LOGIN (dev only: that login sees the seeded mock world as admin)
node backend/apps/cli/dist/bin.js dlq list | retry <id> | drop <id>   (B9; dead letters, needs REDIS_URL; runbook docs/runbooks/dead-letters.md)
node backend/apps/cli/dist/bin.js data delete --installation <inst_…|github id> --confirm [--even-if-installed]   (B9; needs DATABASE_URL + REDIS_URL; irreversible purge, keeps a tombstone; docs/data-lifecycle.md)
node backend/apps/cli/dist/bin.js reprocess --installation … --repo owner/name --pr <n> --base <sha> [--head <sha>]   (B9; needs DATABASE_URL + REDIS_URL)
pnpm alerts:check   (B9: promtool check + unit tests of infra/alerts in Docker) | pnpm security:audit   (pnpm audit --prod, high+)
pnpm security:secrets   (gitleaks over the whole git history; false positives by fingerprint in .gitleaksignore) | uvx zizmor@1.33.1 --offline --min-severity medium .github/workflows actions   (workflow lint; both run in security.yml with CodeQL)
Guardrails (ADR 0022): LLM input and output rules in backend/adapters/llm/src/guardrails.ts; secret shapes in backend/lib/errors/src/secrets.ts (logger + prompt). Build fake secrets in tests at run time, or gitleaks fails
pnpm --filter @ahal/worker load [--phase 5m] [--no-scip]   (B9 webhook load: k6 in Docker against real API + workers, fake GitHub) | pnpm --filter @ahal/api load:dashboard   (B9 dashboard load, 50 VUs)
Worker env (B9): WORKER_METRICS_PORT (9465; /metrics + /healthz), ANALYSIS_DEADLINE_MS, ANALYSIS_MAX_SOURCE_BYTES, METRICS_TOKEN. Runbooks: docs/runbooks/. Security: docs/security-review.md
pnpm actions:check   (B11: rebuilds actions/dist and fails if it changed; commit dist/ after editing actions/src) | pnpm --filter @ahal/actions test
API Actions env (B11, docs/actions.md): ACTIONS_OIDC_ISSUER (default GitHub's; http only for localhost), ACTIONS_OIDC_AUDIENCE (ahal); S05/S06 need no other secret
pnpm --filter @ahal/worker exec vitest run --config vitest.int.config.ts test/actions.e2e.int.test.ts   (B11 local E2E: both Actions' real entry points, fake GitHub + fake OIDC)

## Definition of done
Tests added; golden fixtures (backend/core/fixtures) updated only with a reason in the PR/commit message; CI green; ADR written for any architecture change.
