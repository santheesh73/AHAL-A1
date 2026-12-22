import { TriangleAlert } from 'lucide-react';
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';

import { useGraph } from '../hooks/useGraph';
import { loadGraphCanvas } from '../preload';
import type { GraphCanvasHandle } from './GraphCanvas';
import { type GraphFilters, GraphControls } from './GraphControls';
import { GraphListView } from './GraphListView';
import { NodeDetails } from './NodeDetails';

import { EmptyState } from '@/components/common/EmptyState';
import { ErrorState } from '@/components/common/ErrorState';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Skeleton } from '@/components/ui/skeleton';
import type { PredictionReportData } from '@/lib/types';

const GraphCanvas = lazy(() => loadGraphCanvas().then((m) => ({ default: m.GraphCanvas })));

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

  // Focus: the panel takes focus only when the user picks a node; closing it returns focus to the
  // control that opened it (a List view row), else to the graph area.
  const [focusOnOpen, setFocusOnOpen] = useState(false);
  const opener = useRef<HTMLElement | null>(null);
  const area = useRef<HTMLDivElement>(null);
  const restoreFocus = useRef(false);
  const select = (id: string | undefined) => {
    if (id) {
      const active = document.activeElement;
      if (active instanceof HTMLElement && !active.closest('[data-node-details]')) opener.current = active;
      setFocusOnOpen(true);
    }
    onChange({ node: id });
  };
  const close = () => {
    restoreFocus.current = true;
    onChange({ node: undefined });
  };
  useEffect(() => {
    if (selectedNode || !restoreFocus.current) return;
    restoreFocus.current = false;
    const target = opener.current?.isConnected && opener.current !== document.body ? opener.current : area.current;
    target?.focus();
  }, [selectedNode]);

  const details = selectedNode && (
    <NodeDetails
      node={selectedNode}
      report={report}
      focusOnOpen={focusOnOpen}
      onClose={close}
      className={
        params.view === 'list'
          ? undefined
          : 'md:absolute md:top-3 md:right-3 md:max-h-[calc(100%-1.5rem)] md:w-80 md:overflow-y-auto md:shadow-lg'
      }
    />
  );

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
            <Alert role="status" className="border-status-warning/50 bg-status-warning-bg">
              <TriangleAlert aria-hidden="true" className="text-status-warning" />
              <AlertDescription>
                Showing {data.nodes.length} of {data.totalNodes} nodes. Lower the depth or filter sources to focus.
              </AlertDescription>
            </Alert>
          )}
          {params.view === 'list' ? (
            // List view: details above the table, so they open next to the controls.
            <div className="space-y-4">
              {details && <div data-node-details>{details}</div>}
              <div ref={area} tabIndex={-1} className="min-w-0 outline-none" aria-busy={graph.isFetching}>
                <GraphListView graph={data} selected={params.node} matches={matches} onSelect={select} />
              </div>
            </div>
          ) : (
            // Canvas: details overlay the right of the canvas (320 px) from md up, stacked below on phones.
            <div ref={area} tabIndex={-1} className="relative min-w-0 space-y-4 outline-none" aria-busy={graph.isFetching}>
              <Suspense fallback={<Skeleton className="h-[560px] w-full" />}>
                <GraphCanvas ref={canvas} graph={data} selected={params.node} matches={matches} onSelect={select} />
              </Suspense>
              {details && <div data-node-details>{details}</div>}
            </div>
          )}
        </>
      )}
    </div>
  );
}
