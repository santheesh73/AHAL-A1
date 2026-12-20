Owned by Claude Code frontend sessions (see CLAUDE.md here). Scaffolded in milestone F0. See docs/frontend-spec.md.

## API modes

| Mode | When | How |
| --- | --- | --- |
| `mock` | `pnpm dev`, Vitest, `pnpm e2e` (the default for the dev server) | MSW serves `shared/contracts/mocks`; switch states in the Mock panel or with `?mock=E05:empty`. `VITE_LIVE_ENDPOINTS=E14,…` passes single endpoints through to the real API. |
| `live` | builds (the default), `VITE_API_MODE=live pnpm dev`, `pnpm e2e:live` | The real API at `VITE_API_BASE_URL`. |

Live locally (Postgres + Redis, the seeded mock world, the fake GitHub sign-in and the API):

```bash
frontend/scripts/live-stack.sh
```

Then `VITE_API_MODE=live pnpm --filter @ahal/web dev` and sign in, or `pnpm --filter @ahal/web e2e:live`.
Live e2e skips `@mock-only` tests (MSW states, Mock panel, screenshots) and adds the `@live-only` spec
(`e2e/live.spec.ts`: OAuth, CSRF, a real 412). Each live run reseeds the mock world first.
