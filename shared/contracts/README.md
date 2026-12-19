# @ahal/contracts

The API contract and the only seam between `frontend/` (Claude Code frontend sessions) and `backend/` (Claude Code backend sessions).
Human-readable spec: [Contract.md](./Contract.md). Source of truth: the Zod schemas in `src/schemas/`.

| Path | What | Edited by hand? |
| --- | --- | --- |
| `src/schemas/` | Zod schemas for every Contract.md type (runtime validation + types + OpenAPI) | yes |
| `src/endpoints.ts` | Endpoint registry E01–E16, S01–S04 (drives OpenAPI, API routes, mock checks) | yes |
| `mocks/<endpointId>/<state>.json`, `mocks/errors/<status>.json` | Fixture envelopes `{ status, headers?, body? }` | yes (except E11 `large`/`truncated`) |
| `scripts/gen-graph-fixtures.ts` | Seeded generator for `mocks/E11/large.json` and `truncated.json` | yes |
| `openapi.yaml`, `generated/` | OpenAPI 3.1, `openapi-typescript` types, `endpoints.json` | **no** — `pnpm contracts:build` |

## Commands

```bash
pnpm contracts:build                               # regenerate outputs, validate mocks + Contract.md
pnpm contracts:check                               # CI: fail if outputs are stale or mocks drift
pnpm --filter @ahal/contracts gen:graph-fixtures   # regenerate E11 large/truncated
pnpm --filter @ahal/contracts test
```

## Exports

- `@ahal/contracts` — schemas (`XSchema`), inferred types (`X`), `endpoints`, `endpointById`, `validateMock`, `buildOpenApiDocument`
- `@ahal/contracts/generated` — `paths`, `components` types for `openapi-fetch`
- `@ahal/contracts/mocks/*` — fixture JSON files
- `@ahal/contracts/openapi.yaml`

Imports allowed in `src/`: `zod` and `@asteasolutions/zod-to-openapi` only (dependency-cruiser `contracts-leaf`).
