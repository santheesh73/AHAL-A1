# ADR 0009 — `backend/adapters/indexer` owns all indexing I/O

- **Status:** Accepted
- **Date:** 2026-11-29
- **Milestone:** B1

## Context

Parsing and resolution (ADR 0002) need a checkout, the file contents, the tree-sitter wasm runtime and
grammars, and a SCIP index produced by running `scip-typescript` as a separate process. `backend/core/*` must
stay pure (no file system, network, child processes or clock — ADR 0006), and the existing adapters (`db`,
`github`, `history`, `outcomes`, `llm`) each own a different outside system.

## Decision

Add `@ahal/indexer` (`backend/adapters/indexer`), the only package that performs indexing I/O:

| Area | Module | Notes |
| --- | --- | --- |
| Job directories | `job-dir.ts` | `createJobDir` / `withJobDir`: per-job temp dir, always removed (also on failure) |
| Git | `git.ts` | `git` CLI via `execa` with timeouts, no prompts, LFS smudge off; blobless clone, checkout, worktrees, `ls-tree`, `show`, `diff -U0 -M`, first-parent log |
| Files and grammars | `files.ts` | source-file selection, size-budgeted reads, wasm bytes for `@ahal/core-parser` |
| Semantic index | `scip.ts` | `scip-typescript` as a child process: heap cap, timeout, peak RSS (VmHWM) sampling |
| Repo layout | `workspace.ts` | workspace packages, tsconfig `paths` (scoped to their tsconfig directory), package manager |
| Dependencies | `install.ts`, `shims.ts` | installs without lifecycle scripts or pnpmfiles; runs a repo's vendored Yarn (`yarnPath`, validated and quoted) instead of a Corepack download — this does execute repository tooling |

It hands only text and bytes to `@ahal/core-parser`. B2 adds `indexRepo(checkout)` and
`indexChanged(checkout, files, baseSnapshot)` here; B6 calls them with installation-token checkouts.

`spike/run.ts` (not built) is the B1 measurement runner; its pure parts live in `@ahal/core-parser/spike`.

## Consequences

- dependency-cruiser needs no new allowance: adapters may already do I/O; `core-no-io-packages` now also lists
  `@sourcegraph/scip-typescript` so core can never import the indexer CLI.
- Every process the indexer starts has a timeout and an allowlisted environment (no host secrets). Indexing
  itself runs no repository code (projects are passed explicitly; no package manager is invoked). Dependency
  installs skip lifecycle scripts but still run the repo's chosen package manager and its plugins; whether AHAL
  may install dependencies — or run code generators such as Prisma — in production is an open decision recorded
  in ADR 0002-resolver.
- New dependencies (exact pins, ADR 0008): `execa` 10.2.1, `@sourcegraph/scip-typescript` 0.6.2,
  `web-tree-sitter` 0.27.2, `tree-sitter-typescript` 0.23.2 (wasm files only), `zod`, and `yaml` (dev, spike).
