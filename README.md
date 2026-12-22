# AHAL AI

AHAL is a GitHub App that predicts what a pull request will break: its blast radius, a risk score
and the tests to run, computed from a deterministic code graph and the repo's git history.

## Prerequisites

- Node.js 26 (Active LTS; `>=22` supported) — see `.nvmrc`
- pnpm via Corepack (the version is pinned in `package.json`). Node ≥ 25 no longer bundles Corepack:
  run `npm install -g corepack` first
- Docker (Postgres 16 and Redis 7 for local development and integration tests)
- Python 3.12 and [uv](https://docs.astral.sh/uv/) for `backend/calibration`

## Quickstart

```bash
corepack enable
pnpm i
cp .env.example .env
docker compose -f infra/docker-compose.yml up -d
pnpm db:migrate
pnpm be:dev
```

The API listens on `http://localhost:4000` (`/healthz`, `/readyz`, `/api/v1/*`, Swagger UI at
`/docs`). Every `/api/v1` route returns `501 not_implemented` until its milestone; start the API
with `API_SERVE_MOCKS=true` to serve the contract mocks instead.

| Command | What it does |
| --- | --- |
| `pnpm run ci` | lint → typecheck → depcruise → contracts:check → test → build (`run` is required: pnpm ≥ 11 reserves `pnpm ci` for a clean install) |
| `pnpm test` / `pnpm test:int` | Unit tests / integration tests (Testcontainers, needs Docker) |
| `pnpm contracts:build` | Regenerate `openapi.yaml` and generated types, validate every mock |
| `pnpm depcruise` | Architecture rules (pure core, LLM isolation, contract leaf) |
| `pnpm calibration:test` | pytest + ruff for `backend/calibration` |
| `pnpm fe:dev` | Frontend on mocks (once a Claude Code frontend session scaffolds it in F0) |

## Repo map

| Folder | Owner | Contents |
| --- | --- | --- |
| `frontend/` | Claude Code (frontend sessions) | React dashboard (`@ahal/web`, scaffolded in F0) |
| `backend/apps/` | Claude Code | `api` (Fastify), `worker` (BullMQ), `cli` (`ahal`) |
| `backend/core/` | Claude Code | Pure engine: `parser`, `graph`, `impact`, `risk`, `fixtures/` |
| `backend/adapters/` | Claude Code | `db`, `github`, `history`, `indexer`, `outcomes`, `llm` — the only I/O code |
| `backend/lib/` | Claude Code | `config`, `observability`, `queues` |
| `backend/calibration/` | Claude Code | Python (uv) weight fitting |
| `shared/contracts/` | Claude Code writes, both read | Zod schemas, `openapi.yaml`, generated types, mocks, `Contract.md` |
| `evaluation/` | Claude Code | Backtests, baselines, mutation labels, reports (`@ahal/bench`) |
| `infra/` | Claude Code | Dockerfiles, docker-compose, Fly config, scripts |
| `tooling/` | Claude Code | Shared tsconfig, ESLint, Vitest presets, dependency-cruiser rules |
| `docs/` | Product | PRD, implementation plan, ADRs, agent requests and prompts |

## Docs

- [Implementation plan](docs/implementation-plan.md)
- [API contract](shared/contracts/Contract.md)
- [Architecture decision records](docs/adr/)
- [Agent API requests](docs/agents/api-requests.md) · [Milestone prompts](docs/agents/prompts/)
- [B0 progress and report](docs/progress/B0.md)
- Agent instructions: [CLAUDE.md](CLAUDE.md) · [frontend/AGENTS.md](frontend/AGENTS.md)
