import { X } from 'lucide-react';
import { useEffect, useRef } from 'react';

import { EvidencePath } from '@/components/common/EvidencePath';
import { FileLink } from '@/components/common/FileLink';
import { SourceTag } from '@/components/common/SourceTag';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useUndoDismissal } from '@/features/predictions/hooks/useUndoDismissal';
import { DISMISSAL_REASON_LABEL, ITEM_KIND_LABEL } from '@/lib/labels';
import type { PredictionReportData, Schemas } from '@/lib/types';
import { cn } from '@/lib/utils';

type Node = Schemas['GraphResponse']['nodes'][number];

/**
 * S7 node details. Item nodes (`item_…`) also show their evidence from the report and the dismissed
 * state with Undo; the Mark as wrong action arrives with F4.
 */
export function NodeDetails({
  node,
  report,
  focusOnOpen,
  onClose,
  className,
}: {
  node: Node;
  report: PredictionReportData;
  /** True when the user picked the node; a `?node=` deep link does not move focus. */
  focusOnOpen: boolean;
  onClose: () => void;
  className?: string;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const undo = useUndoDismissal(report.id ?? '');
  const isItem = node.id.startsWith('item_');
  const item = isItem ? report.items.find((i) => i.id === node.id) : undefined;

  useEffect(() => {
    if (focusOnOpen) heading.current?.focus();
  }, [node.id, focusOnOpen]);

  return (
    <section
      aria-labelledby={`node-${node.id}`}
      className={cn('bg-background space-y-3 rounded-lg border p-4 text-sm', className)}
    >
      <div className="flex items-start justify-between gap-2">
        <h3 id={`node-${node.id}`} ref={heading} tabIndex={-1} className="font-semibold break-all outline-none">
          {node.label}
        </h3>
        <Button type="button" variant="ghost" size="icon" aria-label="Close node details" onClick={onClose}>
          <X aria-hidden="true" />
        </Button>
      </div>
      <FileLink target={node.ref} />
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
        <dt className="text-muted-foreground">Kind</dt>
        <dd>{ITEM_KIND_LABEL[node.kind]}</dd>
        <dt className="text-muted-foreground">Depth</dt>
        <dd className="tabular-nums">{node.depth}</dd>
        <dt className="text-muted-foreground">Source</dt>
        <dd>
          <SourceTag source={node.source} />
        </dd>
      </dl>
      {(node.isChanged || node.isPublicSurface || node.hasTestGap) && (
        <div className="flex flex-wrap gap-1">
          {node.isChanged && <Badge variant="outline">Changed</Badge>}
          {node.isPublicSurface && <Badge variant="outline">Public</Badge>}
          {node.hasTestGap && <Badge variant="outline">Test gap</Badge>}
        </div>
      )}
      {item && (
        <div className="space-y-2">
          <h4 className="text-muted-foreground text-xs font-medium">Evidence</h4>
          <EvidencePath evidence={item.evidence} />
          {item.dismissed && (
            <p className="flex flex-wrap items-center gap-2 text-xs">
              Marked wrong · {DISMISSAL_REASON_LABEL[item.dismissed.reason]}
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={undo.isPending}
                onClick={() => undo.mutate({ dismissalId: item.dismissed!.dismissalId, itemId: item.id })}
              >
                Undo
              </Button>
            </p>
          )}
        </div>
      )}
      {isItem && !item && (
        <p className="text-muted-foreground text-xs">
          Evidence is shown for the report&apos;s top {report.items.length} items; this one is not among them.
        </p>
      )}
    </section>
  );
}
