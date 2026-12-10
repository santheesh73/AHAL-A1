// indexRepo / indexChanged: the I/O around the pure engine (ADR 0009, ADR 0011).
//   indexRepo     — full snapshot of one checkout: layout → (install) → scip-typescript → read → parse → graph.
//   indexChanged  — PR-time snapshot: re-parse the head tree syntactically and splice the changed files into the
//                   base snapshot (hybrid strategy, ADR 0002-resolver). No semantic index is built at PR time.
// Nothing here executes repository code unless `install` is requested.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { GraphSnapshot } from '@ahal/core-graph';
import { refreshSnapshot, type ChangedSets } from '@ahal/core-impact';
import {
  createModuleResolver,
  createParser,
  decodeScipIndex,
  parseFiles,
  type ParseConfig,
  type PathAlias,
  type TsParser,
  type WorkspacePackage,
} from '@ahal/core-parser';

import { loadGrammarBytes, isSourcePath, readSourceFiles } from './files.js';
import { listFiles } from './git.js';
import { installDependencies } from './install.js';
import { runScipTypescript } from './scip.js';
import { packageManagerEnv } from './shims.js';
import {
  detectPackageManager,
  discoverCustomConditions,
  discoverPathAliases,
  discoverTsProjects,
  discoverWorkspacePackages,
} from './workspace.js';

/** Source files larger than this are skipped by the semantic indexer (their failures are `parse_timeout`). */
const SEMANTIC_MAX_FILE_BYTES = 1_000_000;

let shared: Promise<TsParser> | undefined;
/**
 * The process's one tree-sitter parser. Every `createParser` loads both grammars into the single web-tree-sitter
 * module, and nothing unloads them: about 3.4 MiB and a block of function-table slots per call, so a worker that
 * made one per analysis crashed (`table index is out of bounds`) after roughly 800 analyses (B9 load test).
 * Parsing is synchronous (`parseFiles` parses and frees each tree before yielding), so concurrent jobs can share it.
 */
export function sharedParser(): Promise<TsParser> {
  shared ??= loadGrammarBytes()
    .then((bytes) => createParser(bytes))
    .catch((err: unknown) => {
      shared = undefined;
      throw err;
    });
  return shared;
}

export interface RepoLayout {
  /** Every tracked file at the commit, sorted. */
  files: string[];
  workspacePackages: WorkspacePackage[];
  aliases: PathAlias[];
}

export interface IndexOptions {
  commitSha: string;
  /**
   * Install dependencies first (typed receivers resolve through them). This EXECUTES the repository's package
   * manager and its plugins; production does it only inside the hardened sandbox of ADR 0002-resolver (B6/B9).
   * Default false.
   */
  install?: boolean;
  /** Run scip-typescript (type-aware references). Default true; false gives the syntactic tier only. */
  scip?: boolean;
  parser?: TsParser;
  parseConfig?: Partial<ParseConfig>;
  scipTimeoutMs?: number;
  maxOldSpaceMb?: number;
  /**
   * Bytes of source read for one index (B9 analysis budget). Files past it are not parsed and are reported
   * (`stats.overBudget`, a `parse_timeout` warning on the report). Default: no limit.
   */
  maxSourceBytes?: number;
}

export interface IndexTimings {
  layoutMs: number;
  installMs: number;
  scipMs: number;
  readMs: number;
  parseMs: number;
  totalMs: number;
}

export interface IndexStats {
  sourceFiles: number;
  /** Files over the size budget: kept out of the graph. */
  tooLarge: number;
  /** Files not read because the index's byte budget (`maxSourceBytes`) was spent. */
  overBudget: number;
  scipRan: boolean;
  scipOk: boolean;
  scipDocuments: number;
  symbols: number;
  edges: number;
  unresolvedEdges: number;
}

export interface IndexedRepo {
  snapshot: GraphSnapshot;
  layout: RepoLayout;
  timings: IndexTimings;
  stats: IndexStats;
}

