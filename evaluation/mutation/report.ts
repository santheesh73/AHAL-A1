// T1 (kickoff §B5, ADR 0015), the pure part: which ranges Stryker mutates, how its JSON report becomes test labels,
// how killing tests map to structural labels through the PR-time head graph, and per-file test durations from a
// `vitest --reporter=json` run.
import type { GraphSnapshot } from '@ahal/core-graph';

import { cmp, isCodeFile } from '../harness/util.js';
import type { MutantCounts } from './types.js';

/** What the runner needs of a changed impact item. */
export interface ChangedSymbol {
  symbolId: string;
  file: string;
  kind: string;
  isTest: boolean;
  change: 'added' | 'modified' | 'deleted' | null;
}

const MUTABLE_KINDS = new Set(['function', 'method', 'class', 'component', 'route', 'job']);

/** Stryker `mutate` entries (`file:start-end`) for the PR's changed, non-test, still-existing code symbols. */
const GLOB_CHARS = /[*?[\]{}()!]/;

export function mutateRanges(
  changed: readonly ChangedSymbol[],
  head: GraphSnapshot,
): { mutate: string[]; symbols: string[]; skipped: string[] } {
  const byId = new Map(head.symbols.map((s) => [s.id, s]));
  const candidates = changed
    .filter(
      (c) => !c.isTest && c.change !== 'deleted' && MUTABLE_KINDS.has(c.kind) && isCodeFile(c.file),
    )
    .map((c) => byId.get(c.symbolId))
    .filter((s): s is NonNullable<typeof s> => s !== undefined && !s.isTest);
  // Stryker reads a path with glob characters (`routes/[postId]/+page.ts`) as a glob, which it cannot combine with a
  // line range: such files are left out and reported, not mutated whole.
  const skipped = [
    ...new Set(candidates.filter((s) => GLOB_CHARS.test(s.file)).map((s) => s.file)),
  ].sort(cmp);
  const picked = candidates.filter((s) => !GLOB_CHARS.test(s.file));
  // Nested symbols (a method inside a changed class) would be mutated twice: keep only outermost ranges per file.
  const sorted = [...picked].sort(
    (a, b) => cmp(a.file, b.file) || a.lineStart - b.lineStart || b.lineEnd - a.lineEnd,
  );
  const ranges: { file: string; start: number; end: number }[] = [];
  for (const s of sorted) {
    const last = ranges.at(-1);
    if (last && last.file === s.file && s.lineStart >= last.start && s.lineEnd <= last.end)
      continue;
    ranges.push({ file: s.file, start: s.lineStart, end: s.lineEnd });
  }
  return {
    mutate: ranges.map((r) => `${r.file}:${r.start}-${r.end}`),
    symbols: picked.map((s) => s.id).sort(cmp),
    skipped,
  };
}

/** The parts of Stryker's mutation-testing-report-schema (v2/v3) we read. */
interface MutationReport {
  files?: Record<
    string,
    {
      mutants?: {
        id?: string;
        status?: string;
        killedBy?: string[];
        location?: { start?: { line?: number } };
      }[];
    }
  >;
  testFiles?: Record<string, { tests?: { id?: string; name?: string }[] }>;
}

export interface ParsedMutation {
  mutants: MutantCounts;
  /** Repo-relative test files whose tests killed at least one mutant. */
  killingTests: string[];
  /** Repo-relative source file and line of each killed mutant. */
  killed: { file: string; line: number; tests: string[] }[];
}

