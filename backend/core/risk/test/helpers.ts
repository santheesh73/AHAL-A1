import type { GraphEdge, GraphSnapshot, GraphSymbol } from '@ahal/core-graph';
import { normalizeSnapshot } from '@ahal/core-graph';
import type { DiffFile } from '@ahal/core-impact';

export const sym = (id: string, over: Partial<GraphSymbol> = {}): GraphSymbol => {
  const file = id.split('#')[0]!;
  return {
    id,
    name: id.includes('#') ? id.split('#')[1]! : file,
    kind: id.includes('#') ? 'function' : 'file',
    file,
    lineStart: 1,
    lineEnd: 3,
    isExported: true,
    isTest: /\.test\.ts/.test(file),
    ...over,
  };
};

export const call = (src: string, dst: string, line = 2): GraphEdge => ({
  src,
  dst,
  kind: 'call',
  resolution: 'SYNTACTIC',
  reason: null,
  line,
});

export const unresolved = (src: string, line = 2): GraphEdge => ({
  src,
  dst: null,
  kind: 'call',
  resolution: 'UNRESOLVED',
  reason: 'computed_call',
  line,
});

export const snap = (symbols: GraphSymbol[], edges: GraphEdge[], sha = 'x'): GraphSnapshot =>
  normalizeSnapshot(sha, symbols, edges);

export const modified = (path: string, added: [number, number][] = [[2, 2]]): DiffFile => ({
  path,
  oldPath: path,
  status: 'modified',
  binary: false,
  similarity: null,
  added,
  removed: added,
  boundaries: [],
});
