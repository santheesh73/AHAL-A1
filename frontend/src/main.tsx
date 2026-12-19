import '@fontsource-variable/inter';
import '@fontsource-variable/jetbrains-mono';
import './styles/globals.css';

import { createRouter, RouterProvider } from '@tanstack/react-router';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { EnvErrorScreen } from '@/components/common/EnvErrorScreen';
import { env, envResult } from '@/lib/env';
import { routeTree } from '@/routeTree.gen';

const router = createRouter({ routeTree });

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}

const rootElement = document.getElementById('root');
if (!rootElement) throw new Error('#root is missing from index.html');
const root = createRoot(rootElement);

/** Mock mode: the MSW worker must be intercepting before the first request goes out. */
async function startMocks(): Promise<void> {
  if (!envResult.ok || env.VITE_API_MODE !== 'mock') return;
  const { startBrowserMocks } = await import('@/mocks/browser');
  await startBrowserMocks();
}

await startMocks();

root.render(
  <StrictMode>
    {envResult.ok ? (
      <RouterProvider router={router} />
    ) : (
      <EnvErrorScreen issues={envResult.issues} />
    )}
  </StrictMode>,
);
