# @ahal/core-parser

**Responsibility:** Parses TypeScript/JavaScript sources into symbols and references: Tree-sitter for syntax, scip-typescript for type-aware resolution (ADR 0002). Unresolvable references become UNRESOLVED edges with a reason — nothing is guessed.

**Milestone:** B1 (resolver spike) → B2. In B0 this package is a typed skeleton; its functions throw "not implemented".

**Purity rules (enforced by dependency-cruiser):** no imports from `backend/adapters`, `backend/apps` or
`backend/lib`; no database, network, git or file-system access; no LLM SDKs; only *types* from
`@ahal/contracts`; no `Date.now()` or randomness. Same inputs → byte-identical output.
Coverage gate: ≥ 90% lines (`pnpm --filter @ahal/core-parser test`).
