// Test selection (FR-16–18): tests that statically reach the change (≤ 10 levels) ∪ tests whose coverage touches
// changed lines, a runnable command for the detected runner, optional Nx / Turborepo narrowing, and test gaps.
import type { TestSelection } from '@ahal/contracts';
import {
  buildReverseIndex,
  compareStrings,
  MAX_SEARCH_DEPTH,
  reverseTraverse,
  type GraphEdge,
  type GraphSnapshot,
} from '@ahal/core-graph';
import type { DiffFile, ImpactItem, ImpactResult } from '@ahal/core-impact';

import { testableChanged } from './terms.js';

export const TEST_SEARCH_DEPTH = MAX_SEARCH_DEPTH;

export type Runner = TestSelection['runner'];
export type PackageManager = 'pnpm' | 'yarn' | 'npm';

/** The parts of a `package.json` test selection needs (read by the adapter). */
export interface PackageManifest {
  /** Repo-relative directory ('' = root). */
  dir: string;
  /** Names in dependencies, devDependencies and peerDependencies. */
  dependencies: readonly string[];
  scripts: Readonly<Record<string, string>>;
}

/** Per-test coverage (B11): lines of `file` that `testFile` executes. */
export interface CoverageEntry {
  testFile: string;
  file: string;
  ranges: readonly (readonly [number, number])[];
}

export interface WorkspaceNarrowing {
  tool: 'nx' | 'turborepo';
  /** Repo-relative directories of the projects the tool considers affected. */
  affectedDirs: readonly string[];
}

export interface TestSelectionConfig {
  manifests: readonly PackageManifest[];
  packageManager: PackageManager | null;
  coverage?: readonly CoverageEntry[];
  workspace?: WorkspaceNarrowing | null;
}

export interface TestSelectionInput extends TestSelectionConfig {
  base: GraphSnapshot;
  head: GraphSnapshot;
  impact: ImpactResult;
  diff: readonly DiffFile[];
}

export interface TestSelectionOutput {
  tests: TestSelection;
  /** Changed (non-test, not deleted) symbol IDs some test reaches within {@link TEST_SEARCH_DEPTH}. */
  testedChanged: Set<string>;
  /** Changed non-test symbols no test reaches, sorted by symbol ID. */
  gaps: ImpactItem[];
}

const inDir = (file: string, dir: string) => dir === '' || file.startsWith(`${dir}/`);

/** Symbols some test reaches by following dependencies (test → callee → …) up to `maxDepth` edges. */
export function testedSymbols(snapshot: GraphSnapshot, maxDepth = TEST_SEARCH_DEPTH): Set<string> {
  const outgoing = new Map<string, GraphEdge[]>();
  for (const e of snapshot.edges) {
    if (e.resolution === 'UNRESOLVED' || e.dst === null) continue;
    const list = outgoing.get(e.src) ?? [];
    list.push(e);
    outgoing.set(e.src, list);
  }
  const seen = new Set(snapshot.symbols.filter((s) => s.isTest).map((s) => s.id));
  let frontier = [...seen];
  for (let d = 1; d <= maxDepth && frontier.length > 0; d++) {
    const next: string[] = [];
    for (const id of frontier)
      for (const e of outgoing.get(id) ?? [])
        if (!seen.has(e.dst!)) {
          seen.add(e.dst!);
          next.push(e.dst!);
        }
    frontier = next;
  }
  return seen;
}

/** Runner of one manifest: the `test` script names it, else a dependency does (vitest first). */
export function runnerOf(m: PackageManifest | undefined): Runner {
  if (!m) return 'unknown';
  const script = m.scripts.test ?? '';
  if (/\bvitest\b/.test(script)) return 'vitest';
  if (/\bjest\b/.test(script)) return 'jest';
  if (m.dependencies.includes('vitest')) return 'vitest';
  if (m.dependencies.includes('jest')) return 'jest';
  return 'unknown';
}

/** The nearest manifest at or above `file` (longest directory prefix). */
export function manifestFor(
  manifests: readonly PackageManifest[],
  file: string,
): PackageManifest | undefined {
  return [...manifests]
    .filter((m) => inDir(file, m.dir))
    .sort((a, b) => b.dir.length - a.dir.length || compareStrings(a.dir, b.dir))[0];
}

