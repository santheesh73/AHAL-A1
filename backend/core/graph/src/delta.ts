// Snapshot deltas: `applyDelta(base, diffGraphs(base, next))` reproduces `next` byte for byte.
import { canonicalJson } from './canonical.js';
import {
  compareEdges,
  compareSymbols,
  edgeKey,
  normalizeSnapshot,
  type GraphDelta,
  type GraphEdge,
  type GraphSnapshot,
  type GraphSymbol,
} from './model.js';

const same = (a: GraphSymbol, b: GraphSymbol) => canonicalJson(a) === canonicalJson(b);

export function diffGraphs(base: GraphSnapshot, next: GraphSnapshot): GraphDelta {
  const baseSymbols = new Map(base.symbols.map((s) => [s.id, s]));
  const nextSymbols = new Map(next.symbols.map((s) => [s.id, s]));
  const addedSymbols: GraphSymbol[] = [];
  const updatedSymbols: GraphSymbol[] = [];
  for (const s of next.symbols) {
    const before = baseSymbols.get(s.id);
    if (!before) addedSymbols.push(s);
    else if (!same(before, s)) updatedSymbols.push(s);
  }
  const removedSymbols = base.symbols.filter((s) => !nextSymbols.has(s.id)).map((s) => s.id);
  const baseEdges = new Set(base.edges.map(edgeKey));
  const nextEdges = new Set(next.edges.map(edgeKey));
  return {
    addedSymbols,
    removedSymbols,
    updatedSymbols,
    addedEdges: next.edges.filter((e) => !baseEdges.has(edgeKey(e))),
    removedEdges: base.edges.filter((e) => !nextEdges.has(edgeKey(e))),
  };
}

export function applyDelta(
  base: GraphSnapshot,
  delta: GraphDelta,
  commitSha: string,
): GraphSnapshot {
  const removed = new Set(delta.removedSymbols);
  const symbols = new Map<string, GraphSymbol>();
  for (const s of base.symbols) if (!removed.has(s.id)) symbols.set(s.id, s);
  for (const s of delta.addedSymbols) symbols.set(s.id, s);
  for (const s of delta.updatedSymbols) symbols.set(s.id, s);
  const gone = new Set(delta.removedEdges.map(edgeKey));
  const edges: GraphEdge[] = base.edges.filter((e) => !gone.has(edgeKey(e)));
  edges.push(...delta.addedEdges);
  return normalizeSnapshot(commitSha, [...symbols.values()], edges);
}

export const isEmptyDelta = (d: GraphDelta): boolean =>
  d.addedSymbols.length +
    d.removedSymbols.length +
    d.updatedSymbols.length +
    d.addedEdges.length +
    d.removedEdges.length ===
  0;

/** Orders every collection of a delta (for storage and comparison). */
export const normalizeDelta = (d: GraphDelta): GraphDelta => ({
  addedSymbols: [...d.addedSymbols].sort(compareSymbols),
  removedSymbols: [...d.removedSymbols].sort(),
  updatedSymbols: [...d.updatedSymbols].sort(compareSymbols),
  addedEdges: [...d.addedEdges].sort(compareEdges),
  removedEdges: [...d.removedEdges].sort(compareEdges),
});

/** The file part of a symbol ID (`<path>#<name>` or a bare file path). */
export const fileOfSymbolId = (id: string): string => {
  const hash = id.indexOf('#');
  return hash === -1 ? id : id.slice(0, hash);
};

/**
 * Replaces everything contributed by `files` (symbols declared in them and edges whose source lives in them)
 * with `fragment`: how a PR-time snapshot is derived from the base snapshot plus the re-parsed changed files.
 * Edges from other files that point at removed symbols are kept — they dangle and are never traversed to.
 */
export function replaceFiles(
  base: GraphSnapshot,
  files: ReadonlySet<string>,
  fragment: { symbols: readonly GraphSymbol[]; edges: readonly GraphEdge[] },
  commitSha: string,
): GraphSnapshot {
  return normalizeSnapshot(
    commitSha,
    [...base.symbols.filter((s) => !files.has(s.file)), ...fragment.symbols],
    [...base.edges.filter((e) => !files.has(fileOfSymbolId(e.src))), ...fragment.edges],
  );
}

/**
 * Files in the same inheritance component as `files`: joined through a class whose parent type lives in another
 * file, in either direction, transitively. Dispatch edges (parent member → overriding member) are written while
 * parsing the *child* file but belong to the *parent* file, so splicing one file of a hierarchy without the rest
 * leaves stale or missing edges (a changed child needs its parent's edges rebuilt, and that needs every sibling).
 * Deliberately over-inclusive: any class-sourced call edge to a class or export in another file counts.
 */
export function inheritanceNeighbours(
  snapshot: GraphSnapshot,
  files: ReadonlySet<string>,
): Set<string> {
  const kindOf = new Map(snapshot.symbols.map((s) => [s.id, s.kind]));
  const links: [string, string][] = [];
  for (const e of snapshot.edges) {
    if (e.dst === null || e.kind !== 'call' || kindOf.get(e.src) !== 'class') continue;
    const dstKind = kindOf.get(e.dst);
    if (dstKind !== 'class' && dstKind !== 'export') continue;
    const [from, to] = [fileOfSymbolId(e.src), fileOfSymbolId(e.dst)];
    if (from !== to) links.push([from, to]);
  }
  const reached = new Set(files);
  for (let grew = true; grew;) {
    grew = false;
    for (const [from, to] of links) {
      if (reached.has(from) !== reached.has(to)) {
        reached.add(from).add(to);
        grew = true;
      }
    }
  }
  return new Set([...reached].filter((f) => !files.has(f)));
}
