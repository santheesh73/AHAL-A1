import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

import { formatWeek, type TrendRow } from './riskTrend';

import { RISK_BAND_LABEL } from '@/lib/labels';

const BANDS = ['low', 'medium', 'high'] as const;
const FILL = { low: 'var(--risk-low)', medium: 'var(--risk-medium)', high: 'var(--risk-high)' } as const;

/**
 * Stacked weekly bars (Recharts). Lazy-loaded by RiskTrend; the table next to it is the accessible
 * alternative, so the chart's own keyboard layer is off and it is exposed as one labelled image.
 */
export function RiskTrendChart({ rows, label }: { rows: TrendRow[]; label: string }) {
  const data = rows.map((r) => ({ ...r, week: formatWeek(r.weekStart) }));
  return (
    <div role="img" aria-label={label} className="h-64 w-full">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} accessibilityLayer={false} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
          <CartesianGrid vertical={false} stroke="var(--border)" />
          <XAxis dataKey="week" tick={{ fill: 'var(--muted-foreground)', fontSize: 12 }} stroke="var(--border)" />
          <YAxis
            allowDecimals={false}
            width={36}
            tick={{ fill: 'var(--muted-foreground)', fontSize: 12 }}
            stroke="var(--border)"
          />
          <Tooltip
            cursor={{ fill: 'var(--muted)', opacity: 0.5 }}
            contentStyle={{
              background: 'var(--popover)',
              color: 'var(--popover-foreground)',
              border: '1px solid var(--border)',
              borderRadius: 8,
              fontSize: 12,
            }}
          />
          {/* itemSorter null keeps the series order (Low, Medium, High); the default sorts by name. */}
          <Legend wrapperStyle={{ fontSize: 12 }} itemSorter={null} />
          {BANDS.map((band) => (
            <Bar
              key={band}
              dataKey={band}
              name={RISK_BAND_LABEL[band]}
              stackId="week"
              fill={FILL[band]}
              isAnimationActive={false}
            />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
