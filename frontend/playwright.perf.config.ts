// F6 performance budgets (spec §12) on a production build, throttled: `pnpm e2e:perf`.
// PERF_API=mock (default) serves the build on MSW mocks; PERF_API=live runs it against the real API
// (frontend/scripts/live-stack.sh must be running; port 5173 is the origin the API allows).
import { defineConfig, devices } from '@playwright/test';

import { STORAGE_STATE } from './e2e/live/global-setup';

const live = process.env.PERF_API === 'live';
const port = live ? 5173 : 4174;
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined;
// Under node_modules: ignored by lint, depcruise and git, and never mixed up with the real build.
const outDir = 'node_modules/.ahal-perf';

export default defineConfig({
  testDir: './e2e/perf',
  outputDir: './test-results/perf',
  fullyParallel: false,
  // One at a time: measurements share the CPU.
  workers: 1,
  reporter: 'list',
  timeout: 120_000,
  globalSetup: live ? './e2e/live/global-setup.ts' : undefined,
  use: {
    baseURL: `http://localhost:${port}`,
    storageState: live ? STORAGE_STATE : undefined,
    trace: 'off',
    launchOptions: { executablePath },
  },
  projects: [{ name: live ? 'perf-live' : 'perf-mock', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: `pnpm exec vite build --outDir ${outDir} --emptyOutDir && pnpm exec vite preview --outDir ${outDir} --port ${port} --strictPort`,
    url: `http://localhost:${port}`,
    reuseExistingServer: false,
    timeout: 180_000,
    env: { VITE_API_MODE: live ? 'live' : 'mock' },
  },
});
