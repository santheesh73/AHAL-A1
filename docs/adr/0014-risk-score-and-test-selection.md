# ADR 0014 — Risk score v0, item ranking and test selection

- **Status:** Accepted
- **Date:** 2026-12-05
- **Milestone:** B4
- **Builds on:** [ADR 0006](./0006-pure-core-depcruise.md), [ADR 0011](./0011-graph-fragment-edge-model.md),
  [ADR 0013](./0013-szz-variant.md)

## Context

B2 gives the structural blast radius of a diff and B3 the history at a cutoff. FR-12–14 and FR-16–18 need one
transparent 0–100 score whose parts a reviewer can check, a ranked list of what is at risk, the tests to run (with a
command) and the changed code no test reaches. Until B5 backtests and B10 calibration exist, every number here is a
hand-set starting point; what this ADR fixes is the *shape*: which inputs, which formula, which tie-breaks, so that
calibration only changes the weights and the report stays byte-identical for identical inputs.

## Decision

All of it lives in `@ahal/core-risk` (pure). Weights, repository statistics, history, manifests, coverage and the
affected workspace projects are inputs; the adapters read them.

### Terms (each 0–1, rounded to 4 decimals, always all seven)

| Term | Raw value | Normalisation |
| --- | --- | --- |
| `fan_in` | non-test affected items at depth 1 (direct production dependents of the changed code) | mid-rank percentile of `log1p(raw)` in the repository's per-symbol `log1p(in-degree)` distribution, computed on the **base** snapshot (`repoStats(base)`: cacheable per indexed commit, not moved by the PR's own edges); 0 when raw is 0 or without stats |
| `depth` | `maxDepthReached` | `/6` |
| `public_surface` | changed + affected items with `isPublicSurface` | `min(1, log1p(n)/log1p(10))` |
| `test_gap` | changed non-test, non-deleted symbols no test reaches ÷ all such symbols | as is (0 when there are none) |
| `history` | mean of (max confidence of missing co-change partners, Σ bug-inducing ÷ Σ commits of the touched files) | as is; 0 with a note when no history is supplied |
| `uncertainty` | UNRESOLVED references in the affected set | `min(1, log1p(n)/log1p(20))` |
| `size` | added + deleted lines | `min(1, log1p(n)/log1p(1000))` |

The caps (10, 20, 1,000) are hand-set: a change reaching ten public entry points, twenty unresolved references or a
thousand lines is already as risky as the term can say.

### Score, band, contributions

- `score = round(100 · σ(β0 + Σ βᵢzᵢ))`; bands Low < 30 ≤ Medium ≤ 65 < High.
- **v0 weights** (`v0-handset`, `calibrated: false`): β0 = −3; `public_surface` 1.5, `fan_in` 1.2, `history` 1.2,
  `test_gap` 1.0, `depth` 0.8, `size` 0.7, `uncertainty` 0.6. Public surface and history weigh most (what reviewers
  miss), uncertainty least (it says what we could not see, not that the change is risky). An unremarkable change with
  small terms lands around 5–20, every term at 1 gives ≈ 98.
- `contributionᵢ = score · max(0, βᵢzᵢ) / Σⱼ max(0, βⱼzⱼ)`, rounded with the largest-remainder method (remainder ties
  broken by term name) so the contributions sum exactly to the score; terms sorted by contribution descending, then
  name.
- **Degenerate case:** when every term is 0 the formula still gives σ(−3) ≈ 5, but there is nothing to attribute it to
  and the contributions must sum to the score. We report **score 0, band low, all contributions 0** — "no signal"
  rather than an unexplained 5.
- **Negative weights** (possible after calibration) would give a negative contribution, which the contract forbids
  (min 0). Such a term contributes 0 and the positive terms share the score. v0 has none.
- Weights are validated (`assertWeights`: finite, non-empty version) and never fetched by core.

### Item ranking (FR-12)

`itemRisk = (1 + distinct direct dependents) × 0.7^depth × (2 if public surface) [× co-change confidence]`, using the
head graph (the base graph for deleted symbols). Items are sorted by risk descending, then depth, then symbol ID.

- **Relevance floor:** an item below 5 % of the top item's risk is collapsed — counted in `itemsTotal`, not listed
  (changed items are always listed). The comparison has a 1e-9 relative tolerance so an item exactly at the floor
  stays regardless of floating-point rounding.
- At most 50 items are listed; the E11 graph keeps up to `limit` nodes (default 500), dropping the lowest ranked.
  `riskContribution` of a node = its risk ÷ the top risk, rounded to 4 decimals.
- **History items:** each missing co-change partner (B3, read as of the base commit) becomes a `file` item with
  `source: HISTORY`, depth 1 and `cochange` evidence (partner → changed file, line 1). If the partner file already has
  a statically affected item, the first one (by depth, ID) becomes `BOTH` instead of adding a duplicate, and its
  evidence lists the static path followed by the co-change link. A partner that is a changed file, or already an
  item, is never added again (item and node IDs stay unique).
