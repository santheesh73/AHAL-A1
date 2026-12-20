import { TriangleAlert } from 'lucide-react';

import { Alert, AlertDescription } from '@/components/ui/alert';
import type { PredictionReportData } from '@/lib/types';

const STATUS_LINE: Partial<Record<PredictionReportData['status'], string>> = {
  partial: 'Partial analysis: some code could not be analysed.',
  over_budget: 'Over budget: the score uses code structure only.',
};

/** A partial or over-budget status line first, then one line per warning `message` (spec S6). */
export function WarningsBanner({ report }: { report: PredictionReportData }) {
  const statusLine = STATUS_LINE[report.status];
  const lines: { key: string; text: string }[] = [
    ...(statusLine ? [{ key: `status-${report.status}`, text: statusLine }] : []),
    ...report.warnings.map((w, i) => ({ key: `${w.code}-${i}`, text: w.message })),
  ];
  if (lines.length === 0) return null;
  return (
    <Alert className="border-status-warning/50 bg-status-warning-bg">
      <TriangleAlert aria-hidden="true" className="text-status-warning" />
      <AlertDescription>
        <ul className="space-y-1">
          {lines.map((l) => (
            <li key={l.key}>{l.text}</li>
          ))}
        </ul>
      </AlertDescription>
    </Alert>
  );
}
