import { Link, useMatches } from '@tanstack/react-router';
import { ExternalLink, Globe, Lock } from 'lucide-react';
import type { ReactNode } from 'react';

import { TierBadge } from '@/components/common/TierBadge';
import { Skeleton } from '@/components/ui/skeleton';
import { BackfillProgress } from '@/features/repos/components/BackfillProgress';
import type { Schemas } from '@/lib/types';
import { cn } from '@/lib/utils';

type Repo = Schemas['Repo'];

const SECTIONS = [
  { to: '/repos/$repoId', label: 'Overview', exact: true },
  { to: '/repos/$repoId/prs', label: 'Pull requests', exact: false },
  { to: '/repos/$repoId/accuracy', label: 'Accuracy', exact: false },
  { to: '/repos/$repoId/settings', label: 'Settings', exact: false },
] as const;

function SubNav({ repo, orientation }: { repo: Repo; orientation: 'vertical' | 'tabs' }) {
  const vertical = orientation === 'vertical';
  return (
    <nav
      aria-label="Repository"
      className={vertical ? 'hidden lg:block' : 'mb-6 overflow-x-auto border-b lg:hidden'}
    >
      <ul className={vertical ? 'space-y-1' : 'flex gap-1'}>
        {SECTIONS.map((section) => (
          <li key={section.to}>
            <Link
              to={section.to}
              params={{ repoId: repo.id }}
              activeOptions={{ exact: section.exact, includeSearch: false }}
              className={cn(
                'text-muted-foreground hover:text-foreground flex items-center gap-2 text-sm whitespace-nowrap',
                vertical ? 'rounded-md px-3 py-2' : 'border-b-2 border-transparent px-3 py-2',
              )}
              activeProps={{
                className: vertical
                  ? 'bg-muted text-foreground font-medium'
                  : 'border-foreground text-foreground font-medium',
                'aria-current': 'page',
              }}
            >
              {section.label}
              {section.label === 'Settings' && !repo.permissions.canAdmin && (
                <>
                  <Lock aria-hidden="true" className="size-3.5" />
                  <span className="sr-only">(read-only)</span>
                </>
              )}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

function Breadcrumbs({ repo, current }: { repo: Repo; current?: string }) {
  const matches = useMatches();
  const crumb =
    current ??
    matches
      .map((m) => m.staticData.crumb)
      .filter(Boolean)
      .at(-1);
  const [owner, name] = repo.fullName.split('/');
  return (
    <nav aria-label="Breadcrumb" className="text-muted-foreground mb-2 text-sm">
      <ol className="flex flex-wrap items-center gap-1">
        <li>
          <Link to="/repos" className="hover:text-foreground">
            {owner}
          </Link>
        </li>
        <li aria-hidden="true">/</li>
        <li>
          <Link to="/repos/$repoId" params={{ repoId: repo.id }} className="hover:text-foreground">
            {name}
          </Link>
        </li>
        {crumb && (
          <>
            <li aria-hidden="true">/</li>
            <li aria-current="page" className="text-foreground">
              {crumb}
            </li>
          </>
        )}
      </ol>
    </nav>
  );
}

function RepoHeader({ repo }: { repo: Repo }) {
  return (
    <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2">
      <h1 className="text-2xl font-semibold tracking-tight break-all">{repo.fullName}</h1>
      <TierBadge tier={repo.tier} />
      <span className="text-muted-foreground inline-flex items-center gap-1 text-sm">
        {repo.private ? (
          <Lock aria-hidden="true" className="size-4" />
        ) : (
          <Globe aria-hidden="true" className="size-4" />
        )}
        {repo.private ? 'Private' : 'Public'}
      </span>
      {repo.backfill.status !== 'completed' && <BackfillProgress backfill={repo.backfill} />}
      {/* Always mounted, so screen readers pick up later changes (spec §12). */}
      <span className="sr-only" role="status">
        {repo.backfill.status === 'completed'
          ? ''
          : repo.backfill.status === 'failed'
            ? 'History import failed'
            : `Indexing history, ${Math.round((repo.backfill.progress ?? 0) * 100)}%`}
      </span>
      <a
        href={`https://github.com/${repo.fullName}`}
        target="_blank"
        rel="noreferrer"
        className="text-muted-foreground hover:text-foreground ml-auto inline-flex items-center gap-1 text-sm"
      >
        View on GitHub
        <ExternalLink aria-hidden="true" className="size-3.5" />
        <span className="sr-only">(opens in a new tab)</span>
      </a>
    </div>
  );
}

/** Holds the frame's place while the repo loads, so the page does not jump when it arrives (CLS). */
function FrameSkeleton() {
  return (
    <div aria-hidden="true">
      <Skeleton className="mb-2 h-5 w-64 max-w-full" />
      <Skeleton className="mb-4 h-8 w-80 max-w-full" />
      <Skeleton className="mb-6 h-10 w-full lg:hidden" />
    </div>
  );
}

/**
 * Repo header, sub-nav and breadcrumbs around a repo page (spec §7). Below 1024 px the sub-nav
 * becomes a tab bar under the header. `repo` may arrive after the page (the report learns its repo
 * from E10): the chrome then appears around `children` without re-mounting them. While `pending`,
 * skeletons keep the frame's space so the content does not shift when the repo arrives.
 */
export function RepoFrame({
  repo,
  pending = false,
  crumb,
  children,
}: {
  repo: Repo | undefined;
  pending?: boolean;
  crumb?: string;
  children: ReactNode;
}) {
  const framed = Boolean(repo) || pending;
  return (
    <div className={cn(framed && 'gap-8 lg:grid lg:grid-cols-[11rem_minmax(0,1fr)]')}>
      {repo ? (
        <SubNav repo={repo} orientation="vertical" />
      ) : (
        pending && (
          <div aria-hidden="true" className="hidden space-y-2 lg:block">
            {Array.from({ length: 4 }, (_, i) => (
              <Skeleton key={i} className="h-8 w-full" />
            ))}
          </div>
        )
      )}
      <div className="min-w-0">
        {repo ? (
          <>
            <Breadcrumbs repo={repo} current={crumb} />
            <RepoHeader repo={repo} />
            <SubNav repo={repo} orientation="tabs" />
          </>
        ) : (
          pending && <FrameSkeleton />
        )}
        {children}
      </div>
    </div>
  );
}
