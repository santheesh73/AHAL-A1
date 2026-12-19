import type { QueryClient } from '@tanstack/react-query';

/** Context every route receives. Kept apart from router.tsx so __root.tsx does not import the route tree's owner. */
export interface RouterContext {
  queryClient: QueryClient;
}
