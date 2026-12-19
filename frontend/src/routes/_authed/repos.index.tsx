import { createFileRoute, Link } from '@tanstack/react-router';
import { Globe, Lock } from 'lucide-react';
import { useEffect, useState } from 'react';

import { reposSearch } from '../-search';

import { EmptyState } from '@/components/common/EmptyState';
import { GitHubMark } from '@/components/common/GitHubMark';
import { PageSkeleton } from '@/components/common/PageSkeleton';
import { QueryView } from '@/components/common/QueryView';
import { RelativeTime } from '@/components/common/RelativeTime';
import { TierBadge } from '@/components/common/TierBadge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useMe } from '@/features/auth/hooks/useMe';
import { BackfillProgress } from '@/features/repos/components/BackfillProgress';
import { reposQueryOptions, useRepos } from '@/features/repos/hooks/useRepos';
import { env } from '@/lib/env';


export const Route = createFileRoute('/_authed/repos/')({
  validateSearch: reposSearch,
  loaderDeps: ({ search }) => search,
  loader: ({ context, deps }) => {
    void context.queryClient.prefetchInfiniteQuery(reposQueryOptions(deps));
  },
  component: ReposPage,
});

function InstallButton() {
  return (
    <Button asChild>
      <a href={env.VITE_GITHUB_APP_INSTALL_URL} target="_blank" rel="noreferrer">
        <GitHubMark />
        Install the GitHub App
        <span className="sr-only">(opens in a new tab)</span>
      </a>
    </Button>
  );
}

/** Search box: debounced 300 ms into `?q=`. */
function RepoSearch({ q }: { q: string | undefined }) {
  const navigate = Route.useNavigate();
  const [value, setValue] = useState(q ?? '');
  // Back/forward changes `q`: adopt it (derived state, set during render).
  const [syncedQ, setSyncedQ] = useState(q);
  if (q !== syncedQ) {
    setSyncedQ(q);
    setValue(q ?? '');
  }
  useEffect(() => {
    const next = value.trim() || undefined;
    if (next === q) return;
    const t = window.setTimeout(
      () => void navigate({ search: (prev) => ({ ...prev, q: next }), replace: true }),
      300,
    );
    return () => window.clearTimeout(t);
  }, [value, q, navigate]);
  return (
    <Input
      type="search"
      aria-label="Search repositories"
      placeholder="Search repositories"
      value={value}
      onChange={(e) => setValue(e.target.value)}
      className="max-w-xs"
    />
  );
}

/** S2 · Repo list. F1 finishes the table and paging details. */
function ReposPage() {
  const search = Route.useSearch();
  const me = useMe();
  const repos = useRepos(search);

  if (me.data && me.data.installations.length === 0) {
    return (
      <EmptyState
        icon={GitHubMark}
        title="Install AHAL on GitHub to get started"
        description="AHAL needs its GitHub App on the repositories you want it to analyse."
        action={<InstallButton />}
      />
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-2xl font-semibold tracking-tight">Repositories</h1>
        <RepoSearch q={search.q} />
      </div>
      <QueryView query={repos} skeleton={<PageSkeleton cards={0} />}>
        {(data) => {
          const rows = data.pages.flatMap((p) => p.data);
          if (rows.length === 0 && search.q) {
            return (
              <EmptyState
                title="No repositories match your search"
                description={`Nothing matches “${search.q}”.`}
                action={
                  <Button asChild variant="outline">
                    <Link to="/repos" search={{}}>
                      Clear search
                    </Link>
                  </Button>
                }
              />
            );
          }
          if (rows.length === 0) {
            return (
              <EmptyState
                title="No repositories yet"
                description="Add repositories to the AHAL GitHub App."
                action={<InstallButton />}
              />
            );
          }
          return (
            <>
              {/* F1: full S2 table (sorting, row links, low-history warning styling). */}
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Repository</TableHead>
                    <TableHead>History</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Last activity</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((repo) => (
                    <TableRow key={repo.id}>
                      <TableCell>
                        <Link
                          to="/repos/$repoId"
                          params={{ repoId: repo.id }}
                          className="inline-flex items-center gap-2 font-medium hover:underline"
                        >
                          {repo.private ? (
                            <Lock aria-label="Private" className="size-4" />
                          ) : (
                            <Globe aria-label="Public" className="size-4" />
                          )}
                          {repo.fullName}
                        </Link>
                      </TableCell>
                      <TableCell>
                        <TierBadge tier={repo.tier} />
                      </TableCell>
                      <TableCell>
                        <BackfillProgress backfill={repo.backfill} />
                      </TableCell>
                      <TableCell>
                        <RelativeTime iso={repo.lastActivityAt} />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              {repos.hasNextPage && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={repos.isFetchingNextPage}
                  onClick={() => void repos.fetchNextPage()}
                >
                  Load more
                </Button>
              )}
            </>
          );
        }}
      </QueryView>
    </div>
  );
}
