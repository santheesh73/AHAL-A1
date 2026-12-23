import '@fontsource-variable/inter';
import '@fontsource-variable/jetbrains-mono';
import './styles/globals.css';

import { RouterProvider } from '@tanstack/react-router';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { EnvErrorScreen } from '@/components/common/EnvErrorScreen';
import { env, envResult } from '@/lib/env';
import { createAppQueryClient } from '@/lib/query';
import { createAppRouter } from '@/lib/router';

const rootElement = document.getElementById('root');
if (!rootElement) throw new Error('#root is missing from index.html');
const root = createRoot(rootElement);

/** Mock mode: the MSW worker must be intercepting before the first request goes out. */
async function startMocks(): Promise<void> {
  if (__AHAL_MOCKS__ && envResult.ok && env.VITE_API_MODE === 'mock') {
    const { startBrowserMocks } = await import('@/mocks/browser');
    await startBrowserMocks();
  }
}

if (envResult.ok) {
  await startMocks();
  const router = createAppRouter(createAppQueryClient());
  root.render(
    <StrictMode>
      <RouterProvider router={router} />
    </StrictMode>,
  );
} else {
  root.render(
    <StrictMode>
      <EnvErrorScreen issues={envResult.issues} />
    </StrictMode>,
  );
}
