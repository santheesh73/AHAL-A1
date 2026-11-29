import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  classifyFile,
  createModuleResolver,
  type ClassifyContext,
  type FileSites,
} from '../src/index.js';
import { sitesOf } from '../test/helpers.js';
import {
  buildBaseSnapshot,
  changedSymbols,
  compareToTruth,
  emptyCounts,
  hybridClassifyFile,
  idSurvival,
  int,
  isTestPath,
  lineIds,
  linesChanged,
  parseDiffHunks,
  percentile,
  pooledUnresolvedRate,
  prUnresolvedRate,
  renderRepoSection,
  renderSummaryTable,
  reverseBfs,
  summarize,
  topUnresolvedRoots,
  touchedSurvival,
  unresolvedRateOf,
  verdictFor,
  type PrSample,
  type RepoSpikeResult,
} from './index.js';

const DIFF = `diff --git a/src/a.ts b/src/a.ts
index 1..2 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -2 +2,2 @@ x
-old
+new
+new2
@@ -10,0 +12 @@
+added
diff --git a/src/gone.ts b/src/gone.ts
deleted file mode 100644
@@ -1,3 +0,0 @@
diff --git a/src/new.ts b/src/new.ts
new file mode 100644
@@ -0,0 +1,2 @@
diff --git a/src/old.ts b/src/moved.ts
similarity index 90%
rename from src/old.ts
rename to src/moved.ts
@@ -5 +5 @@
`;

describe('parseDiffHunks', () => {
  it('reads statuses, renames and 0-based ranges', () => {
    const files = parseDiffHunks(DIFF);
    expect(files.map((f) => [f.status, f.oldPath, f.path])).toEqual([
      ['modified', 'src/a.ts', 'src/a.ts'],
      ['deleted', 'src/gone.ts', 'src/gone.ts'],
      ['added', 'src/new.ts', 'src/new.ts'],
      ['renamed', 'src/old.ts', 'src/moved.ts'],
    ]);
    expect(files[0]).toMatchObject({
      added: [
        [1, 2],
        [11, 11],
      ],
      removed: [[1, 1]],
    });
    expect(files[1]).toMatchObject({ removed: [[0, 2]], added: [] });
    expect(linesChanged(files)).toBe(3 + 1 + 3 + 2 + 2);
    expect(parseDiffHunks('garbage\n')).toEqual([]);
  });
});

const BASE_A = `export function helper() { return 1; }
export function caller() { helper(); }
export class K { m() { caller(); } }`;
const BASE_B = `import { caller, helper } from './a';
export function top() { caller(); helper(); dyn[x](); }
`;

async function base() {
  const a = await sitesOf('src/a.ts', BASE_A);
  const b = await sitesOf('src/b.ts', BASE_B);
  const files = new Map<string, FileSites>([
    ['src/a.ts', a],
    ['src/b.ts', b],
  ]);
  const ctx: ClassifyContext = {
    scip: null,
    modules: createModuleResolver({ files: [...files.keys()] }),
    files,
  };
  const classified = new Map([
    ['src/a.ts', classifyFile(ctx, a)],
    ['src/b.ts', classifyFile(ctx, b)],
  ]);
  return { a, b, ctx, classified, snapshot: buildBaseSnapshot([a, b], classified) };
}

