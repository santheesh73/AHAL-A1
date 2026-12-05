# ADR 0011 — GraphFragment and the edge model

- **Status:** Accepted
- **Date:** 2026-12-05
- **Milestone:** B2
- **Builds on:** [ADR 0002-resolver](./0002-resolver.md), [ADR 0002](./0002-two-tier-parsing.md)

## Context

B1 classified call sites (SEMANTIC / SYNTACTIC / EXTERNAL / UNRESOLVED) to measure the resolver. B2 needs the
classified sites as a *graph*: symbols and edges that can be stored, diffed, traversed in reverse and mapped onto the
contract's `AffectedItem`, `Evidence`, `GraphNode` and `GraphEdge`. The model has to keep the kickoff's rule that
nothing is guessed: an unfollowable reference stays visible with a reason.

## Decision

`parseFiles(files, parser, options)` in `@ahal/core-parser` returns a **GraphFragment**: `symbols[]` and `edges[]`, both
sorted. A fragment is pure data over source text (+ an optional decoded SCIP index); the same input gives the same
bytes. `replaceFiles` (core-graph) splices a fragment for a set of files into a base snapshot.

**Symbols** use the ID scheme of ADR 0002-resolver (`<path>#<qualified name>[:<kind>][~<n>]`; a file node's ID is its
path). Kinds are the contract's `ItemKind`: function, method, class, export, route, component, job, file. Route IDs
are `<file>#route(<METHOD> <path>)` with `:param` written `{param}`. Test files are flagged `isTest` (same rule as the
B1 metrics).

**Edges** go from the dependent (`src`) to what it depends on (`dst`); kinds are `call`, `import`, `route`, `render`.
Rules:

| Case | Edge |
| --- | --- |
| Call resolved by SCIP | `SEMANTIC`, dst = definition symbol |
| Call resolved through scopes, imports, re-export chains, `this`, heritage clauses | `SYNTACTIC`, dst = target |
| Call to code outside the repository (npm, Node, DOM, TS lib) | **no edge** (EXTERNAL). The blast radius does not cross into dependencies; the count is reported by the classifier but not stored |
| Call that cannot be followed | `UNRESOLVED`, **`dst = null`** plus `reason` (`computed_call`, `dynamic_import`, `eval`, `parse_timeout`, `unsupported_syntax`, `untyped_any`). Stored, counted, shown in the report, **never traversed** |
| Static `import` | `import` edge from the importing file node to the imported declaration (re-export chains followed, so a barrel is transparent for impact) |
| JSX element | `render` edge |
| Route registration (Express, Fastify, Koa, Hono; Next app and pages routers by file convention) | `route` edge from the route node to its handler; calls inside an inline handler are attributed to the route |
| `class X implements I` / `extends B` | `X → I` / `X → B` type edge, and a **one-way dispatch edge** from the base member to each overriding member |

**Dispatch is one-way.** The edge runs from the base member to each overriding member (`I.run → A.run`, "calling
`I.run` may run `A.run`"). Reverse traversal therefore carries a change in an implementation to the interface member and
on to every caller of the interface, and does not carry it to sibling implementers: a change to `A.run` leaves `B.run`
alone. A bidirectional edge reported every implementer as affected by every other (found by the fixture review; see
`core/fixtures/interface-dispatch`, where editing `SqlRepo.find` affects `Repo.find` at depth 1 and its caller
`Service.get` at depth 2).

**Splicing a hierarchy.** The dispatch edge is emitted while parsing the child file but its `src` is in the parent's file,
so a PR-time refresh re-emits the whole inheritance component of the changed files (`inheritanceNeighbours`);
otherwise a changed interface file would lose its implementers' edges and a changed implementation would keep
stale ones. A test compares the spliced graph with a full parse of the head for every fixture.

**Renames.** A pure rename changes no lines but removes the old IDs: they seed the base traversal so that importers the
PR did not update are reported (the old IDs themselves are not).

**Constructor injection** resolves `this.field.method()` through the declared type of the field or of a constructor
parameter property (single hop, named in-repo type). Longer chains (`this.a.b.c()`) and untyped receivers are
UNRESOLVED `untyped_any`. This also corrects B1's classifier, which counted some of these as resolved or
`computed_call`, so B1 rates re-run with B2 code can move slightly; the B1 report is not rewritten.

**Traversal** (`reverseTraverse`, core-graph): breadth-first over reverse edges, depth capped at 1..6 (the contract's
`MAX_DEPTH`), one shortest evidence path per reached node, ties broken by edge key, UNRESOLVED edges skipped. Output
order is depth, then symbol ID. `computeImpact` (core-impact) seeds it with changed symbols; deleted symbols are
traversed on the *base* graph, and a dependent that is itself deleted is dropped.

**Evidence direction.** An evidence edge is `from` (the dependent, at the reference line) `to` (the dependency, at
its definition), ordered outward from the change, so a reader follows it from the changed symbol to the affected one.

**Ranking** in B2 is depth then symbol ID and `source` is always `STATIC`; `HISTORY` / `BOTH` and risk-based ranking
come with B3/B4. Core emits repo-relative references; the adapter adds `item_…` IDs and GitHub blob URLs
(`contractContext` in `@ahal/indexer`). The contract needs no change.

## Alternatives considered

- **Store EXTERNAL edges.** They would add tens of thousands of rows (every `console.log`) that traversal never
  uses. Rejected; the count is enough.
- **Drop UNRESOLVED edges** (as most call-graph tools do). Rejected: the kickoff forbids guessing, and the UNRESOLVED
  frontier is exactly what the report must show next to a confident blast radius.
- **Bidirectional dispatch.** Rejected above.
- **Resolve deeper receiver chains syntactically.** Would guess; left UNRESOLVED until a typed index (SCIP with
  dependencies installed) can answer it.

## Consequences

- Reports always carry an UNRESOLVED count by reason. On trpc PR #8212 (see B2.md): 367 UNRESOLVED references sit inside
  changed or affected symbols; the blast radius is a lower bound, and says so.
- Anything the classifier cannot name has to become an explicit reason first; adding a reason is a contract change.
- Interface dispatch is syntactic (heritage clauses plus same member name). SCIP implementation relationships are
  not used yet; where an implementation does not name the interface (structural typing) it is not found.
