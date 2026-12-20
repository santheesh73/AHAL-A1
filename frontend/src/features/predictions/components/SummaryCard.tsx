import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import type { PredictionReportData } from '@/lib/types';

/** Rendered only when the API sends a summary (it is already verified against the graph). */
export function SummaryCard({ summary }: { summary: PredictionReportData['summary'] }) {
  if (!summary) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Summary</CardTitle>
      </CardHeader>
      <CardContent className="text-sm">
        <p>{summary.text}</p>
        <p className="text-muted-foreground mt-2 text-xs">
          Generated from computed results and checked against the code graph.
        </p>
      </CardContent>
    </Card>
  );
}
