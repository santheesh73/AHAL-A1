import { CircleAlert, CircleCheck, ExternalLink, LoaderCircle } from 'lucide-react';
import { lazy, Suspense, type ReactNode } from 'react';

import { ChartWithTable } from '@/components/common/ChartWithTable';
import { CopyButton } from '@/components/common/CopyButton';
import { RelativeTime } from '@/components/common/RelativeTime';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { formatWeek } from '@/features/overview/components/riskTrend';
import { ANALYTICS } from '@/lib/analytics';
import { formatCount, formatRate } from '@/lib/format';
import { BASELINE_METHOD_LABEL, labelFor } from '@/lib/labels';
import type { AccuracyData, BacktestData } from '@/lib/types';

// Recharts loads only on this page, in one chunk for all four charts.
const charts = () => import('./AccuracyCharts');
const BaselinesChart = lazy(() => charts().then((m) => ({ default: m.BaselinesChart })));
const BudgetChart = lazy(() => charts().then((m) => ({ default: m.BudgetChart })));
const WeeklyRateChart = lazy(() => charts().then((m) => ({ default: m.WeeklyRateChart })));

const num = 'text-right tabular-nums';

function Panel({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <Card className="gap-4">
      {title && (
        <CardHeader>
          <CardTitle>
            <h3 className="text-sm font-semibold">{title}</h3>
          </CardTitle>
        </CardHeader>
      )}
      <CardContent>{children}</CardContent>
    </Card>
  );
}

const BACKTEST_STATUS = { running: 'Running', completed: 'Completed', failed: 'Failed' } as const;

/** S8 §1: status, PRs, label tiers, completion, report link and the preregistration fingerprint. */
export function BacktestCard({ backtest }: { backtest: BacktestData }) {
  return (
    <Panel title="Backtest">
      {backtest.status === 'running' && (
        <p className="mb-3 inline-flex items-center gap-2 text-sm" role="status">
          <LoaderCircle aria-hidden="true" className="size-4 motion-safe:animate-spin" />
          Backtest running. This page updates when it finishes.
        </p>
      )}
      {backtest.status === 'failed' && (
        <Alert variant="destructive" className="mb-3">
          <CircleAlert aria-hidden="true" />
          <AlertTitle>Backtest failed</AlertTitle>
          <AlertDescription>The figures below may be incomplete.</AlertDescription>
        </Alert>
      )}
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
        <dt className="text-muted-foreground">Status</dt>
        <dd>{BACKTEST_STATUS[backtest.status]}</dd>
        <dt className="text-muted-foreground">Pull requests</dt>
        <dd className="tabular-nums">{formatCount(backtest.prCount)}</dd>
        <dt className="text-muted-foreground">Label tiers</dt>
        <dd>{backtest.labelTiers.join(', ')}</dd>
        <dt className="text-muted-foreground">Completed</dt>
        <dd>{backtest.completedAt ? <RelativeTime iso={backtest.completedAt} /> : '—'}</dd>
        <dt className="text-muted-foreground">
          <Tooltip>
            <TooltipTrigger className="underline decoration-dotted underline-offset-4">
              Preregistration
            </TooltipTrigger>
            <TooltipContent className="max-w-xs">
              Fingerprint of the thresholds fixed before the test ran
            </TooltipContent>
          </Tooltip>
        </dt>
        <dd className="flex flex-wrap items-center gap-2">
          <code className="font-mono text-xs break-all">{backtest.preregistrationHash}</code>
          <CopyButton
            text={backtest.preregistrationHash}
            label="Copy fingerprint"
            analytics={ANALYTICS.copyFingerprint}
          />
        </dd>
      </dl>
      {backtest.reportUrl && (
        <a
          href={backtest.reportUrl}
          target="_blank"
          rel="noreferrer"
          className="text-primary mt-3 inline-flex items-center gap-1 text-sm underline underline-offset-4"
        >
          Full backtest report
          <ExternalLink aria-hidden="true" className="size-3.5" />
          <span className="sr-only">(opens in a new tab)</span>
        </a>
      )}
    </Panel>
  );
}