const relative = (root: string, path: string): string => {
  const p = path.replace(/\\/g, '/');
  const r = root.replace(/\\/g, '/').replace(/\/$/, '');
  return p.startsWith(`${r}/`) ? p.slice(r.length + 1) : p.replace(/^\.\//, '');
};

/** Reads Stryker's `mutation.json`. Test IDs are mapped to files through `testFiles`; unknown IDs are dropped. */
export function parseMutationReport(json: string, root: string): ParsedMutation {
  const report = JSON.parse(json) as MutationReport;
  const testFileOf = new Map<string, string>();
  for (const [file, tf] of Object.entries(report.testFiles ?? {}))
    for (const t of tf.tests ?? []) if (t.id) testFileOf.set(t.id, relative(root, file));
  const mutants: MutantCounts = {
    total: 0,
    killed: 0,
    survived: 0,
    noCoverage: 0,
    timeout: 0,
    other: 0,
  };
  const killing = new Set<string>();
  const killed: ParsedMutation['killed'] = [];
  for (const [file, f] of Object.entries(report.files ?? {}))
    for (const m of f.mutants ?? []) {
      mutants.total++;
      switch (m.status) {
        case 'Killed': {
          mutants.killed++;
          const tests = [
            ...new Set(
              (m.killedBy ?? []).map((id) => testFileOf.get(id)).filter((t) => t !== undefined),
            ),
          ].sort(cmp);
          for (const t of tests) killing.add(t);
          killed.push({ file: relative(root, file), line: m.location?.start?.line ?? 0, tests });
          break;
        }
        case 'Survived':
          mutants.survived++;
          break;
        case 'NoCoverage':
          mutants.noCoverage++;
          break;
        case 'Timeout':
          mutants.timeout++;
          break;
        default:
          mutants.other++;
      }
    }
  killed.sort((a, b) => cmp(a.file, b.file) || a.line - b.line);
  return { mutants, killingTests: [...killing].sort(cmp), killed };
}

/** Maximum hops searched from a test to a mutated symbol (as test selection, ADR 0014). */
export const STRUCTURAL_MAX_DEPTH = 10;

/**
 * T1 structural labels: the non-test files on the shortest head-graph path (dependent → dependency) from a symbol of
 * a killing test file to the mutated symbol that test killed. Tests whose path the graph cannot find add nothing
 * (that is a miss of the graph, which is what T1 measures).
 */
export function structuralLabels(head: GraphSnapshot, killed: ParsedMutation['killed']): string[] {
  const symbols = head.symbols;
  const fileOf = new Map(symbols.map((s) => [s.id, s.file]));
  const out = new Map<string, string[]>();
  for (const e of head.edges)
    if (e.dst !== null) {
      const list = out.get(e.src);
      if (list) list.push(e.dst);
      else out.set(e.src, [e.dst]);
    }
  const enclosing = (file: string, line: number) =>
    symbols
      .filter(
        (s) => s.file === file && s.lineStart <= line && line <= s.lineEnd && s.kind !== 'file',
      )
      .sort((a, b) => a.lineEnd - a.lineStart - (b.lineEnd - b.lineStart) || cmp(a.id, b.id))[0]
      ?.id ?? file;
  const labels = new Set<string>();
  const pathCache = new Map<string, string[] | null>();
  for (const k of killed) {
    const target = enclosing(k.file, k.line);
    for (const test of k.tests) {
      const key = `${test}\0${target}`;
      if (!pathCache.has(key)) pathCache.set(key, shortestPath(test, target, symbols, out));
      for (const id of pathCache.get(key) ?? []) {
        const f = fileOf.get(id) ?? id;
        if (f !== test && isCodeFile(f)) labels.add(f);
      }
    }
  }
  return [...labels].sort(cmp);
}

function shortestPath(
  testFile: string,
  target: string,
  symbols: GraphSnapshot['symbols'],
  out: ReadonlyMap<string, readonly string[]>,
): string[] | null {
  const starts = symbols.filter((s) => s.file === testFile).map((s) => s.id);
  if (!symbols.some((s) => s.id === testFile)) starts.push(testFile);
  const parent = new Map<string, string | null>(starts.map((s) => [s, null]));
  let frontier = [...starts].sort(cmp);
  for (let depth = 0; depth <= STRUCTURAL_MAX_DEPTH && frontier.length > 0; depth++) {
    const next: string[] = [];
    for (const id of frontier) {
      if (id === target) {
        const path: string[] = [];
        for (let at: string | null = id; at !== null; at = parent.get(at) ?? null) path.push(at);
        return path.reverse();
      }
      for (const dst of [...(out.get(id) ?? [])].sort(cmp))
        if (!parent.has(dst)) {
          parent.set(dst, id);
          next.push(dst);
        }
    }
    frontier = next;
  }
  return null;
}

/** Per test file duration (ms) from `vitest run --reporter=json` (Jest-compatible `testResults`). */
export function vitestDurations(json: string, root: string): Record<string, number> {
  const report = JSON.parse(json) as {
    testResults?: { name?: string; startTime?: number; endTime?: number }[];
  };
  const out: Record<string, number> = {};
  for (const r of report.testResults ?? []) {
    if (!r.name || typeof r.startTime !== 'number' || typeof r.endTime !== 'number') continue;
    const file = relative(root, r.name);
    out[file] = (out[file] ?? 0) + Math.max(0, r.endTime - r.startTime);
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => cmp(a, b)));
}
