import { Link } from '@tanstack/react-router';
import { useMemo, useState } from 'react';

import { AnalysisStatusChip } from '@/components/common/AnalysisStatusChip';
import { RelativeTime } from '@/components/common/RelativeTime';
import { useVirtualRows } from '@/components/common/useVirtualRows';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { RiskCell } from '@/features/prs/components/RiskCell';
import { isAnalysisInFlight } from '@/features/prs/hooks/usePrs';
import { formatCount } from '@/lib/format';
import type { Schemas } from '@/lib/types';
import { cn } from '@/lib/utils';

type Pr = Schemas['PullRequestSummary'];

/**
 * S4 table, rows in API order. Each row is a real link (stretched `::after` on the title link), so
 * Ctrl/Cmd-click and middle-click open a new tab and there is no `<tr>` click handler. Below 640 px the
 * Risk cell and the counts fold under the title so the title stays readable.
 */
export function PrTable({ repoId, prs }: { repoId: string; prs: Pr[] }) {
  const inFlight = prs.filter(isAnalysisInFlight).length;
  // Remember that something was in flight, so finishing is announced too (spec §12).
  const [wasInFlight, setWasInFlight] = useState(false);
  if (inFlight > 0 && !wasInFlight) setWasInFlight(true);
  // After many "Load more" clicks: only rows near the viewport are rendered (spec §12).
  const keys = useMemo(() => prs.map((pr) => pr.id), [prs]);
  const v = useVirtualRows({ keys, columns: 8, estimateSize: 61 });
  return (
    <>
      <p className="sr-only" aria-live="polite" role="status">
        {inFlight > 0
          ? `Analysing ${formatCount(inFlight)} pull ${inFlight === 1 ? 'request' : 'requests'}`
          : wasInFlight
            ? 'All analyses finished'
            : ''}
      </p>
      <Table aria-label="Pull requests" {...v.tableProps}>
        <TableHeader>
          <TableRow {...v.headerRowProps}>
            <TableHead>Pull request</TableHead>
            <TableHead className="hidden sm:table-cell">Risk</TableHead>
            <TableHead className="hidden text-right sm:table-cell">Affected</TableHead>
            <TableHead className="hidden text-right sm:table-cell">Tests</TableHead>
            <TableHead className="hidden text-right sm:table-cell">Gaps</TableHead>
            <TableHead className="hidden text-right sm:table-cell">Unresolved</TableHead>
            <TableHead className="hidden sm:table-cell">Status</TableHead>
            <TableHead className="hidden sm:table-cell">Updated</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody {...v.bodyProps}>
          {v.renderRows((i, rowProps) => {
            const pr = prs[i]!;
            const a = pr.latestAnalysis;
            const gaps = a?.testGaps ?? 0;
            return (
              <TableRow key={pr.id} {...rowProps} className="relative">
                <TableCell className="w-full max-w-0 sm:w-auto sm:max-w-[15rem]">
                  <Link
                    to="/repos/$repoId/prs/$prNumber"
                    params={{ repoId, prNumber: pr.number }}
                    className="line-clamp-2 font-medium hover:underline after:absolute after:inset-0 sm:block sm:truncate"
                  >
                    #{pr.number} {pr.title}
                  </Link>
                  <span className="text-muted-foreground mt-0.5 flex items-center gap-1.5 text-xs">
                    <img src={pr.author.avatarUrl} alt="" className="size-4 rounded-full" />
                    {pr.author.login}
                  </span>
                  {/* Below 640 px the risk, counts and time fold into this cell. */}
                  <span className="text-muted-foreground mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs sm:hidden">
                    <span className="relative z-10">
                      <RiskCell analysis={a} />
                    </span>
                    {a && (
                      <span>
                        Affected {formatCount(a.itemsTotal)} · Tests {formatCount(a.testsSelected)}{' '}
                        ·{' '}
                        <span className={cn(gaps > 0 && 'text-status-warning font-medium')}>
                          Gaps {formatCount(a.testGaps)}
                        </span>{' '}
                        · Unresolved {formatCount(a.unresolved)}
                      </span>
                    )}
                    <RelativeTime iso={pr.updatedAt} />
                  </span>
                </TableCell>
                <TableCell className="hidden sm:table-cell">
                  <span className="relative z-10 inline-flex">
                    <RiskCell analysis={a} />
                  </span>
                </TableCell>
                <TableCell className="hidden text-right tabular-nums sm:table-cell">
                  {formatCount(a?.itemsTotal)}
                </TableCell>
                <TableCell className="hidden text-right tabular-nums sm:table-cell">
                  {formatCount(a?.testsSelected)}
                </TableCell>
                <TableCell
                  className={cn(
                    'hidden text-right tabular-nums sm:table-cell',
                    gaps > 0 && 'text-status-warning font-medium',
                  )}
                >
                  {formatCount(a?.testGaps)}
                </TableCell>
                <TableCell className="hidden text-right tabular-nums sm:table-cell">
                  {formatCount(a?.unresolved)}
                </TableCell>
                <TableCell className="hidden sm:table-cell">
                  {a ? <AnalysisStatusChip status={a.status} /> : '—'}
                </TableCell>
                <TableCell className="hidden sm:table-cell">
                  <RelativeTime iso={pr.updatedAt} />
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </>
  );
}
