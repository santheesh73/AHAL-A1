import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  MAX_SEARCH_DEPTH,
  MAX_TRAVERSAL_DEPTH,
  applyDelta,
  buildReverseIndex,
  canonicalJson,
  compareEdges,
  diffGraphs,
  inheritanceNeighbours,
  isEmptyDelta,
  normalizeDelta,
  normalizeSnapshot,
  replaceFiles,
  reverseTraverse,
  type GraphEdge,
  type GraphSnapshot,
  type GraphSymbol,
} from './index.js';

const sym = (id: string, over: Partial<GraphSymbol> = {}): GraphSymbol => ({
  id,
  name: id.split('#').pop() ?? id,
  kind: 'function',
  file: id.split('#')[0] ?? id,
  lineStart: 1,
  lineEnd: 3,
  isExported: false,
  isTest: false,
  ...over,
});
const edge = (src: string, dst: string | null, over: Partial<GraphEdge> = {}): GraphEdge => ({
  src,
  dst,
  kind: 'call',
  resolution: dst === null ? 'UNRESOLVED' : 'SEMANTIC',
  reason: dst === null ? 'computed_call' : null,
  line: 1,
  ...over,
});

describe('canonicalJson', () => {
  it('sorts keys, drops undefined and has no whitespace', () => {
    expect(canonicalJson({ b: 1, a: [2, { d: 1, c: undefined }], z: null })).toBe(
      '{"a":[2,{"d":1}],"b":1,"z":null}',
    );
    expect(canonicalJson([undefined])).toBe('[null]');
  });
  it('rejects values JSON cannot represent', () => {
    expect(() => canonicalJson(Number.NaN)).toThrow(TypeError);
    expect(() => canonicalJson(() => 1)).toThrow(TypeError);
  });
  it('is invariant under key order', () => {
    fc.assert(
      fc.property(fc.dictionary(fc.string(), fc.integer()), (o) => {
        const reversed = Object.fromEntries(Object.entries(o).reverse());
        expect(canonicalJson(reversed)).toBe(canonicalJson(o));
      }),
    );
  });
});

describe('normalizeSnapshot', () => {
  it('sorts and de-duplicates', () => {
    const s = normalizeSnapshot(
      'c1',
      [sym('b.ts#b'), sym('a.ts#a'), sym('a.ts#a', { lineEnd: 9 })],
      [edge('b.ts#b', 'a.ts#a'), edge('b.ts#b', 'a.ts#a'), edge('a.ts#a', 'b.ts#b')],
    );
    expect(s.symbols.map((x) => x.id)).toEqual(['a.ts#a', 'b.ts#b']);
    expect(s.symbols[0]?.lineEnd).toBe(9);
    expect(s.edges.map((e) => e.src)).toEqual(['a.ts#a', 'b.ts#b']);
  });
});

describe('reverseTraverse', () => {
  // main → mid → leaf, other → leaf, loop: a ↔ b ; unresolved from main
  const graph = normalizeSnapshot(
    'c',
    ['leaf', 'mid', 'main', 'other', 'a', 'b'].map((n) => sym(`f.ts#${n}`)),
    [
      edge('f.ts#mid', 'f.ts#leaf', { line: 4 }),
      edge('f.ts#main', 'f.ts#mid', { line: 8 }),
      edge('f.ts#other', 'f.ts#leaf', { line: 12 }),
      edge('f.ts#a', 'f.ts#b'),
      edge('f.ts#b', 'f.ts#a'),
      edge('f.ts#main', null, { reason: 'dynamic_import' }),
    ],
  );

  it('walks dependents breadth first with the shortest evidence path', () => {
    const r = reverseTraverse(graph, ['f.ts#leaf']);
    expect(r.hits.map((h) => [h.symbolId, h.depth])).toEqual([
      ['f.ts#leaf', 0],
      ['f.ts#mid', 1],
      ['f.ts#other', 1],
      ['f.ts#main', 2],
    ]);
    const main = r.hits.find((h) => h.symbolId === 'f.ts#main')!;
    expect(main.path.map((e) => [e.src, e.dst])).toEqual([
      ['f.ts#mid', 'f.ts#leaf'],
      ['f.ts#main', 'f.ts#mid'],
    ]);
  });

  it('reports unresolved edges near the change but never follows them', () => {
    const r = reverseTraverse(graph, ['f.ts#leaf']);
    expect(r.unresolvedNearby).toEqual([edge('f.ts#main', null, { reason: 'dynamic_import' })]);
    expect(r.hits.some((h) => h.symbolId.includes('null'))).toBe(false);
  });

  it('terminates on cycles, caps depth and accepts a prebuilt index', () => {
    const r = reverseTraverse(buildReverseIndex(graph.edges), ['f.ts#a']);
    expect(r.hits.map((h) => h.symbolId)).toEqual(['f.ts#a', 'f.ts#b']);
    expect(reverseTraverse(graph, ['f.ts#leaf'], { maxDepth: 1 }).hits).toHaveLength(3);
    expect(reverseTraverse(graph, []).hits).toEqual([]);
    expect(reverseTraverse(graph, ['gone.ts#x']).hits).toEqual([
      { symbolId: 'gone.ts#x', depth: 0, path: [] },
    ]);
  });

  it('rejects an invalid depth cap', () => {
    for (const maxDepth of [0, 11, 1.5, Number.NaN])
      expect(() => reverseTraverse(graph, [], { maxDepth })).toThrow(RangeError);
  });

  it('follows chains up to the search cap of 10 (test selection), 6 by default', () => {
    const chain = Array.from({ length: 12 }, (_, i) => `c.ts#n${String(i).padStart(2, '0')}`);
    const edges = chain.slice(1).map((src, i) => ({
      src,
      dst: chain[i]!,
      kind: 'call' as const,
      resolution: 'SYNTACTIC' as const,
      reason: null,
      line: 1,
    }));
    const g = { commitSha: 'x', symbols: [], edges };
    const deepest = (o?: { maxDepth: number }) =>
      Math.max(...reverseTraverse(g, [chain[0]!], o).hits.map((h) => h.depth));
    expect(deepest()).toBe(MAX_TRAVERSAL_DEPTH);
    expect(deepest({ maxDepth: MAX_SEARCH_DEPTH })).toBe(10);
  });
});

