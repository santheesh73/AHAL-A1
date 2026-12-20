import { TriangleAlert } from 'lucide-react';
import { lazy, Suspense, useEffect, useMemo, useRef } from 'react';

import { useGraph } from '../hooks/useGraph';
import type { GraphCanvasHandle } from './GraphCanvas';
import { type GraphFilters, GraphControls } from './GraphControls';
import { GraphListView } from './GraphListView';
import { NodeDetails } from './NodeDetails';

import { EmptyState } from '@/components/common/EmptyState';
import { ErrorState } from '@/components/common/ErrorState';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Skeleton } from '@/components/ui/skeleton';
import type { PredictionReportData } from '@/lib/types';
import { cn } from '@/lib/utils';

const GraphCanvas = lazy(() => import('./GraphCanvas').then((m) => ({ default: m.GraphCanvas })));

export interface GraphTabParams extends GraphFilters {
  node: string | undefined;
}

/** S7 · Graph tab: controls, canvas or List view, node details, truncation banner, states. */
export function GraphTab({
  report,
  params,
  onChange,
}: {
  report: PredictionReportData;
  params: GraphTabParams;
  onChange: (patch: Partial<GraphTabParams>) => void;
}) {
  const graph = useGraph(report.id ?? '', { depth: params.depth, source: params.source, limit: 500 });
  const canvas = useRef<GraphCanvasHandle>(null);
  const data = graph.data;

  // Keep the selected node across refetches only while it still exists.
  const selectedNode = data?.nodes.find((n) => n.id === params.node);
  useEffect(() => {
    if (data && params.node && !selectedNode && !graph.isPlaceholderData) onChange({ node: undefined });
  }, [data, params.node, selectedNode, graph.isPlaceholderData, onChange]);

  const matches = useMemo(() => {
    if (!data || !params.q) return null;
    const q = params.q.toLowerCase();
    return new Set(
      data.nodes
        .filter((n) => n.label.toLowerCase().includes(q) || n.ref.symbol.toLowerCase().includes(q))
        .map((n) => n.id),
    );
  }, [data, params.q]);

  const select = (id: string | undefined) => onChange({ node: id });

  return (
    <div className="space-y-4">
      <GraphControls
        filters={params}
        matchCount={matches ? matches.size : null}
        onChange={onChange}
        onFit={() => canvas.current?.fit()}
        onZoom={(f) => canvas.current?.zoomBy(f)}
      />
      {graph.isError ? (
        <ErrorState error={graph.error} onRetry={() => void graph.refetch()} />
      ) : !data ? (
        <Skeleton className="h-[560px] w-full" />
      ) : data.nodes.length === 0 ? (
        <EmptyState title="No nodes at this depth and source" description="Raise the depth or include more sources." />
      ) : (
        <>
          {data.truncated && (
            <Alert className="border-status-warning/50 bg-status-warning-bg">
              <TriangleAlert aria-hidden="true" className="text-status-warning" />
              <AlertDescription>
                Showing {data.nodes.length} of {data.totalNodes} nodes. Lower the depth or filter sources to focus.
              </AlertDescription>
            </Alert>
          )}
          <div className={cn('grid gap-4', selectedNode && '2xl:grid-cols-[minmax(0,1fr)_20rem]')}>
            <div className="min-w-0" aria-busy={graph.isFetching}>
              {params.view === 'list' ? (
                <GraphListView graph={data} selected={params.node} matches={matches} onSelect={select} />
              ) : (
                <Suspense fallback={<Skeleton className="h-[560px] w-full" />}>
                  <GraphCanvas ref={canvas} graph={data} selected={params.node} matches={matches} onSelect={select} />
                </Suspense>
              )}
            </div>
            {selectedNode && <NodeDetails node={selectedNode} report={report} onClose={() => select(undefined)} />}
          </div>
        </>
      )}
    </div>
  );
}
