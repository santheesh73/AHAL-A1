import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  LabelList,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

import { formatWeek } from '@/features/overview/components/riskTrend';
import { formatRate } from '@/lib/format';
import { BASELINE_METHOD_LABEL, labelFor, styleFor } from '@/lib/labels';
import type { BacktestData, BaselineMethodData } from '@/lib/types';

// Recharts for S8, one lazy chunk. Each chart is one labelled image; its table is the accessible
// alternative (ChartWithTable), so Recharts' own keyboard layer is off.

const AXIS_TICK = { fill: 'var(--muted-foreground)', fontSize: 12 } as const;
const TOOLTIP_STYLE = {
  background: 'var(--popover)',
  color: 'var(--popover-foreground)',
  border: '1px solid var(--border)',
  borderRadius: 8,
  fontSize: 12,
} as const;
const AHAL = 'var(--primary)';
const BASELINE = 'var(--muted-foreground)';
/** Baselines differ by dash pattern, not colour (spec §12: never colour alone). */
const DASH: Record<BaselineMethodData, string | undefined> = {
  ahal: undefined,
  cochange: '6 3',
  static: '2 3',
  directory: '8 3 2 3',
  changed_files: '1 5',
};
const percent = (v: unknown) => (typeof v === 'number' ? formatRate(v) : '—');

function Frame({
  label,
  children,
  className = 'h-72',
}: {
  label: string;
  children: React.ReactElement;
  className?: string;
}) {
  return (
    <div role="img" aria-label={label} className={`${className} w-full`}>
      <ResponsiveContainer width="100%" height="100%">
        {children}
      </ResponsiveContainer>
    </div>
  );
}

/** Grouped bars: R@10 and R@25 per method, API order. AHAL in the primary colour, baselines muted. */
export function BaselinesChart({
  methods,
  label,
}: {
  methods: BacktestData['methods'];
  label: string;
}) {
  const data = methods.map((m) => ({ ...m, name: labelFor(BASELINE_METHOD_LABEL, m.method) }));
  return (
    <Frame label={label} className="h-96">
      <BarChart
        data={data}
        layout="vertical"
        accessibilityLayer={false}
        barGap={2}
        margin={{ top: 0, right: 40, bottom: 0, left: 0 }}
      >
        <CartesianGrid horizontal={false} stroke="var(--border)" />
        <XAxis
          type="number"
          domain={[0, 1]}
          tickFormatter={percent}
          tick={AXIS_TICK}
          stroke="var(--border)"
        />
        <YAxis type="category" dataKey="name" width={124} tick={AXIS_TICK} stroke="var(--border)" />
        <Tooltip
          formatter={percent}
          cursor={{ fill: 'var(--muted)', opacity: 0.5 }}
          contentStyle={TOOLTIP_STYLE}
        />
        <Legend wrapperStyle={{ fontSize: 12 }} itemSorter={null} />
        {(['recallAt10', 'recallAt25'] as const).map((key) => (
          <Bar
            key={key}
            dataKey={key}
            name={key === 'recallAt10' ? 'Recall@10' : 'Recall@25'}
            fill={BASELINE}
            fillOpacity={key === 'recallAt10' ? 1 : 0.55}
            isAnimationActive={false}
          >
            {data.map((m) => (
              <Cell key={m.method} fill={m.method === 'ahal' ? AHAL : BASELINE} />
            ))}
            {/* The metric is named on each bar: the two series differ by more than lightness. */}
            <LabelList
              dataKey={key}
              position="right"
              formatter={(v: unknown) => `${key === 'recallAt10' ? '@10' : '@25'} ${percent(v)}`}
              fontSize={11}
              fill="var(--foreground)"
            />
          </Bar>
        ))}
      </BarChart>
    </Frame>
  );
}

/** Recall vs budget k: one line per method. AHAL solid and thick; baselines dashed, muted. */
export function BudgetChart({
  curves,
  label,
}: {
  curves: BacktestData['recallCurve'];
  label: string;
}) {
  const ks = [...new Set(curves.flatMap((c) => c.points.map((p) => p.k)))].sort((a, b) => a - b);
  const data = ks.map((k) => {
    const row: Record<string, number | null> = { k };
    for (const c of curves) row[c.method] = c.points.find((p) => p.k === k)?.recall ?? null;
    return row;
  });
  return (
    <Frame label={label}>
      <LineChart
        data={data}
        accessibilityLayer={false}
        margin={{ top: 8, right: 16, bottom: 0, left: 0 }}
      >
        <CartesianGrid vertical={false} stroke="var(--border)" />
        <XAxis dataKey="k" tick={AXIS_TICK} stroke="var(--border)" />
        <YAxis
          domain={[0, 1]}
          tickFormatter={percent}
          width={44}
          tick={AXIS_TICK}
          stroke="var(--border)"
        />
        <Tooltip
          formatter={percent}
          labelFormatter={(k) => (typeof k === 'number' ? `Top ${k}` : '')}
          contentStyle={TOOLTIP_STYLE}
        />
        <Legend wrapperStyle={{ fontSize: 12 }} itemSorter={null} />
        {curves.map((c) => (
          <Line
            key={c.method}
            dataKey={c.method}
            name={labelFor(BASELINE_METHOD_LABEL, c.method)}
            stroke={c.method === 'ahal' ? AHAL : BASELINE}
            strokeWidth={c.method === 'ahal' ? 3 : 1.5}
            strokeDasharray={styleFor(DASH, c.method, '12 4')}
            dot={{ r: c.method === 'ahal' ? 3 : 2 }}
            connectNulls={false}
            isAnimationActive={false}
          />
        ))}
      </LineChart>
    </Frame>
  );
}

/** A weekly rate line; null weeks are gaps. */
export function WeeklyRateChart({
  rows,
  label,
  name,
}: {
  rows: { weekStart: string; rate: number | null }[];
  label: string;
  name: string;
}) {
  const data = rows.map((r) => ({ week: formatWeek(r.weekStart), rate: r.rate }));
  return (
    <Frame label={label} className="h-48">
      <LineChart
        data={data}
        accessibilityLayer={false}
        margin={{ top: 8, right: 16, bottom: 0, left: 0 }}
      >
        <CartesianGrid vertical={false} stroke="var(--border)" />
        <XAxis dataKey="week" tick={AXIS_TICK} stroke="var(--border)" />
        <YAxis tickFormatter={percent} width={44} tick={AXIS_TICK} stroke="var(--border)" />
        <Tooltip formatter={percent} contentStyle={TOOLTIP_STYLE} />
        <Line
          dataKey="rate"
          name={name}
          stroke={AHAL}
          strokeWidth={2}
          dot={{ r: 3 }}
          connectNulls={false}
          isAnimationActive={false}
        />
      </LineChart>
    </Frame>
  );
}
