// E2E against the Vite dev server on MSW mocks (VITE_API_MODE=mock). Traces are off unless asked for.
import { defineConfig, devices } from '@playwright/test';

const port = 5173;
// Containers with a pre-installed Chromium set this; CI installs its own browser.
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined;

export default defineConfig({
  testDir: './e2e',
  outputDir: './test-results',
  // `@live-only` tests need the real API (playwright.live.config.ts).
  grepInvert: /@live-only/,
  // Budgets run on a production build: playwright.perf.config.ts.
  testIgnore: ['**/perf/**'],
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  timeout: 30_000,
  expect: { timeout: 8_000 },
  use: {
    baseURL: `http://localhost:${port}`,
    trace: 'off',
    launchOptions: { executablePath },
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: `pnpm exec vite --port ${port} --strictPort`,
    url: `http://localhost:${port}`,
    // Never reuse a dev server: it may be on the live API (VITE_API_MODE=live pnpm dev).
    reuseExistingServer: false,
    timeout: 60_000,
    env: { VITE_API_MODE: 'mock' },
  },
});
