import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  normalizeSnapshot,
  type GraphEdge,
  type GraphSnapshot,
  type GraphSymbol,
} from '@ahal/core-graph';

import {
  computeImpact,
  findChanges,
  mapRenamed,
  parseUnifiedDiff,
  toAffectedItems,
  type DiffFile,
} from '../src/index.js';

const sym = (
  file: string,
  name: string,
  lineStart: number,
  lineEnd: number,
  extra: Partial<GraphSymbol> = {},
): GraphSymbol => ({
  id: name === '' ? file : `${file}#${name}`,
  name: name === '' ? file : name,
  kind: name === '' ? 'file' : 'function',
  file,
  lineStart,
  lineEnd,
  isExported: false,
  isTest: false,
  ...extra,
});

const edge = (
  src: string,
  dst: string | null,
  line = 1,
  extra: Partial<GraphEdge> = {},
): GraphEdge => ({
  src,
  dst,
  kind: 'call',
  resolution: dst === null ? 'UNRESOLVED' : 'SYNTACTIC',
  reason: dst === null ? 'computed_call' : null,
  line,
  ...extra,
});

const graph = (symbols: GraphSymbol[], edges: GraphEdge[], sha = 'x'): GraphSnapshot =>
  normalizeSnapshot(sha, symbols, edges);

const diffOf = (...hunks: string[]): DiffFile[] => parseUnifiedDiff(`${hunks.join('\n')}\n`);
const modify = (file: string, ...ranges: string[]) =>
  [`diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`, ...ranges].join('\n');

const rep = (n: number, line: string): string[] => Array.from({ length: n }, () => line);

const FILES = [
  sym('a.ts', '', 1, 40),
  sym('a.ts', 'Service', 1, 30, { kind: 'class' }),
  sym('a.ts', 'Service.run', 5, 12, { kind: 'method' }),
  sym('a.ts', 'Service.stop', 14, 20, { kind: 'method' }),
  sym('b.ts', '', 1, 20),
  sym('b.ts', 'handler', 3, 10),
  sym('c.ts', '', 1, 20),
  sym('c.ts', 'route', 2, 8, { kind: 'route' }),
];
const EDGES = [
  edge('b.ts#handler', 'a.ts#Service.run', 6),
  edge('c.ts#route', 'b.ts#handler', 4, { kind: 'route' }),
  edge('b.ts#handler', null, 7),
];

