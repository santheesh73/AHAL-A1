import { setupWorker } from 'msw/browser';

import { createHandlers, seededLatency } from './handlers';
import { applyMockParamFromUrl } from './state';

/** Starts the MSW service worker (mock mode only); resolves once it intercepts requests. */
export async function startBrowserMocks(): Promise<void> {
  applyMockParamFromUrl();
  const worker = setupWorker(...createHandlers({ latency: seededLatency() }));
  await worker.start({
    onUnhandledRequest: 'bypass',
    quiet: true,
    serviceWorker: { url: '/mockServiceWorker.js' },
  });
}
