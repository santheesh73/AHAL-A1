# @ahal/indexer

**Purpose:** all I/O for indexing a repository (ADR 0009): per-job temp directories, git checkouts, running
`scip-typescript`, reading source files and the tree-sitter wasm bytes, discovering workspace packages and
tsconfig aliases, and installing dependencies without running any repo code. It hands only text and bytes to
the pure `@ahal/core-parser`.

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

- Every child process has a timeout; errors are wrapped in `IndexerError` with context.
- Dependency installs never run lifecycle scripts (`--ignore-scripts`, `--mode=skip-build`, `YARN_ENABLE_SCRIPTS=0`).
- Source text is only ever held in memory and passed to the parser; nothing here persists it.

## B1 spike runner

```bash
pnpm --filter @ahal/indexer spike --repo trpc --mode no-deps      # or with-deps; --prs 20 --accuracy 3
pnpm --filter @ahal/indexer spike --report                        # re-render evaluation/reports/b1-resolver/report.md
```

Set `AHAL_SPIKE_CACHE` to keep clones between runs (default: the OS temp dir).
