// @ahal/core-graph — pure, deterministic code-graph model: snapshots, deltas, reverse traversal.
// Implemented in B2 (ADR 0003: Postgres adjacency tables; traversal depth capped at 6).
import type { EdgeKind, Resolution, UnresolvedReason } from '@ahal/contracts';

export const MILESTONE = 'B2';
export const MAX_TRAVERSAL_DEPTH = 6;

export interface GraphEdge {
  src: string;
  dst: string;
  kind: Exclude<EdgeKind, 'cochange'>;
  resolution: Resolution;
  reason: UnresolvedReason | null;
}

export interface GraphSnapshot {
  commitSha: string;
  baseSnapshotId: string | null;
  symbols: ReadonlyMap<string, { file: string; line: number }>;
  edges: readonly GraphEdge[];
}

export interface TraversalHit {
  symbolId: string;
  depth: number;
  path: GraphEdge[];
}

/** Dependents of `changed` up to `maxDepth` (≤ 6), via reverse edges (B2). */
export function reverseTraverse(
  _graph: GraphSnapshot,
  _changed: readonly string[],
  maxDepth = MAX_TRAVERSAL_DEPTH,
): TraversalHit[] {
  if (maxDepth < 1 || maxDepth > MAX_TRAVERSAL_DEPTH)
    throw new RangeError(`maxDepth must be 1–${MAX_TRAVERSAL_DEPTH}`);
  throw new Error(`reverseTraverse: not implemented yet (planned for milestone ${MILESTONE})`);
}
