# Private beta gate

**Date:** 2026-12-10 · **Milestone:** B9 · **Verdict: not yet met.** All engineering items that can be proved in this
environment have evidence. The remaining items need the owner: a staging deploy on real GitHub, the PRD itself, the
human SZZ audit, and decisions on two research gates (B1, B5) that were already escalated and answered.

## How to read this

- **Source.** `docs/prd.md` is not in the repository. Requirement IDs and their milestones come from
  `docs/implementation-plan.md` (milestone table) and `docs/agents/prompts/BACKEND-KICKOFF.md`. Where the meaning or
  threshold of an ID is not written in either, it is marked **inferred — confirm against PRD**.
- **Priority.** P0/P1 is not stated per ID. Everything assigned to B1–B9 is treated as P0 for the private beta;
  FR-15/FR-21 (B10) and FR-19 (B11, stated P1) are listed but out of scope.
- **Status:** ✅ met · ⚠️ met locally, owner step pending · ❌ not met · ⬜ out of scope or not assessable.

## Functional requirements

| ID | Meaning (source) | Threshold | Evidence | Status |
| --- | --- | --- | --- | --- |
| FR-01 | Analyse every PR push; report via a check run and one PR comment (kickoff B6) | check ≤ 90 s p95 (NFR-01) | B6 E2E, `evaluation/reports/b6-e2e/e2e.md`: p95 7.1 s over 20 pushes; renderer snapshots for every check state; B9 load test (below) | ⚠️ real GitHub not run |
| FR-02 | Supersede: a new push cancels older work; superseded heads never post (kickoff B6) | none post | `webhooks.replay.test.ts`, worker supersede tests (abort before every external write); B9 load: superseded and replaced-while-queued counts under burst (below) | ✅ |
| FR-03 | Parse the repo into a code graph (plan B1/B2) | UNRESOLVED ≤ 15 % (B1 gate) | `docs/adr/0002-resolver.md`, `docs/progress/B1.md`: UNRESOLVED 33.6 / 47.9 / 60.9 % on 3 repos. Owner chose option A on 2026-11-30 (hybrid tier, honest UNRESOLVED) | ❌ gate not met; owner-accepted approach |
| FR-04 | Type-aware symbol references (plan §tech, B1) | as FR-03 | SCIP tier (`adapters/indexer/src/scip.ts`), hybrid PR pass ≤ 0.35 s | ⚠️ as FR-03 |
| FR-05 | UNRESOLVED edges carry a reason, never guessed (plan B1, hard rule 2) | 100 % | resolver unit tests; golden fixtures; files skipped by the byte budget are listed in a `parse_timeout` warning and the analysis is `partial` (B9) | ✅ |
| FR-06 | Graph deltas and reverse traversal, depth cap 6 (plan B2) | ≥ 10 golden diffs | 15 golden fixtures in `backend/core/fixtures`, property tests | ✅ |
| FR-07 | Co-change mining with noise filters (plan B3) | — | `adapters/history` unit tests | ✅ |
| FR-08 | Revert / hotfix detection (plan B3) | — | `adapters/history` unit tests | ✅ |
| FR-09 | SZZ bug-introducing links, strict before-base cutoff (plan B3) | audit ≥ 90 % on 100 links | leakage int test ✅; `evaluation/szz-audit/cal-com.csv` exported, **human labels pending** | ⚠️ audit pending (owner) |
| FR-10 | Hunks → changed symbols (plan B2) | golden fixtures | `core/impact` tests, fixtures | ✅ |
| FR-11 | Classified affected set (plan B2) | golden fixtures | `core/impact` tests, fixtures | ✅ |
| FR-12 | Ranking with relevance floor and collapse (kickoff B4) | deterministic | `core/risk` tests; 15 `expected-report.json` | ✅ |
| FR-13 | Risk score with terms and bands (plan B4) | contributions sum to score | `core/risk` tests | ✅ |
| FR-14 | Test selection by static reachability (plan B4) | — | `core/risk` tests; B5 test-selection recall 75 % (exploratory) | ✅ |
| FR-15 | Calibrated probabilities (plan B10) | ECE ≤ 0.05 | — | ⬜ B10 |
| FR-16 | Runner detection and command (Jest / Vitest) (plan B4) | — | `core/risk` tests | ✅ |
| FR-17 | Nx / Turborepo narrowing (plan B4) | — | `core/risk` tests | ✅ |
| FR-18 | Test gaps (plan B4) | — | `core/risk` tests | ✅ |
| FR-19 | Coverage recording Action (plan "after B10", kickoff B11 P1) | a test reached only at runtime is selected via coverage | B11 local e2e (`actions.e2e.int.test.ts`): not selected without coverage, `via: coverage` after the real recorder's upload; real GitHub run pending (owner, `docs/actions.md`) | ✅ local · ⚠️ real GitHub pending |
| FR-20 | Not referenced in the plan or kickoff | — | — | ⬜ unknown — confirm against PRD |
| FR-21 | LLM summary verified against the graph (plan B10) | verifier drops 100 % of fakes | LLM gate in place (budget, breaker, timeout; `summary: null` today) | ⬜ B10 |
| FR-22 | Outcome tracking: CI results, next commits (plan B8) | 100 % of predictions linked | `docs/progress/B8.md`: 1 of 1 due prediction linked locally; `OutcomeWindowsOverdue` alert | ⚠️ staging pending |
| FR-23 | 14-day outcome window, SZZ, reverts, dismissals (plan B8) | as FR-22 | B8 int test | ⚠️ staging pending |
| FR-24 | Deterministic core stays pure (plan §principles 4) | depcruise in CI | `pnpm depcruise`, `tooling/dependency-cruiser.cjs` | ✅ |

