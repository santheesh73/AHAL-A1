// computeImpact: base and head graphs plus a diff → the structural blast radius with evidence paths.
// Deterministic and pure: the same inputs always produce the same bytes (hard rule 6).
import type { EdgeKind, ItemKind, Resolution, UnresolvedReason } from '@ahal/contracts';
import {
  buildReverseIndex,
  compareStrings,
  edgeKey,
  MAX_TRAVERSAL_DEPTH,
  reverseTraverse,
  type GraphEdge,
  type GraphSnapshot,
  type GraphSymbol,
  type TraversalHit,
} from '@ahal/core-graph';

import { findChanges, type ChangeKind } from './changes.js';
import type { DiffFile } from './diff.js';

export interface ImpactOptions {
  /** Traversal depth cap; at most 6 (the contract's `MAX_DEPTH`). */
  maxDepth?: number;
  /** Files that are package entry points: exported symbols there are public surface. */
  publicEntryFiles?: ReadonlySet<string>;
  /**
   * Workspace package directories (`packages/core`; `''` for the repo root). An exported symbol with a dependent
   * in another package is public surface. Without it only entry files, routes and jobs count.
   */
  packageDirs?: readonly string[];
  /** Cap on UNRESOLVED samples kept in the result. */
  maxUnresolvedSamples?: number;
}

export interface ImpactInput {
  base: GraphSnapshot;
  head: GraphSnapshot;
  diff: readonly DiffFile[];
  options?: ImpactOptions;
}

export interface SymbolLocation {
  symbol: string;
  file: string;
  line: number;
}

export interface ImpactEvidence {
  edgeKind: Exclude<EdgeKind, 'cochange'>;
  /** The edge's resolution; UNRESOLVED edges are never on a path. */
  resolution: Exclude<Resolution, 'UNRESOLVED'>;
  /** The dependent (caller / importer), at the reference line. */
  from: SymbolLocation;
  /** The dependency, at its definition. */
  to: SymbolLocation;
}

export interface ImpactItem {
  symbolId: string;
  name: string;
  kind: ItemKind;
  file: string;
  /** First line of the symbol. */
  line: number;
  /** 0 = changed symbol itself. */
  depth: number;
  isChanged: boolean;
  /** How the symbol changed; null for affected (unchanged) symbols. */
  change: ChangeKind | null;
  isPublicSurface: boolean;
  isTest: boolean;
  /** Edges from a changed symbol to this item, dependent → dependency, ordered outward from the change. */
  evidence: ImpactEvidence[];
}

export interface UnresolvedSample extends SymbolLocation {
  reason: UnresolvedReason;
}

export interface ImpactResult {
  /** Changed symbols (depth 0), sorted by ID. */
  changed: ImpactItem[];
  /** Affected symbols (depth ≥ 1), sorted by depth then ID. */
  affected: ImpactItem[];
  /** UNRESOLVED references found inside changed or affected symbols: what the traversal could not follow. */
  unresolved: {
    count: number;
    byReason: Record<UnresolvedReason, number>;
    samples: UnresolvedSample[];
  };
  stats: {
    changedFiles: number;
    binaryFiles: number;
    changedSymbols: number;
    affectedSymbols: number;
    maxDepthReached: number;
    maxDepth: number;
  };
}

const REASONS: readonly UnresolvedReason[] = [
  'computed_call',
  'dynamic_import',
  'eval',
  'parse_timeout',
  'unsupported_syntax',
  'untyped_any',
];

const emptyReasons = (): Record<UnresolvedReason, number> =>
  Object.fromEntries(REASONS.map((r) => [r, 0])) as Record<UnresolvedReason, number>;

const compareHits = (a: TraversalHit, b: TraversalHit) =>
  a.depth - b.depth || a.path.length - b.path.length || compareStrings(a.symbolId, b.symbolId);

