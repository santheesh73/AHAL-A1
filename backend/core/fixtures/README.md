# Golden fixtures (`backend/core/fixtures`)

Fixture repos and exact expected outputs for the impact engine. They arrive in **B2** (≥ 10 cases:
re-exports, dependency injection, React props, barrel files, …) and are extended in B4 (score terms, tests).

## Layout

```text
backend/core/fixtures/
└── <case>/                  kebab-case name describing the pattern, e.g. barrel-reexport
    ├── repo/                a tiny, self-contained source tree (never executed)
    ├── diff.patch           `git diff -M -U0` applied on top of repo/ (text files that end with a newline)
    ├── fixture.json         optional: `{ aliases, workspacePackages }` module-resolution config for the case
    └── expected.json        generated: the `ImpactResult` as sorted-key JSON (+ score terms, tests from B4)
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
- This folder is excluded from the pnpm workspace and from dependency-cruiser; fixture code is data.