const ids = Array.from({ length: 12 }, (_, i) => `f${i % 3}.ts#s${i}`);
const arbSymbol = fc
  .record({
    id: fc.constantFrom(...ids),
    isExported: fc.boolean(),
    lineEnd: fc.integer({ min: 1, max: 40 }),
  })
  .map(({ id, isExported, lineEnd }) => sym(id, { isExported, lineEnd }));
const arbEdge = fc
  .record({
    src: fc.constantFrom(...ids),
    dst: fc.option(fc.constantFrom(...ids), { nil: null }),
    kind: fc.constantFrom('call', 'import', 'render', 'route' as const),
    line: fc.integer({ min: 1, max: 30 }),
  })
  .filter((e) => e.src !== e.dst)
  .map((e) => edge(e.src, e.dst, { kind: e.kind, line: e.line }));
const arbSnapshot = (commit: string) =>
  fc
    .record({
      symbols: fc.array(arbSymbol, { maxLength: 14 }),
      edges: fc.array(arbEdge, { maxLength: 40 }),
    })
    .map(({ symbols, edges }) => normalizeSnapshot(commit, symbols, edges));

describe('traversal properties', () => {
  const arbChanged = fc.array(fc.constantFrom(...ids), { maxLength: 4 });

  it('is deterministic under any ordering of edges and seeds', () => {
    fc.assert(
      fc.property(
        arbSnapshot('c'),
        arbChanged,
        fc.integer({ min: 1, max: 6 }),
        (g, changed, maxDepth) => {
          const shuffled: GraphSnapshot = { ...g, edges: [...g.edges].reverse() };
          const a = reverseTraverse(g, changed, { maxDepth });
          const b = reverseTraverse(shuffled, [...changed].reverse(), { maxDepth });
          expect(canonicalJson(b)).toBe(canonicalJson(a));
        },
      ),
    );
  });

  it('has no duplicate nodes, valid paths and depth ≤ cap', () => {
    fc.assert(
      fc.property(
        arbSnapshot('c'),
        arbChanged,
        fc.integer({ min: 1, max: 6 }),
        (g, changed, maxDepth) => {
          const { hits } = reverseTraverse(g, changed, { maxDepth });
          expect(new Set(hits.map((h) => h.symbolId)).size).toBe(hits.length);
          const seeds = new Set(changed);
          for (const h of hits) {
            expect(h.depth).toBeLessThanOrEqual(maxDepth);
            expect(h.depth).toBeLessThanOrEqual(MAX_TRAVERSAL_DEPTH);
            expect(h.path).toHaveLength(h.depth);
            if (h.depth === 0) expect(seeds.has(h.symbolId)).toBe(true);
            h.path.forEach((e, i) => {
              expect(e.dst).not.toBeNull();
              if (i === 0) expect(seeds.has(e.dst!)).toBe(true);
              else expect(e.dst).toBe(h.path[i - 1]!.src);
            });
            if (h.depth > 0) expect(h.path[h.depth - 1]!.src).toBe(h.symbolId);
          }
          for (let i = 1; i < hits.length; i++)
            expect(hits[i]!.depth).toBeGreaterThanOrEqual(hits[i - 1]!.depth);
        },
      ),
    );
  });

  it('never removes nodes when the depth cap grows, and keeps their depth', () => {
    fc.assert(
      fc.property(arbSnapshot('c'), arbChanged, (g, changed) => {
        let previous = new Map<string, number>();
        for (let cap = 1; cap <= MAX_TRAVERSAL_DEPTH; cap++) {
          const now = new Map(
            reverseTraverse(g, changed, { maxDepth: cap }).hits.map((h) => [h.symbolId, h.depth]),
          );
          for (const [id, depth] of previous) expect(now.get(id)).toBe(depth);
          previous = now;
        }
      }),
    );
  });
});

