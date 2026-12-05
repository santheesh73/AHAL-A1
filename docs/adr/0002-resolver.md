# ADR 0002-resolver — Resolver spike results and decision (amends ADR 0002)

- **Status:** Accepted (option A) — the stop condition was hit (UNRESOLVED > 30%) and the owner chose A on 2026-11-30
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

Full tables, per-PR timings, sampled UNRESOLVED sites and top roots:
[`evaluation/reports/b1-resolver/report.md`](../../evaluation/reports/b1-resolver/report.md) (generated from the JSON
beside it; no source text). Pinned commits and reasons: `evaluation/repos.yaml`.

### Resolution (gate metric: UNRESOLVED / in-repo sites)

| Repo | Mode | Call sites | In-repo sites | UNRESOLVED (all) | UNRESOLVED (product code) | UNRESOLVED (test files) | Gate |
| --- | --- | --- | --- | --- | --- | --- | --- |
| trpc | no-deps | 54,141 | 24,152 | **33.6%** | 31.4% | 35.1% | stop |
| trpc | with-deps | 54,141 | 21,021 | **16.9%** | 15.9% | 17.6% | 15–30% |
| tanstack-query | no-deps | 96,899 | 41,893 | **42.8%** | 48.9% | 40.4% | stop |
| tanstack-query | with-deps | 96,899 | 36,336 | **25.9%** | 40.3% | 19.7% | 15–30% |
| cal-com | no-deps | 139,938 | 68,607 | **60.9%** | 65.4% | 44.1% | stop |
| cal-com | with-deps | 139,938 | 55,966 | **44.3%** | 48.2% | 31.0% | stop |

Pooled (each repo once): **50.4%** without dependencies, **33.3%** with dependencies; product code only 58.4% / 42.5%.
Only one of six runs (trpc, with dependencies) is under 15%; none of the no-deps runs is under 30%; four of six are above 30%.

*Update 2026-12-05.* The first measurement (the one the owner decided on) had tanstack-query at 47.9% / 29.3% and the
pooled rates at 51.9% / 34.4%. A resolver fix afterwards — workspace entry points now honour the repository's own
tsconfig `customConditions` and prefer targets that exist in the checkout instead of an unbuilt `dist/` — moved
tanstack-query to 42.8% / 25.9% (`unsupported_syntax` 1,412 → 62) and left trpc and cal.com unchanged. The decision
below stands: the gate is still not met.

**Reading the numbers honestly**

- *Test files do not explain the result.* Excluding them leaves the rate unchanged or worse in four of six runs;
  tanstack-query's 25.9% headline is flattered by tests (19.7%) — its product code is 40.3%. The report now lists where
  UNRESOLVED sites cluster by directory (Solid/devtools signals → `computed_call`; Preact tests and codemods →
  receivers whose types come from mapped library types, for which `scip-typescript` emits no symbol → `untyped_any`).
- *Reasons* (pooled, all code): `untyped_any` (member call on a receiver with no type — dominant without
  dependencies, e.g. cal-com 30,851 of 41,780), `computed_call` (call through a parameter, callback, state setter or
  IIFE — a property of the language, not of tooling; dominant with dependencies: trpc 2,862 of 3,558), then
  `unsupported_syntax` (workspace import chains that end in unbuilt `dist/`), `dynamic_import` (cal-com 315), `eval` (9).
  `parse_timeout` is 0 everywhere (no file exceeded the 1 MB budget).
- *Dependencies matter more than anything else.* Installing them cuts the rate 16.7 pts (trpc), 18.6 pts
  (tanstack-query) and 16.6 pts (cal-com), and lifts SCIP file coverage in cal-com from 19.7% to 80.3% (its
  tsconfigs extend packages that only exist after install). The remaining cal-com gap includes the generated Prisma
  client, which is absent without `prisma generate` (repo code generation; **not attempted**, see Decision).
- *EXTERNAL is large* (51–65% of all sites) and excluded by definition; including it as "resolved" would halve every
  rate, so the choice is stated here rather than hidden.

### Cost

| Repo | Mode | Full SCIP index | SCIP peak RSS | Whole base snapshot | Runner peak RSS | Index size |
| --- | --- | --- | --- | --- | --- | --- |
| trpc | no-deps | 19 s | 1.1 GB | 23 s | 423 MB | 25 MB |
| trpc | with-deps | 71 s | 4.6 GB | 74 s | 466 MB | 33 MB |
| tanstack-query | no-deps | 24 s | 0.9 GB | 29 s | 488 MB | 29 MB |
| tanstack-query | with-deps | 95 s | 3.0 GB | 100 s | 554 MB | 40 MB |
| cal-com | no-deps | 7 s | 0.7 GB | 17 s | 455 MB | 17 MB |
| cal-com | with-deps | 116 s | 6.0 GB | 126 s | 866 MB | 77 MB |

