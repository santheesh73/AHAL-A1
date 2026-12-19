import { createFileRoute, Link, notFound } from '@tanstack/react-router';
import { CircleX, ExternalLink } from 'lucide-react';
import { z } from 'zod';

import { AnalysisStatusChip } from '@/components/common/AnalysisStatusChip';
import { FieldList, PlaceholderCard } from '@/components/common/PlaceholderCard';
import { QueryView } from '@/components/common/QueryView';
import { RelativeTime } from '@/components/common/RelativeTime';
import { RiskBadge } from '@/components/common/RiskBadge';
import { ShortSha } from '@/components/common/ShortSha';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { prQueryOptions, usePr } from '@/features/prs/hooks/usePr';
import { formatCount } from '@/lib/format';
import { PR_STATE_LABEL } from '@/lib/labels';

const PrNumberSchema = z.coerce.number().int().min(1);

export const Route = createFileRoute('/_authed/repos/$repoId/prs/$prNumber')({
  params: {
    parse: ({ prNumber }) => {
      const parsed = PrNumberSchema.safeParse(prNumber);
      if (!parsed.success) throw notFound();
      return { prNumber: parsed.data };
    },
    stringify: ({ prNumber }) => ({ prNumber: String(prNumber) }),
  },
  loader: ({ context, params }) => {
    void context.queryClient.prefetchQuery(prQueryOptions(params.repoId, params.prNumber));
  },
  staticData: { crumb: 'Pull request' },
  component: PrDetailPage,
});

/** S5 · PR detail. F2 finishes the analysis card and prediction history. */
function PrDetailPage() {
  const { repoId, prNumber } = Route.useParams();
  const pr = usePr(repoId, prNumber);

  return (
    <QueryView query={pr}>
      {({ pullRequest, predictions }) => {
        const a = pullRequest.latestAnalysis;
        return (
          <div className="space-y-6">
            <div className="space-y-1">
              <h2 className="text-xl font-semibold">
                #{pullRequest.number} {pullRequest.title}
              </h2>
              <div className="text-muted-foreground flex flex-wrap items-center gap-3 text-sm">
                <Badge variant="outline">{PR_STATE_LABEL[pullRequest.state]}</Badge>
                <span>{pullRequest.author.login}</span>
                <span>
                  into <code className="font-mono">{pullRequest.baseRef}</code>
                </span>
                <a href={pullRequest.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:underline">
                  View on GitHub
                  <ExternalLink aria-hidden="true" className="size-3.5" />
                  <span className="sr-only">(opens in a new tab)</span>
                </a>
              </div>
            </div>

            {/* F2: LatestAnalysisCard. */}
            <PlaceholderCard title="Latest analysis" milestone="F2">
              {!a ? (
                <p className="text-muted-foreground">Not analysed yet.</p>
              ) : a.status === 'failed' ? (
                <p className="text-status-error inline-flex items-center gap-2">
                  <CircleX aria-hidden="true" className="size-4" />
                  AHAL could not analyse this push
                </p>
              ) : (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center gap-3">
                    {a.score !== null && a.band !== null && (
                      <RiskBadge size="lg" score={a.score} band={a.band} calibrated={a.calibrated ?? false} />
                    )}
                    <AnalysisStatusChip status={a.status} />
                  </div>
                  <FieldList
                    fields={[
                      ['Affected', formatCount(a.itemsTotal)],
                      ['Tests', formatCount(a.testsSelected)],
                      ['Gaps', formatCount(a.testGaps)],
                      ['Unresolved', formatCount(a.unresolved)],
                    ]}
                  />
                  {a.predictionId && (
                    <Button asChild>
                      <Link to="/predictions/$predictionId" params={{ predictionId: a.predictionId }}>
                        Open report
                      </Link>
                    </Button>
                  )}
                </div>
              )}
            </PlaceholderCard>

            {/* F2: PredictionHistory. */}
            <PlaceholderCard title="Prediction history" milestone="F2">
              <ul className="divide-y">
                {predictions.map((p) => (
                  <li key={p.predictionId ?? p.headSha} className="flex flex-wrap items-center gap-3 py-2">
                    <ShortSha sha={p.headSha} />
                    {/* E09 history entries carry no `calibrated` flag (api-requests.md). */}
                    {p.score !== null && p.band !== null && <RiskBadge score={p.score} band={p.band} />}
                    <AnalysisStatusChip status={p.status} />
                    <RelativeTime iso={p.createdAt} />
                    {p.predictionId && (
                      <Link
                        to="/predictions/$predictionId"
                        params={{ predictionId: p.predictionId }}
                        className="ml-auto text-sm underline"
                      >
                        Report
                      </Link>
                    )}
                  </li>
                ))}
              </ul>
            </PlaceholderCard>
          </div>
        );
      }}
    </QueryView>
  );
}
