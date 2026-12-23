import type { ElementDefinition, StylesheetJson } from 'cytoscape';

import type { ItemKind } from '@ahal/contracts';

import { styleFor } from '@/lib/labels';
import type { Schemas } from '@/lib/types';

type Graph = Schemas['GraphResponse'];
type GraphNode = Graph['nodes'][number];
type GraphEdge = Graph['edges'][number];

/** Node shape by kind (spec S7). */
export const SHAPE_BY_KIND: Record<ItemKind, string> = {
  route: 'diamond',
  component: 'round-rectangle',
  job: 'hexagon',
  file: 'rectangle',
  function: 'ellipse',
  method: 'ellipse',
  class: 'ellipse',
  export: 'ellipse',
};

export const MIN_NODE_SIZE = 24;
export const MAX_NODE_SIZE = 56;
/** Above this many nodes, layout and viewport animations are off (spec S7 performance). */
export const ANIMATION_NODE_LIMIT = 200;

export function nodeSize(riskContribution: number): number {
  const r = Math.max(0, Math.min(1, riskContribution));
  return Math.round(MIN_NODE_SIZE + r * (MAX_NODE_SIZE - MIN_NODE_SIZE));
}

/** Edge class: line style differs by kind of evidence, not colour alone. */
export function edgeClass(
  edge: Pick<GraphEdge, 'impactSource' | 'resolution'>,
): 'unresolved' | 'history' | 'static' {
  if (edge.resolution === 'UNRESOLVED') return 'unresolved';
  return edge.impactSource === 'HISTORY' ? 'history' : 'static';
}

export const EDGE_LINE_STYLE = {
  static: 'solid',
  history: 'dashed',
  unresolved: 'dotted',
} as const;

function nodeClasses(n: GraphNode): string {
  return [n.isChanged && 'changed', n.isPublicSurface && 'public', n.hasTestGap && 'test-gap']
    .filter(Boolean)
    .join(' ');
}

/** GraphResponse → Cytoscape elements, in API order. Edges to nodes not in the response are dropped. */
export function toElements(graph: Graph): ElementDefinition[] {
  const ids = new Set(graph.nodes.map((n) => n.id));
  return [
    ...graph.nodes.map((n): ElementDefinition => ({
      group: 'nodes',
      data: {
        id: n.id,
        label: n.label,
        // A kind newer than this build gets the plain shape.
        shape: styleFor(SHAPE_BY_KIND, n.kind, 'ellipse'),
        size: nodeSize(n.riskContribution),
      },
      classes: nodeClasses(n),
    })),
    ...graph.edges
      .filter((e) => ids.has(e.source) && ids.has(e.target))
      .map((e): ElementDefinition => ({
        group: 'edges',
        data: { id: e.id, source: e.source, target: e.target },
        classes: edgeClass(e),
      })),
  ];
}

export interface GraphColors {
  foreground: string;
  muted: string;
  background: string;
  changed: string;
  sourceStatic: string;
  sourceHistory: string;
  unresolved: string;
  warning: string;
  ring: string;
}

/**
 * Resolves any CSS colour (the tokens are oklch) to `rgb(...)`, which Cytoscape can parse, by
 * painting one pixel. Falls back when there is no 2D canvas (jsdom).
 */
function toRgb(color: string, fallback: string): string {
  if (!color) return fallback;
  const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  if (!ctx) return fallback;
  ctx.fillStyle = fallback;
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
  return a === 0 ? fallback : `rgb(${r}, ${g}, ${b})`;
}

/** Reads the theme tokens (globals.css) so the canvas follows light and dark. */
export function readGraphColors(el: Element = document.documentElement): GraphColors {
  const css = getComputedStyle(el);
  const v = (name: string, fallback: string) => toRgb(css.getPropertyValue(name).trim(), fallback);
  return {
    foreground: v('--foreground', '#18181b'),
    muted: v('--muted-foreground', '#71717a'),
    background: v('--background', '#ffffff'),
    changed: v('--changed', '#2563eb'),
    sourceStatic: v('--source-static', '#0369a1'),
    sourceHistory: v('--source-history', '#6d28d9'),
    unresolved: v('--unresolved', '#52525b'),
    warning: v('--status-warning', '#b45309'),
    ring: v('--ring', '#a1a1aa'),
  };
}

/** Stylesheet from the spec S7 table. Labels show at zoom ≥ 0.6 (12 px × 0.6 ≈ 7 px) or when selected. */
export function graphStylesheet(c: GraphColors): StylesheetJson {
  return [
    {
      selector: 'node',
      style: {
        shape: 'data(shape)' as never,
        width: 'data(size)',
        height: 'data(size)',
        'background-color': c.background,
        'border-width': 2,
        'border-color': c.muted,
        label: 'data(label)',
        color: c.foreground,
        'font-size': 12,
        'min-zoomed-font-size': 7.2, // 12 px labels show from zoom 0.6
        'text-valign': 'bottom',
        'text-margin-y': 4,
      },
    },
    {
      selector: 'node.changed',
      style: { 'background-color': c.changed, 'border-color': c.changed, 'font-weight': 'bold' },
    },
    { selector: 'node.public', style: { 'border-width': 5 } },
    { selector: 'node.test-gap', style: { 'border-style': 'dashed', 'border-color': c.warning } },
    {
      selector: 'node:selected, node.hover',
      style: {
        'min-zoomed-font-size': 0,
        'overlay-color': c.ring,
        'overlay-opacity': 0.25,
        'overlay-padding': 6,
      },
    },
    {
      selector: 'node.match',
      style: {
        'underlay-color': c.warning,
        'underlay-opacity': 0.35,
        'underlay-padding': 8,
        'min-zoomed-font-size': 0,
      },
    },
    { selector: 'node.dimmed, edge.dimmed', style: { opacity: 0.25 } },
    {
      selector: 'edge',
      style: {
        width: 1.5,
        'curve-style': 'bezier',
        'target-arrow-shape': 'triangle',
        'arrow-scale': 0.8,
      },
    },
    {
      selector: 'edge.static',
      style: {
        'line-style': 'solid',
        'line-color': c.sourceStatic,
        'target-arrow-color': c.sourceStatic,
      },
    },
    {
      selector: 'edge.history',
      style: {
        'line-style': 'dashed',
        'line-color': c.sourceHistory,
        'target-arrow-color': c.sourceHistory,
      },
    },
    {
      selector: 'edge.unresolved',
      style: {
        'line-style': 'dotted',
        width: 2,
        'line-color': c.unresolved,
        'target-arrow-color': c.unresolved,
      },
    },
  ];
}

/**
 * dagre layout. Edges point dependent → dependency, and changed symbols are the dependencies, so
 * right-to-left ranking puts them on the left (spec S7).
 */
export function layoutOptions(nodeCount: number) {
  return {
    name: 'dagre',
    rankDir: 'RL',
    // Large graphs: dagre's default ranker (network simplex) took ~60% of the 500-node layout
    // time; longest-path ranks in a single pass (spec §12: interactive ≤ 3 s).
    ranker: nodeCount > ANIMATION_NODE_LIMIT ? 'longest-path' : 'network-simplex',
    nodeSep: 24,
    rankSep: 80,
    animate: nodeCount <= ANIMATION_NODE_LIMIT,
    animationDuration: 250,
    fit: true,
    padding: 24,
  };
}
