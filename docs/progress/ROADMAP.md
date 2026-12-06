# Backend roadmap

Source of milestone scope: [`docs/agents/prompts/BACKEND-KICKOFF.md`](../agents/prompts/BACKEND-KICKOFF.md) §7.
Status values: `todo` · `in-progress` · `done` · `blocked`.

| Milestone | Status | Branch | Report | Gate evidence |
| --- | --- | --- | --- | --- |
| B0 · Foundation & skeleton | done | `be/b0-foundation` | [B0.md](./B0.md) | `pnpm run ci`, `pnpm test:int`, `pnpm calibration:test` green; depcruise and contracts:check shown failing then passing (B0.md §Phase 5) |
| B1 · Resolver spike | done | `be/b1-resolver-spike` | [B1.md](./B1.md) | Gate **not met** (UNRESOLVED 16.9–60.9%; pooled 33.3% with deps, 50.4% without); owner approved option A (install deps in a sandbox) on 2026-11-30 — see [ADR 0002-resolver](../adr/0002-resolver.md); cal.com residual 44.3% open |
| B2 · Graph store + impact engine | done | `be/b2-graph-impact` | [B2.md](./B2.md) | `pnpm run ci`, `pnpm test:int` green; 12 golden fixtures, property tests, snapshot round-trip on Postgres 16; `ahal analyze` on trpc PR #8212 in 27 s (byte-identical re-run) |
| B3 · History miner + SZZ | done | `be/b3-history-szz` | [B3.md](./B3.md) | `pnpm run ci`, `pnpm test:int` green; leakage test (real git + Postgres 16) byte-identical at the cutoff, plus `fast-check` property; cal.com backfill 237 s → 13.6 min / 50k commits (≤ 15); SZZ audit CSV of 100 links exported — **agreement pending human audit** |
| B4 · Risk score + test selection | done | `be/b4-risk-tests` | [B4.md](./B4.md) | `pnpm run ci`, `pnpm test:int` green; 15 golden `expected-report.json` (Σ contributions = score in each, plus `fast-check` property); every fixture report and graph validate against `PredictionReportSchema` / `GraphResponseSchema`; reordered inputs → identical bytes and `inputHash`; trpc PR #8212 → 88/high, 6 of 320 tests, schema-valid, byte-identical re-run |
| B5 · Backtest + mutation benchmark | done (stop rule triggered; owner chose to move on, 2026-12-06) | `be/b5-backtest` | [B5.md](./B5.md) | `pnpm run ci`, `pnpm test:int` green; leakage test (`fast-check` + real-git CLI int test: rankings and `inputHash` byte-identical while labels change); 3 repos × 100 PRs × 5 methods, exploratory (preregistration still DRAFT); AHAL recall@25 after 2 iterations 39.1 / 47.9 / 39.9 vs co-change 45.0 / 45.3 / 40.7 (trpc / tanstack-query / cal.com) → **stop rule triggered** (needs ≥ +5), gap accepted by the owner; deterministic re-run byte-identical; preregistration still DRAFT (no official run) |
| B6 · GitHub App | done; pushed as `claude/jolly-dirac-jfkbfj` (real-GitHub run left to the owner, as agreed) | `be/b6-github-app` | [B6.md](./B6.md) | `pnpm run ci`, `pnpm test:int` green; local E2E on trpc (real API + workers, PG 16, Redis 7, git; fake GitHub enforcing JWT, tokens and permissions): 20 pushes, webhook → check p50 6.3 s, p95 7.1 s, max 44.4 s (target p95 ≤ 90 s; slower host than the first run, 3.6 / 3.9 / 25.8 s), one comment edited in place, low-risk → no comment, superseded heads never post; replay tests (20 unit + 4 real-Redis: duplicate, out-of-order, dropped, same-second, closed); 20 renderer snapshots; independent review: 7 major findings, 6 fixed, 1 not a bug |
| B7 · Dashboard REST API | todo | — | — | — |
| B8 · Outcome tracker | todo | — | — | — |
| B9 · Hardening for private beta | todo | — | — | — |
| B10 · Calibration + LLM summary | todo | — | — | — |
| B11 · GitHub Actions (coverage, enforced test selection) | todo | — | — | — |
