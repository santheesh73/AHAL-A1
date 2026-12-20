// Live e2e (playwright.live.config.ts): checks the seeded API is up, reseeds the mock world (so a run
// that failed half-way cannot leave data behind), then signs in once through the backend's fake GitHub
// (real OAuth redirects, real session cookie) and saves the session for every test.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { chromium, type FullConfig, request } from '@playwright/test';

/** Written by scripts/live-stack.sh while it runs. */
const STACK_FILE = fileURLToPath(new URL('./.stack.env', import.meta.url));
const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

function reseed(): void {
  const databaseUrl =
    process.env.DATABASE_URL ??
    (existsSync(STACK_FILE)
      ? /^DATABASE_URL=(.+)$/m.exec(readFileSync(STACK_FILE, 'utf8'))?.[1]
      : undefined);
  if (!databaseUrl) {
    process.stdout.write('[e2e:live] no DATABASE_URL or live-stack file: not reseeding\n');
    return;
  }
  execFileSync('pnpm', ['--silent', 'db:seed:mock-world'], {
    cwd: REPO_ROOT,
    env: { ...process.env, DATABASE_URL: databaseUrl },
    stdio: 'inherit',
  });
}

export const STORAGE_STATE = 'e2e/live/.auth/session.json';

export default async function globalSetup(config: FullConfig): Promise<void> {
  const api = process.env.VITE_API_BASE_URL ?? 'http://localhost:4000';
  const http = await request.newContext();
  const health = await http.get(`${api}/healthz`).catch(() => null);
  await http.dispose();
  if (!health?.ok()) {
    throw new Error(`The API is not up at ${api}. Start it first: frontend/scripts/live-stack.sh`);
  }
  reseed();
  const { baseURL } = config.projects[0]!.use;
  const browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined,
  });
  const page = await browser.newPage({ baseURL });
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in with GitHub' }).click();
  await page.waitForURL(/\/repos(\?|$)/, { timeout: 20_000 });
  await page.context().storageState({ path: STORAGE_STATE });
  await browser.close();
}