describe('hybrid PR-time model', () => {
  it('builds a reverse call graph and carry table from the base', async () => {
    const { snapshot } = await base();
    expect(snapshot.reverse.get('src/a.ts#helper')).toEqual(['src/a.ts#caller', 'src/b.ts#top']);
    expect(snapshot.reverse.get('src/a.ts#caller')).toEqual(['src/a.ts#K.m', 'src/b.ts#top']);
    expect(snapshot.edges).toBe(4);
    expect(snapshot.carry.get('src/b.ts#top|caller|1')?.resolution).toBe('SYNTACTIC');
  });

  it('carries unchanged sites and re-binds new ones', async () => {
    const { ctx, snapshot } = await base();
    const head = await sitesOf(
      'src/b.ts',
      `import { caller, helper } from './a';\n\nexport function top() { caller(); caller(); helper(); dyn[x](); }\n`,
    );
    const rows = hybridClassifyFile(snapshot, ctx, head);
    expect(rows.map((r) => [r.site.callee, r.via, r.resolution])).toEqual([
      ['caller', 'carry', 'SYNTACTIC'],
      ['caller', 'import', 'SYNTACTIC'],
      ['helper', 'carry', 'SYNTACTIC'],
      ['dyn[x]', null, 'UNRESOLVED'],
    ]);
  });

  it('maps diffs to innermost changed symbols, deletions and file-level changes', async () => {
    const { a } = await base();
    const head = await sitesOf(
      'src/a.ts',
      BASE_A.replace('caller(); } }', 'caller(); caller(); } }'),
    );
    const [modified] = parseDiffHunks('diff --git a/src/a.ts b/src/a.ts\n@@ -3 +3 @@\n');
    expect(changedSymbols(modified!, a, head)).toEqual(['src/a.ts#K.m']);
    expect(
      changedSymbols(
        { path: 'src/a.ts', oldPath: 'src/a.ts', status: 'added', added: [], removed: [] },
        undefined,
        a,
      ),
    ).toHaveLength(4);
    expect(
      changedSymbols(
        { path: 'src/a.ts', oldPath: 'src/a.ts', status: 'deleted', added: [], removed: [] },
        a,
        undefined,
      ),
    ).toHaveLength(4);
    expect(
      changedSymbols(
        { path: 'x.json', oldPath: 'x.json', status: 'modified', added: [[0, 0]], removed: [] },
        undefined,
        undefined,
      ),
    ).toEqual(['x.json']);
    expect(
      changedSymbols(
        { path: 'gone.ts', oldPath: 'gone.ts', status: 'deleted', added: [], removed: [] },
        undefined,
        undefined,
      ),
    ).toEqual(['gone.ts']);
  });

  it('traverses callers breadth-first with a depth cap', async () => {
    const { snapshot } = await base();
    expect(reverseBfs(snapshot.reverse, ['src/a.ts#helper'])).toEqual([
      { id: 'src/a.ts#helper', depth: 0 },
      { id: 'src/a.ts#caller', depth: 1 },
      { id: 'src/b.ts#top', depth: 1 },
      { id: 'src/a.ts#K.m', depth: 2 },
    ]);
    expect(reverseBfs(snapshot.reverse, ['src/a.ts#helper'], 1)).toHaveLength(3);
  });

  it('reverse traversal properties: deterministic, no duplicates, depth ≤ cap, monotonic in the cap', () => {
    const graph = fc
      .array(fc.tuple(fc.integer({ min: 0, max: 15 }), fc.integer({ min: 0, max: 15 })), {
        maxLength: 60,
      })
      .map((edges) => {
        const rev = new Map<string, string[]>();
        for (const [from, to] of edges) {
          const list = rev.get(`n${to}`) ?? [];
          if (!list.includes(`n${from}`)) list.push(`n${from}`);
          rev.set(`n${to}`, list.sort());
        }
        return rev;
      });
    fc.assert(
      fc.property(
        graph,
        fc.array(fc.integer({ min: 0, max: 15 }), { minLength: 1, maxLength: 3 }),
        fc.integer({ min: 1, max: 5 }),
        (rev, starts, cap) => {
          const s = starts.map((i) => `n${i}`);
          const r = reverseBfs(rev, s, cap);
          expect(reverseBfs(rev, [...s].reverse(), cap)).toEqual(r);
          expect(new Set(r.map((x) => x.id)).size).toBe(r.length);
          expect(Math.max(...r.map((x) => x.depth))).toBeLessThanOrEqual(cap);
          const wider = new Set(reverseBfs(rev, s, cap + 1).map((x) => x.id));
          for (const x of r) expect(wider.has(x.id)).toBe(true);
        },
      ),
    );
  });

  it('compares hybrid results with the full pipeline, splitting carried from fresh sites', async () => {
    const { classified } = await base();
    const truth = classified.get('src/b.ts')!;
    const hybrid = truth.map((c, i) =>
      i === 0
        ? {
            ...c,
            resolution: 'UNRESOLVED' as const,
            target: null,
            reason: 'untyped_any' as const,
            via: null,
          }
        : { ...c, via: 'carry' as const },
    );
    expect(compareToTruth(hybrid, truth)).toEqual({
      sites: 3,
      truthResolved: 2,
      sameTarget: 1,
      sameResolution: 2,
      missed: 1,
      freshSites: 1,
      freshTruthResolved: 1,
      freshSameTarget: 0,
    });
    expect(compareToTruth([], truth).sites).toBe(0);
  });

  it('measures ID survival over all and over touched declarations', async () => {
    const before = await sitesOf('src/a.ts', BASE_A);
    const after = await sitesOf(
      'src/a.ts',
      `// header\n\n${BASE_A.replace('return 1', 'return 2')}`,
    );
    expect(
      idSurvival(
        before.declarations.map((d) => d.id),
        after.declarations.map((d) => d.id),
      ),
    ).toEqual({ before: 4, survived: 4 });
    expect(idSurvival(lineIds(before), lineIds(after))).toEqual({ before: 4, survived: 0 });
    const [diff] = parseDiffHunks('diff --git a/src/a.ts b/src/a.ts\n@@ -1 +3 @@\n');
    expect(touchedSurvival(diff!, before, after)).toEqual({ before: 1, survived: 1 });
    const moved = await sitesOf('src/b2.ts', BASE_A);
    expect(touchedSurvival(diff!, before, moved)).toEqual({ before: 1, survived: 0 });
  });
});

