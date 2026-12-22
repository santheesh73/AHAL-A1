import { setupServer } from 'msw/node';

import { createHandlers } from './handlers';

/** Node MSW server for Vitest: same registry handlers, no latency. */
export const server = setupServer(...createHandlers({ latency: () => 0, liveEndpoints: [] }));
