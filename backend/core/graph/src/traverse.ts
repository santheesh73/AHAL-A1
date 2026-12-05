// Reverse traversal: from changed symbols to everything that depends on them, breadth first, depth-capped.
// Deterministic: frontier nodes are processed in ID order and incoming edges in edge order, so the first path
// found to a node is its shortest path and ties always break the same way.
import {
  compareEdges,
  compareStrings,
  MAX_SEARCH_DEPTH,
  MAX_TRAVERSAL_DEPTH,
  type GraphEdge,
  type GraphSnapshot,
} from './model.js';

export interface ReverseIndex {
  /** dst symbol → edges that point at it, in edge order. UNRESOLVED edges are not indexed here. */
  incoming: ReadonlyMap<string, readonly GraphEdge[]>;
  /** src symbol → its UNRESOLVED edges, in edge order. */
  unresolvedBySrc: ReadonlyMap<string, readonly GraphEdge[]>;
}

export function buildReverseIndex(edges: readonly GraphEdge[]): ReverseIndex {
  const incoming = new Map<string, GraphEdge[]>();
  const unresolvedBySrc = new Map<string, GraphEdge[]>();
  for (const e of [...edges].sort(compareEdges)) {
    if (e.resolution === 'UNRESOLVED' || e.dst === null) {
      const list = unresolvedBySrc.get(e.src) ?? [];
      list.push(e);
      unresolvedBySrc.set(e.src, list);
      continue;
    }
    const list = incoming.get(e.dst) ?? [];
    list.push(e);
    incoming.set(e.dst, list);
  }
  return { incoming, unresolvedBySrc };
}

export interface TraversalHit {
  symbolId: string;
  /** 0 for a changed symbol. */
  depth: number;
  /** Edges from the changed symbol outward: `path[0].dst` is the changed symbol, the last edge's `src` is `symbolId`. */
  path: readonly GraphEdge[];
}

export interface TraversalResult {
  /** Ordered by depth, then symbol ID. Includes the changed symbols themselves at depth 0. */
  hits: readonly TraversalHit[];
  /** UNRESOLVED edges whose `src` was reached: references we could not follow near the change. */
  unresolvedNearby: readonly GraphEdge[];
}

export interface TraversalOptions {
  /** Default {@link MAX_TRAVERSAL_DEPTH} (impact); at most {@link MAX_SEARCH_DEPTH} (test selection). */
  maxDepth?: number;
}

export function reverseTraverse(
  graph: GraphSnapshot | ReverseIndex,
  changed: readonly string[],
  options: TraversalOptions = {},
): TraversalResult {
  const maxDepth = options.maxDepth ?? MAX_TRAVERSAL_DEPTH;
  if (!Number.isInteger(maxDepth) || maxDepth < 1 || maxDepth > MAX_SEARCH_DEPTH)
    throw new RangeError(`maxDepth must be an integer from 1 to ${MAX_SEARCH_DEPTH}`);
  const index = 'incoming' in graph ? graph : buildReverseIndex(graph.edges);
  const seeds = [...new Set(changed)].sort(compareStrings);
  const hits: TraversalHit[] = seeds.map((symbolId) => ({ symbolId, depth: 0, path: [] }));
  const seen = new Set(seeds);
  let frontier = hits;
  for (let depth = 1; depth <= maxDepth && frontier.length > 0; depth++) {
    const next = new Map<string, TraversalHit>();
    for (const parent of frontier) {
      for (const edge of index.incoming.get(parent.symbolId) ?? []) {
        if (seen.has(edge.src) || next.has(edge.src)) continue;
        next.set(edge.src, { symbolId: edge.src, depth, path: [...parent.path, edge] });
      }
    }
    const level = [...next.values()].sort((a, b) => compareStrings(a.symbolId, b.symbolId));
    for (const hit of level) seen.add(hit.symbolId);
    hits.push(...level);
    frontier = level;
  }
  const unresolvedNearby = hits.flatMap((h) => index.unresolvedBySrc.get(h.symbolId) ?? []);
  return { hits, unresolvedNearby: unresolvedNearby.sort(compareEdges) };
}
