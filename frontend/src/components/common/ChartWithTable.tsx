import { ChartColumn, Table2 } from 'lucide-react';
import { type ReactNode, useId, useState } from 'react';

import { Button } from '@/components/ui/button';
import { ANALYTICS } from '@/lib/analytics';

export interface ChartWithTableProps {
  title: string;
  /** The chart (lazy Recharts in F1/F4). Hidden from assistive tech users who prefer the table. */
  chart: ReactNode;
  /** The same data as a table. */
  table: ReactNode;
  defaultView?: 'chart' | 'table';
  /** Heading level of the title (default 3; 4 when nested under a section heading). */
  headingLevel?: 3 | 4;
}

/** A chart with a "View as table" toggle that renders the same data (spec §9, §12). */
export function ChartWithTable({
  title,
  chart,
  table,
  defaultView = 'chart',
  headingLevel = 3,
}: ChartWithTableProps) {
  const Heading = headingLevel === 4 ? 'h4' : 'h3';
  const [view, setView] = useState(defaultView);
  const headingId = useId();
  const showTable = view === 'table';
  return (
    <section aria-labelledby={headingId} className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <Heading id={headingId} className="text-sm font-semibold">
          {title}
        </Heading>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-pressed={showTable}
          data-analytics={ANALYTICS.viewAsTable}
          onClick={() => setView(showTable ? 'chart' : 'table')}
        >
          {showTable ? <ChartColumn aria-hidden="true" /> : <Table2 aria-hidden="true" />}
          {showTable ? 'View as chart' : 'View as table'}
        </Button>
      </div>
      <div>{showTable ? table : chart}</div>
    </section>
  );
}
