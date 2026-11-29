# ADR 0005 — Zod as the source of truth for OpenAPI

- **Status:** Accepted
- **Date:** 2026-11-29
- **Milestone:** B0

## Context

The frontend and backend are built by different agents in parallel. Hand-written OpenAPI drifts from validation code and from the types each side uses.

## Decision

Every API shape is a Zod schema in `shared/contracts/src/schemas`, registered in an endpoint registry (`src/endpoints.ts`). `pnpm contracts:build` generates `openapi.yaml` (OpenAPI 3.1 via `@asteasolutions/zod-to-openapi`), `generated/openapi.d.ts` (`openapi-typescript`) and validates every mock. The API validates requests and responses with the same schemas (`fastify-type-provider-zod`). CI (`contracts:check`) fails on stale outputs, invalid mocks and Contract.md drift.

**Alternative rejected:** Hand-written OpenAPI, which cannot be enforced at runtime and drifts silently.

## Consequences

- Validation, types, docs and mocks cannot drift.
- Generated files are committed so the frontend needs no backend toolchain.
- Schema authors must keep refinements expressible in OpenAPI or document them in Contract.md.
