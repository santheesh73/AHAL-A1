# Golden fixtures (`backend/core/fixtures`)

Fixture repos and exact expected outputs for the impact engine. They arrive in **B2** (≥ 10 cases:
re-exports, dependency injection, React props, barrel files, …) and are extended in B4 (score terms, tests).

## Layout

```text
backend/core/fixtures/
└── <case>/                  kebab-case name describing the pattern, e.g. barrel-reexport
    ├── repo/                a tiny, self-contained source tree (never executed)
    ├── diff.patch           unified diff applied on top of repo/
    └── expected.json        canonical JSON: changed symbols, blast radius (+ score terms, tests from B4)
```

## Rules

- Tests compare canonical (sorted, stable) JSON byte for byte; any diff fails CI.
- `expected.json` is only regenerated with `pnpm fixtures:update` (available from B2), and every update
  needs a reason in the PR description.
- This folder is excluded from the pnpm workspace and from dependency-cruiser; fixture code is data.
