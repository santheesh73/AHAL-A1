# @ahal/core-risk

**Responsibility:** the risk score (7 terms, weights as input, bands), item ranking, static + coverage test
selection with a runnable Jest/Vitest command and Nx/Turbo narrowing, test gaps, and `buildPredictionReport()` —
the contract `PredictionReport` (E10), the E11 graph and the `inputHash`. Milestone B4; decisions in ADR 0014.

## Public API

| Export | What it does |
| --- | --- |
| `computeTerms(input)` | raw → 0–1 values with explanations for `fan_in`, `depth`, `public_surface`, `test_gap`, `history`, `uncertainty`, `size` |
| `scoreRisk(terms, weights)` | `round(100·σ(β0 + Σβz))`, bands (low < 30 ≤ medium ≤ 65 < high), contributions that sum exactly to the score |
| `V0_HANDSET`, `RiskWeights` | the hand-set v0 weights; weights are always passed in |
| `repoStats(snapshot)` | the repository's fan-in distribution the `fan_in` term ranks against |
| `selectTests(input)` | tests reaching the change within 10 levels ∪ coverage; runner, command, narrowing, gaps |
| `rankEntries(…)`, `itemRisk(…)` | item ranking: `(1 + direct dependents) × 0.7^depth × 2 (public) [× co-change confidence]` |
| `buildPredictionReport(input, ctx)` | the full report, graph and input hash; `ctx` supplies item IDs, blob URLs and sha256 |
| `renderReportFixture`, `reportOfFixture`, `fixtureContext` | golden fixtures (`backend/core/fixtures/*/expected-report.json`) |

## Invariants

- Pure: no adapters, apps or `backend/lib`; no file system, network, database, clock or randomness; only *types*
  from `@ahal/contracts`; no crypto (the caller's context hashes). Enforced by dependency-cruiser and ESLint.
- Same inputs → byte-identical report, graph and `inputHash`; every collection is sorted by a stable key.
- All seven terms are always present, sorted by contribution (desc), then name; contributions sum to the score.
- Coverage gate: ≥ 90 % lines (`pnpm --filter @ahal/core-risk test`).