describe('findChanges', () => {
  const base = graph(FILES, EDGES);

  it('picks the innermost symbol per changed line', () => {
    const inMethod = findChanges(base, base, diffOf(modify('a.ts', '@@ -6 +6 @@', '-x', '+y')));
    expect(inMethod.changes).toEqual([{ symbolId: 'a.ts#Service.run', change: 'modified' }]);
    const inHeader = findChanges(base, base, diffOf(modify('a.ts', '@@ -2 +2 @@', '-x', '+y')));
    expect(inHeader.changes).toEqual([{ symbolId: 'a.ts#Service', change: 'modified' }]);
    const moduleLevel = findChanges(
      base,
      base,
      diffOf(modify('a.ts', '@@ -35 +35 @@', '-x', '+y')),
    );
    expect(moduleLevel.changes).toEqual([{ symbolId: 'a.ts', change: 'modified' }]);
  });

  it('attributes a pure deletion to the symbol it happened inside', () => {
    const inside = findChanges(base, base, diffOf(modify('a.ts', '@@ -8,2 +7,0 @@', '-x', '-y')));
    expect(inside.changes.map((c) => c.symbolId)).toEqual(['a.ts#Service.run']);
    const atStart = findChanges(base, base, diffOf(modify('a.ts', '@@ -1 +0,0 @@', '-x')));
    // The removed line was inside the class (modified); the position itself is module-level (file).
    expect(atStart.changes.map((c) => c.symbolId)).toEqual(['a.ts', 'a.ts#Service']);
  });

  it('marks symbols that exist only in base as deleted and ones only in head as added', () => {
    const head = graph(
      [...FILES.filter((s) => s.id !== 'a.ts#Service.stop'), sym('a.ts', 'Service.pause', 14, 20)],
      EDGES,
    );
    const found = findChanges(
      base,
      head,
      diffOf(modify('a.ts', '@@ -14,7 +14,7 @@', ...rep(7, '-x'), ...rep(7, '+y'))),
    );
    expect(found.changes).toEqual([
      { symbolId: 'a.ts#Service.pause', change: 'added' },
      { symbolId: 'a.ts#Service.stop', change: 'deleted' },
    ]);
  });

  it('handles added, deleted and renamed files', () => {
    const head = graph(
      [...FILES.filter((s) => s.file !== 'c.ts'), sym('n.ts', '', 1, 3), sym('n.ts', 'f', 1, 3)],
      [],
    );
    const found = findChanges(
      base,
      head,
      diffOf(
        'diff --git a/n.ts b/n.ts\nnew file mode 100644\n--- /dev/null\n+++ b/n.ts\n@@ -0,0 +1,3 @@\n+1\n+2\n+3',
        'diff --git a/c.ts b/c.ts\ndeleted file mode 100644\n--- a/c.ts\n+++ /dev/null\n@@ -1,20 +0,0 @@\n-x',
      ),
    );
    expect(found.changes.map((c) => `${c.symbolId}:${c.change}`)).toEqual([
      'c.ts:deleted',
      'c.ts#route:deleted',
      'n.ts:added',
      'n.ts#f:added',
    ]);
  });

  it('maps renamed files by path prefix and ignores a pure rename', () => {
    expect(mapRenamed('a.ts#X.y', 'a.ts', 'lib/a.ts')).toBe('lib/a.ts#X.y');
    expect(mapRenamed('a.ts', 'a.ts', 'lib/a.ts')).toBe('lib/a.ts');
    expect(mapRenamed('other.ts#X', 'a.ts', 'lib/a.ts')).toBe('other.ts#X');
    const head = graph(
      FILES.map((s) =>
        s.file === 'a.ts'
          ? { ...s, file: 'lib/a.ts', id: mapRenamed(s.id, 'a.ts', 'lib/a.ts') }
          : s,
      ),
      [],
    );
    const pure = findChanges(
      base,
      head,
      diffOf(
        'diff --git a/a.ts b/lib/a.ts\nsimilarity index 100%\nrename from a.ts\nrename to lib/a.ts',
      ),
    );
    expect(pure.changes).toEqual([]);
    const edited = findChanges(
      base,
      head,
      diffOf(
        'diff --git a/a.ts b/lib/a.ts\nsimilarity index 90%\nrename from a.ts\nrename to lib/a.ts\n--- a/a.ts\n+++ b/lib/a.ts\n@@ -6 +6 @@\n-x\n+y',
      ),
    );
    expect(edited.changes).toEqual([{ symbolId: 'lib/a.ts#Service.run', change: 'modified' }]);
  });

  it('counts binary files and ignores them', () => {
    const found = findChanges(
      base,
      base,
      diffOf('diff --git a/x.png b/x.png\nBinary files a/x.png and b/x.png differ'),
    );
    expect(found).toMatchObject({ changes: [], binaryFiles: 1 });
  });
});

