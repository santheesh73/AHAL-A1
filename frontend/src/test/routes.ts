import { createMemoryHistory } from '@tanstack/react-router';

import { testQueryClient } from './render';

import { createAppRouter } from '@/lib/router';
import type { FileRoutesById } from '@/routeTree.gen';

/**
 * Loads the code chunks of these routes and of their layouts. Call it in `beforeAll`: importing a
 * page for the first time can take seconds on a busy machine, and that must not count against the
 * waits inside the tests.
 */
export async function loadRoutes(...ids: (keyof FileRoutesById)[]): Promise<void> {
  const router = createAppRouter(testQueryClient(), createMemoryHistory());
  type AnyRoute = Parameters<typeof router.loadRouteChunk>[0];
  const load = async (route: AnyRoute): Promise<void> => {
    await router.loadRouteChunk(route);
    if (route.parentRoute) await load(route.parentRoute as AnyRoute);
  };
  await Promise.all(ids.map((id) => load(router.routesById[id])));
}

/** For `beforeAll`: the first import may be slow; the tests' own waits stay short. */
export const LOAD_ROUTES_MS = 60_000;
