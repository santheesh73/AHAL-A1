# AHAL GitHub Actions — setup and the owner's checklist (B11)

Two Actions in [`actions/`](../actions/README.md):

- **`coverage-recorder`** records which source lines each test file executes and uploads them to AHAL (S05). The next
  PR predictions can then select tests that static analysis cannot see (`via: coverage`).
- **`select-tests`** asks AHAL which test files a PR head needs (S06). It answers `mode=selected` only when the
  repository enforces test selection and has passed its recall gate. Otherwise it answers `mode=all`.

Design: [ADR 0021](./adr/0021-github-actions-oidc.md). API: Contract.md §14 (S05, S06).

## For a customer repository

**Prerequisites:**
- The AHAL GitHub App is installed on the repository and the repository is enabled.
- Jest or Vitest. The runner is detected from `package.json`, or set with the `runner` input.

**Authentication.** Both jobs need `permissions: id-token: write`. That permission lets the job mint a short-lived
GitHub OIDC token for the audience `ahal`, and AHAL verifies it. No AHAL secret goes into the repository.

### Nightly coverage (default branch only)

```yaml
# .github/workflows/ahal-coverage.yml
name: AHAL coverage
on:
  schedule: [{ cron: '17 3 * * *' }]
  workflow_dispatch:
permissions: { contents: read, id-token: write }
jobs:
  coverage:
    runs-on: ubuntu-latest
    timeout-minutes: 90
    steps:
      - uses: actions/checkout@v5
      - uses: actions/setup-node@v5
        with: { node-version: 22 }
      - run: npm ci
      - uses: <owner>/ahal/actions/coverage-recorder@<tag>
        with:
          api-url: https://api.ahal.example
          # optional: runner (vitest|jest), command ("npx vitest run"), max-files (500),
          # file-timeout-seconds (300), timeout-minutes (60), working-directory, audience (ahal)
```

**Uploads** carry only repository-relative paths and line ranges, never source. Uploads from any other branch, or
from a PR event (including `pull_request_target`), are refused (409). Only `push`, `schedule` and
`workflow_dispatch` runs on the default branch can upload.

**Incomplete runs are not uploaded,** so a broken night keeps the previous coverage in use. That covers a run that
recorded nothing, more than half of its test files failing, or one that hit `timeout-minutes`. The step reports
`status=skipped` with the reason.

**The step is advisory.** A failing test file is skipped and counted, and an upload failure is a warning.

**Outputs:** `status` (`uploaded` | `skipped` | `failed`), `entries`, `upload-id`.

### Enforced test selection on PRs

```yaml
permissions: { contents: read, id-token: write }
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v5
      - uses: actions/setup-node@v5
        with: { node-version: 22 }
      - run: npm ci
      - uses: <owner>/ahal/actions/select-tests@<tag>
        id: ahal
        with: { api-url: https://api.ahal.example } # optional: wait-seconds (300), poll-seconds (10)
      - if: steps.ahal.outputs.mode == 'selected'
        # Through env, never spliced into the script: file names are data, not shell.
        env: { FILES: '${{ steps.ahal.outputs.files-json }}' }
        run: node -e 'const f = JSON.parse(process.env.FILES); require("child_process").execFileSync("npx", ["vitest", "run", ...f], { stdio: "inherit" })'
      - if: steps.ahal.outputs.mode != 'selected'
        run: npx vitest run
```

**Outputs:**
- `mode` is `selected` or `all`;
- `reason`;
- `files` (space-separated) and `files-json`;
- `command`;
- `runner`.

**It never fails the build.** Each of these gives `mode=all` with a notice saying why:
- an error;
- a fork PR (GitHub gives forks no OIDC token);
- AHAL still analysing after `wait-seconds`;
- a repository that is not enforcing.

**`mode=selected` requires all of these:**
- the repository's **Enforce test selection** setting is on (dashboard, E13);
- the latest completed backtest has test-selection recall ≥ 0.95;
- AHAL has a complete (not partial or over budget) prediction for exactly this head commit.

## Owner's checklist: the first run on real GitHub

The local end-to-end test (`backend/apps/worker/test/actions.e2e.int.test.ts`) runs both Actions' real entry points
against the real API and workers. It uses a fake GitHub and a fake OIDC issuer. What it cannot show is GitHub's own
issuer, runner and network. To check those:

1. **The API is reachable over HTTPS** from GitHub-hosted runners. `ACTIONS_OIDC_ISSUER` stays at its default
   (`https://token.actions.githubusercontent.com`), and `ACTIONS_OIDC_AUDIENCE` is `ahal` unless you choose another
   (then pass `audience:` to both Actions).
2. **Prepare a sample repository** (Vitest or Jest), install the App on it, and wait for the history backfill (the
   dashboard shows the repository as ready).
3. **Publish the Actions.** Tag this repository, or copy `actions/` into a public Actions repository, and use
   `<owner>/<repo>/actions/coverage-recorder@<tag>` in the workflows above. The `dist/` folder must be included.
4. **Run the coverage workflow** (`workflow_dispatch`) on the default branch.
   - Expect: the step shows the notice `AHAL: coverage uploaded (…)`.
   - The API log has `coverage uploaded` with the repository, run ID and counts (never the token).
5. **Open a PR** that changes a file reached only dynamically.
   - Expect: AHAL's check lists the test with *coverage* as the reason.
6. **Run the PR workflow** with enforcement off.
   - Expect: `mode=all`, with the reason "enforced test selection is off for this repository".
7. **Turn enforcement on.** This needs a backtest with recall ≥ 0.95; until then the reason says `gate not met: …`.
   Push again.
   - Expect: `mode=selected`, and the files listed in the check.
8. **Negative checks:**
   - Run the coverage workflow on another branch. Expect a 409 warning, and the build still passes.
   - Open a PR from a fork. Expect `mode=all` with "no OIDC token available".

Record the results in `docs/progress/B11.md` under "Real GitHub run".
