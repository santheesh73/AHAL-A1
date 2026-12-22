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

## Performance budgets (spec §12)

`pnpm --filter @ahal/web e2e:perf` builds the app, serves it with `vite preview` and measures it in Chromium,
throttled to the spec's "cable" network (5 Mbps down, 1 Mbps up, 28 ms RTT) at CPU ×1, which is the machine's own
CPU; `PERF_CPU=2` is the stress run and the closer stand-in for a mid-range laptop. Each page is
loaded cold three times and the median is checked: repo list LCP ≤ 2.0 s, CLS ≤ 0.1, INP ≤ 200 ms; a 500-node
graph interactive ≤ 3 s. `PERF_API=live` measures against `scripts/live-stack.sh` (the graph check needs mocks
and is skipped). Mock numbers include MSW's 300–800 ms latency per call: in F6 the repo-list LCP budget was
met on the live API at ×1 and ×2 (892 / 1048 ms) and on mocks at ×1 (1704 ms), and missed on mocks at ×2 (2068 ms).
