import type { ReactNode } from 'react';

import { ANALYSIS_STATUSES, ImpactSourceSchema, RISK_BANDS, RepoTierSchema } from '@ahal/contracts';

import { AnalysisStatusChip } from '@/components/common/AnalysisStatusChip';
import { ChartWithTable } from '@/components/common/ChartWithTable';
import { CopyButton } from '@/components/common/CopyButton';
import { EmptyState } from '@/components/common/EmptyState';
import { ErrorState } from '@/components/common/ErrorState';
import { EvidencePath } from '@/components/common/EvidencePath';
import { FileLink } from '@/components/common/FileLink';
import { RelativeTime } from '@/components/common/RelativeTime';
import { RiskBadge } from '@/components/common/RiskBadge';
import { ScoreMeter } from '@/components/common/ScoreMeter';
import { ShortSha } from '@/components/common/ShortSha';
import { SourceTag } from '@/components/common/SourceTag';
import { TierBadge } from '@/components/common/TierBadge';
import { Uncalibrated } from '@/components/common/Uncalibrated';
import { ApiError } from '@/lib/errors';
import type { Schemas } from '@/lib/types';
import { cn } from '@/lib/utils';

const ref = (file: string, line: number) => ({
  symbol: `${file}#symbol`,
  file,
  line,
  url: `https://github.com/team-ragnarok/storefront/blob/9f2c4e1/${file}#L${line}`,
});

const SAMPLE_EVIDENCE: Schemas['Evidence'][] = [
  { edgeKind: 'call', resolution: 'SEMANTIC', from: ref('src/billing/invoice.ts', 42), to: ref('src/orders/summary.ts', 19) },
  { edgeKind: 'import', resolution: 'SYNTACTIC', from: ref('src/orders/summary.ts', 19), to: ref('src/api/routes/checkout.ts', 27) },
  { edgeKind: 'call', resolution: 'UNRESOLVED', from: ref('src/api/routes/checkout.ts', 27), to: ref('src/plugins/loader.ts', 8) },
  {
    edgeKind: 'cochange',
    resolution: null,
    from: ref('src/billing/invoice.ts', 1),
    to: ref('src/billing/tax/vat.ts', 1),
    cochange: { support: 34, confidence: 0.81 },
  },
];

const LONG_PATH = ref('packages/storefront/src/features/checkout/payment/providers/apple-pay/handlers/createSession.ts', 214);

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <h2 className="text-muted-foreground text-xs font-semibold tracking-wide uppercase">{title}</h2>
      <div className="flex flex-wrap items-center gap-3">{children}</div>
    </section>
  );
}

function Gallery() {
  return (
    <div className="space-y-8">
      <Section title="RiskBadge (sm / lg, calibrated / uncalibrated)">
        {RISK_BANDS.map((band, i) => (
          <div key={band} className="flex flex-col gap-2">
            <RiskBadge score={[18, 48, 72][i]!} band={band} calibrated />
            <RiskBadge score={[18, 48, 72][i]!} band={band} calibrated={false} />
            <RiskBadge score={[18, 48, 72][i]!} band={band} calibrated size="lg" />
            <RiskBadge score={[18, 48, 72][i]!} band={band} calibrated={false} size="lg" />
          </div>
        ))}
        <RiskBadge score={null} band={null} />
      </Section>
      <Section title="ScoreMeter">
        <div className="w-80 space-y-2">
          <ScoreMeter score={12} band="low" />
          <ScoreMeter score={48} band="medium" />
          <ScoreMeter score={72} band="high" />
          <ScoreMeter score={100} band="high" />
        </div>
      </Section>
      <Section title="Uncalibrated">
        <Uncalibrated />
      </Section>
      <Section title="SourceTag">
        {ImpactSourceSchema.options.map((s) => (
          <SourceTag key={s} source={s} />
        ))}
      </Section>
      <Section title="TierBadge">
        {RepoTierSchema.options.map((t) => (
          <TierBadge key={t} tier={t} />
        ))}
      </Section>
      <Section title="AnalysisStatusChip">
        {ANALYSIS_STATUSES.map((s) => (
          <AnalysisStatusChip key={s} status={s} />
        ))}
      </Section>
      <Section title="FileLink (short, long path truncated from the left)">
        <FileLink target={ref('src/billing/invoice.ts', 88)} />
        <div className="w-64 rounded border p-2">
          <FileLink target={LONG_PATH} />
        </div>
      </Section>
      <Section title="CopyButton · ShortSha · RelativeTime">
        <CopyButton text="pnpm vitest run src/billing/__tests__/invoice.test.ts" />
        <ShortSha sha="9f2c4e1aa0b3c4d5e6f708192a3b4c5d6e7f8091" />
        <RelativeTime iso="2026-11-29T10:02:11Z" />
        <RelativeTime iso={null} />
      </Section>
      <Section title="EvidencePath (resolved, UNRESOLVED, co-change)">
        <div className="w-full max-w-md rounded border p-3">
          <EvidencePath evidence={SAMPLE_EVIDENCE} />
        </div>
      </Section>
      <Section title="EmptyState">
        <EmptyState className="w-full max-w-md" title="No repositories yet" description="Add repositories to the AHAL GitHub App." />
      </Section>
      <Section title="ErrorState (4xx detail, 5xx generic)">
        <ErrorState
          className="w-full max-w-sm"
          error={new ApiError({ status: 409, code: 'conflict', title: 'Conflict', detail: 'You already dismissed this item.', requestId: 'req-409' })}
          onRetry={() => {}}
        />
        <ErrorState
          className="w-full max-w-sm"
          error={new ApiError({ status: 500, code: 'internal', title: 'Internal', detail: 'hidden', requestId: 'req-500' })}
          onRetry={() => {}}
        />
      </Section>
      <Section title="ChartWithTable">
        <div className="w-full max-w-md">
          <ChartWithTable
            title="Recall vs baselines"
            chart={<div className="bg-muted text-muted-foreground flex h-32 items-center justify-center rounded text-sm">Chart (F1/F4)</div>}
            table={
              <table className="w-full text-sm" aria-label="Recall vs baselines">
                <thead>
                  <tr>
                    <th className="text-left">Method</th>
                    <th className="text-right">Recall@25</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>AHAL</td>
                    <td className="text-right">71%</td>
                  </tr>
                </tbody>
              </table>
            }
          />
        </div>
      </Section>
    </div>
  );
}

/** Every shared component in every variant, light and dark side by side. */
export function ComponentGallery() {
  return (
    <main id="main" tabIndex={-1} className="space-y-6 p-6 outline-none">
      <h1 className="text-2xl font-semibold">Component gallery</h1>
      <div className="grid gap-6 2xl:grid-cols-2">
        {(['light', 'dark'] as const).map((theme) => (
          <div
            key={theme}
            data-theme-preview={theme}
            className={cn('bg-background text-foreground rounded-lg border p-6', theme === 'dark' && 'dark')}
          >
            <p className="text-muted-foreground mb-4 text-sm font-medium">{theme === 'light' ? 'Light' : 'Dark'}</p>
            <Gallery />
          </div>
        ))}
      </div>
    </main>
  );
}
