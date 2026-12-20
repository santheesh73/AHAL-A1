# AHAL GitHub Actions (B11)

Two Actions for repositories that have the AHAL GitHub App installed. Both authenticate with the job's own GitHub
Actions OIDC token (`permissions: id-token: write`); no AHAL secret is stored in the repository. Setup, threat model
and the owner's checklist: [`docs/actions.md`](../docs/actions.md).

| Action | When | What |
| --- | --- | --- |
| `actions/coverage-recorder` | nightly on the default branch | Runs each test file alone with coverage and uploads which source lines each test executed (S05). Paths and line numbers only, never source. Advisory: never fails the build. |
| `actions/select-tests` | `pull_request` | Asks AHAL which test files this head needs (S06). `mode=selected` only when the repository enforces test selection and passes its recall gate; otherwise `mode=all`. Never fails the build. |

```yaml
# .github/workflows/ahal-coverage.yml
on:
  schedule: [{ cron: '17 3 * * *' }]
  workflow_dispatch:
permissions: { contents: read, id-token: write }
jobs:
  coverage:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v5
      - uses: actions/setup-node@v5
        with: { node-version: 22 }
      - run: npm ci
      - uses: <owner>/ahal/actions/coverage-recorder@<tag>
        with: { api-url: https://api.ahal.example }
```

```yaml
# in the PR workflow
permissions: { contents: read, id-token: write }
steps:
  - uses: <owner>/ahal/actions/select-tests@<tag>
    id: ahal
    with: { api-url: https://api.ahal.example }
  - if: steps.ahal.outputs.mode == 'selected'
    # Through env, never spliced into the script: file names are data, not shell.
    env: { FILES: '${{ steps.ahal.outputs.files-json }}' }
    run: node -e 'const f = JSON.parse(process.env.FILES); require("child_process").execFileSync("npx", ["vitest", "run", ...f], { stdio: "inherit" })'
  - if: steps.ahal.outputs.mode != 'selected'
    run: npx vitest run
```

## Development

The code is TypeScript in `src/` using Node built-ins only (no `@actions/*`); `dist/` is committed because GitHub runs
Actions straight from the repository. After changing `src/`, run `pnpm --filter @ahal/actions build` and commit
`dist/`; CI (`pnpm actions:check`) fails on a stale `dist/`. Tests: `pnpm --filter @ahal/actions test` (the recorder
test runs Vitest with coverage on a generated repository).