const now = () => performance.now();

/**
 * A base index rebuilt from a stored snapshot (B6: the base snapshot is built once and stored). `analyzeRepo` reads
 * only a base index's snapshot, its file list and its SCIP status, so that is all this carries: the layout has the
 * files at the commit (no workspace packages or aliases; the head's own layout is read from its checkout) and the
 * timings are zero (nothing was indexed).
 */
export function storedBaseIndex(input: {
  snapshot: GraphSnapshot;
  /** Every tracked file at the commit, sorted (`listFiles`). */
  files: string[];
  /** Whether SCIP was used for it, and succeeded. */
  semantic: boolean;
}): IndexedRepo {
  const { snapshot } = input;
  return {
    snapshot,
    layout: { files: input.files, workspacePackages: [], aliases: [] },
    timings: { layoutMs: 0, installMs: 0, scipMs: 0, readMs: 0, parseMs: 0, totalMs: 0 },
    stats: {
      sourceFiles: new Set(snapshot.symbols.map((x) => x.file)).size,
      tooLarge: 0,
      overBudget: 0,
      scipRan: input.semantic,
      scipOk: input.semantic,
      scipDocuments: 0,
      symbols: snapshot.symbols.length,
      edges: snapshot.edges.length,
      unresolvedEdges: snapshot.edges.filter((e) => e.resolution === 'UNRESOLVED').length,
    },
  };
}

export async function readLayout(dir: string, commit: string): Promise<RepoLayout> {
  const files = await listFiles(dir, commit);
  const customConditions = await discoverCustomConditions(dir, files);
  const [workspacePackages, aliases] = await Promise.all([
    discoverWorkspacePackages(dir, files, customConditions),
    discoverPathAliases(dir, files),
  ]);
  return { files, workspacePackages, aliases };
}

const modulesFor = (layout: RepoLayout) =>
  createModuleResolver({
    files: layout.files,
    workspacePackages: layout.workspacePackages,
    aliases: layout.aliases,
  });

const countStats = (
  snapshot: GraphSnapshot,
  rest: Omit<IndexStats, 'symbols' | 'edges' | 'unresolvedEdges'>,
): IndexStats => ({
  ...rest,
  symbols: snapshot.symbols.length,
  edges: snapshot.edges.length,
  unresolvedEdges: snapshot.edges.filter((e) => e.resolution === 'UNRESOLVED').length,
});

