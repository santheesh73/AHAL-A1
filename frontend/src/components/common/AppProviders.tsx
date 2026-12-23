import { type QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { lazy, type ReactNode, Suspense } from 'react';

import { Toaster } from '@/components/ui/sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { env } from '@/lib/env';
import { ThemeProvider } from '@/lib/theme';

const MockPanel = __AHAL_MOCKS__
  ? lazy(() => import('@/mocks/MockPanel').then((m) => ({ default: m.MockPanel })))
  : null;
const QueryDevtools = lazy(() =>
  import('@tanstack/react-query-devtools').then((m) => ({ default: m.ReactQueryDevtools })),
);

const showDevTools = import.meta.env.DEV && import.meta.env.MODE !== 'test';

/** App-wide providers. Wraps the router, so error and not-found screens get them too. */
export function AppProviders({ queryClient, children }: { queryClient: QueryClient; children: ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <TooltipProvider delayDuration={300}>
          {children}
          <Toaster position="bottom-left" closeButton />
          {showDevTools && (
            <Suspense fallback={null}>
              {MockPanel && env.VITE_API_MODE === 'mock' && <MockPanel />}
              <QueryDevtools buttonPosition="bottom-left" />
            </Suspense>
          )}
        </TooltipProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );
}
