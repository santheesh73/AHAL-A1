import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';

import { Uncalibrated } from '@/components/common/Uncalibrated';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { formatCount, formatMinutes, formatRate } from '@/lib/format';
import { RISK_BAND_LABEL } from '@/lib/labels';
import type { RepoOverviewData } from '@/lib/types';
import { cn } from '@/lib/utils';

function StatCard({ title, children, className }: { title: string; children: ReactNode; className?: string }) {
  return (
    <Card className={cn('gap-4', className)}>
      <CardHeader>
        <CardTitle>
          <h3 className="text-muted-foreground text-sm font-medium">{title}</h3>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-2">{children}</CardContent>
    </Card>
  );
}

const Value = ({ children }: { children: ReactNode }) => (
  <p className="text-3xl font-semibold tracking-tight tabular-nums">{children}</p>
);
const Note = ({ children }: { children: ReactNode }) => (
  <p className="text-muted-foreground text-sm">{children}</p>
);

/** Bands in the order shown in the legend: High first (what the reader looks for). */
const BANDS = ['high', 'medium', 'low'] as const;
const BAND_FILL = { low: 'bg-risk-low', medium: 'bg-risk-medium', high: 'bg-risk-high' } as const;

function BandSplit({ byBand, total }: { byBand: RepoOverviewData['predictions']['byBand']; total: number }) {
  return (
    <>
      {total > 0 && (
        // Decorative: the legend below carries the same numbers as text.
        <div aria-hidden="true" className="bg-muted flex h-2 overflow-hidden rounded-full">
          {BANDS.map((band) =>
            byBand[band] > 0 ? (
              <span key={band} className={BAND_FILL[band]} style={{ width: `${(byBand[band] / total) * 100}%` }} />
            ) : null,
          )}
        </div>
      )}
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
        {BANDS.map((band) => (
          <li key={band} className="flex items-center gap-1.5">
            <span aria-hidden="true" className={cn('size-2.5 rounded-sm', BAND_FILL[band])} />
            <span className="text-muted-foreground">{RISK_BAND_LABEL[band]}</span>
            <span className="tabular-nums">{formatCount(byBand[band])}</span>
          </li>
        ))}
      </ul>
    </>
  );
}

/**
 * The four S3 stat cards (spec S3). Each metric that can be null says so in its own words, and the
 * null branch comes first so a missing value never reaches a formatter as 0.
 */
export function OverviewCards({ overview, repoId }: { overview: RepoOverviewData; repoId: string }) {
  const { predictions, dismissalRate, ciMinutesSaved, accuracy } = overview;
  return (
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      <StatCard title="Predictions">
        <Value>{formatCount(predictions.total)}</Value>
        <BandSplit byBand={predictions.byBand} total={predictions.total} />
      </StatCard>

      <StatCard title="Dismissal rate">
        {dismissalRate === null ? <Value>Not enough data</Value> : <Value>{formatRate(dismissalRate)}</Value>}
        <Note>Share of shown items marked wrong</Note>
      </StatCard>

      <StatCard title="CI minutes saved">
        {ciMinutesSaved === null ? (
          <Value>No CI data yet</Value>
        ) : (
          <>
            <Value>{formatMinutes(ciMinutesSaved.total)}</Value>
            <Note>
              {formatRate(ciMinutesSaved.percentVsRunAll)} less than running all tests
              {!ciMinutesSaved.enforced && ' (estimated)'}
            </Note>
          </>
        )}
      </StatCard>

      <StatCard title="Accuracy">
        {accuracy.recallAt25 === null ? (
          <Value>Backtest pending</Value>
        ) : (
          <>
            <Value>{formatRate(accuracy.recallAt25)} recall@25</Value>
            {!accuracy.calibrated && <Uncalibrated />}
          </>
        )}
        <p className="text-sm">
          <Link to="/repos/$repoId/accuracy" params={{ repoId }} className="underline">
            View accuracy
          </Link>
        </p>
      </StatCard>
    </div>
  );
}
