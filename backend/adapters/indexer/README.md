# @ahal/indexer

**Purpose:** all I/O for indexing a repository (ADR 0009): per-job temp directories, git checkouts, running
`scip-typescript`, reading source files and the tree-sitter wasm bytes, discovering workspace packages and
tsconfig aliases, and (optionally) installing dependencies. Indexing runs no repository code: projects are
passed to `scip-typescript` explicitly, so no package manager is invoked. It hands only text and bytes to the
pure `@ahal/core-parser`.

## Public API

| Export | Purpose |
| --- | --- |
| `createJobDir`, `withJobDir` | Per-job temp directory, always cleaned up |
| `git`, `cloneBlobless`, `checkout`, `addWorktree`, `listFiles`, `showFile`, `diffU0`, `firstParentLog`, `countCommits`, `prNumberFromSubject` | Git plumbing (timeouts, no prompts) |
| `isSourcePath`, `readSourceFiles`, `loadGrammarBytes` | Source selection, size-budgeted reads, wasm bytes |
| `runScipTypescript` | `scip-typescript index` as a child process: heap cap, timeout, peak RSS |
| `discoverWorkspacePackages`, `discoverPathAliases`, `detectPackageManager`, `stripJsonc` | Repo layout |
| `installDependencies`, `installCommand`, `packageManagerEnv` | Script-free installs; vendored-Yarn shim |

## Invariants

- Every child process has a timeout and an **allowlisted environment** (`childEnv`): host secrets never reach
  repository-controlled tools. Git runs with `core.fsmonitor=false` and `core.hooksPath=/dev/null`.
- Files are read only if they are regular files inside the checkout (no symlinks, no escapes) and under a size cap.
- Dependency installs skip lifecycle scripts (`--ignore-scripts`, `--ignore-pnpmfile`, `--mode=skip-build`,
  `YARN_ENABLE_SCRIPTS=0`) **but still execute the package manager the repo selects** (Corepack download or a
  vendored Yarn) and its configured plugins. Whether production may install dependencies is an open decision
  (ADR 0002-resolver).
- Source text is only ever held in memory and passed to the parser; nothing here persists it.

## B1 spike runner

```bash
pnpm --filter @ahal/indexer spike --repo trpc --mode no-deps      # or with-deps; --prs 20 --accuracy 3
pnpm --filter @ahal/indexer spike --report                        # re-render evaluation/reports/b1-resolver/report.md
```

Set `AHAL_SPIKE_CACHE` to keep clones between runs (default: the OS temp dir).
