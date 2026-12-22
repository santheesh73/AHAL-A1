import { createFileRoute, notFound } from '@tanstack/react-router';
import { ExternalLink } from 'lucide-react';
import { z } from 'zod';

import { QueryView } from '@/components/common/QueryView';
import { Badge } from '@/components/ui/badge';
import { LatestAnalysisCard } from '@/features/prs/components/LatestAnalysisCard';
import { PredictionHistory } from '@/features/prs/components/PredictionHistory';
import { prQueryOptions, usePr } from '@/features/prs/hooks/usePr';
import { PR_STATE_LABEL, labelFor } from '@/lib/labels';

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

/** S5 · PR detail: header, latest-analysis card (polls while in flight), prediction history. */
function PrDetailPage() {
  const { repoId, prNumber } = Route.useParams();
  const pr = usePr(repoId, prNumber);

  return (
    <QueryView query={pr}>
      {({ pullRequest, predictions }) => {
        return (
          <div className="space-y-6">
            <div className="space-y-1">
              <h2 className="text-xl font-semibold">
                #{pullRequest.number} {pullRequest.title}
              </h2>
              <div className="text-muted-foreground flex flex-wrap items-center gap-3 text-sm">
                <Badge variant="outline">{labelFor(PR_STATE_LABEL, pullRequest.state)}</Badge>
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

            <LatestAnalysisCard analysis={pullRequest.latestAnalysis} />
            <PredictionHistory predictions={predictions} />
          </div>
        );
      }}
    </QueryView>
  );
}