Dependency install (excluded above): trpc 2 s, tanstack-query 3 s (pnpm, warm store), cal-com 65 s (Yarn, vendored
shim). A base index happens on pushes to the default branch, off the PR path; with dependencies it needs 3–7 GB of
worker memory (a sizing input for B6/B9).

### Hybrid PR-time cost (20 most recent eligible PRs per repo)

Per PR: read changed files, parse, resolve through the base snapshot, derive changed symbols, reverse BFS depth 6.
Base staleness is 0–46 commits (one base for all 20 PRs).

| Repo | p50 | p95 | max | Sites carried from base | Reference agreement (5 PRs, no-deps) | Declarations edited in place keeping their ID |
| --- | --- | --- | --- | --- | --- | --- |
| trpc | 37–39 ms | 100–110 ms | 123 ms | 65.8% | 81.5% same target (fresh sites 204/265) | 100.0% (97.0% of all declarations in changed files) |
| tanstack-query | 82–87 ms | 188 ms | 350 ms | 78.5% | 93.7% same target (fresh sites 14/34) | 92.2% (98.6% of all declarations in changed files) |
| cal-com | 21–26 ms | 124–162 ms | 317 ms | 61.9% | 100.0% same target (fresh sites 25/25) | 100.0% (99.7% of all declarations in changed files) |

The 90 s PR budget (NFR) is not at risk: the slowest PR took 0.35 s *excluding* the base index and any checkout.
Caveats: timings cover read + parse + resolve + traverse on a warm blobless clone with blobs prefetched; they do not
include fetching the PR head, the `git diff`, or graph load from Postgres (B2). The reference is a fresh two-tier
index of the PR head, not ground truth, and only 5 PRs per repo were compared. "Fresh" sites (new in the PR) resolve
worse than carried ones (trpc 77%, tanstack-query 35%): new code is where hybrid is weakest, and where SCIP at PR
time would help most. Staleness of the base is a named risk for B2.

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

**Owner decision (2026-11-30): option A — production indexing installs the repository's dependencies, inside a hardened sandbox.**
Options B, C, D and E below are *not* decided by this; B (code generators) and C (redefining the gate) still need
their own approval.

Why a decision was needed: B1 does not clear its gate. By the kickoff rule (> 30% stop and ask), five of the six
measured configurations were above 30%.

By the kickoff rule (≤ 15% proceed · 15–30% mitigations · **> 30% stop and ask**) five of the six measured
configurations were above 30% when this was decided (four of six after the entry-point fix, above); the pooled rates
are 50.4% (no dependencies) and 33.3% (with dependencies). Only trpc and tanstack-query with dependencies fall in
the 15–30% band. Changing the rate's definition or scope to get under the line would
be moving the goalposts, so the options below are for the owner to choose:

