# @ahal/core-parser

**Responsibility:** parse TypeScript/JavaScript into declarations, imports, exports, call sites and route
registrations (tier 1, Tree-sitter), and resolve call sites type-aware against a SCIP index (tier 2,
`scip-typescript`). Unresolvable calls become UNRESOLVED with a reason — nothing is guessed (ADR 0002).

**Milestone:** B1 (resolver spike) built the two tiers and the classifier; B2 turns them into
`parseFiles() → GraphFragment` with node-classification plug-ins.

## Public API

| Export | Purpose |
| --- | --- |
| `createParser(bytes)` | Tree-sitter runtime from injected wasm bytes (`web-tree-sitter` + `tree-sitter-typescript`) |
| `extractSites(path, tree)` | Declarations (with symbol IDs), imports, exports, call sites, dynamic imports, routes |
| `formatSymbolId` / `parseSymbolId` / `assignSymbolIds` | Symbol ID scheme `<path>#<qualified name>[:<kind>][~<n>]` |
| `createModuleResolver({ files, workspacePackages, aliases })` | Relative / alias / workspace / external specifier resolution |
| `decodeScipIndex(bytes)` | Position → symbol and symbol → definition lookups over a SCIP index |
| `classifyFile(ctx, file)` / `classifySyntactic(…)` | SEMANTIC / SYNTACTIC / EXTERNAL / UNRESOLVED (+ reason) per call site |

`spike/` (exported as `@ahal/core-parser/spike`, source only, not built) holds the B1 measurement harness's
pure parts: metrics, the hybrid PR-time model, reverse traversal and the report renderer. The I/O runner is
`backend/adapters/indexer/spike/run.ts`.

## Invariants

- Pure: no file system, network, clock or randomness. Wasm runtime, grammars, file text and SCIP bytes are all
  passed in by `@ahal/indexer`. Tests receive the wasm files through Vitest `provide` (see `vitest.config.ts`).
- Deterministic: same input → same output, in source order; IDs carry no line numbers.
- Positions are UTF-16 code units (tree-sitter on JS strings and SCIP `positionEncoding = 2` agree).
- Coverage gate ≥ 90% lines (`pnpm --filter @ahal/core-parser test`).
