// Spec §12 budgets, measured in Chromium on a production build. The spec's condition is "cable,
// mid-range laptop": CDP network throttling to the WebPageTest Cable profile (5 Mbps down, 1 Mbps
// up, 28 ms RTT) and CPU ×PERF_CPU (default 1, as in Lighthouse's desktop preset; PERF_CPU=2 is the
// stress run in the report). Each page
// load is measured five times and the median is checked. On mocks, API answers also wait MSW's
// 300–800 ms latency by design, so mock numbers are an upper bound.
import { expect, test, type Page } from '@playwright/test';

const REPO = 'repo_01JD8Y6Q3W';
const PRED = 'pred_01JDA1P9Q8';
const RUNS = 5;
const MOCK = process.env.PERF_API !== 'live';
const CPU = Number(process.env.PERF_CPU ?? 1);

declare global {
  interface Window {
    __vitals: { lcp: number; cls: number; inp: number };
  }
}

/** LCP, CLS (session sum without recent input) and the slowest interaction (INP proxy). */
const VITALS = () => {
  window.__vitals = { lcp: 0, cls: 0, inp: 0 };
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) window.__vitals.lcp = e.startTime;
  }).observe({ type: 'largest-contentful-paint', buffered: true });
  new PerformanceObserver((list) => {
    for (const e of list.getEntries() as (PerformanceEntry & {
      value: number;
      hadRecentInput: boolean;
    })[])
      if (!e.hadRecentInput) window.__vitals.cls += e.value;
  }).observe({ type: 'layout-shift', buffered: true });
  new PerformanceObserver((list) => {
    for (const e of list.getEntries() as (PerformanceEntry & { interactionId?: number })[])
      if (e.interactionId) window.__vitals.inp = Math.max(window.__vitals.inp, e.duration);
  }).observe({ type: 'event', buffered: true, durationThreshold: 16 } as PerformanceObserverInit);
};

async function throttle(page: Page): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 28,
    downloadThroughput: (5 * 1000 * 1000) / 8,
    uploadThroughput: (1000 * 1000) / 8,
  });
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU });
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;

function record(name: string, values: number[], unit = 'ms') {
  const v = values.map((x) => (unit === 'ms' ? Math.round(x) : Number(x.toFixed(3))));
  test.info().annotations.push({
    type: name,
    description: `median ${median(v)} ${unit} (runs ${v.join(', ')})`,
  });
  process.stdout.write(
    `[perf] ${MOCK ? 'mock' : 'live'} ${name}: median ${median(v)} ${unit} (runs ${v.join(', ')})\n`,
  );
}

test.describe('spec §12 budgets', () => {
  test('repo list: LCP ≤ 2.0 s, CLS ≤ 0.1, INP ≤ 200 ms', async ({ browser }) => {
    const lcp: number[] = [];
    const cls: number[] = [];
    const inp: number[] = [];
    for (let i = 0; i < RUNS; i++) {
      // A fresh context each run: cold cache, as on a first visit.
      const context = await browser.newContext({
        storageState: test.info().project.use.storageState,
      });
      const page = await context.newPage();
      await page.addInitScript(VITALS);
      await throttle(page);
      await page.goto('/repos');
      await expect(page.getByRole('table').getByRole('link').first()).toBeVisible({
        timeout: 30_000,
      });
      await page.waitForTimeout(1000);
      lcp.push(await page.evaluate(() => window.__vitals.lcp));
      // Interactions: type in the search box, then open the theme menu.
      await page.getByRole('searchbox').first().pressSequentially('store', { delay: 50 });
      await page.getByRole('button', { name: 'Theme' }).click();
      await page.keyboard.press('Escape');
      await page.waitForTimeout(500);
      const v = await page.evaluate(() => window.__vitals);
      cls.push(v.cls);
      inp.push(v.inp);
      await context.close();
    }
    record('repo-list LCP', lcp);
    record('repo-list CLS', cls, '');
    record('repo-list INP', inp);
    expect(median(lcp)).toBeLessThanOrEqual(2000);
    expect(median(cls)).toBeLessThanOrEqual(0.1);
    expect(median(inp)).toBeLessThanOrEqual(200);
  });

  test('graph with 500 nodes is interactive ≤ 3 s after opening the tab', async ({ browser }) => {
    test.skip(!MOCK, 'the seeded live world has no 500-node graph');
    const times: number[] = [];
    for (let i = 0; i < RUNS; i++) {
      const context = await browser.newContext();
      const page = await context.newPage();
      await throttle(page);
      await page.goto(`/predictions/${PRED}?mock=E10:high,E11:large`);
      await expect(page.getByRole('tab', { name: /Graph/ })).toBeVisible({ timeout: 30_000 });
      // A reader opens the tab after a moment on the report: the idle preload has run by then.
      await page.waitForLoadState('networkidle');
      await page.waitForTimeout(1000);
      const start = Date.now();
      await page.getByRole('tab', { name: /Graph/ }).click();
      await expect(page.getByRole('img', { name: /Blast-radius graph of 500 nodes/ })).toBeVisible({
        timeout: 30_000,
      });
      // Interactive: the main thread answers a click on the canvas.
      await page.getByRole('img', { name: /Blast-radius graph/ }).click();
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0))));
      times.push(Date.now() - start);
      await context.close();
    }
    record('graph-500 interactive', times);
    expect(median(times)).toBeLessThanOrEqual(3000);
  });

  test('graph with 500 nodes from a cold deep link', async ({ browser }) => {
    test.skip(!MOCK, 'the seeded live world has no 500-node graph');
    const times: number[] = [];
    for (let i = 0; i < RUNS; i++) {
      const context = await browser.newContext();
      const page = await context.newPage();
      await throttle(page);
      const start = Date.now();
      // Nothing is preloaded or cached: app, MSW, report, graph chunk, data and layout.
      await page.goto(`/predictions/${PRED}?tab=graph&mock=E10:high,E11:large`);
      const canvas = page.getByRole('img', { name: /Blast-radius graph of 500 nodes/ });
      await canvas.click({ timeout: 30_000 });
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0))));
      times.push(Date.now() - start);
      await context.close();
    }
    // Reported, not asserted: spec §12 budgets the tab, not a whole cold page load.
    record('graph-500 cold deep link', times);
  });

  test('overview and report pages keep CLS ≤ 0.1', async ({ browser }) => {
    const paths = [`/repos/${REPO}`, `/predictions/${PRED}`, `/repos/${REPO}/accuracy`];
    // A new repo: the Get started card shows above the overview (MSW state; mocks only).
    if (MOCK) paths.push(`/repos/${REPO}?mock=E14:no-backtest`);
    for (const path of paths) {
      const lcp: number[] = [];
      const cls: number[] = [];
      for (let i = 0; i < RUNS; i++) {
        const context = await browser.newContext({
          storageState: test.info().project.use.storageState,
        });
        const page = await context.newPage();
        await page.addInitScript(VITALS);
        await throttle(page);
        await page.goto(path);
        await page.waitForLoadState('networkidle');
        await page.waitForTimeout(2500);
        const v = await page.evaluate(() => window.__vitals);
        lcp.push(v.lcp);
        cls.push(v.cls);
        await context.close();
      }
      record(`${path} LCP`, lcp);
      record(`${path} CLS`, cls, '');
      expect(median(cls), path).toBeLessThanOrEqual(0.1);
    }
  });
});