| Option | What it does | Cost / risk |
| --- | --- | --- |
| **A. Install dependencies in production indexing** | Biggest single lever (−16.6 to −18.6 pts on every repo) | Executes the repo's package manager and plugins (Corepack downloads, Yarn plugins, `.yarnrc.yml`) on AHAL workers for third-party repos: an arbitrary-code-execution surface even without lifecycle scripts. Needs sandbox design (no secrets, no network beyond registries, throwaway container, resource limits). 3–7 GB RAM, 90–150 s per base index. **Requires explicit approval.** |
| **B. Run repo code generators** (`prisma generate`, GraphQL codegen) | Resolves generated clients (cal-com's largest remaining gap) | Same class of risk as A and strictly more powerful; **not measured** — blocked by this session's safety classifier and deliberately not worked around. |
| **C. Redefine the gate** | e.g. report `computed_call` (calls through parameters/callbacks) separately from "resolvable" sites, or scope the gate to product code | Not a fix: it changes what 15% means and the PRD's "nothing guessed" promise is unaffected, but the gate was written against a different definition. Product code alone is *worse* (44.5% with dependencies). Owner/PRD call. |
| **D. Typed receivers without a full install** | `ts-morph`/SCIP over a vendored `@types` snapshot, or stub `any`-typed receivers by project convention | Not measured. Only helps `untyped_any`; no effect on `computed_call`. |
| **E. Accept and degrade gracefully** | Ship with UNRESOLVED edges surfaced as such (FR-05); impact reports flag a coverage level per repo | Matches the product's design (UNRESOLVED is first-class), but a 44–61% unresolved base makes "high recall blast radius" claims hard to defend. |

**What A does and does not achieve.** With dependencies, trpc is 16.9% and tanstack-query 25.9% (40.3% in product
code), but **cal-com is still 44.3%**, above the 30% line. Choosing A therefore does not make the gate pass; it
takes the one lever that moves every repo by ~17 points (16.6–16.9). The remaining gap needs B, D or E. E (surface UNRESOLVED
edges and a per-repo coverage level; never guess) is the default for repos where installation fails, is refused or
times out, and for the residual on repos like cal-com until the owner decides on B or D.

**Conditions attached to A** (binding on B6/B9, which implement checkout and workers; none of this is built in B1):

1. Installation runs only in a throwaway, unprivileged container per job: no host or AHAL secrets in its
   environment (allowlisted `childEnv`, already the indexer's behaviour), no mounted volumes beyond the job directory,
   no access to the database, Redis or cloud metadata, CPU / memory / disk / wall-clock limits (3–7 GB measured for
   a base index), and the directory is destroyed afterwards.
2. Network egress is limited to the package registries (and Corepack's) through an allowlisting proxy; no other hosts.
3. Lifecycle scripts, pnpmfiles and equivalent hooks stay disabled (`--ignore-scripts`, `--ignore-pnpmfile`,
   `--mode=skip-build`, `YARN_ENABLE_SCRIPTS=0`). Yarn plugins and Corepack-downloaded package managers remain the
   residual execution surface and are why the sandbox, not the flags, is the control.
4. Install failure or timeout degrades to the no-deps index (mode recorded on the report), never fails the run.
5. Installed `node_modules` are never persisted or shipped; source text is still never stored.
6. B9 includes a hardening review and a test that the sandbox cannot read the worker's environment or reach internal hosts.

**B2 may start on this basis:** the indexing path assumes installed dependencies where the sandbox allows it and
degrades to no-deps otherwise, with UNRESOLVED edges and their reasons carried through (hard rule 2). B2 must not
assume the 15% target is met. Settled by B1 and safe to build on: the symbol ID scheme (above), the classification taxonomy, the module/alias resolver, the
carry-over keying for hybrid, and the cost envelope (hybrid PR path is two orders of magnitude inside budget).

## Consequences

- ADR 0002's "UNRESOLVED ≤ 15%" target is **not met** (cal-com stays at 44.3% even with A); B2 proceeds on the
  decision in §Decision, with B/D/E open for the residual. `0002-two-tier-parsing` stays *Accepted* for the tier split, which the measurements support
  (with dependencies SCIP resolves 82% of in-repo sites in trpc, 69% in tanstack-query and 41% in cal-com); this ADR supersedes only its target.
- Dependency installation in production is approved (A) with the conditions above; it changes the threat model
  (executing third-party package-manager code) and the worker sizing (3–7 GB), so B6 (checkout) and B9 (hardening)
  carry the sandbox work.
- The hybrid PR-time path is cheap and mostly carried (62–78%); its weakest part is *new* call sites, where SCIP
  at PR time or ts-morph targeted queries would pay off. Candidate B2 work, not measured here.
- Symbol IDs are stable under in-place edits (92–100% of edited declarations keep their ID). A moved/renamed file
  changes all IDs in it; B2 must map them through `git diff -M` rename pairs.
- The classifier is deliberately conservative: calls through parameters, callbacks and unfollowable imports are
  UNRESOLVED rather than guessed. An earlier internal version scored 20% on trpc by treating those as resolved; an
  independent review caught it, and the numbers above are from the corrected classifier.
- The spike harness (`backend/core/parser/spike`, `backend/adapters/indexer/spike`) is kept for B5/B9 re-measurement:
  `pnpm --filter @ahal/indexer spike --repo <name> --mode no-deps|with-deps`.
- Security notes for whoever implements A: `scip-typescript` and installs are run with an allowlisted environment,
  without lifecycle scripts and pnpmfiles; Yarn plugins and Corepack downloads still run.
- Repo-selection note: excalidraw (4,173 commits) and n8n (bugs in Linear) were rejected; see `repos.yaml`.
