import { lazy, Suspense } from 'react';

import { formatWeek, type TrendRow } from './riskTrend';

import { ChartWithTable } from '@/components/common/ChartWithTable';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableCaption, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { formatCount } from '@/lib/format';

// Recharts is the heaviest part of S3; it loads only when the chart is on screen.
const RiskTrendChart = lazy(() =>
  import('./RiskTrendChart').then((m) => ({ default: m.RiskTrendChart })),
);

function TrendTable({ rows }: { rows: TrendRow[] }) {
  return (
    <Table>
      <TableCaption className="sr-only">Predictions per week by risk band</TableCaption>
      <TableHeader>
        <TableRow>
          <TableHead>Week of</TableHead>
          <TableHead className="text-right">Low</TableHead>
          <TableHead className="text-right">Medium</TableHead>
          <TableHead className="text-right">High</TableHead>
          <TableHead className="text-right">Total</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((r) => (
          <TableRow key={r.weekStart}>
            <TableCell>
              <time dateTime={r.weekStart}>{formatWeek(r.weekStart)}</time>
            </TableCell>
            <TableCell className="text-right tabular-nums">{formatCount(r.low)}</TableCell>
            <TableCell className="text-right tabular-nums">{formatCount(r.medium)}</TableCell>
            <TableCell className="text-right tabular-nums">{formatCount(r.high)}</TableCell>
            <TableCell className="text-right tabular-nums">{formatCount(r.low + r.medium + r.high)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

/** Risk trend (S3): stacked weekly bars, API order, with "View as table". */
export function RiskTrend({ rows }: { rows: TrendRow[] }) {
  if (rows.length === 0) {
    return (
      <section aria-label="Risk trend" className="space-y-1">
        <h3 className="text-sm font-semibold">Risk trend</h3>
        <p className="text-muted-foreground text-sm">No weeks of data yet.</p>
      </section>
    );
  }
  const label = `Stacked bar chart of predictions per week by risk band, ${rows.length} ${
    rows.length === 1 ? 'week' : 'weeks'
  }. Use View as table for the values.`;
  return (
    <ChartWithTable
      title="Risk trend"
      chart={
        <Suspense fallback={<Skeleton className="h-64 w-full" />}>
          <RiskTrendChart rows={rows} label={label} />
        </Suspense>
      }
      table={<TrendTable rows={rows} />}
    />
  );
}