const chartFallback = (h = 'h-72') => <Skeleton className={`${h} w-full`} />;

/** S8 §2: grouped bars of R@10/R@25; the table shows all four metrics. */
export function RecallBaselines({ methods }: { methods: BacktestData['methods'] }) {
  const label = `Grouped bar chart of Recall@10 and Recall@25 for AHAL and ${methods.length - 1} baselines. Use View as table for the values.`;
  return (
    <Panel>
      <ChartWithTable
        title="Recall vs baselines"
        chart={
          <Suspense fallback={chartFallback()}>
            <BaselinesChart methods={methods} label={label} />
          </Suspense>
        }
        table={
          <div className="overflow-x-auto">
            <Table>
              <TableCaption className="sr-only">
                Recall and precision at 10 and 25 per method
              </TableCaption>
              <TableHeader>
                <TableRow>
                  <TableHead>Method</TableHead>
                  <TableHead className="text-right">Recall@10</TableHead>
                  <TableHead className="text-right">Recall@25</TableHead>
                  <TableHead className="text-right">Precision@10</TableHead>
                  <TableHead className="text-right">Precision@25</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {methods.map((m) => (
                  <TableRow
                    key={m.method}
                    className={m.method === 'ahal' ? 'font-semibold' : undefined}
                  >
                    <TableHead scope="row" className="text-foreground">
                      {labelFor(BASELINE_METHOD_LABEL, m.method)}
                    </TableHead>
                    <TableCell className={num}>{formatRate(m.recallAt10)}</TableCell>
                    <TableCell className={num}>{formatRate(m.recallAt25)}</TableCell>
                    <TableCell className={num}>{formatRate(m.precisionAt10)}</TableCell>
                    <TableCell className={num}>{formatRate(m.precisionAt25)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        }
      />
    </Panel>
  );
}

/** S8 §3: recall at each budget k, one line per method. */
export function RecallBudget({ curves }: { curves: BacktestData['recallCurve'] }) {
  if (curves.length === 0) {
    return (
      <Panel title="Recall vs budget">
        <p className="text-muted-foreground text-sm">No recall curve in this backtest.</p>
      </Panel>
    );
  }
  const ks = [...new Set(curves.flatMap((c) => c.points.map((p) => p.k)))].sort((a, b) => a - b);
  const label = `Line chart of recall against the number of items reviewed (k from ${ks[0]} to ${ks.at(-1)}), one line per method. Use View as table for the values.`;
  return (
    <Panel>
      <ChartWithTable
        title="Recall vs budget"
        chart={
          <Suspense fallback={chartFallback()}>
            <BudgetChart curves={curves} label={label} />
          </Suspense>
        }
        table={
          <div className="overflow-x-auto">
            <Table>
              <TableCaption className="sr-only">Recall at each budget k per method</TableCaption>
              <TableHeader>
                <TableRow>
                  <TableHead>Method</TableHead>
                  {ks.map((k) => (
                    <TableHead key={k} className="text-right">
                      Top {k}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {curves.map((c) => (
                  <TableRow
                    key={c.method}
                    className={c.method === 'ahal' ? 'font-semibold' : undefined}
                  >
                    <TableHead scope="row" className="text-foreground">
                      {labelFor(BASELINE_METHOD_LABEL, c.method)}
                    </TableHead>
                    {ks.map((k) => (
                      <TableCell key={k} className={num}>
                        {formatRate(c.points.find((p) => p.k === k)?.recall)}
                      </TableCell>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        }
      />
    </Panel>
  );
}

/** S8 §4: test-selection recall and CI time saved. */
export function TestSelectionTiles({
  testSelection,
}: {
  testSelection: BacktestData['testSelection'];
}) {
  return (
    <Panel title="Test selection">
      {testSelection ? (
        <dl className="grid grid-cols-2 gap-4">
          <div>
            <dt className="text-muted-foreground text-sm">Test-selection recall</dt>
            <dd className="text-2xl font-semibold tabular-nums">
              {formatRate(testSelection.recall)}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground text-sm">CI time saved</dt>
            <dd className="text-2xl font-semibold tabular-nums">
              {formatRate(testSelection.ciTimeSavedPercent)}
            </dd>
          </div>
        </dl>
      ) : (
        <p className="text-muted-foreground text-sm">No test-selection results yet.</p>
      )}
    </Panel>
  );
}

function WeeklyTable({
  caption,
  rows,
  extra,
}: {
  caption: string;
  rows: { weekStart: string; rate: number | null; shownItems?: number }[];
  extra?: string;
}) {
  return (
    <Table>
      <TableCaption className="sr-only">{caption}</TableCaption>
      <TableHeader>
        <TableRow>
          <TableHead>Week of</TableHead>
          <TableHead className="text-right">Rate</TableHead>
          {extra && <TableHead className="text-right">{extra}</TableHead>}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((r) => (
          <TableRow key={r.weekStart}>
            <TableCell>
              <time dateTime={r.weekStart}>{formatWeek(r.weekStart)}</time>
            </TableCell>
            <TableCell className={num}>{formatRate(r.rate)}</TableCell>
            {extra && <TableCell className={num}>{formatCount(r.shownItems)}</TableCell>}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

/** One weekly rate: a line chart with a table alternative. Shared with the S3 overview. */
export function Trend({
  title,
  rows,
  name,
  extra,
  headingLevel = 4,
}: {
  title: string;
  rows: { weekStart: string; rate: number | null; shownItems?: number }[];
  name: string;
  extra?: string;
  headingLevel?: 3 | 4;
}) {
  const Heading = headingLevel === 3 ? 'h3' : 'h4';
  if (rows.length === 0) {
    return (
      <section aria-label={title} className="space-y-1">
        <Heading className="text-sm font-semibold">{title}</Heading>
        <p className="text-muted-foreground text-sm">No weeks of data yet.</p>
      </section>
    );
  }
  const gaps = rows.filter((r) => r.rate === null).length;
  const label = `Line chart of ${name.toLowerCase()} by week, ${rows.length} ${rows.length === 1 ? 'week' : 'weeks'}${
    gaps ? `, ${gaps} without enough data` : ''
  }. Use View as table for the values.`;
  return (
    <ChartWithTable
      title={title}
      headingLevel={headingLevel}
      chart={
        gaps === rows.length ? (
          // Nothing to plot: say so instead of drawing empty axes. The table still lists the weeks.
          <p className="text-muted-foreground text-sm">No weeks with enough data yet.</p>
        ) : (
          <Suspense fallback={chartFallback('h-48')}>
            <WeeklyRateChart rows={rows} label={label} name={name} />
          </Suspense>
        )
      }
      table={<WeeklyTable caption={`${name} by week`} rows={rows} extra={extra} />}
    />
  );
}

/** S8 §5: dismissal rate (gaps where null) and UNRESOLVED rate by week. */
export function LiveTrends({ live }: { live: AccuracyData['live'] }) {
  return (
    <Panel title="Live trends">
      <div className="grid gap-6 lg:grid-cols-2">
        <Trend
          title="Dismissal rate"
          name="Dismissal rate"
          rows={live.dismissalRateByWeek}
          extra="Items shown"
        />
        <Trend title="UNRESOLVED rate" name="UNRESOLVED rate" rows={live.unresolvedRateByWeek} />
      </div>
    </Panel>
  );
}

/** S8 §6: whether enforced test selection may be turned on. */
export function GateCard({ gates }: { gates: AccuracyData['gates'] }) {
  return (
    <Panel title="Gate">
      {gates.enforcedTestSelectionEligible ? (
        <p className="text-status-success flex items-center gap-2 text-sm font-medium">
          <CircleCheck aria-hidden="true" className="size-4" />
          Enforced test selection: Eligible
        </p>
      ) : (
        <div className="space-y-1 text-sm">
          <p className="flex items-center gap-2 font-medium">
            <CircleAlert aria-hidden="true" className="size-4" />
            Enforced test selection: Not yet eligible
          </p>
          {gates.reason && <p className="text-muted-foreground">{gates.reason}</p>}
        </div>
      )}
    </Panel>
  );
}