describe('computeImpact', () => {
  const base = graph(FILES, EDGES);

  it('walks dependents outward with evidence and reports unresolved references nearby', () => {
    const r = computeImpact({
      base,
      head: base,
      diff: diffOf(modify('a.ts', '@@ -6 +6 @@', '-x', '+y')),
    });
    expect(r.changed.map((i) => [i.symbolId, i.change])).toEqual([
      ['a.ts#Service.run', 'modified'],
    ]);
    expect(r.affected.map((i) => [i.symbolId, i.depth, i.kind])).toEqual([
      ['b.ts#handler', 1, 'function'],
      ['c.ts#route', 2, 'route'],
    ]);
    const route = r.affected[1]!;
    expect(route.isPublicSurface).toBe(true);
    expect(route.evidence).toEqual([
      {
        edgeKind: 'call',
        resolution: 'SYNTACTIC',
        from: { symbol: 'b.ts#handler', file: 'b.ts', line: 6 },
        to: { symbol: 'a.ts#Service.run', file: 'a.ts', line: 5 },
      },
      {
        edgeKind: 'route',
        resolution: 'SYNTACTIC',
        from: { symbol: 'c.ts#route', file: 'c.ts', line: 4 },
        to: { symbol: 'b.ts#handler', file: 'b.ts', line: 3 },
      },
    ]);
    expect(r.unresolved).toMatchObject({
      count: 1,
      byReason: { computed_call: 1, dynamic_import: 0 },
      samples: [{ symbol: 'b.ts#handler', file: 'b.ts', line: 7, reason: 'computed_call' }],
    });
    expect(r.stats).toMatchObject({ changedSymbols: 1, affectedSymbols: 2, maxDepthReached: 2 });
  });

  it('finds dependents of a deleted symbol through the base graph', () => {
    const head = graph(
      FILES.filter((s) => s.id !== 'a.ts#Service.run'),
      EDGES.filter((e) => e.dst !== 'a.ts#Service.run').concat(edge('b.ts#handler', null, 6)),
    );
    const r = computeImpact({
      base,
      head,
      diff: diffOf(modify('a.ts', '@@ -5,8 +4,0 @@', ...rep(8, '-x'))),
    });
    expect(r.changed.map((i) => [i.symbolId, i.change])).toContainEqual([
      'a.ts#Service.run',
      'deleted',
    ]);
    expect(r.affected.map((i) => i.symbolId)).toEqual(['b.ts#handler', 'c.ts#route']);
  });

  it('reports an importer the PR did not update after a pure rename', () => {
    // a.ts moves to moved.ts with no content change; b.ts still points at the old path.
    const moved = (id: string) => id.replace(/^a\.ts/, 'moved.ts');
    const head = graph(
      FILES.map((s) => (s.file === 'a.ts' ? { ...s, id: moved(s.id), file: 'moved.ts' } : s)),
      EDGES.filter((e) => e.dst !== 'a.ts#Service.run').concat(edge('b.ts#handler', null, 6)),
    );
    const r = computeImpact({
      base,
      head,
      diff: diffOf(
        'diff --git a/a.ts b/moved.ts\nsimilarity index 100%\nrename from a.ts\nrename to moved.ts',
      ),
    });
    expect(r.changed).toEqual([]);
    expect(r.affected.map((i) => [i.symbolId, i.depth])).toEqual([
      ['b.ts#handler', 1],
      ['c.ts#route', 2],
    ]);
  });

  it('drops dependents that were themselves deleted', () => {
    const head = graph(
      FILES.filter((s) => !s.id.startsWith('b.ts#')),
      [],
    );
    const r = computeImpact({
      base,
      head,
      diff: diffOf(
        modify('a.ts', '@@ -5,8 +4,0 @@', ...rep(8, '-x')),
        'diff --git a/b.ts b/b.ts\n--- a/b.ts\n+++ b/b.ts\n@@ -3,8 +2,0 @@\n-x',
      ),
    });
    expect(r.affected.map((i) => i.symbolId)).not.toContain('b.ts#handler');
  });

  it('treats a changed file as a seed for dependents of the whole module', () => {
    const files = [...FILES, sym('d.ts', '', 1, 5), sym('d.ts', 'lazy', 1, 5)];
    const g = graph(files, [...EDGES, edge('d.ts#lazy', 'a.ts', 2, { kind: 'import' })]);
    const r = computeImpact({
      base: g,
      head: g,
      diff: diffOf(modify('a.ts', '@@ -6 +6 @@', '-x', '+y')),
    });
    expect(r.changed.map((i) => i.symbolId)).toEqual(['a.ts#Service.run']);
    expect(r.affected.map((i) => i.symbolId)).toContain('d.ts#lazy');
  });

  it('flags exported symbols of entry files as public surface', () => {
    const files = FILES.map((s) => (s.id === 'b.ts#handler' ? { ...s, isExported: true } : s));
    const g = graph(files, EDGES);
    const r = computeImpact({
      base: g,
      head: g,
      diff: diffOf(modify('a.ts', '@@ -6 +6 @@', '-x', '+y')),
      options: { publicEntryFiles: new Set(['b.ts']) },
    });
    expect(r.affected.find((i) => i.symbolId === 'b.ts#handler')?.isPublicSurface).toBe(true);
  });

  it('caps depth and rejects invalid caps', () => {
    const r = computeImpact({
      base,
      head: base,
      diff: diffOf(modify('a.ts', '@@ -6 +6 @@', '-x', '+y')),
      options: { maxDepth: 1 },
    });
    expect(r.affected.map((i) => i.symbolId)).toEqual(['b.ts#handler']);
    expect(() => computeImpact({ base, head: base, diff: [], options: { maxDepth: 0 } })).toThrow(
      RangeError,
    );
  });

  it('keeps result bytes identical across runs and input order', () => {
    const diff = diffOf(modify('a.ts', '@@ -6 +6 @@', '-x', '+y'));
    const shuffled = graph([...FILES].reverse(), [...EDGES].reverse());
    const a = JSON.stringify(computeImpact({ base, head: base, diff }));
    expect(JSON.stringify(computeImpact({ base: shuffled, head: shuffled, diff }))).toBe(a);
    expect(JSON.stringify(computeImpact({ base, head: base, diff }))).toBe(a);
  });

  it('maps to contract items with ranks, URLs and item IDs supplied by the caller', () => {
    const r = computeImpact({
      base,
      head: base,
      diff: diffOf(modify('a.ts', '@@ -6 +6 @@', '-x', '+y')),
    });
    const items = toAffectedItems(r, {
      itemId: (id) => `item_${id.replace(/[^A-Za-z0-9]/g, '_')}`,
      blobUrl: (file, line) => `https://github.com/o/r/blob/abc/${file}#L${line}`,
    });
    expect(items.map((i) => [i.rank, i.depth, i.isChanged, i.source])).toEqual([
      [1, 0, true, 'STATIC'],
      [2, 1, false, 'STATIC'],
      [3, 2, false, 'STATIC'],
    ]);
    expect(items[2]!.evidence[1]!.to.url).toBe('https://github.com/o/r/blob/abc/b.ts#L3');
    expect(items[0]!.evidence).toEqual([]);
    expect(items[0]!.dismissed).toBeNull();
  });
});