The B5 benchmark (PRD Section 9) triggered its stop rule: AHAL needs recall@25 ≥ co-change + 5 points and missed on
every repository and on the pooled average (exploratory runs). The owner chose on 2026-12-06 to complete B5 and continue; the preregistration is still a draft. This is
not an FR row but it is a beta-relevant fact: **prediction quality is unproven** until the official run.

## Non-functional requirements

| ID | Meaning (source) | Threshold | Evidence | Status |
| --- | --- | --- | --- | --- |
| NFR-01 | PR check latency (kickoff B6/B9) | p95 ≤ 90 s | [load report 2026-12-10](../../evaluation/reports/load/2026-12-10.md): 1,910 deliveries (30 min base + two 10× bursts), check p50 7.7 s, **p95 28.8 s**, p99 31.0 s; 0 failed analyses; single host, fake GitHub | **met (local)**; staging confirmation blocked on owner |
| NFR-02 | History backfill time (plan B3) | ≤ 15 min / 50k commits | 13.6 min / 50k extrapolated (cal.com, `docs/progress/B3.md`) | ✅ (10 % margin) |
| NFR-03 | Graph view: 500-node mock loads ≤ 3 s (plan F3) | ≤ 3 s | frontend (Claude Code frontend sessions); API side caps `prediction_graphs` at 5,000 nodes | ⬜ frontend |
| NFR-04 | Not referenced — *inferred: availability / never fail the customer's build* | — | every internal error completes the check `neutral` (B6), deadline → neutral (B9), dead letters alerted | ⬜ meaning unknown — confirm against PRD |
| NFR-05 | GitHub App behaviour (kickoff B6) — *inferred: never block the customer's build; one comment, low-risk silence* | — | neutral checks; `required_high` only by opt-in; comment edited in place (B6 tests) | ✅ (inferred meaning) |
| NFR-06 | Scale: 20,000 PR checks/day with bursts, dashboard API (kickoff B9) | *inferred:* dashboard p95 ≤ 500 ms, errors < 1 %; webhook ACK p95 ≤ 1 s, no 5xx | [webhooks](../../evaluation/reports/load/2026-12-10.md): ACK p95 150 ms, 0 5xx, sizing 9 analysis slots for 20k/day at 2× headroom; [dashboard](../../evaluation/reports/load/2026-12-18-dashboard.md): 50 VUs × 5 min, 14,852 requests, **p95 22.3 ms**, errors 0.00 % | **met (local)** against inferred thresholds; PRD confirmation blocked on owner |
| NFR-07 | Determinism: same inputs → identical report (plan B2/B4) | byte-identical | unit and property tests; golden fixtures compared byte for byte | ✅ |
| NFR-08 | Kickoff B6 — *inferred: security / least privilege / no source stored* | — | `docs/security-review.md`: zero open high/critical; App permissions in `docs/github-app.md` | ✅ (inferred meaning) |
| NFR-09 | Observability: structured logs, per-stage timings (plan §tech) | — | pino logs with redaction; Prometheus metrics (API S04, worker :9465); `infra/alerts` (promtool-tested); `infra/dashboards/ahal-overview.json` | ✅ |
| NFR-10 | Accessibility WCAG 2.1 AA (plan §tech) | — | frontend | ⬜ frontend |
| NFR-11 | Not referenced — *inferred: data privacy and lifecycle (deletion, retention)* | uninstall + 30 d; 12 / 24 months | `docs/data-lifecycle.md`, ADR 0019, lifecycle int tests, daily sweep, `RetentionOrDeletionStale` alert | ✅ (inferred meaning) |

