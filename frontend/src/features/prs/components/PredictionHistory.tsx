import { Link } from '@tanstack/react-router';

import { AnalysisStatusChip } from '@/components/common/AnalysisStatusChip';
import { RelativeTime } from '@/components/common/RelativeTime';
import { RiskBadge } from '@/components/common/RiskBadge';
import { ShortSha } from '@/components/common/ShortSha';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import type { Schemas } from '@/lib/types';

type Entry = Schemas['PullRequestDetail']['predictions'][number];

/** S5 history, newest first as the API sends it. E09 entries carry no `calibrated` flag. */
export function PredictionHistory({ predictions }: { predictions: Entry[] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Prediction history</CardTitle>
      </CardHeader>
      <CardContent>
        {predictions.length === 0 ? (
          <p className="text-muted-foreground text-sm">No predictions yet.</p>
        ) : (
          <ul className="divide-y">
            {predictions.map((p) => (
              <li key={p.predictionId ?? p.headSha} className="flex flex-wrap items-center gap-3 py-2">
                <ShortSha sha={p.headSha} />
                <RiskBadge score={p.score} band={p.band} />
                <AnalysisStatusChip status={p.status} />
                <RelativeTime iso={p.createdAt} />
                {p.predictionId && (
                  <Link
                    to="/predictions/$predictionId"
                    params={{ predictionId: p.predictionId }}
                    className="ml-auto text-sm underline"
                  >
                    Report
                    <span className="sr-only"> for {p.headSha.slice(0, 7)}</span>
                  </Link>
                )}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
