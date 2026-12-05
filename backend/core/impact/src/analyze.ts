// analyzeSources: file texts at two commits plus their diff → ImpactResult. The pure composition of the engine
// (parse → graph → impact) used by golden fixtures, the CLI and the indexer adapter, which only add I/O around it.
import type { GraphSnapshot } from '@ahal/core-graph';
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
