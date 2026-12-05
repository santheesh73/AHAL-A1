// analyzeSources: file texts at two commits plus their diff → ImpactResult. The pure composition of the engine
// (parse → graph → impact) used by golden fixtures, the CLI and the indexer adapter, which only add I/O around it.
import { inheritanceNeighbours, replaceFiles, type GraphSnapshot } from '@ahal/core-graph';
import {
  createModuleResolver,
  parseFiles,
  type FragmentOptions,
  type ParseConfig,
  type PathAlias,
  type SourceFile,
  type TsParser,
  type WorkspacePackage,
} from '@ahal/core-parser';

import { parseUnifiedDiff, type DiffFile } from './diff.js';
import { computeImpact, type ImpactOptions, type ImpactResult } from './impact.js';

/** Files the parser understands (everything else never becomes a graph node). */
export const SOURCE_PATH = /\.(?:[mc]?[jt]sx?)$/;

export interface ResolutionConfig {
  workspacePackages?: readonly WorkspacePackage[];
  aliases?: readonly PathAlias[];
}

export interface AnalyzeSourcesInput {
  base: readonly SourceFile[];
  head: readonly SourceFile[];
  /** `git diff -M -U0 <base> <head>` text. */
  diff: string;
  parser: TsParser;
  resolution?: ResolutionConfig;
  parseConfig?: Partial<ParseConfig>;
  impact?: ImpactOptions;
}

export interface AnalyzeSourcesOutput {
  result: ImpactResult;
  base: GraphSnapshot;
  head: GraphSnapshot;
  diff: DiffFile[];
}

/** Builds the whole graph of one tree. */
export function graphOfSources(
  commitSha: string,
  files: readonly SourceFile[],
  parser: TsParser,
  resolution: ResolutionConfig = {},
  parseConfig?: Partial<ParseConfig>,
): GraphSnapshot {
  const sources = files.filter((f) => SOURCE_PATH.test(f.path));
  const modules = createModuleResolver({
    files: sources.map((f) => f.path),
    ...(resolution.workspacePackages ? { workspacePackages: resolution.workspacePackages } : {}),
    ...(resolution.aliases ? { aliases: resolution.aliases } : {}),
  });
  const options: FragmentOptions = {
    modules,
    ...(resolution.workspacePackages ? { workspacePackages: resolution.workspacePackages } : {}),
    ...(parseConfig ? { config: parseConfig } : {}),
  };
  const fragment = parseFiles(sources, parser, options);
  return { commitSha, symbols: fragment.symbols, edges: fragment.edges };
}

export function analyzeSources(input: AnalyzeSourcesInput): AnalyzeSourcesOutput {
  const base = graphOfSources(
    'base',
    input.base,
    input.parser,
    input.resolution,
    input.parseConfig,
  );
  const head = graphOfSources(
    'head',
    input.head,
    input.parser,
    input.resolution,
    input.parseConfig,
  );
  const diff = parseUnifiedDiff(input.diff);
  const entries = new Set(
    (input.resolution?.workspacePackages ?? []).flatMap((p) => [...(p.entries ?? [])]),
  );
  const result = computeImpact({
    base,
    head,
    diff,
    options: {
      publicEntryFiles: entries,
      packageDirs: (input.resolution?.workspacePackages ?? []).map((p) => p.dir),
      ...input.impact,
    },
  });
  return { result, base, head, diff };
}

export interface ChangedSets {
  /** Paths at the head of files that were added, modified, renamed or copied to. */
  changed: string[];
  /** Paths at the base that no longer exist at the head: deletions and rename sources. */
  removed: string[];
}

/** The files a diff replaces: what to re-emit and what to drop when splicing the head onto the base graph. */
export function changedSets(diff: readonly DiffFile[]): ChangedSets {
  const changed = new Set<string>();
  const removed = new Set<string>();
  for (const f of diff) {
    if (f.status === 'deleted') removed.add(f.oldPath);
    else {
      changed.add(f.path);
      if (f.status === 'renamed') removed.add(f.oldPath);
    }
  }
  return { changed: [...changed].sort(), removed: [...removed].sort() };
}

export interface RefreshSnapshotInput {
  base: GraphSnapshot;
  /** Every file of the head tree (resolution context); only the changed ones are emitted. */
  files: readonly SourceFile[];
  sets: ChangedSets;
  commitSha: string;
  parser: TsParser;
  resolution?: ResolutionConfig;
  parseConfig?: Partial<ParseConfig>;
  /** Paths the module resolver may resolve to (default: the source files). */
  moduleFiles?: readonly string[];
}

/**
 * The hybrid PR-time graph: the base snapshot with the changed files re-parsed against the head tree. Files tied to
 * a changed file by inheritance are re-emitted too, because dispatch edges are written from the child file but
 * belong to the parent's (see `inheritanceNeighbours`). Everything else, including its semantic resolutions, is
 * carried over from the base. For syntactic-only bases the result equals a full parse of the head.
 */
export function refreshSnapshot(input: RefreshSnapshotInput): GraphSnapshot {
  const sources = input.files.filter((f) => SOURCE_PATH.test(f.path));
  const present = new Set(sources.map((f) => f.path));
  const seeds = new Set([...input.sets.changed, ...input.sets.removed]);
  const emit = new Set(
    [...input.sets.changed, ...inheritanceNeighbours(input.base, seeds)].filter(
      (p) => SOURCE_PATH.test(p) && present.has(p),
    ),
  );
  const resolution = input.resolution ?? {};
  const fragment = parseFiles(sources, input.parser, {
    modules: createModuleResolver({
      files: [...(input.moduleFiles ?? sources.map((f) => f.path))],
      ...(resolution.workspacePackages ? { workspacePackages: resolution.workspacePackages } : {}),
      ...(resolution.aliases ? { aliases: resolution.aliases } : {}),
    }),
    ...(resolution.workspacePackages ? { workspacePackages: resolution.workspacePackages } : {}),
    emit,
    ...(input.parseConfig ? { config: input.parseConfig } : {}),
  });
  const replaced = new Set([...emit, ...input.sets.removed.filter((p) => SOURCE_PATH.test(p))]);
  return replaceFiles(input.base, replaced, fragment, input.commitSha);
}
