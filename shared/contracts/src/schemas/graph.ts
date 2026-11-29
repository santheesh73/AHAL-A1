// Contract.md §10 E11 GraphResponse.
import { z } from 'zod';

import {
  issue,
  ItemIdSchema,
  NonEmptyStringSchema,
  NonNegativeIntSchema,
  PredictionIdSchema,
  RateSchema,
} from './common.js';
import { EdgeKindSchema, ImpactSourceSchema, ItemKindSchema, ResolutionSchema } from './enums.js';
import { MAX_DEPTH } from './prediction.js';
import { SymbolRefSchema } from './symbol.js';

/** Item ID, or `node_…` for changed symbols. */
export const GraphNodeIdSchema = z
  .union([ItemIdSchema, z.string().regex(/^node_[A-Za-z0-9_]+$/)])
  .meta({ id: 'GraphNodeId' });

export const GraphNodeSchema = z
  .strictObject({
    id: GraphNodeIdSchema,
    /** Short symbol name. */
    label: NonEmptyStringSchema,
    kind: ItemKindSchema,
    ref: SymbolRefSchema,
    depth: z.number().int().min(0).max(MAX_DEPTH),
    source: ImpactSourceSchema,
    isChanged: z.boolean(),
    isPublicSurface: z.boolean(),
    /** 0–1, for node sizing. */
    riskContribution: RateSchema,
    hasTestGap: z.boolean(),
  })
  .superRefine((n, ctx) => {
    if (n.isChanged !== (n.depth === 0))
      issue(ctx, 'depth is 0 exactly when the node is changed', ['depth']);
  })
  .meta({ id: 'GraphNode' });
export type GraphNode = z.infer<typeof GraphNodeSchema>;

export const GraphEdgeSchema = z
  .strictObject({
    id: z.string().regex(/^edge_[A-Za-z0-9_]+$/),
    /** Node id (dependent / caller). */
    source: GraphNodeIdSchema,
    /** Node id (dependency / callee). */
    target: GraphNodeIdSchema,
    edgeKind: EdgeKindSchema,
    impactSource: z.enum(['STATIC', 'HISTORY']),
    /** null for cochange edges. */
    resolution: ResolutionSchema.nullable(),
  })
  .superRefine((e, ctx) => {
    const isCochange = e.edgeKind === 'cochange';
    if (isCochange !== (e.resolution === null))
      issue(ctx, 'resolution is null exactly for cochange edges', ['resolution']);
    if (isCochange !== (e.impactSource === 'HISTORY'))
      issue(ctx, 'impactSource is HISTORY exactly for cochange edges', ['impactSource']);
    if (e.source === e.target) issue(ctx, 'self-loops are not allowed', ['target']);
  })
  .meta({ id: 'GraphEdge' });
export type GraphEdge = z.infer<typeof GraphEdgeSchema>;

export const GraphResponseSchema = z
  .strictObject({
    predictionId: PredictionIdSchema,
    nodes: z.array(GraphNodeSchema),
    edges: z.array(GraphEdgeSchema),
    /** Before limit. */
    totalNodes: NonNegativeIntSchema,
    truncated: z.boolean(),
  })
  .superRefine((g, ctx) => {
    const ids = new Set(g.nodes.map((n) => n.id));
    if (ids.size !== g.nodes.length) issue(ctx, 'node ids must be unique', ['nodes']);
    if (new Set(g.edges.map((e) => e.id)).size !== g.edges.length)
      issue(ctx, 'edge ids must be unique', ['edges']);
    g.edges.forEach((e, i) => {
      if (!ids.has(e.source))
        issue(ctx, `edge source ${e.source} is not a node`, ['edges', i, 'source']);
      if (!ids.has(e.target))
        issue(ctx, `edge target ${e.target} is not a node`, ['edges', i, 'target']);
    });
    if (g.totalNodes < g.nodes.length)
      issue(ctx, 'totalNodes must be ≥ nodes.length', ['totalNodes']);
    if (g.truncated !== g.totalNodes > g.nodes.length)
      issue(ctx, 'truncated is true exactly when totalNodes > nodes.length', ['truncated']);
  })
  .meta({ id: 'GraphResponse', description: 'E11 — blast-radius graph shaped for Cytoscape.js.' });
export type GraphResponse = z.infer<typeof GraphResponseSchema>;
