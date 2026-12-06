# ADR 0015 — Backtest harness, labels and the T1 mutation runner

- **Status:** Accepted
- **Date:** 2026-12-05
- **Milestone:** B5
- **Builds on:** [ADR 0006](./0006-pure-core-depcruise.md), [ADR 0012](./0012-history-mining.md),
  [ADR 0013](./0013-szz-variant.md), [ADR 0014](./0014-risk-score-and-test-selection.md)

## Context

B5 has to show, reproducibly and without leakage, whether AHAL's ranked blast radius beats four simple baselines
on real history, and feed Contract E14 (`/accuracy`). Each replayed PR needs the full B2–B4 prediction, which
lives behind the indexer adapter, while `evaluation/` may import only core, `@ahal/history` and contracts
(dependency-cruiser `evaluation-allowed-deps`).

## Decision

### Split: pure harness in `evaluation/`, I/O driver in the CLI

- **`@ahal/bench` (`evaluation/`)** holds everything that decides a number. It is deterministic and has no
  network or database access:
  - sampling and windows (`harness/sample.ts`);
  - labels (`labels.ts`);
  - history as of the base (`history.ts`);
  - the four baselines (`baselines/`);
  - metrics and the stop rule (`metrics.ts`);
  - the preregistration gate (`prereg.ts`);
  - run assembly and the E14 object (`run.ts`);
  - rendering (`report.ts`);
  - the T1 parsing (`mutation/report.ts`).
- **`ahal backtest`** (`backend/apps/cli/src/backtest.ts`) moves data between the parts:
  - reads `repos.yaml`, the preregistration and the mined history;
  - calls `analyzeRepo` for each PR;
  - writes `evaluation/reports/<repo>-<official|exploratory>-<runId>/`;
  - optionally writes a `backtest_runs` row.
- `pnpm bench` forwards to the CLI, so the dependency rule stays as it is.
- The T1 runner (`evaluation/mutation/runner.ts`) drives git and package-manager processes through an injected
  `Exec`. It imports no backend package; the real process runner is `mutation/exec.ts`.

### Replay unit, windows, sample

- **PR.** A PR is a first-parent commit C; its base is the previous commit on the line. Squash merges map one to
  one to PRs, and no GitHub access is needed.
- **Windows.** Split by line position: the first 70 % is the fit window, the last 30 % is evaluated.
  - The fit window is for B10 and for any B5 iteration.
  - PRs within 60 days of the pin are excluded (label maturity).
- **Eligible PRs.** A PR is eligible if it has a counted TS/JS file and at least one T2/T3 label.
- **Sample.** The first N in FNV-1a(sha) order.
- **Run ID.** `runId = bt_` + 26 Crockford characters of sha256 over the run meta (repository, pin, mined head,
  preregistration hash, config, split) and, per sampled PR, its SHA, status, B4 `inputHash` and every method's
  ranking. T1 outcomes are excluded. The same inputs give the same ID; a different engine version gives a different
  one, even on the same sample.
- **Split flag.** `--split fit` replays the fit window instead (for diagnosis). Such runs are exploratory, their
  folder names carry `-fit`, and the report opens with a banner saying they are not evaluation results.
  `--official` requires the evaluation split.

### Labels (file level)

- **T2.** The counted code files of every later fix whose `szz` link names C.
- **T3.** The same, for revert and hotfix links landing within 14 days.
- **Why fix files.** A link's own `files` come from blaming the fix, so they are a subset of C's own files.
  Labelling with them would make `changed_files` unbeatable by construction. The fix's files record what
  actually had to change.
- **Primary labels.** T2 ∪ T3, including C's own files. This matches the E14 example, where `changed_files` has
  recall above 0.
- **Secondary labels ("beyond the diff").** Labels and rankings both without C's changed files.
- **Not used:** CI failures on the next 10 commits (kickoff T3). These need CI history that offline replays do not
  have; the report says so.

### Methods and metrics

