import { Link } from '@tanstack/react-router';
import { ChevronRight } from 'lucide-react';
import { Fragment, useState } from 'react';

import { EvidencePath } from '@/components/common/EvidencePath';
import { FileLink } from '@/components/common/FileLink';
import { SourceTag } from '@/components/common/SourceTag';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useUndoDismissal } from '@/features/predictions/hooks/useUndoDismissal';
import { DISMISSAL_REASON_LABEL, ITEM_KIND_LABEL } from '@/lib/labels';
import type { PredictionReportData } from '@/lib/types';
import { cn } from '@/lib/utils';

/**
 * S6 Affected tab: items in rank order; each row expands to its evidence path. A dismissed item
 * shows "Marked wrong · reason" with Undo (E13). The Mark as wrong action arrives with F4.
 */
export function AffectedTable({ report }: { report: PredictionReportData }) {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const undo = useUndoDismissal(report.id ?? '');
  // The Actions column appears once something can be undone; Mark as wrong arrives with F4.
  // Latched: after an Undo the column (and the focused row's place) stays put.
  const [hadDismissed, setHadDismissed] = useState(false);
  const hasDismissed = report.items.some((i) => i.dismissed);
  if (hasDismissed && !hadDismissed) setHadDismissed(true);
  const anyDismissed = hasDismissed || hadDismissed;
  const toggle = (id: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <div className="space-y-3">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-10 text-right">Rank</TableHead>
            <TableHead>Symbol</TableHead>
            <TableHead className="text-right">Depth</TableHead>
            <TableHead>Source</TableHead>
            <TableHead>Flags</TableHead>
            {anyDismissed && <TableHead className="w-48">Actions</TableHead>}
          </TableRow>
        </TableHeader>
        <TableBody>
          {report.items.map((item) => {
            const expanded = open.has(item.id);
            const panelId = `evidence-${item.id}`;
            return (
              <Fragment key={item.id}>
                <TableRow className={cn(item.dismissed && 'text-muted-foreground')}>
                  <TableCell className="text-right tabular-nums">{item.rank}</TableCell>
                  <TableCell className="max-w-md">
                    <div className="flex min-w-0 items-start gap-1">
                      <button
                        type="button"
                        aria-expanded={expanded}
                        aria-controls={expanded ? panelId : undefined}
                        aria-label={`${expanded ? 'Hide' : 'Show'} evidence for ${item.ref.symbol}`}
                        onClick={() => toggle(item.id)}
                        className="mt-0.5 shrink-0 rounded"
                      >
                        <ChevronRight
                          aria-hidden="true"
                          className={cn('size-4 transition-transform', expanded && 'rotate-90')}
                        />
                      </button>
                      <div className="min-w-0">
                        <p className="text-xs">
                          <span className="text-muted-foreground">{ITEM_KIND_LABEL[item.kind]} · </span>
                          <span className="font-medium break-all">{item.ref.symbol.split('#').pop()}</span>
                        </p>
                        <FileLink target={item.ref} />
                      </div>
                    </div>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{item.depth}</TableCell>
                  <TableCell>
                    <SourceTag source={item.source} />
                  </TableCell>
                  <TableCell>
                    <span className="flex flex-wrap gap-1">
                      {item.isPublicSurface && <Badge variant="outline">Public</Badge>}
                      {item.isChanged && <Badge variant="outline">Changed</Badge>}
                    </span>
                  </TableCell>
                  {anyDismissed && (
                  <TableCell>
                    {item.dismissed ? (
                      <span className="flex flex-wrap items-center gap-2 text-xs">
                        Marked wrong · {DISMISSAL_REASON_LABEL[item.dismissed.reason]}
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={undo.isPending}
                          onClick={() =>
                            undo.mutate({ dismissalId: item.dismissed!.dismissalId, itemId: item.id })
                          }
                        >
                          Undo
                          <span className="sr-only"> marking {item.ref.symbol} as wrong</span>
                        </Button>
                      </span>
                    ) : null}
                  </TableCell>
                  )}
                </TableRow>
                {expanded && (
                  <TableRow id={panelId}>
                    <TableCell />
                    <TableCell colSpan={anyDismissed ? 5 : 4} className="whitespace-normal">
                      <EvidencePath evidence={item.evidence} />
                    </TableCell>
                  </TableRow>
                )}
              </Fragment>
            );
          })}
        </TableBody>
      </Table>
      {report.itemsTotal > report.items.length && (
        <p className="text-muted-foreground text-sm">
          Showing top {report.items.length} of {report.itemsTotal}.{' '}
          <Link
            to="/predictions/$predictionId"
            params={{ predictionId: report.id ?? '' }}
            search={(prev) => ({ ...prev, tab: 'graph' })}
            className="underline"
          >
            Open the graph
          </Link>{' '}
          to see all.
        </p>
      )}
    </div>
  );
}
