import { TriangleAlert } from 'lucide-react';

import { Alert, AlertDescription } from '@/components/ui/alert';
import type { PredictionReportData } from '@/lib/types';

const STATUS_LINE: Partial<Record<PredictionReportData['status'], string>> = {
  partial: 'Partial analysis: some code could not be analysed.',
  over_budget: 'Over budget: the score uses code structure only.',
};

/** One line per warning `message`; a partial or over-budget status is stated here too. */
export function WarningsBanner({ report }: { report: PredictionReportData }) {
  const lines: { key: string; text: string }[] = report.warnings.map((w) => ({ key: w.code, text: w.message }));
  const statusLine = STATUS_LINE[report.status];
  if (statusLine && lines.length === 0) lines.push({ key: `status-${report.status}`, text: statusLine });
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
