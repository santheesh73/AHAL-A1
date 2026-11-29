## What

<!-- One or two sentences: what this PR changes. -->

## Why

<!-- The problem it solves; link the PRD requirement, milestone task or api-requests.md entry. -->

## Milestone

<!-- e.g. B2 — Graph store + impact engine, or F2 — PR list + prediction page -->

## Checklist

- [ ] Branch follows the boundary rule (`be/*` never touches `frontend/`; `fe/*` touches only `frontend/`)
- [ ] Tests added or updated; `pnpm ci` passes locally
- [ ] Contract changes: Zod schemas, `openapi.yaml`, generated types, mocks and `Contract.md` updated together (`pnpm contracts:build`)
- [ ] Breaking contract change? Labelled `breaking-contract` with a same-day frontend update
- [ ] Golden fixtures changed only via `pnpm fixtures:update`, with the reason stated here
- [ ] ADR added for any architecture change
- [ ] No secrets, tokens or `.env` files committed