- **Weak partners (amendment, B5 iteration 2; ADR 0015).** `HistoryInput.partners` is optional. It holds every
  co-change partner of the changed files at the base that the change does not touch, with no support or confidence
  floor. Each one not already an entry is appended **after** every risk-ranked entry, by confidence, support and
  path, as a `HISTORY` file entry with risk 0. They extend only the E11 graph ranking: the relevance filter is now
  `isChanged || (risk > 0 && risk ≥ floor)`, so they are never listed items, and `itemsTotal` counts changed or
  risk > 0 entries. The score is unchanged. `inputHash` includes `partners` only when they are supplied, so every
  B4 golden keeps its bytes.

### Test selection (FR-16–18)

- **Static:** reverse traversal from the changed symbols and touched files (head graph; base graph for deleted
  symbols) up to depth **10** (`MAX_SEARCH_DEPTH`; impact itself stays capped at 6), keeping test symbols whose file
  still exists at the head. A changed test file selects itself.
- **Coverage** (empty until B11): maps are collected at the base commit, so they are matched on the **old** path and
  old-side modified / removed lines. Pure insertions have no old-side line and rely on static reach. Entries for
  tests that no longer exist are ignored. `via` = `static`, `coverage` or `both`. The adapter must only pass maps
  that predate the base (hard rule 5).
- **Narrowing:** when the adapter finds `turbo.json` / `nx.json`, a test inside a package (its nearest non-root
  manifest) is dropped unless that package is affected (`narrowedFrom`); tests outside every package (root `e2e/`)
  are kept. Affected projects = workspace packages owning a changed file (old or new path) plus their
  transitive dependents through `package.json` dependencies on workspace package names. A changed file outside every
  package (root config, lockfile) means no narrowing.
- **Runner:** for each selected test, the nearest `package.json` that names one, walking up to the root: its `test`
  script names `vitest` or `jest`, else its dependencies do (vitest first). Monorepos often install the runner only
  at the root. One runner → `pnpm|yarn|npx vitest run <files>` or
  `… jest --runTestsByPath <files>` (package manager from the lockfile; paths shell-quoted when needed). Mixed or
  unknown runners → `runner: 'unknown'` and an empty command: we do not guess a command that might not run.
- **Test gaps:** changed non-test, non-deleted symbols that no test reaches (forward BFS from every test symbol, depth
  ≤ 10).
- `estMinutesSaved` stays `null` until test durations exist (B8).

### `inputHash`

`inputHash = ctx.hash(canonicalJson({ v: 2, base, head, diff, impact, history, repoStats, weights, tests, tier,
warnings, graphLimit }))` — everything the report's content depends on (including the two meta fields that change
it: the tier and adapter warnings), and nothing that varies per run (`createdAt`, `durationMs`, IDs, URLs). Input
lists whose order carries no meaning (diff files, history rows, manifests, coverage, affected dirs, warnings) are
sorted first, ties by the canonical row, so a reordered but equal input hashes the same.
Core builds the canonical bytes; the hash function is injected through the report context (sha256 in
`@ahal/indexer`), keeping core free of `node:crypto` as item IDs already are (ADR 0011). Goldens use a deterministic
FNV stand-in, so their `inputHash` is `sha256:`-shaped but not sha256.

## Consequences

- Same inputs → byte-identical report and `inputHash` (golden fixtures, a shuffled-input unit test, and two CLI runs on
  trpc PR #8212 that differ only in `createdAt` / `durationMs`).
- Calibration (B10) replaces the weights; the caps, the ranking constants and the floor are B5 backtest knobs. Changing
  any of them changes golden `expected-report.json` files, which must be regenerated with a reason.
- **Spec deviations** (approved with the B4 plan): the all-zero case scores 0 rather than σ(β0) ≈ 5, so the score
  jumps from 0 to ≈ 5 as soon as any term is non-zero; negative weighted terms contribute 0.
- `fan_in` ranks the change's total direct dependents against a per-symbol distribution, so a PR touching many
  symbols saturates towards 1; B5 decides whether a per-symbol maximum ranks better.
- Known weaknesses, accepted for v0: in-degree counts a file-level import and a symbol-level call from the same file
  as two dependents; type-only symbols can appear as test gaps (tests rarely "call" a type); a test that only imports a changed module
  is selected while the changed symbol can still be a gap (gaps follow symbol edges, not imports, and ignore
  coverage until B11); Nx narrowing ignores
  `project.json` implicit dependencies; a root-level vitest command may not pick up per-package configs.

## Alternatives considered

- **Contributions from the logit share without clamping** — rejected: negative contributions break the contract and
  the "sum to the score" promise.
- **Score σ(−3) ≈ 5 with all-zero contributions** — rejected: the contributions would not sum to the score.
- **sha256 in core** — rejected to keep core free of Node built-ins; the cost is one injected function.
- **Guessing `npm test` when the runner is unknown** — rejected (never guess); the report says `unknown`.
