import { createFileRoute, Outlet } from '@tanstack/react-router';

import { RepoFrame } from '../-shell/RepoFrame';

import { PageSkeleton } from '@/components/common/PageSkeleton';
import { QueryView } from '@/components/common/QueryView';
import { repoQueryOptions, useRepo } from '@/features/repos/hooks/useRepo';


/** Repo layout: header, sub-nav, breadcrumbs (spec §7). */
export const Route = createFileRoute('/_authed/repos/$repoId')({
  loader: ({ context, params }) => {
    void context.queryClient.prefetchQuery(repoQueryOptions(params.repoId));
  },
  component: RepoLayout,
});

function RepoLayout() {
  const { repoId } = Route.useParams();
  const repo = useRepo(repoId);
  return (
    <QueryView
      query={repo}
      skeleton={<PageSkeleton />}
      // The page below has its own notice, so this one says what it is about.
      refreshNotice="Couldn't refresh the repository's details. The header shows what was loaded before."
    >
      {(data) => (
        <RepoFrame repo={data}>
          <Outlet />
        </RepoFrame>
      )}
    </QueryView>
  );
}
