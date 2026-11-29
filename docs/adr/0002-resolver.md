# ADR 0002-resolver — Resolver spike results and decision (amends ADR 0002)

- **Status:** Proposed — awaiting owner decision (stop condition hit, see §Decision)
- **Date:** 2026-11-29
- **Milestone:** B1
- **Amends:** [ADR 0002 — Tree-sitter + SCIP two-tier parsing](./0002-two-tier-parsing.md)

## Context

ADR 0002 chose two tiers — Tree-sitter for syntax, `scip-typescript` for type-aware resolution — and made the
choice conditional on a spike: UNRESOLVED ≤ 15% → proceed; 15–30% → proceed with named mitigations; > 30% →
stop and ask. B1 built the two tiers (`@ahal/core-parser`), an I/O adapter (`@ahal/indexer`, ADR 0009) and a
measurement harness, and ran it on three pinned repositories (`evaluation/repos.yaml`).

## Method

**Call sites.** Tree-sitter finds every call expression, `new` expression, JSX element, tagged template and
`super(…)` call in `.ts/.tsx/.js/.jsx/.mts/.cts/.mjs/.cjs` files (declaration files included) outside
`node_modules`, build output (`dist/`, `build/`, `.next/`, `coverage/`, …), `vendor/` and minified bundles;
files over 2 MB are not read. Each site is classified once:

| Class | Meaning |
| --- | --- |
| `SEMANTIC` | SCIP has an occurrence at the callee position whose symbol has a definition **in the repo** (or a workspace package whose declaration we can locate), or a SCIP local that is a callable declaration. |
| `SYNTACTIC` | No usable SCIP occurrence, but the callee resolves by lexical binding — a local declaration, or an import followed through relative paths, tsconfig `paths` aliases, workspace package entry points / subpath exports and re-export chains (depth ≤ 8) — to a callable declaration. |
| `EXTERNAL` | The target is outside the repo (a `node_modules` package, Node built-in, global such as `console.log`). Counted, **excluded from the rate**: the blast radius never crosses into dependencies. |
| `UNRESOLVED` | Anything else, with one reason. No target is ever invented. |

**Reasons** (the contract's `UnresolvedReason` enum, mapped as follows):

| Reason | Assigned when |
| --- | --- |
| `computed_call` | The callee is a runtime value: a parameter, callback, state setter, element access (`a[b]()`), call result (`f()()`), IIFE, or a SCIP local that is not a callable declaration. |
| `dynamic_import` | The callee is bound to `await import(…)` / `import(…)` or is `import()` itself on a non-literal specifier. |
| `eval` | `eval(…)` and `Function(…)` / `new Function(…)`. |
| `untyped_any` | A member call on a receiver with no SCIP symbol and no lexical binding (types unavailable — typically `any`, or dependencies missing). |
| `unsupported_syntax` | A binding we cannot follow: an in-repo module that does not resolve, a re-export chain we cannot follow, an in-repo SCIP symbol whose definition was not indexed — or the site is inside a Tree-sitter error node. |
| `parse_timeout` | The file exceeded the semantic indexer's size budget (1 MB, skipped by `scip-typescript`) **and** the syntactic tier also failed. |

**Rate.** `UNRESOLVED / (SEMANTIC + SYNTACTIC + UNRESOLVED)`, per repo and pooled across repos per mode
(sum of numerators over sum of denominators — the same in-repo denominator everywhere).

**Modes.**

- `no-deps`: a clean checkout, no dependency install. Mirrors the cheapest production setup (no repository
  tooling executed).
- `with-deps`: dependencies installed **without lifecycle scripts** (`--ignore-scripts`, `--ignore-pnpmfile`,
  `--mode=skip-build`, `YARN_ENABLE_SCRIPTS=0`) before indexing, so `scip-typescript` can see dependency types
  and `extends` of package tsconfigs. Installing still runs the repo's package manager and its plugins.

**Index.** `scip-typescript` 0.6.2 is run with an explicit project list (every workspace package directory with a
`tsconfig.json`, plus the root) so no package manager is invoked during indexing; per-file cap 1 MB, heap cap and
timeout per run. A failed or partial index is never used: its files fall back to the syntactic tier, and the
report states SCIP file coverage.

**Hybrid PR-time cost.** For the 20 most recent merged PRs (first-parent squash/merge commits with ≥ 1 source file
changed, no file-count cap) the harness builds the **base** snapshot once (the full two-tier result at the oldest
base), then for each PR: reads only the changed files at the PR head, re-parses them with Tree-sitter, resolves
their call sites through the base symbol table and import map (sites unchanged since the base keep their base
classification via a carry-over key `<enclosing>|<callee>|<ordinal>`; new sites are bound syntactically), derives
changed symbols, and runs reverse BFS (depth 6) on the base graph. Blobs are prefetched before timing so the
timings measure work, not network. Accuracy is checked on 5 PRs (no-deps) against a **full head snapshot**,
split into carried and fresh sites.

**Environment.** Linux container, 4 vCPU, Node 22.23.5, sequential runs, one repo at a time.

## Results

RESULTS_PLACEHOLDER

## Symbol ID scheme (decided)

```text
<repo-relative path>#<qualified name>[:<kind>][~<n>]
<repo-relative path>                                   (the file / module-level code)
```

- **Qualified name** follows syntactic nesting: `Class.method`, `Namespace.fn`, `outer.inner`. Default exports
  are named by their declaration (`export default function Foo` → `Foo`); anonymous code belongs to the
  enclosing declaration, or to the file.
- **`:<kind>`** (`function | method | class | interface | type | enum | variable | property | namespace`) is
  appended only when declarations of different kinds share a qualified name in one file (for example
  `interface Props` and `const Props`), so the common case stays short.
- **`~<n>`** (n ≥ 2, declaration order) separates same-name, same-kind duplicates (for example redeclared
  locals); overload signatures and their implementation share one ID.
- **No line numbers or hashes.** An ID survives any edit that does not rename the declaration, change its nesting
  or move its file. `#`, `:` and `~` cannot occur in identifiers, so IDs parse unambiguously.
- **Known instability:** moving or renaming a file changes every ID in it (B2 maps renames from `git diff -M`);
  inserting an earlier same-name duplicate shifts `~<n>`. The spike measures how often touched declarations keep
  their ID between base and head (`touchedIdSurvival`, Results).

## Decision

DECISION_PLACEHOLDER

## Consequences

CONSEQUENCES_PLACEHOLDER