/** Builds the full graph snapshot of `checkout` (a working tree of `options.commitSha`). */
export async function indexRepo(checkout: string, options: IndexOptions): Promise<IndexedRepo> {
  const started = now();
  const timings: IndexTimings = {
    layoutMs: 0,
    installMs: 0,
    scipMs: 0,
    readMs: 0,
    parseMs: 0,
    totalMs: 0,
  };
  let t = now();
  const layout = await readLayout(checkout, options.commitSha);
  timings.layoutMs = now() - t;
  const work = await mkdtemp(join(tmpdir(), 'ahal-index-'));
  try {
    if (options.install) {
      t = now();
      const pm = await detectPackageManager(checkout, layout.files);
      await installDependencies(checkout, pm, {
        env: await packageManagerEnv(checkout, join(work, 'bin')),
      });
      timings.installMs = now() - t;
    }

    let scipBytes: Uint8Array | null = null;
    let scipOk = false;
    const scipRan = options.scip !== false;
    if (scipRan) {
      t = now();
      const output = join(work, 'index.scip');
      const run = await runScipTypescript({
        cwd: checkout,
        output,
        projects: discoverTsProjects(layout.files),
        ...(options.maxOldSpaceMb ? { maxOldSpaceMb: options.maxOldSpaceMb } : {}),
        ...(options.scipTimeoutMs ? { timeoutMs: options.scipTimeoutMs } : {}),
      });
      scipOk = run.ok;
      // A failed or partial index is never used.
      if (run.ok) scipBytes = new Uint8Array(await readFile(output));
      timings.scipMs = now() - t;
    }

    t = now();
    const read = await readSourceFiles(checkout, layout.files.filter(isSourcePath), {
      ...(options.maxSourceBytes === undefined ? {} : { totalBytes: options.maxSourceBytes }),
    });
    timings.readMs = now() - t;

    t = now();
    const parser = options.parser ?? (await sharedParser());
    const scip = scipBytes ? decodeScipIndex(scipBytes) : null;
    const semanticSkipped = new Set(
      read.files
        .filter((f) => Buffer.byteLength(f.text) > SEMANTIC_MAX_FILE_BYTES)
        .map((f) => f.path),
    );
    const fragment = parseFiles(read.files, parser, {
      modules: modulesFor(layout),
      scip,
      workspacePackages: layout.workspacePackages,
      semanticSkipped,
      ...(options.parseConfig ? { config: options.parseConfig } : {}),
    });
    timings.parseMs = now() - t;
    const snapshot: GraphSnapshot = {
      commitSha: options.commitSha,
      symbols: fragment.symbols,
      edges: fragment.edges,
    };
    timings.totalMs = now() - started;
    return {
      snapshot,
      layout,
      timings,
      stats: countStats(snapshot, {
        sourceFiles: read.files.length,
        tooLarge: read.tooLarge.length,
        overBudget: read.overBudget.length,
        scipRan,
        scipOk,
        scipDocuments: scip?.documentCount ?? 0,
      }),
    };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

export type ChangedFiles = ChangedSets;

/**
 * Snapshot of `checkout` (the head commit): the base snapshot with the changed files re-parsed. The whole head
 * tree is parsed syntactically for resolution context, but only the changed files (and the files of their class
 * hierarchies, see `refreshSnapshot`) contribute symbols and edges; everything else — including its semantic
 * resolutions — is carried over from the base. The result is a function of the base AND the head, so it must not
 * be stored under the head commit's identity as if it were a full index of that commit.
 */
export async function indexChanged(
  checkout: string,
  files: ChangedFiles,
  base: IndexedRepo,
  options: IndexOptions,
): Promise<IndexedRepo> {
  const started = now();
  const timings: IndexTimings = {
    layoutMs: 0,
    installMs: 0,
    scipMs: 0,
    readMs: 0,
    parseMs: 0,
    totalMs: 0,
  };
  let t = now();
  const layout = await readLayout(checkout, options.commitSha);
  timings.layoutMs = now() - t;

  t = now();
  // The changed files first: under a byte budget they are the last to be left out.
  const sources = layout.files.filter(isSourcePath);
  const changed = new Set(files.changed);
  const read = await readSourceFiles(
    checkout,
    [...sources.filter((f) => changed.has(f)), ...sources.filter((f) => !changed.has(f))],
    { ...(options.maxSourceBytes === undefined ? {} : { totalBytes: options.maxSourceBytes }) },
  );
  // refreshSnapshot sees files in path order whatever order they were read in.
  read.files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  timings.readMs = now() - t;

  t = now();
  const parser = options.parser ?? (await sharedParser());
  const snapshot = refreshSnapshot({
    base: base.snapshot,
    files: read.files,
    sets: files,
    commitSha: options.commitSha,
    parser,
    resolution: { workspacePackages: layout.workspacePackages, aliases: layout.aliases },
    moduleFiles: layout.files,
    ...(options.parseConfig ? { parseConfig: options.parseConfig } : {}),
  });
  timings.parseMs = now() - t;
  timings.totalMs = now() - started;
  return {
    snapshot,
    layout,
    timings,
    stats: countStats(snapshot, {
      sourceFiles: read.files.length,
      tooLarge: read.tooLarge.length,
      overBudget: read.overBudget.length,
      scipRan: false,
      scipOk: false,
      scipDocuments: 0,
    }),
  };
}
