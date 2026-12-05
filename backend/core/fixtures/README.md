# Golden fixtures (`backend/core/fixtures`)

Fixture repos and exact expected outputs for the impact engine. They arrive in **B2** (≥ 10 cases:
re-exports, dependency injection, React props, barrel files, …) and are extended in B4 (score terms, tests).

## Layout

```text
backend/core/fixtures/
└── <case>/                  kebab-case name describing the pattern, e.g. barrel-reexport
    ├── repo/                a tiny, self-contained source tree (never executed)
    ├── diff.patch           `git diff -M -U0` applied on top of repo/ (text files that end with a newline)
    ├── fixture.json         optional: `{ aliases, workspacePackages }` module resolution; from B4 also `history`,
    │                        `coverage`, `workspace` (Nx/Turbo affected dirs) and `tier` for the report
    ├── expected.json        generated: the `ImpactResult` as sorted-key JSON (B2)
    └── expected-report.json generated: the report's claims — risk terms and contributions, ranked items, tests,
                             command, gaps, graph edges, input hash (B4, `@ahal/core-risk` `renderReportFixture`)
```

## Rules

- Tests compare canonical (sorted, stable) JSON byte for byte; any diff fails CI.
- `expected.json` is only regenerated with `pnpm fixtures:update`, and every update needs a reason in the
  commit/PR description. `pnpm --filter @ahal/indexer fixtures` (no flag) checks without writing.
- Read `expected.json` as a reviewer would: it states what the engine claims about the diff. Do not accept a
  regenerated file without checking each changed/affected symbol and each UNRESOLVED sample.
- The 12 B2 cases: barrel-reexport, default-export, tsconfig-path-alias, class-constructor-injection,
  interface-dispatch, react-prop-callback, route-handler, deleted-symbol, renamed-file, dynamic-import (UNRESOLVED),
  computed-call (UNRESOLVED), workspace-package-entry.
- B4 adds three cases for the report: test-selection-vitest (a test 8 levels from the change, a changed test file,
  an untested change), jest-turbo-narrowing (yarn + jest workspaces, Turborepo affected projects), history-partners
  (missing co-change partners → HISTORY / BOTH items). Manifests and the package manager come from each case's
  `repo/` tree (`package.json`, lockfile name). Input hashes in goldens use `fixtureContext`'s FNV stand-in, not
  sha256. Every case asserts that contributions sum to the score.
- This folder is excluded from the pnpm workspace and from dependency-cruiser; fixture code is data.