**US-12** (kickoff B9) — *inferred: an installation's data is deleted on request or after uninstall*: `ahal data
delete` (operator CLI) and the daily sweep; runbook `docs/runbooks/data-deletion.md`. ✅ (inferred meaning).

**US-09** (kickoff B11, P1) — *CI runs only the selected tests once trusted*: `actions/select-tests` gives
`mode=selected` only with enforcement on and the recall gate met (≥ 0.95), else `mode=all`; never fails the build.
Local e2e ✅; real GitHub run pending (owner, `docs/actions.md`).

## Security

`docs/security-review.md`: **zero open high or critical findings.** Fixed in B9: vulnerable `cross-spawn` /
`minimatch` (critical/high), tenant migrations not applied to existing tenants (high), a parser memory leak that crashed the worker
under sustained load (high, found by the B9 load test), incomplete deletion — dead letters, worker mirrors and a
durable purge record (high, F-10, found by the review), log redaction and route
classification (medium). Accepted: 5 moderate dev-only advisories; metrics exposure depends on `TRUST_PROXY`
(mitigated, tested). Container scan (trivy): npm's bundled `tar` removed from the images (high, F-13), and the worker image
gained the `git` it needs (high, F-14). Their OS-package part could not be built here (Debian mirror blocked), so the
**first green run of the CI `images` job** closes them; 48 high OS findings with no Debian fix are accepted.

## What the owner needs to do before the beta

1. **Restore GitHub access** (reconnect at claude.ai/connect-github, install the Claude GitHub App on the repository)
   so the B6–B9 branches can be pushed, and check that CI's `images` job (container build + trivy) is green.
2. **Staging deploy** on Fly (`infra/fly`, `docs/runbooks/deploy.md`) — only on your go-ahead. It proves FR-01 on real
   GitHub, FR-22/23 at 100 % linkage, and NFR-01 with real GitHub latency.
3. **Supply `docs/prd.md`** so the inferred rows (NFR-04/05/06/08/11, US-12, FR-20) can be confirmed.
4. **Label the SZZ audit sample** (`evaluation/szz-audit/cal-com.csv`, FR-09).
5. **Freeze the preregistration** and run the official benchmark (B5) when you are ready to judge prediction quality.
6. Set `METRICS_TOKEN` in production, and choose an e-mail service for deletion confirmations if you want one.
