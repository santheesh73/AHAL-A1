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

/**
 * Per-test coverage (B11): lines of `file` that `testFile` executed, collected **at the base commit** (or before it:
 * the adapter only passes maps that predate the base). Paths and line numbers are therefore old-side.
 */
export interface CoverageEntry {
  testFile: string;
  /** Old-side path (before any rename in the diff). */
  file: string;
  /** Old-side line ranges, inclusive. */
  ranges: readonly (readonly [number, number])[];
}

/**
 * Nx / Turborepo affected projects. A test inside a package (a non-root manifest) is kept only when that package is
 * affected; tests outside every package (root `e2e/`, …) are never narrowed away.
 */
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
  /**
   * Median duration (ms) of each test file in default-branch CI runs that completed **before the base commit** (B8;
   * hard rule 5: the adapter passes only such data). Keys are test-file paths at the head.
   */
  durations?: Readonly<Record<string, number>>;
}

/** Share of the head's test files that need a known duration for `estMinutesSaved` to be estimated. */
export const DURATION_COVERAGE = 0.8;

/**
 * Minutes the selection saves against running every test file: the summed durations of the unselected files with a
 * known duration, to 0.1 min. null without durations for at least {@link DURATION_COVERAGE} of the head's test files
 * (an estimate needs data; nothing is guessed).
 */
export function estimateMinutesSaved(
  testFiles: ReadonlySet<string>,
  selected: ReadonlySet<string>,
  durations: Readonly<Record<string, number>> | undefined,
): number | null {
  if (!durations || testFiles.size === 0) return null;
  const all = [...testFiles].sort(compareStrings);
  const known = all.filter((f) => Object.hasOwn(durations, f) && Number.isFinite(durations[f]));
  if (known.length < DURATION_COVERAGE * all.length) return null;
  let ms = 0;
  for (const f of known) if (!selected.has(f)) ms += Math.max(0, durations[f]!);
  return Math.round(ms / 6_000) / 10;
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

/** Manifests at or above `file`, nearest first (longest directory prefix). */
const manifestsAbove = (manifests: readonly PackageManifest[], file: string) =>
  [...manifests]
    .filter((m) => inDir(file, m.dir))
    .sort((a, b) => b.dir.length - a.dir.length || compareStrings(a.dir, b.dir));

/** The nearest manifest at or above `file` (longest directory prefix). */
export const manifestFor = (
  manifests: readonly PackageManifest[],
  file: string,
): PackageManifest | undefined => manifestsAbove(manifests, file)[0];

/**
 * Runner of `file`: the nearest manifest that names one (script or dependency), walking up to the root — monorepos
 * often install jest / vitest only at the root.
 */
export function runnerFor(manifests: readonly PackageManifest[], file: string): Runner {
  for (const m of manifestsAbove(manifests, file)) {
    const r = runnerOf(m);
    if (r !== 'unknown') return r;
  }
  return 'unknown';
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

  // Coverage (collected at the base, so old-side): tests that executed a modified or removed line. Pure insertions
  // have no old-side line and are matched by static reach only.
  const viaCoverage = new Set<string>();
  const removedByOldPath = new Map(
    diff.filter((f) => f.status !== 'added').map((f) => [f.oldPath, f.removed]),
  );
  for (const c of input.coverage ?? []) {
    const removed = removedByOldPath.get(c.file);
    // A coverage entry for a test that no longer exists at the head is stale: ignored.
    if (removed && testFilesAtHead.has(c.testFile) && overlaps(removed, c.ranges))
      viaCoverage.add(c.testFile);
  }

  let files = [...new Set([...viaStatic, ...viaCoverage])].sort(compareStrings);
  const workspace = input.workspace ?? null;
  if (workspace)
    files = files.filter((f) => {
      const owner = manifestsAbove(input.manifests, f).find((m) => m.dir !== '');
      return !owner || workspace.affectedDirs.some((d) => owner.dir === d || inDir(owner.dir, d));
    });

  const runners = new Set(files.map((f) => runnerFor(input.manifests, f)));
  const runner: Runner =
    files.length === 0
      ? runnerFor(input.manifests, '')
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
      estMinutesSaved: estimateMinutesSaved(testFilesAtHead, new Set(files), input.durations),
      narrowedFrom: workspace?.tool ?? null,
    },
    testedChanged,
    gaps,
  };
}