describe('computeImpact properties', () => {
  const ids = Array.from({ length: 10 }, (_, i) => `f${i}.ts#s`);
  const graphs = fc.array(fc.tuple(fc.nat(9), fc.nat(9)), { maxLength: 40 }).map((pairs) => ({
    symbols: ids.map((_, i) => sym(`f${i}.ts`, 's', 1, 5)),
    edges: pairs.filter(([a, b]) => a !== b).map(([a, b]) => edge(ids[a]!, ids[b]!, 2)),
  }));
  const run = (
    g: { symbols: GraphSymbol[]; edges: GraphEdge[] },
    changed: number,
    maxDepth: number,
  ) => {
    const snap = graph(g.symbols, g.edges);
    return computeImpact({
      base: snap,
      head: snap,
      diff: diffOf(modify(`f${changed}.ts`, '@@ -2 +2 @@', '-x', '+y')),
      options: { maxDepth },
    });
  };

  it('has no duplicate items, depth ≤ 6, and a larger cap never removes items', () => {
    fc.assert(
      fc.property(graphs, fc.nat(9), fc.integer({ min: 1, max: 5 }), (g, changed, cap) => {
        const small = run(g, changed, cap);
        const large = run(g, changed, cap + 1);
        const idsOf = (r: ReturnType<typeof run>) =>
          [...r.changed, ...r.affected].map((i) => i.symbolId);
        expect(new Set(idsOf(small)).size).toBe(idsOf(small).length);
        expect(
          Math.max(0, ...[...large.changed, ...large.affected].map((i) => i.depth)),
        ).toBeLessThanOrEqual(6);
        for (const id of idsOf(small)) expect(idsOf(large)).toContain(id);
        for (const item of small.affected) expect(item.evidence.length).toBe(item.depth);
      }),
    );
  });
});
