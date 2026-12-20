// Live e2e (playwright.live.config.ts): checks the seeded API is up, then signs in once through the
// backend's fake GitHub (real OAuth redirects, real session cookie) and saves the session for every test.
import { chromium, type FullConfig, request } from '@playwright/test';

export const STORAGE_STATE = 'e2e/live/.auth/session.json';

export default async function globalSetup(config: FullConfig): Promise<void> {
  const api = process.env.VITE_API_BASE_URL ?? 'http://localhost:4000';
  const http = await request.newContext();
  const health = await http.get(`${api}/healthz`).catch(() => null);
  await http.dispose();
  if (!health?.ok()) {
    throw new Error(`The API is not up at ${api}. Start it first: frontend/scripts/live-stack.sh`);
  }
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
