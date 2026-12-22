import { createFileRoute, Outlet } from '@tanstack/react-router';

import { AppShell, ShellSkeleton } from './-shell/AppShell';

import { QueryView } from '@/components/common/QueryView';
import { NotFoundPage } from '@/components/common/StatusPages';
import { meQueryOptions, useMe } from '@/features/auth/hooks/useMe';


/** Pathless layout for every signed-in page: loads `/me`, shows the shell; 401 → /login. */
export const Route = createFileRoute('/_authed')({
  loader: ({ context }) => {
    void context.queryClient.prefetchQuery(meQueryOptions());
  },
  component: AuthedLayout,
  notFoundComponent: NotFoundPage,
});

function AuthedLayout() {
  const me = useMe();
  return (
    <QueryView query={me} skeleton={<ShellSkeleton />} pageErrors={false} refreshNotice={false}>
      {(data) => (
        // Keyed by user: another user's page state (open dialogs, form edits) never carries over.
        <AppShell key={data.user.id} me={data}>
          <Outlet />
        </AppShell>
      )}
    </QueryView>
  );
}
