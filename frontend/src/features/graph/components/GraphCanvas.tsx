import cytoscape from 'cytoscape';
import dagre from 'cytoscape-dagre';
import { useEffect, useRef } from 'react';

import type { Schemas } from '@/lib/types';

cytoscape.use(dagre);

/**
 * Cytoscape container, lazy-loaded with the graph tab (S7). F0 mounts an empty instance; F3 adds
 * elements, styles, controls and the list view.
 */
export function GraphCanvas({ graph }: { graph: Schemas['GraphResponse'] | undefined }) {
  const container = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!container.current) return;
    const cy = cytoscape({ container: container.current, elements: [], userZoomingEnabled: true });
    return () => cy.destroy();
  }, []);
  return (
    <div className="space-y-2">
      <div
        ref={container}
        role="img"
        aria-label="Blast-radius graph. Use List view for a keyboard-accessible version."
        className="bg-muted/30 h-[480px] w-full rounded-lg border"
      />
      {graph && (
        <p className="text-muted-foreground text-xs">
          {/* F3: render nodes/edges. */}
          Loaded {graph.nodes.length} nodes and {graph.edges.length} edges.
        </p>
      )}
    </div>
  );
}
