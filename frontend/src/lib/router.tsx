import type { QueryClient } from '@tanstack/react-query';
import { createRouter } from '@tanstack/react-router';

import { bindQueryClient, setUnauthenticatedHandler } from './api';
import { queryKeys } from './query';

import { AppProviders } from '@/components/common/AppProviders';
import { routeTree } from '@/routeTree.gen';

export type { RouterContext } from './routerContext';

/** Builds the router and wires the API client's 401 handling to client-side navigation. */
export function createAppRouter(queryClient: QueryClient, history?: Parameters<typeof createRouter>[0]['history']) {
  bindQueryClient(queryClient);
  const router = createRouter({
    routeTree,
    context: { queryClient },
    history,
    defaultPreload: 'intent',
    // Query owns caching; loaders only start fetches.
    defaultPreloadStaleTime: 0,
    scrollRestoration: true,
    Wrap: ({ children }) => <AppProviders queryClient={queryClient}>{children}</AppProviders>,
  });
  setUnauthenticatedHandler((error) => {
    const { pathname, href } = router.state.location;
    if (pathname === '/login') return;
    // The session is gone whichever request saw the 401 (spec §5.2). Mark `/me` signed out before
    // navigating: a still-fresh cached `/me` would send the login page straight back to `returnTo`.
    // The error stays so the login page renders the signed-out state without refetching. A `/me`
    // still in flight (loaders fetch page data alongside it) is marked again once it settles, before
    // its observers are notified, so its late success cannot undo the sign-out.
    const me = queryClient.getQueryCache().find({ queryKey: queryKeys.me() });
    const markSignedOut = () =>
      me?.setState({
        data: undefined,
        dataUpdatedAt: 0,
        error,
        errorUpdatedAt: Date.now(),
        status: 'error',
        fetchStatus: 'idle',
      });
    const inFlight = me?.promise;
    markSignedOut();
    if (inFlight) void inFlight.then(markSignedOut, markSignedOut);
    void router.navigate({ to: '/login', search: { returnTo: href } }).then(() => {
      queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== 'me' });
    });
  });
  return router;
}

export type AppRouter = ReturnType<typeof createAppRouter>;

declare module '@tanstack/react-router' {
  interface Register {
    router: AppRouter;
  }
  interface StaticDataRouteOption {
    /** Breadcrumb label for this route (spec §7). */
    crumb?: string;
  }
}
