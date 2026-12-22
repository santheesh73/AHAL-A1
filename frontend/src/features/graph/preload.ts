import type { QueryClient } from '@tanstack/react-query';

import { graphQueryOptions } from './hooks/useGraph';

import type { GraphParams } from '@/lib/query';

/** The Cytoscape chunk (the largest one). Shared by GraphTab's lazy import and the preloads. */
export const loadGraphCanvas = () => import('./components/GraphCanvas');

/**
 * Spec §12 "Graph, 500 nodes: interactive ≤ 3 s": the report page loads the graph code once the
 * browser is idle (it is not in the initial JS), and the graph data when the user points at or
 * focuses the Graph tab, so opening the tab rarely waits for either.
 */
export function preloadGraphWhenIdle(): () => void {
  const run = () => void loadGraphCanvas().catch(() => {});
  if (typeof window.requestIdleCallback === 'function') {
    const id = window.requestIdleCallback(run, { timeout: 4000 });
    return () => window.cancelIdleCallback(id);
  }
  const t = window.setTimeout(run, 1500);
  return () => window.clearTimeout(t);
}

export function prefetchGraph(
  queryClient: QueryClient,
  predictionId: string,
  params: GraphParams,
): void {
  void queryClient.prefetchQuery(graphQueryOptions(predictionId, params));
  void loadGraphCanvas().catch(() => {});
}
