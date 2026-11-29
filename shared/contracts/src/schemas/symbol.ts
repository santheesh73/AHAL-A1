// Contract.md §4.2 SymbolRef, Evidence.
import { z } from 'zod';

import {
  HttpsUrlSchema,
  issue,
  NonEmptyStringSchema,
  NonNegativeIntSchema,
  RateSchema,
} from './common.js';
import { EdgeKindSchema, ResolutionSchema } from './enums.js';

export const SymbolRefSchema = z
  .strictObject({
    /** Fully qualified, e.g. "src/billing/invoice.ts#calculateTotal". */
    symbol: NonEmptyStringSchema,
    file: NonEmptyStringSchema,
    line: z.number().int().min(1),
    /** GitHub blob URL pinned to the head SHA, with #L anchor. */
    url: HttpsUrlSchema,
  })
  .meta({ id: 'SymbolRef' });
export type SymbolRef = z.infer<typeof SymbolRefSchema>;

export const CochangeStatsSchema = z
  .strictObject({
    support: NonNegativeIntSchema,
    confidence: RateSchema,
  })
  .meta({ id: 'CochangeStats' });
export type CochangeStats = z.infer<typeof CochangeStatsSchema>;

export const EvidenceSchema = z
  .strictObject({
    edgeKind: EdgeKindSchema,
    /** null for edgeKind 'cochange' (observed in history, not resolved). */
    resolution: ResolutionSchema.nullable(),
    from: SymbolRefSchema,
    to: SymbolRefSchema,
    /** Only when edgeKind = 'cochange'. */
    cochange: CochangeStatsSchema.optional(),
  })
  .superRefine((e, ctx) => {
    const isCochange = e.edgeKind === 'cochange';
    if (isCochange !== (e.resolution === null))
      issue(ctx, 'resolution is null exactly when edgeKind is cochange', ['resolution']);
    if (isCochange !== (e.cochange !== undefined))
      issue(ctx, 'cochange is present exactly when edgeKind is cochange', ['cochange']);
    if (isCochange && (e.from.line !== 1 || e.to.line !== 1))
      issue(ctx, 'cochange evidence points at file level (line = 1)', ['from', 'line']);
  })
  .meta({
    id: 'Evidence',
    description: 'One edge on the path from a changed symbol to an affected item.',
  });
export type Evidence = z.infer<typeof EvidenceSchema>;
