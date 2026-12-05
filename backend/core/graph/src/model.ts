// Graph model (ADR 0011): symbols are nodes, edges are resolved or UNRESOLVED references between them.
// Everything is plain data with a total order, so equal graphs serialise to equal bytes.
import type { EdgeKind, ItemKind, Resolution, UnresolvedReason } from '@ahal/contracts';

export const MAX_TRAVERSAL_DEPTH = 6;
/** Deepest search allowed at all: test selection follows dependents up to 10 levels (kickoff §B4). */
export const MAX_SEARCH_DEPTH = 10;

export type SymbolKind = ItemKind;
export type GraphEdgeKind = Exclude<EdgeKind, 'cochange'>;

export interface GraphSymbol {
  /** `<repo-relative path>#<qualified name>[:<kind>][~<n>]`, or the bare path for a file (ADR 0002-resolver). */
  id: string;
  name: string;
  kind: SymbolKind;
  file: string;
  /** 1-based, inclusive. */
  lineStart: number;
  lineEnd: number;
  isExported: boolean;
  isTest: boolean;
}

export interface GraphEdge {
  /** The dependent (caller / importer / route / renderer). */
  src: string;
  /** The dependency; null for an UNRESOLVED edge (kept for visibility, never traversed). */
  dst: string | null;
  kind: GraphEdgeKind;
  resolution: Resolution;
  /** Set exactly when `resolution` is UNRESOLVED. */
  reason: UnresolvedReason | null;
  /** 1-based line of the reference inside `src`'s file. */
  line: number;
}

export interface GraphSnapshot {
  commitSha: string;
  /** Sorted by `id`, unique. */
  symbols: readonly GraphSymbol[];
  /** Sorted by {@link compareEdges}, unique. */
  edges: readonly GraphEdge[];
}

export interface GraphDelta {
  addedSymbols: readonly GraphSymbol[];
  /** IDs only. */
  removedSymbols: readonly string[];
  /** Symbols whose ID exists in both but whose attributes differ (new values). */
  updatedSymbols: readonly GraphSymbol[];
  addedEdges: readonly GraphEdge[];
  removedEdges: readonly GraphEdge[];
}

/** Code-unit comparison: independent of locale and ICU. */
export const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Total order and identity of an edge. */
export const edgeKey = (e: GraphEdge): string =>
  [e.src, e.kind, e.dst ?? '', String(e.line), e.resolution, e.reason ?? ''].join('\u0000');

export const compareEdges = (a: GraphEdge, b: GraphEdge): number =>
  compareStrings(a.src, b.src) ||
  compareStrings(a.kind, b.kind) ||
  compareStrings(a.dst ?? '', b.dst ?? '') ||
  a.line - b.line ||
  compareStrings(a.resolution, b.resolution) ||
  compareStrings(a.reason ?? '', b.reason ?? '');

export const compareSymbols = (a: GraphSymbol, b: GraphSymbol): number =>
  compareStrings(a.id, b.id);

/** Sorts and de-duplicates symbols (last one wins on a repeated ID) and edges. */
export function normalizeSnapshot(
  commitSha: string,
  symbols: readonly GraphSymbol[],
  edges: readonly GraphEdge[],
): GraphSnapshot {
  const byId = new Map<string, GraphSymbol>();
  for (const s of symbols) byId.set(s.id, s);
  const byKey = new Map<string, GraphEdge>();
  for (const e of edges) byKey.set(edgeKey(e), e);
  return {
    commitSha,
    symbols: [...byId.values()].sort(compareSymbols),
    edges: [...byKey.values()].sort(compareEdges),
  };
}