const SAFE = /^[\w./@+=:,-]+$/;
export const shellQuote = (s: string) => (SAFE.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

export function testCommand(runner: Runner, pm: PackageManager | null, files: readonly string[]) {
  if (files.length === 0 || runner === 'unknown') return '';
  const exec = pm === 'pnpm' ? 'pnpm' : pm === 'yarn' ? 'yarn' : 'npx';
  const args = files.map(shellQuote).join(' ');
  return runner === 'vitest'
    ? `${exec} vitest run ${args}`
    : `${exec} jest --runTestsByPath ${args}`;
}

const overlaps = (
  a: readonly (readonly [number, number])[],
  b: readonly (readonly [number, number])[],
) => a.some(([s1, e1]) => b.some(([s2, e2]) => s1 <= e2 && s2 <= e1));

export function selectTests(input: TestSelectionInput): TestSelectionOutput {
  const { base, head, impact, diff } = input;
  const headSymbols = new Map(head.symbols.map((s) => [s.id, s]));
  const testFilesAtHead = new Set(head.symbols.filter((s) => s.isTest).map((s) => s.file));

  // Static: dependents of the change (head graph; base graph for deleted symbols) that are tests.
  const headSeeds = [
    ...impact.changed.filter((i) => i.change !== 'deleted').map((i) => i.symbolId),
    ...diff.filter((f) => f.status !== 'deleted' && headSymbols.has(f.path)).map((f) => f.path),
  ];
  const baseSeeds = impact.changed.filter((i) => i.change === 'deleted').map((i) => i.symbolId);
  const viaStatic = new Set<string>();
  const collect = (snapshot: GraphSnapshot, seeds: readonly string[]) => {
    if (seeds.length === 0) return;
    const bySymbol = new Map(snapshot.symbols.map((s) => [s.id, s]));
    const hits = reverseTraverse(buildReverseIndex(snapshot.edges), seeds, {
      maxDepth: TEST_SEARCH_DEPTH,
    }).hits;
    for (const h of hits) {
      const s = bySymbol.get(h.symbolId);
      if (s?.isTest && testFilesAtHead.has(s.file)) viaStatic.add(s.file);
    }
  };
  collect(head, headSeeds);
  collect(base, baseSeeds);
  // A changed test file runs itself.
  for (const f of diff)
    if (f.status !== 'deleted' && testFilesAtHead.has(f.path)) viaStatic.add(f.path);

  // Coverage: tests that executed a changed line (new-side ranges).
  const viaCoverage = new Set<string>();
  const addedByFile = new Map(diff.map((f) => [f.path, f.added]));
  for (const c of input.coverage ?? []) {
    const added = addedByFile.get(c.file);
    // A coverage entry for a test that no longer exists at the head is stale: ignored.
    if (added && testFilesAtHead.has(c.testFile) && overlaps(added, c.ranges))
      viaCoverage.add(c.testFile);
  }

  let files = [...new Set([...viaStatic, ...viaCoverage])].sort(compareStrings);
  const workspace = input.workspace ?? null;
  if (workspace) files = files.filter((f) => workspace.affectedDirs.some((d) => inDir(f, d)));

  const runners = new Set(files.map((f) => runnerOf(manifestFor(input.manifests, f))));
  const runner: Runner =
    files.length === 0
      ? runnerOf(manifestFor(input.manifests, ''))
      : runners.size === 1
        ? [...runners][0]!
        : 'unknown';

  const tested = testedSymbols(head);
  const testable = testableChanged(impact);
  const testedChanged = new Set(
    testable.filter((i) => tested.has(i.symbolId)).map((i) => i.symbolId),
  );
  const gaps = testable
    .filter((i) => !testedChanged.has(i.symbolId))
    .sort((a, b) => compareStrings(a.symbolId, b.symbolId));

  return {
    tests: {
      selected: files.map((file) => ({
        testId: file,
        file,
        name: null,
        via: viaStatic.has(file) ? (viaCoverage.has(file) ? 'both' : 'static') : 'coverage',
      })),
      selectedCount: files.length,
      totalTestFiles: testFilesAtHead.size,
      command: testCommand(runner, input.packageManager, files),
      runner,
      estMinutesSaved: null,
      narrowedFrom: workspace?.tool ?? null,
    },
    testedChanged,
    gaps,
  };
}