describe('deltas', () => {
  it('round-trips: applyDelta(base, diffGraphs(base, next)) equals next byte for byte', () => {
    fc.assert(
      fc.property(arbSnapshot('base'), arbSnapshot('next'), (base, next) => {
        const delta = diffGraphs(base, next);
        const rebuilt = applyDelta(base, delta, 'next');
        expect(canonicalJson(rebuilt)).toBe(canonicalJson(next));
        expect(canonicalJson(normalizeDelta(delta))).toBe(
          canonicalJson(normalizeDelta(diffGraphs(base, next))),
        );
      }),
    );
  });

  it('an identical graph has an empty delta; attribute changes are updates', () => {
    const base = normalizeSnapshot('a', [sym('a.ts#x'), sym('a.ts#y')], [edge('a.ts#x', 'a.ts#y')]);
    expect(isEmptyDelta(diffGraphs(base, { ...base, commitSha: 'b' }))).toBe(true);
    const next = normalizeSnapshot(
      'b',
      [sym('a.ts#x', { lineEnd: 20 }), sym('a.ts#z')],
      [edge('a.ts#x', 'a.ts#z')],
    );
    const d = diffGraphs(base, next);
    expect(d.updatedSymbols.map((s) => s.id)).toEqual(['a.ts#x']);
    expect(d.addedSymbols.map((s) => s.id)).toEqual(['a.ts#z']);
    expect(d.removedSymbols).toEqual(['a.ts#y']);
    expect(d.removedEdges).toHaveLength(1);
    expect([...d.addedEdges].sort(compareEdges)).toHaveLength(1);
  });
});

describe('replaceFiles', () => {
  const e = (src: string, dst: string): GraphEdge => ({
    src,
    dst,
    kind: 'call',
    resolution: 'SYNTACTIC',
    reason: null,
    line: 1,
  });
  const base = normalizeSnapshot(
    'base',
    [sym('a.ts#a'), sym('b.ts#b'), sym('c.ts#c')],
    [e('a.ts#a', 'b.ts#b'), e('b.ts#b', 'c.ts#c'), e('c.ts#c', 'a.ts#a')],
  );

  it('drops what the replaced files contributed and keeps everything else', () => {
    const next = replaceFiles(
      base,
      new Set(['b.ts']),
      { symbols: [sym('b.ts#b2')], edges: [e('b.ts#b2', 'c.ts#c')] },
      'head',
    );
    expect(next.commitSha).toBe('head');
    expect(next.symbols.map((s) => s.id)).toEqual(['a.ts#a', 'b.ts#b2', 'c.ts#c']);
    // a → b dangles (kept, never traversed to); b's own edges were replaced.
    expect(next.edges.map((x) => `${x.src}->${x.dst}`)).toEqual([
      'a.ts#a->b.ts#b',
      'b.ts#b2->c.ts#c',
      'c.ts#c->a.ts#a',
    ]);
  });

  it('is the identity when the replacement is the original fragment', () => {
    const same = replaceFiles(
      base,
      new Set(['a.ts']),
      {
        symbols: base.symbols.filter((s) => s.file === 'a.ts'),
        edges: base.edges.filter((x) => x.src.startsWith('a.ts')),
      },
      'base',
    );
    expect(canonicalJson(same)).toBe(canonicalJson(base));
  });
});

describe('inheritanceNeighbours', () => {
  const symbols = [
    sym('repo.ts#Repo', { kind: 'export' }),
    sym('sql.ts#SqlRepo', { kind: 'class' }),
    sym('mem.ts#MemRepo', { kind: 'class' }),
    sym('other.ts#Other', { kind: 'class' }),
    sym('other.ts#run', { kind: 'function' }),
  ];
  const snapshot = normalizeSnapshot('s', symbols, [
    edge('sql.ts#SqlRepo', 'repo.ts#Repo'),
    edge('mem.ts#MemRepo', 'repo.ts#Repo'),
    edge('other.ts#run', 'repo.ts#Repo'), // a function using the type is not inheritance
    edge('sql.ts#SqlRepo', null),
  ]);

  it('follows a hierarchy in both directions and through its siblings', () => {
    expect([...inheritanceNeighbours(snapshot, new Set(['sql.ts']))].sort()).toEqual([
      'mem.ts',
      'repo.ts',
    ]);
    expect([...inheritanceNeighbours(snapshot, new Set(['repo.ts']))].sort()).toEqual([
      'mem.ts',
      'sql.ts',
    ]);
  });

  it('ignores files outside any hierarchy and returns nothing for unrelated seeds', () => {
    expect(inheritanceNeighbours(snapshot, new Set(['other.ts'])).size).toBe(0);
    expect(inheritanceNeighbours(snapshot, new Set()).size).toBe(0);
  });
});