export function computeImpact(input: ImpactInput): ImpactResult {
  const { base, head, diff } = input;
  const maxDepth = Math.min(input.options?.maxDepth ?? MAX_TRAVERSAL_DEPTH, MAX_TRAVERSAL_DEPTH);
  if (!Number.isInteger(maxDepth) || maxDepth < 1)
    throw new RangeError(`maxDepth must be an integer in 1..${MAX_TRAVERSAL_DEPTH}`);
  const publicEntries = input.options?.publicEntryFiles;
  const maxSamples = input.options?.maxUnresolvedSamples ?? 20;

  const headSymbols = new Map(head.symbols.map((s) => [s.id, s]));
  const baseSymbols = new Map(base.symbols.map((s) => [s.id, s]));
  const symbolOf = (id: string): GraphSymbol | undefined =>
    headSymbols.get(id) ?? baseSymbols.get(id);

  const { changes, touchedFiles, binaryFiles } = findChanges(base, head, diff);
  const changeOf = new Map(changes.map((c) => [c.symbolId, c.change]));

  const headSeeds = [
    ...new Set([
      ...changes.filter((c) => c.change !== 'deleted').map((c) => c.symbolId),
      ...touchedFiles.filter((f) => headSymbols.has(f)),
    ]),
  ].sort(compareStrings);
  // A renamed file's old IDs no longer exist at the head: whatever still points at them (an importer the PR did not
  // update) is broken by the rename. The old IDs only seed the traversal; they are not reported themselves.
  const renamedAway = new Set(
    diff.filter((f) => f.status === 'renamed' && f.oldPath !== f.path).map((f) => f.oldPath),
  );
  const baseSeeds = [
    ...new Set([
      ...changes.filter((c) => c.change === 'deleted').map((c) => c.symbolId),
      ...base.symbols
        .filter((s) => renamedAway.has(s.file) && !headSymbols.has(s.id))
        .map((s) => s.id),
    ]),
  ].sort(compareStrings);

  const headIndex = buildReverseIndex(head.edges);
  const baseIndex = buildReverseIndex(base.edges);
  const headResult = reverseTraverse(headIndex, headSeeds, { maxDepth });
  const baseResult = reverseTraverse(baseIndex, baseSeeds, { maxDepth });

  const dirs = [...(input.options?.packageDirs ?? [])].sort((a, b) => b.length - a.length);
  const packageOf = (file: string): string =>
    dirs.find((d) => d === '' || file === d || file.startsWith(`${d}/`)) ?? '';
  const hasCrossPackageDependent = (s: GraphSymbol): boolean => {
    if (dirs.length === 0) return false;
    const own = packageOf(s.file);
    const incoming = [
      ...(headIndex.incoming.get(s.id) ?? []),
      ...(baseIndex.incoming.get(s.id) ?? []),
    ];
    return incoming.some((e) => packageOf(symbolOf(e.src)?.file ?? e.src.split('#')[0]!) !== own);
  };

  // Merge: the head graph answers for everything that still exists; the base graph answers for what was
  // deleted (its dependents are real, their edges to the deleted symbol only exist in the base).
  const best = new Map<string, TraversalHit>();
  const consider = (hit: TraversalHit, fromBase: boolean) => {
    if (hit.depth === 0 && !changeOf.has(hit.symbolId)) return; // touched file seed, not itself changed
    if (fromBase && hit.depth > 0 && !headSymbols.has(hit.symbolId)) return; // dependent is gone too
    const current = best.get(hit.symbolId);
    if (!current || compareHits(hit, current) < 0) best.set(hit.symbolId, hit);
  };
  for (const hit of headResult.hits) consider(hit, false);
  for (const hit of baseResult.hits) consider(hit, true);

  const locate = (id: string, line?: number): SymbolLocation => {
    const s = symbolOf(id);
    return { symbol: id, file: s?.file ?? id.split('#')[0]!, line: line ?? s?.lineStart ?? 1 };
  };
  const evidenceOf = (path: readonly GraphEdge[]): ImpactEvidence[] =>
    path.map((e) => ({
      edgeKind: e.kind,
      resolution: e.resolution as Exclude<Resolution, 'UNRESOLVED'>,
      from: locate(e.src, e.line),
      to: locate(e.dst!),
    }));

  const items: ImpactItem[] = [];
  for (const hit of best.values()) {
    const s = symbolOf(hit.symbolId);
    if (!s) continue;
    const change = hit.depth === 0 ? (changeOf.get(hit.symbolId) ?? null) : null;
    items.push({
      symbolId: s.id,
      name: s.name,
      kind: s.kind,
      file: s.file,
      line: s.lineStart,
      depth: hit.depth,
      isChanged: hit.depth === 0,
      change,
      isPublicSurface:
        s.kind === 'route' ||
        s.kind === 'job' ||
        (s.isExported && (publicEntries?.has(s.file) === true || hasCrossPackageDependent(s))),
      isTest: s.isTest,
      evidence: evidenceOf(hit.path),
    });
  }
  items.sort((a, b) => a.depth - b.depth || compareStrings(a.symbolId, b.symbolId));

  // UNRESOLVED references inside reported symbols (head view, plus base view for deleted callers' siblings).
  const reported = new Set(items.map((i) => i.symbolId));
  // Each reported symbol answers with the graph it lives in: the head's references, or the base's for a deleted one.
  const seen = new Map<string, GraphEdge>();
  for (const id of reported)
    for (const e of (headSymbols.has(id) ? headIndex : baseIndex).unresolvedBySrc.get(id) ?? [])
      seen.set(edgeKey(e), e);
  const unresolvedEdges = [...seen.values()].sort(
    (a, b) =>
      compareStrings(a.src, b.src) ||
      a.line - b.line ||
      compareStrings(a.reason ?? '', b.reason ?? ''),
  );
  const byReason = emptyReasons();
  for (const e of unresolvedEdges) if (e.reason) byReason[e.reason] += 1;

  // A file node stands for module-level code; it is reported only when none of its symbols are (otherwise it
  // would repeat what its symbols already say).
  const filesWithSymbols = new Set(items.filter((i) => i.kind !== 'file').map((i) => i.file));
  const shown = items.filter((i) => i.kind !== 'file' || !filesWithSymbols.has(i.file));
  const changedItems = shown.filter((i) => i.isChanged);
  const affected = shown.filter((i) => !i.isChanged);
  return {
    changed: changedItems,
    affected,
    unresolved: {
      count: unresolvedEdges.length,
      byReason,
      samples: unresolvedEdges.slice(0, maxSamples).map((e) => ({
        ...locate(e.src, e.line),
        reason: e.reason ?? 'unsupported_syntax',
      })),
    },
    stats: {
      changedFiles: diff.length,
      binaryFiles,
      changedSymbols: changedItems.length,
      affectedSymbols: affected.length,
      maxDepthReached: shown.reduce((m, i) => Math.max(m, i.depth), 0),
      maxDepth,
    },
  };
}
