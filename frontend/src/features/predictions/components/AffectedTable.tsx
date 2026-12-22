import { Link } from '@tanstack/react-router';
import { ChevronRight } from 'lucide-react';
import { Fragment, useState } from 'react';

import { EvidencePath } from '@/components/common/EvidencePath';
import { FileLink } from '@/components/common/FileLink';
import { SourceTag } from '@/components/common/SourceTag';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ItemDismissal } from '@/features/predictions/components/ItemDismissal';
import { ITEM_KIND_LABEL, labelFor } from '@/lib/labels';
import type { PredictionReportData } from '@/lib/types';
import { cn } from '@/lib/utils';

/**
 * S6 Affected tab: items in rank order; each row expands to its evidence path. A dismissed item
 * Actions: Mark as wrong (DismissDialog → E12) or "Marked wrong · reason" with Undo (E13).
 */
export function AffectedTable({ report }: { report: PredictionReportData }) {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const toggle = (id: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <div className="space-y-3">
      <Table aria-label="Affected items">
        <TableHeader>
          <TableRow>
            <TableHead className="w-10 text-right">Rank</TableHead>
            <TableHead>Symbol</TableHead>
            <TableHead className="text-right">Depth</TableHead>
            <TableHead>Source</TableHead>
            <TableHead>Flags</TableHead>
            <TableHead>Actions</TableHead>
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
                  <TableCell className="min-w-48 whitespace-normal">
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
                          <span className="text-muted-foreground">{labelFor(ITEM_KIND_LABEL, item.kind)} · </span>
                          <span className="font-medium break-all">{item.ref.symbol.split('#').pop()}</span>
                        </p>
                        <FileLink target={item.ref} className="break-all" />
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
                  <TableCell className="min-w-36 whitespace-normal">
                    <ItemDismissal predictionId={report.id ?? ''} item={item} />
                  </TableCell>
                </TableRow>
                {expanded && (
                  <TableRow id={panelId}>
                    <TableCell />
                    <TableCell colSpan={5} className="whitespace-normal">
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
