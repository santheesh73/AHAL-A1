// E2E against the real API on the seeded mock world (frontend/scripts/live-stack.sh must be running).
// Runs every test except `@mock-only` ones (MSW states, Mock panel, screenshots), plus the `@live-only`
// spec. One worker: tests share one database and restore what they change.
import { defineConfig, devices } from '@playwright/test';

import { STORAGE_STATE } from './e2e/live/global-setup';

const port = 5173;
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined;
process.env.E2E_LIVE = '1';

export default defineConfig({
  testDir: './e2e',
  outputDir: './test-results/live',
  grepInvert: /@mock-only/,
  // Budgets run on a production build: playwright.perf.config.ts.
  testIgnore: ['**/perf/**'],
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI
    ? [['list'], ['html', { open: 'never', outputFolder: 'playwright-report/live' }]]
    : 'list',
  timeout: 30_000,
  expect: { timeout: 8_000 },
  globalSetup: './e2e/live/global-setup.ts',
  use: {
    baseURL: `http://localhost:${port}`,
    storageState: STORAGE_STATE,
    trace: 'off',
    launchOptions: { executablePath },
  },
  projects: [{ name: 'chromium-live', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: `pnpm exec vite --port ${port} --strictPort`,
    url: `http://localhost:${port}`,
    // Never reuse a dev server: it may be on mocks.
    reuseExistingServer: false,
    timeout: 60_000,
    env: { VITE_API_MODE: 'live' },
  },
});
