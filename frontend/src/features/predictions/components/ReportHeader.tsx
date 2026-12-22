import { Link } from '@tanstack/react-router';
import { ExternalLink } from 'lucide-react';

import { RelativeTime } from '@/components/common/RelativeTime';
import { ShortSha } from '@/components/common/ShortSha';
import { TierBadge } from '@/components/common/TierBadge';
import { formatDurationMs } from '@/lib/format';
import type { PredictionReportData } from '@/lib/types';

function External({ href, children }: { href: string; children: string }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:underline">
      {children}
      <ExternalLink aria-hidden="true" className="size-3.5" />
      <span className="sr-only">(opens in a new tab)</span>
    </a>
  );
}

/** S6 header: PR link (S5), repo, head SHA, time, tier, run time, Check run and PR comment links. */
export function ReportHeader({ report, repoName }: { report: PredictionReportData; repoName?: string }) {
  return (
    <header className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <h2 className="text-xl font-semibold">
        <Link
          to="/repos/$repoId/prs/$prNumber"
          params={{ repoId: report.repoId, prNumber: report.prNumber }}
          className="hover:underline"
        >
          PR #{report.prNumber}
        </Link>
      </h2>
      {repoName && <span className="text-muted-foreground text-sm">{repoName}</span>}
      <ShortSha sha={report.headSha} />
      <RelativeTime iso={report.createdAt} />
      <TierBadge tier={report.tier} />
      <span className="text-muted-foreground text-xs">{formatDurationMs(report.durationMs)}</span>
      <span className="ml-auto flex flex-wrap gap-3 text-sm">
        {report.checkRunUrl && <External href={report.checkRunUrl}>Check run</External>}
        {report.commentUrl ? (
          <External href={report.commentUrl}>PR comment</External>
        ) : (
          <span className="text-muted-foreground">No comment posted (low risk)</span>
        )}
      </span>
    </header>
  );
}
