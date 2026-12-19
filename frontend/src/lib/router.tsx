import type { QueryClient } from '@tanstack/react-query';
import { createRouter } from '@tanstack/react-router';

import { bindQueryClient, setUnauthenticatedHandler } from './api';

import { AppProviders } from '@/components/common/AppProviders';
import { routeTree } from '@/routeTree.gen';


export interface RouterContext {
  queryClient: QueryClient;
}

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
  setUnauthenticatedHandler(() => {
    const { pathname, href } = router.state.location;
    if (pathname === '/login') return;
    // Keep the `/me` error so the login page can render the signed-out state without refetching.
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