- **Shared rules.** Every method returns distinct code files, cut at k ≤ 100. Baselines put the changed files
  first; `ahal` uses the B4 E11 node order (limit 500), the report's own ranking. Metrics are macro-averaged over
  scored PRs. E14 carries recall@10/25, precision@10/25 and the curve for the primary labels.
- **`directory`** ranks base files by directory distance.
- **`cochange`** uses co-change pairs computed at the base over a 730-day window with no support or confidence
  floor; the ranking decides. For speed, only commits that touch a changed file (under any earlier name) are
  counted. Other commits keep only their renames, so partners keep their latest names.
- **`static`** uses B2 impact items by depth, then symbol ID.

### No leakage (hard rule 5)

- **The one history reader.** `historyAtBase` is the only place the harness reads mined history for a
  prediction. Its `asOf` is the base, and its `cutoffSeq` (C's position − 1) also excludes later commits whose
  clocks are skewed. `analyzeRepo` receives that view through its history callback.
- **Unit test.** A fast-check property appends random commits (including skewed clocks) and random links after
  the base. `historyAtBase` and every baseline ranking must stay unchanged; AHAL's own ranking needs the indexer,
  so the property uses a stand-in for it and the integration test below covers the real one.
- **Integration test.** In `backend/apps/cli/test/backtest.int.test.ts`, real git, the real miner and the real
  indexer replay a PR. The test then adds the future: a fix SZZ-blaming C, new co-changes and a commit clocked
  before the base. It re-mines and replays. Every ranking and the B4 `inputHash` stay byte-identical while the
  labels change. Breaking the cutoff on purpose makes it fail (checked).

### Preregistration gate

- **Official runs.** `--official` requires that the status line reads `> **Status: FROZEN**` and that
  `evaluation/preregistration.sha256` holds the file's current sha256.
- **Exploratory runs.** Anything else is exploratory: the report header, folder name and `official` flag all say
  so.
- **Hash.** Each run records the preregistration hash, frozen or not.

### T1 mutation runner

- **Checkout and install.**
  - Each PR gets a throwaway `git worktree` at the head.
  - Install uses the repository's own package manager through corepack, with lifecycle scripts off:
    - pnpm: `--frozen-lockfile --ignore-scripts`;
    - Yarn Berry: `--immutable --mode=skip-build`;
    - npm: `ci --ignore-scripts`.
  - Corepack downloads Yarn from `repo.yarnpkg.com` by default. Where the network does not allow that host,
    `COREPACK_NPM_REGISTRY=https://registry.npmjs.org` makes it fetch the same release from the npm registry; the
    runner passes the caller's environment through to every step.
  - Step errors keep the lines that say why the step failed (warning lines are dropped first), without colour
    codes, and with the worktree path replaced by `<worktree>`, so reports hold no local paths.
- **Stryker.**
  - Stryker `@stryker-mutator/core` and `@stryker-mutator/vitest-runner` **10.1.1** (published 2026-10-23) are
    added to that checkout only.
  - Nothing is added to our workspace, and the worktree is always removed.
  - Settings: `coverageAnalysis: perTest`, JSON reporter, `disableTypeChecks`, concurrency 4, 60 s per test,
    `vitest.pool: forks` (suites that pass Node flags, such as trpc's `--expose-gc`, cannot start worker threads),
    and `inPlace` (the throwaway worktree is mutated directly; copying a monorepo sandbox breaks its workspace
    links).
  - The runner checks that the install provided `vitest`; a suite on another runner (older Jest commits) is a T1
    failure with that reason.
  - Caps: 30 minutes for Stryker, 15 for install and the plain suite run.
- **What is mutated.** The PR's changed, non-test, still-existing functions, methods, classes, components,
  routes and jobs (outermost line ranges from the head snapshot).
- **Labels from the report.**
  - Test labels: the killing tests' files.
  - Structural labels: the non-test files on the shortest head-graph path (depth ≤ 10) from a killing test file
    to the symbol enclosing the killed mutant.
  - Durations come from one `vitest run --reporter=json`.
- **Failures.** Install, timeout or no mutants each become an outcome with a reason and are reported, never
  dropped.

### Storage

- **Table.** Tenant migration `0002_backtest_runs.sql` stores:
  - the E14 object (`metrics`);
  - per-method summaries beyond E14 (`baselines`: beyond-the-diff, per tier, stop rule);
  - the preregistration hash;
  - the `official` flag.
  The database enforces `completed_at` iff completed.
- **API.** `saveBacktestRun` upserts by run ID. `latestBacktestRun` returns the newest completed run, official
  only unless asked. Both validate with `BacktestSchema`.

### Iterations under the stop rule

The stop rule (kickoff §6) allows two iterations, each diagnosed on the fit window only.

- **Iteration 1** is B4 as shipped.
  - Diagnosis on the fit window (`--split fit`, 3 × 50 PRs): AHAL's ranked list is short. In most PRs it has fewer
    than 25 files, because the history term keeps only partners above its support and confidence thresholds and
    the relevance floor cuts the rest. Co-change keeps ranking past that point.
- **Iteration 2** appends weak co-change partners after every risk-ranked node (ADR 0014 amendment).
  - `historyInputOf` in `evaluation/harness/history.ts` builds the B4 history input from `historyAtBase`, which
    is the leakage-tested reader. `ahal analyze --history` and the backtest share that one reader.
  - On the fit window it moved AHAL from below co-change to +0.2 to +2.5 points at recall@25. That is still under
    the +5 the rule needs.
  - The evaluation window was not used to choose it.

## Consequences

- **Determinism.** Same mined file, clone, flags and preregistration give byte-identical `prs.json`, `prs.csv`,
  `report.md` and `accuracy.json`, apart from `completedAt` in `accuracy.json`. Per-run timings go to
  `timings.json`. With `--mutation`, the T1 part of `prs.json` is not deterministic: it holds the step's wall
  time, and Stryker's timeout counts can vary. T1 is not part of the run ID.
- **Run ID scope.** The ID hashes the meta (repository, pin, mined head, preregistration hash, config) and each
  PR's prediction and rankings, not its labels. Re-mining the same pin with another tier (for example with a
  GitHub token) changes the labels under the same ID; the mining tier has to be fixed in the preregistration.
- **Shared history reader.** `ahal analyze --history` imports `historyAtBase` / `historyInputOf` from
  `@ahal/bench`, so the CLI and the backtest read history the same way. B6's worker must not import evaluation
  code: these two functions move to `@ahal/history` then (follow-up).
  **Amended in B6 ([ADR 0016](./0016-github-app.md) §9).** The functions moved to `@ahal/history`
  (`pure/input.ts`), with a store-backed `historyAtBaseFromStore` for the GitHub App worker. `@ahal/bench`
  re-exports them, and the CLI imports them from `@ahal/history`. Behaviour is unchanged: the bench and history tests
  pass as before.
- **Cost of a run.** About 15–30 s per PR without SCIP install (two indexes plus the report). T1 costs an install
  and a full Stryker run per PR, so it is sampled.
- **T1 risk.** T1 executes third-party install and test code in the container. It is limited to pinned public
  repositories at pinned commits with scripts off where the package manager allows (install and the Stryker add
  step), and steps get an allowlisted environment, so no credential of the operator reaches that code.
- **Known weaknesses:**
  - Keyword-tier SZZ labels are noisy: the B3 audit is pending.
  - Fix files can include unrelated edits.
  - The structural path uses the PR-time head graph, so a path AHAL cannot see is also missing from T1's
    structural labels. Test labels do not have this bias.
  - No-install SCIP understates AHAL relative to production option A.

## Alternatives considered

- **Letting `evaluation/` import the indexer.** Rejected: it would widen a dependency rule to put I/O in the
  benchmark package.
- **Labels from link `files`.** Rejected: trivially favours `changed_files`, as described above.
- **Sampling by recency.** Rejected: the FNV order spreads the sample over the window and is stable.
- **Running Stryker from a separate tool directory.** Rejected: its vitest runner must resolve the target's own
  vitest, so it has to be installed into the target checkout.
