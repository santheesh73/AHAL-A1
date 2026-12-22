import { describe, expect, it } from 'vitest';

import small from '../../../../../shared/contracts/mocks/E11/small.json';
import {
  ANIMATION_NODE_LIMIT,
  edgeClass,
  graphStylesheet,
  layoutOptions,
  MAX_NODE_SIZE,
  MIN_NODE_SIZE,
  nodeSize,
  SHAPE_BY_KIND,
  toElements,
} from './graphStyle';

import type { Schemas } from '@/lib/types';

const graph = small.body as Schemas['GraphResponse'];
const colors = {
  foreground: 'f',
  muted: 'm',
  background: 'b',
  changed: 'c',
  sourceStatic: 's',
  sourceHistory: 'h',
  unresolved: 'u',
  warning: 'w',
  ring: 'r',
};

describe('graphStyle', () => {
  it('maps the spec shapes by kind', () => {
    expect(SHAPE_BY_KIND).toMatchObject({
      route: 'diamond',
      component: 'round-rectangle',
      job: 'hexagon',
      file: 'rectangle',
      function: 'ellipse',
    });
  });

  it('sizes nodes 24–56 px by riskContribution, clamped', () => {
    expect(nodeSize(0)).toBe(MIN_NODE_SIZE);
    expect(nodeSize(1)).toBe(MAX_NODE_SIZE);
    expect(nodeSize(0.5)).toBe(40);
    expect(nodeSize(7)).toBe(MAX_NODE_SIZE);
  });

  it('gives each edge kind its own line style', () => {
    expect(edgeClass({ impactSource: 'STATIC', resolution: 'SEMANTIC' })).toBe('static');
    expect(edgeClass({ impactSource: 'HISTORY', resolution: null })).toBe('history');
    expect(edgeClass({ impactSource: 'STATIC', resolution: 'UNRESOLVED' })).toBe('unresolved');
    const sheet = graphStylesheet(colors) as { selector: string; style: Record<string, unknown> }[];
    const style = (sel: string) => sheet.find((s) => s.selector === sel)!.style['line-style'];
    expect(new Set([style('edge.static'), style('edge.history'), style('edge.unresolved')])).toEqual(
      new Set(['solid', 'dashed', 'dotted']),
    );
  });

  it('keeps API order and marks changed, public and test-gap nodes', () => {
    const els = toElements(graph);
    const nodes = els.filter((e) => e.group === 'nodes');
    expect(nodes.map((n) => n.data.id)).toEqual(graph.nodes.map((n) => n.id));
    const changed = graph.nodes.find((n) => n.isChanged)!;
    expect(nodes.find((n) => n.data.id === changed.id)!.classes).toContain('changed');
    const gap = graph.nodes.find((n) => n.hasTestGap)!;
    expect(nodes.find((n) => n.data.id === gap.id)!.classes).toContain('test-gap');
  });

  it('drops edges whose ends are not in the response', () => {
    const g = { ...graph, edges: [...graph.edges, { ...graph.edges[0]!, id: 'edge_x', target: 'node_missing' }] };
    expect(toElements(g).some((e) => e.data.id === 'edge_x')).toBe(false);
  });

  it('lays out right to left and stops animating above the node limit', () => {
    expect(layoutOptions(10)).toMatchObject({ name: 'dagre', rankDir: 'RL', animate: true });
    expect(layoutOptions(ANIMATION_NODE_LIMIT + 1).animate).toBe(false);
    expect(layoutOptions(10).ranker).toBe('network-simplex');
    expect(layoutOptions(ANIMATION_NODE_LIMIT + 1).ranker).toBe('longest-path');
  });
});
