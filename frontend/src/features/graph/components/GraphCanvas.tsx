import cytoscape, { type Core, type EventObject, type Layouts, type NodeSingular } from 'cytoscape';
import dagre from 'cytoscape-dagre';
import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef } from 'react';

import { graphStylesheet, layoutOptions, readGraphColors, toElements } from '../utils/graphStyle';

import { useTheme } from '@/lib/theme';
import type { Schemas } from '@/lib/types';

cytoscape.use(dagre);

declare global {
  interface Window {
    /** Dev and mock builds only: lets e2e tests read the graph (never set in production). */
    __ahalCy?: Core;
  }
}

export interface GraphCanvasHandle {
  fit: () => void;
  zoomBy: (factor: number) => void;
}

interface Props {
  graph: Schemas['GraphResponse'];
  selected: string | undefined;
  /** Node ids matching the search; others are dimmed while a search is active. */
  matches: ReadonlySet<string> | null;
  onSelect: (id: string | undefined) => void;
}

/**
 * Cytoscape + dagre canvas (S7), lazy-loaded with the Graph tab. Created once; elements are
 * replaced and laid out when the data changes, the stylesheet when the theme changes.
 */
export const GraphCanvas = forwardRef<GraphCanvasHandle, Props>(function GraphCanvas(
  { graph, selected, matches, onSelect },
  ref,
) {
  const container = useRef<HTMLDivElement>(null);
  const cyRef = useRef<Core | null>(null);
  const layoutRef = useRef<Layouts | null>(null);
  const elements = useMemo(() => toElements(graph), [graph]);
  // Edges whose ends are both in the response; the label counts what is drawn.
  const edgeCount = elements.filter((e) => e.group === 'edges').length;
  const onSelectRef = useRef(onSelect);
  const { resolved } = useTheme();

  useEffect(() => {
    onSelectRef.current = onSelect;
  }, [onSelect]);

  useEffect(() => {
    if (!container.current) return;
    const cy = cytoscape({
      container: container.current,
      minZoom: 0.1,
      maxZoom: 3,
      boxSelectionEnabled: false,
      selectionType: 'single',
      textureOnViewport: true,
      hideEdgesOnViewport: true,
      motionBlur: false,
    });
    cyRef.current = cy;
    const node = (e: EventObject) => e.target as NodeSingular;
    cy.on('tap', 'node', (e) => onSelectRef.current(node(e).id()));
    cy.on('tap', (e) => {
      if (e.target === cy) onSelectRef.current(undefined);
    });
    cy.on('mouseover', 'node', (e) => {
      node(e).addClass('hover');
    });
    cy.on('mouseout', 'node', (e) => {
      node(e).removeClass('hover');
    });
    if (import.meta.env.DEV) window.__ahalCy = cy;
    return () => {
      layoutRef.current?.stop();
      layoutRef.current = null;
      if (window.__ahalCy === cy) delete window.__ahalCy;
      cy.destroy();
      cyRef.current = null;
    };
  }, []);

  // Theme: restyle only, no re-layout.
  useEffect(() => {
    cyRef.current?.style(graphStylesheet(readGraphColors()));
  }, [resolved]);

  // Data: replace elements and lay out once.
  useEffect(() => {
    const cy = cyRef.current;
    if (!cy) return;
    cy.batch(() => {
      cy.elements().remove();
      cy.add(elements);
    });
    layoutRef.current?.stop();
    layoutRef.current = cy.layout(layoutOptions(graph.nodes.length));
    layoutRef.current.run();
  }, [graph, elements]);

  // Selection and search highlight follow the URL.
  useEffect(() => {
    const cy = cyRef.current;
    if (!cy) return;
    cy.batch(() => {
      cy.nodes().unselect();
      if (selected) cy.getElementById(selected).select();
      cy.elements().removeClass('match dimmed');
      if (matches) {
        cy.nodes().forEach((n) => {
          n.addClass(matches.has(n.id()) ? 'match' : 'dimmed');
        });
        cy.edges().addClass('dimmed');
      }
    });
  }, [graph, selected, matches]);

  useImperativeHandle(ref, () => ({
    fit: () => cyRef.current?.fit(undefined, 24),
    zoomBy: (factor) => {
      const cy = cyRef.current;
      if (!cy) return;
      cy.zoom({ level: cy.zoom() * factor, renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 } });
    },
  }));

  return (
    <div
      ref={container}
      role="img"
      aria-label={`Blast-radius graph of ${graph.nodes.length} nodes and ${edgeCount} edges. Use List view for a keyboard-accessible version.`}
      className="bg-muted/30 h-[min(70vh,720px)] min-h-[560px] w-full rounded-lg border"
    />
  );
});
