// ImpactResult → contract types (AffectedItem, Evidence, Unresolved). Core emits repo-relative refs; the adapter
// supplies what core cannot know: item IDs and GitHub blob URLs pinned to the head SHA.
import type { AffectedItem, Evidence, SymbolRef } from '@ahal/contracts';

import type { ImpactEvidence, ImpactItem, ImpactResult, SymbolLocation } from './impact.js';

export interface ContractContext {
  /** Stable, prefixed item ID (`item_…`) for a symbol ID. */
  itemId(symbolId: string): string;
  /** GitHub blob URL for `file` at the head SHA, with a `#L<line>` anchor. */
  blobUrl(file: string, line: number): string;
}

export const toSymbolRef = (loc: SymbolLocation, ctx: ContractContext): SymbolRef => ({
  symbol: loc.symbol,
  file: loc.file,
  line: loc.line,
  url: ctx.blobUrl(loc.file, loc.line),
});

export const toEvidence = (e: ImpactEvidence, ctx: ContractContext): Evidence => ({
  edgeKind: e.edgeKind,
  resolution: e.resolution,
  from: toSymbolRef(e.from, ctx),
  to: toSymbolRef(e.to, ctx),
});

/**
 * Items in report order. B2 ranks by depth then symbol ID (structure only); risk-based ranking arrives with
 * scoring (B4). `source` is always STATIC here: HISTORY and BOTH are added by B3/B4.
 */
export function toAffectedItems(result: ImpactResult, ctx: ContractContext): AffectedItem[] {
  const items: readonly ImpactItem[] = [...result.changed, ...result.affected];
  return items.map((item, index) => ({
    id: ctx.itemId(item.symbolId),
    rank: index + 1,
    kind: item.kind,
    ref: toSymbolRef({ symbol: item.symbolId, file: item.file, line: item.line }, ctx),
    depth: item.depth,
    source: 'STATIC',
    isChanged: item.isChanged,
    isPublicSurface: item.isPublicSurface,
    evidence: item.evidence.map((e) => toEvidence(e, ctx)),
    dismissed: null,
  }));
}
