import { createFileRoute, Link } from '@tanstack/react-router';
import { useEffect, useState } from 'react';

import type { MeResponse } from '@ahal/contracts';

import { reposSearch } from '../-search';

import { EmptyState } from '@/components/common/EmptyState';
import { GitHubMark } from '@/components/common/GitHubMark';
import { PageSkeleton } from '@/components/common/PageSkeleton';
import { QueryView } from '@/components/common/QueryView';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useMe } from '@/features/auth/hooks/useMe';
import { RepoTable } from '@/features/repos/components/RepoTable';
import { reposQueryOptions, useRepos } from '@/features/repos/hooks/useRepos';
import { ANALYTICS } from '@/lib/analytics';
import { env } from '@/lib/env';
import { SEARCH_MAX } from '@/lib/search';

const ALL_INSTALLATIONS = 'all';

export const Route = createFileRoute('/_authed/repos/')({
  validateSearch: reposSearch,
  loaderDeps: ({ search }) => search,
  loader: ({ context, deps }) => {
    void context.queryClient.prefetchInfiniteQuery(reposQueryOptions(deps));
  },
  component: ReposPage,
});

/** Installation filter (`?installationId=`), shown only with more than one installation. */
function InstallationFilter({
  installations,
  installationId,
}: {
  installations: MeResponse['installations'];
  installationId: string | undefined;
}) {
  const navigate = Route.useNavigate();
  if (installations.length <= 1) return null;
  return (
    <Select
      value={installationId ?? ALL_INSTALLATIONS}
      onValueChange={(value) =>
        void navigate({
          search: (prev) => ({
            ...prev,
            installationId: value === ALL_INSTALLATIONS ? undefined : value,
          }),
        })
      }
    >
      <SelectTrigger aria-label="Filter by installation" className="w-48">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={ALL_INSTALLATIONS}>All installations</SelectItem>
        {installations.map((inst) => (
          <SelectItem key={inst.id} value={inst.id}>
            {inst.accountLogin}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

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
  // What this box last wrote to the URL: when that lands, keep what was typed since.
  const [emitted, setEmitted] = useState(q);
  if (q !== syncedQ) {
    setSyncedQ(q);
    if (q !== emitted) {
      setEmitted(q);
      setValue(q ?? '');
    }
  }
  useEffect(() => {
    const next = value.trim() || undefined;
    if (next === q) return;
    const t = window.setTimeout(() => {
      setEmitted(next);
      void navigate({ search: (prev) => ({ ...prev, q: next }), replace: true });
    }, 300);
    return () => window.clearTimeout(t);
  }, [value, q, navigate]);
  return (
    <Input
      type="search"
      aria-label="Search repositories"
      placeholder="Search repositories"
      maxLength={SEARCH_MAX}
      value={value}
      onChange={(e) => setValue(e.target.value)}
      className="max-w-xs"
    />
  );
}

/** S2 · Repo list. */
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
        <div className="flex flex-wrap items-center gap-2">
          {me.data && (
            <InstallationFilter
              installations={me.data.installations}
              installationId={search.installationId}
            />
          )}
          <RepoSearch q={search.q} />
        </div>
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
                    <Link to="/repos" search={(prev) => ({ ...prev, q: undefined })}>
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
              <RepoTable repos={rows} />
              {repos.hasNextPage && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={repos.isFetchingNextPage}
                  data-analytics={ANALYTICS.loadMore}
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
