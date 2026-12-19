import '@testing-library/jest-dom/vitest';
import { afterAll, afterEach, beforeAll } from 'vitest';

import { server } from '@/mocks/server';
import { resetMockStates } from '@/mocks/state';

// Every test talks to the registry-driven MSW handlers; unhandled requests fail the test.
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => {
  server.resetHandlers();
  resetMockStates();
});
afterAll(() => server.close());
