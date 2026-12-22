import { createRootRouteWithContext, Outlet } from '@tanstack/react-router';

import { CrashScreen, NotFoundPage } from '@/components/common/StatusPages';
import { isApiError } from '@/lib/errors';
import type { RouterContext } from '@/lib/routerContext';

export const Route = createRootRouteWithContext<RouterContext>()({
  component: RootComponent,
  errorComponent: ({ error }) => <CrashScreen requestId={isApiError(error) ? error.requestId : null} />,
  notFoundComponent: () => (
    <main id="main" tabIndex={-1} className="mx-auto max-w-2xl p-6 outline-none">
      <NotFoundPage />
    </main>
  ),
});

function RootComponent() {
  return (
    <>
      <a
        href="#main"
        className="bg-background focus-visible:ring-ring sr-only z-50 rounded-md px-3 py-2 focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        Skip to content
      </a>
      <Outlet />
    </>
  );
}
