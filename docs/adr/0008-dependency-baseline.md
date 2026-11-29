# ADR 0008 — Dependency baseline

- **Status:** Accepted
- **Date:** 2026-11-29
- **Milestone:** B0

## Context

B0 pins every dependency exactly (no `^`/`~`) with `pnpm-lock.yaml` committed. Versions were checked with
`npm view <pkg> version` (and PyPI for Python) on 2026-11-29, and the coupled sets below were checked for
peer compatibility.

## Decision

### Runtime and tooling

| Item | Version | Notes |
| --- | --- | --- |
| Node.js | `.nvmrc` = **26** (Lithium, Active LTS since Oct 2026); `engines.node >=22` | Verified locally on 22.23.5 (container) — see B0 report |
| pnpm | **12.23.0** via Corepack (`packageManager`); Dockerfiles install it with `npm i -g pnpm@12.23.0` because Node ≥ 25 no longer ships Corepack | Build scripts are denied explicitly in `pnpm-workspace.yaml` (`allowBuilds`): esbuild, cpu-features, ssh2, msgpackr-extract, protobufjs — all optional |
| Turborepo | 2.11.13 | `envMode: loose` so Testcontainers/Docker env vars reach tasks |
| TypeScript | **5.9.3** — *not* 7.0.2 | TS 7 is the native (Go) compiler without the JS API; `typescript-eslint` 8.74 needs `<6.1` and `openapi-typescript` 7.13 needs `^5` |
| Python | 3.12.13 via uv 0.11.32 | pytest 9.2.0, ruff 0.17.6, hatchling 1.33.0 (`uv.lock`); the calibration image installs uv from PyPI |

### Coupled sets (checked)

| Set | Versions | Compatibility |
| --- | --- | --- |
| zod ↔ fastify-type-provider-zod ↔ zod-to-openapi | zod **4.6.7**, fastify-type-provider-zod **7.0.0**, @asteasolutions/zod-to-openapi **9.1.0** | provider peers: zod ≥4.1.5, fastify ^5.5, @fastify/swagger ≥9.5.1; zod-to-openapi peers zod ^4 |
| fastify ↔ @fastify/* | fastify **5.12.8**; cors 11.4.3, cookie 11.1.5, helmet 13.2.0, rate-limit 11.3.0, swagger 9.9.5, swagger-ui 6.1.5, fastify-plugin 6.0.1 | all are the Fastify-5 lines (fastify-plugin 6) |
| drizzle-orm ↔ drizzle-kit | **0.45.4** ↔ **0.31.11**, pg 8.23.1, @types/pg 8.23.1 | current stable pair; the 1.0 RC line is deliberately skipped |
| bullmq ↔ ioredis | **6.7.10** ↔ **6.1.0** | bullmq 6 makes ioredis an optional peer (≥5) and is developed against ioredis 6.0.0 |

### Other pins

| Area | Packages |
| --- | --- |
| OpenAPI | openapi-typescript 7.13.0, yaml 2.9.1 |
| Logging / metrics / tracing | pino 10.4.0, pino-pretty 13.2.0, prom-client 15.1.3, @opentelemetry/api 1.10.0, @opentelemetry/sdk-node 0.301.2, @opentelemetry/exporter-trace-otlp-http 0.301.2 (sdk-node pins api `>=1.10 <1.11`) |
| GitHub / CLI | @octokit/webhooks-methods 6.0.0, commander 15.1.0 |
| Tests | vitest 5.1.2, @vitest/coverage-v8 5.1.2, testcontainers + @testcontainers/postgresql + @testcontainers/redis 12.2.2 |
| Lint / format / arch | eslint 10.16.0, @eslint/js 10.0.1, typescript-eslint 8.74.0, eslint-plugin-import-x 4.18.1, globals 17.14.0, prettier 3.10.1, dependency-cruiser 18.9.0 |
| Scripts | tsx 4.23.15, @types/node 22.20.7 (matches the `engines` floor) |
| CI actions | pinned by commit SHA: actions/checkout v7.0.1, actions/setup-node v7.1.0, pnpm/action-setup v6.1.1, astral-sh/setup-uv v10.4.0, actions/github-script v9.0.0; oasdiff image `tufin/oasdiff:v1.41.0` |

### Added in B1 (resolver spike)

| Package | Version | Where | Notes |
| --- | --- | --- | --- |
| web-tree-sitter | 0.27.2 | core-parser, indexer | Initialised from injected wasm bytes (`wasmBinary`), so core does no I/O; grammar ABI 14 works |
| tree-sitter-typescript | 0.23.2 | indexer (+ core-parser dev) | Only its prebuilt `.wasm` files are used; its native build scripts (and `tree-sitter`, `tree-sitter-javascript`) are denied in `allowBuilds` |
| @scip-code/scip | 0.10.0 | core-parser | Maintained protobuf-es bindings for `scip.proto` (the ones `scip-typescript` itself uses) — no codegen needed |
| @bufbuild/protobuf | 2.17.0 | core-parser | Peer of @scip-code/scip |
| @sourcegraph/scip-typescript | 0.6.2 | indexer | Run as a child process; brings its own TypeScript 6.0 (separate from the workspace's 5.9.3) |
| execa | 10.2.1 | indexer | git / scip-typescript / package-manager processes |
| fast-check | 4.11.0 | core-parser (dev) | Property tests |

No LLM SDK is installed (B10).

## Consequences

- `pnpm ci` is a pnpm built-in (clean install) in pnpm ≥ 11 and an error in pnpm 10, so the root `ci` script
  must be run as `pnpm run ci`.

- Upgrades are deliberate PRs that update this ADR; Renovate-style bumps must keep the coupled sets in step.
- Moving to TypeScript 7 waits for `typescript-eslint` and `openapi-typescript` support.
- Vitest's preset passes the custom `@ahal/source` condition for workspace sources only; adding generic
  conditions such as `import` broke CommonJS dependencies (`pg` → `pg-pool` ESM build), see `tooling/vitest`.