describe('metrics and report', () => {
  it('summarises resolution counts with the in-repo denominator', async () => {
    const { a, b, classified } = await base();
    const m = summarize([a, b], [...classified.values()].flat(), 2);
    expect(m.files).toBe(4);
    expect(m.filesTooLarge).toBe(2);
    expect(m.callSites).toBe(5);
    expect(m.counts).toMatchObject({ SYNTACTIC: 4, UNRESOLVED: 1, EXTERNAL: 0 });
    expect(m.counts.byReason.computed_call).toBe(1);
    expect(m.unresolvedRate).toBe(0.2);
    expect(Object.keys(m.byShape)).toEqual(['computed', 'identifier']);
    expect(m.byFileClass.source.total).toBe(5);
    expect(m.byFileClass.test.total).toBe(0);
    expect(summarize([], []).unresolvedRate).toBe(0);
  });

  it('splits counts into product code and test files', async () => {
    const t = await sitesOf('src/__tests__/x.ts', 'function f(p: any) { p(); g(); }');
    const u = await sitesOf('src/y.spec.tsx', 'function h() { k(); }');
    const ctx: ClassifyContext = {
      scip: null,
      modules: createModuleResolver({ files: [t.path, u.path] }),
      files: new Map([
        [t.path, t],
        [u.path, u],
      ]),
    };
    const m = summarize([t, u], [...classifyFile(ctx, t), ...classifyFile(ctx, u)]);
    expect(m.byFileClass.source.total).toBe(0);
    expect(m.byFileClass.test.total).toBe(3);
    expect(unresolvedRateOf(m.byFileClass.test)).toBe(1);
    expect(unresolvedRateOf(emptyCounts())).toBe(0);
    expect(isTestPath('a/b.test.ts')).toBe(true);
    expect(isTestPath('a/__tests__/b.ts')).toBe(true);
    expect(isTestPath('a/b.spec.mjs')).toBe(true);
    expect(isTestPath('a/testing.ts')).toBe(false);
  });

  it('ranks the roots of UNRESOLVED sites', async () => {
    const s = await sitesOf(
      'src/r.ts',
      'function f(p: any) { p.a(); p.b(); q.c(); obj[k](); }\nclass C { m() { this.store.get(); } }',
    );
    const ctx: ClassifyContext = {
      scip: null,
      modules: createModuleResolver({ files: ['src/r.ts'] }),
      files: new Map([['src/r.ts', s]]),
    };
    const rows = classifyFile(ctx, s);
    expect(topUnresolvedRoots(rows)).toEqual([
      { root: 'p', count: 2 },
      { root: 'obj', count: 1 },
      { root: 'q', count: 1 },
      { root: 'this.store', count: 1 },
    ]);
    expect(topUnresolvedRoots(rows, 1)).toHaveLength(1);
  });

  it('applies the ADR decision rule, percentiles and locale-free number formatting', () => {
    expect(verdictFor(0.15)).toBe('proceed');
    expect(verdictFor(0.2)).toBe('proceed-with-mitigations');
    expect(verdictFor(0.31)).toBe('stop-and-ask');
    expect(percentile([5, 1, 4, 2, 3], 50)).toBe(3);
    expect(percentile([5, 1, 4, 2, 3], 95)).toBe(5);
    expect(percentile([], 95)).toBe(0);
    expect(int(1234567)).toBe('1,234,567');
    expect(int(12)).toBe('12');
  });

  it('renders a markdown report with consistent denominators and per-mode pooling', async () => {
    const { a, b, classified } = await base();
    const metrics = summarize([a, b], [...classified.values()].flat());
    const pr: PrSample = {
      number: 7,
      sha: 'c'.repeat(40),
      parent: 'd'.repeat(40),
      stalenessCommits: 3,
      changedFiles: 2,
      changedSourceFiles: 1,
      linesChanged: 9,
      timings: {
        readMs: 1,
        parseMs: 2,
        resolveMs: 3,
        changedSymbolsMs: 1,
        traverseMs: 4,
        totalMs: 11,
      },
      sites: 5,
      carried: 3,
      resolvedFresh: 1,
      external: 1,
      unresolved: 1,
      changedSymbols: 1,
      reached: 3,
      maxDepthReached: 2,
      idSurvival: { before: 4, survived: 4 },
      touchedIdSurvival: { before: 2, survived: 2 },
      lineIdSurvival: { before: 4, survived: 1 },
    };
    const result: RepoSpikeResult = {
      repo: 'demo',
      url: 'https://example.com/demo',
      pinned: 'a'.repeat(40),
      baseCommit: 'b'.repeat(40),
      index: {
        mode: 'no-deps',
        ok: true,
        exitCode: 0,
        durationMs: 12_345,
        peakRssMb: 512,
        indexBytes: 2_000_000,
        documents: 2,
        projects: 3,
        install: { ok: true, durationMs: 900, note: null },
        note: null,
      },
      parse: { durationMs: 50, files: 2, bytes: 300 },
      scipCoverage: { files: 2, covered: 1 },
      classifyMs: 5,
      snapshotTotalMs: 13_000,
      runnerPeakRssMb: 1500,
      metrics,
      baseGraph: { nodesWithCallers: 2, edges: 4, buildMs: 1 },
      examples: [
        { path: 'src/b.ts', line: 1, shape: 'computed', name: null, reason: 'computed_call' },
      ],
      prs: [pr],
      accuracy: [
        {
          pr: 7,
          sites: 4,
          truthResolved: 3,
          sameTarget: 3,
          sameResolution: 4,
          missed: 0,
          freshSites: 1,
          freshTruthResolved: 1,
          freshSameTarget: 1,
          headIndexMs: 1500,
        },
      ],
    };
    expect(prUnresolvedRate([pr])).toBe(0.25);
    const md = renderRepoSection(result);
    expect(md).toContain('### demo — no-deps');
    expect(md).toContain('**UNRESOLVED** | **1 (20.0% of in-repo)**');
    expect(md).toContain('1 of 2 parsed files (50.0%)');
    expect(md).toContain('UNRESOLVED 25.0% of in-repo');
    expect(md).toContain('| #7 |');
    expect(md).toContain('Fresh (not carried) same target');
    expect(md).toContain('| `src/b.ts:2` | computed | — | computed_call |');
    expect(md).toContain('runner peak RSS 1,500 MB');
    expect(
      renderRepoSection({ ...result, topUnresolvedRoots: [{ root: 'prisma', count: 3 }] }),
    ).toContain('`prisma` 3');
    expect(renderSummaryTable([result])).toContain('proceed-with-mitigations');
    const withDeps = {
      ...result,
      index: { ...result.index, mode: 'with-deps' as const },
      metrics: { ...metrics, counts: { ...metrics.counts, UNRESOLVED: 0 } },
    };
    expect(pooledUnresolvedRate([result, withDeps], 'no-deps')).toBe(0.2);
    expect(pooledUnresolvedRate([result, withDeps], 'with-deps')).toBe(0);
    expect(pooledUnresolvedRate([], 'no-deps')).toBe(0);
    expect(pooledUnresolvedRate([result, withDeps], 'no-deps', 'source')).toBe(0.2);
    expect(renderSummaryTable([result])).toContain('| **20.0%** | 20.0% |');
    expect(md).toContain('UNRESOLVED by file class | product code 20.0% (1 of 5)');
    const failed = renderRepoSection({
      ...result,
      index: { ...result.index, ok: false, note: 'OOM', install: null },
      prs: [],
      accuracy: [],
      examples: [],
    });
    expect(failed).toContain('failed (OOM) — not used');
  });
});
