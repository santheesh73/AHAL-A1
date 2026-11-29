# @ahal/core-impact

**Responsibility:** Maps diff hunks to changed symbols and computes the merged, classified blast radius (STATIC / HISTORY / BOTH) from the graph plus co-change data passed in by the caller.

**Milestone:** B2. In B0 this package is a typed skeleton; its functions throw "not implemented".

**Purity rules (enforced by dependency-cruiser):** no imports from `backend/adapters`, `backend/apps` or
`backend/lib`; no database, network, git or file-system access; no LLM SDKs; only *types* from
`@ahal/contracts`; no `Date.now()` or randomness. Same inputs → byte-identical output.
Coverage gate: ≥ 90% lines (`pnpm --filter @ahal/core-impact test`).
