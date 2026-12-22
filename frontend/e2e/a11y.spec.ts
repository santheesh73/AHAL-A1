import { expect, test } from '@playwright/test';

import { ROUTES } from './routes';
import { expectNoAxeViolations, MOCK_ONLY, needsMocks, open, REPO, PRED } from './support';

// F6 WCAG 2.1 AA audit: every state, light and dark, at the three widths the spec designs for (§12).
const WIDTHS = [
  { width: 1280, height: 900 },
  { width: 1024, height: 768 },
  { width: 375, height: 812 },
] as const;

for (const scheme of ['light', 'dark'] as const) {
  for (const viewport of WIDTHS) {
    test.describe(`axe · ${scheme} · ${viewport.width}`, () => {
      test.use({ colorScheme: scheme, viewport });
      for (const route of ROUTES) {
        test(
          `${route.name} has no WCAG 2.1 AA violations`,
          needsMocks(route.mock) || route.writes ? MOCK_ONLY : {},
          async ({ page }) => {
            await open(page, route.path, route.mock);
            await route.after?.(page);
            await expectNoAxeViolations(page);
          },
        );
      }
    });
  }
}

// WCAG 1.4.10 Reflow: at 320 CSS px (400% zoom of 1280) the page itself never scrolls sideways.
// Data tables may scroll inside their own container, which 1.4.10 allows.
test.describe('reflow · 320 px', () => {
  test.use({ viewport: { width: 320, height: 640 } });
  const pages = [
    ['repos', '/repos'],
    ['overview', `/repos/${REPO}`],
    ['prs', `/repos/${REPO}/prs`],
    ['pr', `/repos/${REPO}/prs/482`],
    ['prediction', `/predictions/${PRED}`],
    ['graph', `/predictions/${PRED}?tab=graph`],
    ['accuracy', `/repos/${REPO}/accuracy`],
    ['settings', `/repos/${REPO}/settings`],
  ] as const;
  for (const [name, path] of pages) {
    test(`${name} has no page-level horizontal scroll`, async ({ page }) => {
      await open(page, path);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
    });
  }
});

// prefers-reduced-motion: no animation or transition runs for longer than a frame.
test.describe('reduced motion', () => {
  test.use({ reducedMotion: 'reduce' });
  test('overview, report and accuracy run no motion', async ({ page }) => {
    for (const path of [`/repos/${REPO}`, `/predictions/${PRED}`, `/repos/${REPO}/accuracy`]) {
      await open(page, path);
      const long = await page.evaluate(() =>
        document
          .getAnimations()
          .map((a) => Number(a.effect?.getTiming().duration ?? 0))
          .filter((d) => d > 20),
      );
      expect(long, path).toEqual([]);
      const spinning = await page.locator('.animate-spin').count();
      expect(spinning, path).toBe(0);
    }
  });
});

// WCAG 2.1.1: a table wider than the screen is a focusable region that scrolls with the arrow keys.
test.describe('keyboard · wide tables at 375 px', () => {
  test.use({ viewport: { width: 375, height: 812 } });
  test('the baselines table scrolls sideways by keyboard', async ({ page }) => {
    await open(page, `/repos/${REPO}/accuracy`);
    const baselines = page.getByRole('region', { name: 'Recall vs baselines' });
    await baselines.getByRole('button', { name: 'View as table' }).click();
    const scroller = baselines.getByRole('region', { name: /\(scrolls sideways\)$/ });
    await expect(scroller).toHaveAttribute('tabindex', '0');
    await scroller.focus();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => scroller.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
  });
});

// WCAG 2.4.7 / 2.1.2: Tab through each main page; every stop shows a focus indicator and focus
// keeps moving (no trap). The first Tab reaches the skip link.
test.describe('keyboard · focus is visible and never trapped', () => {
  const pages = [
    ['repos', '/repos'],
    ['overview', `/repos/${REPO}`],
    ['prs', `/repos/${REPO}/prs`],
    ['prediction', `/predictions/${PRED}`],
    ['graph list', `/predictions/${PRED}?tab=graph&view=list`],
    ['accuracy', `/repos/${REPO}/accuracy`],
    ['settings', `/repos/${REPO}/settings`],
  ] as const;
  for (const [name, path] of pages) {
    test(name, async ({ page }) => {
      await open(page, path);
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await page.keyboard.press('Tab');
      await expect(page.locator(':focus')).toHaveText(/Skip to (main )?content/i);
      const seen: string[] = [];
      for (let i = 0; i < 40; i++) {
        await page.keyboard.press('Tab');
        const stop = await page.evaluate(() => {
          const el = document.activeElement as HTMLElement | null;
          if (!el || el === document.body) return null;
          // Dev-only overlays (Mock panel, Query devtools) are not part of the app.
          if (el.closest('[data-dev-only], .tsqd-parent-container'))
            return { id: 'dev-only', ring: true };
          // The indicator must be something focus adds: compare with the same element unfocused
          // (buttons and inputs carry a shadow at rest, so "has a box-shadow" alone proves nothing).
          // Only what paints: shadows with a visible colour and a non-zero size.
          const paintedShadows = (v: string) =>
            v === 'none'
              ? ''
              : v
                  .split(/,(?![^(]*\))/)
                  .map((sh) => sh.trim())
                  .filter((sh) => {
                    const alpha = /rgba?\(([^)]*)\)/.exec(sh)?.[1]?.split(',')[3];
                    const visible = alpha === undefined || parseFloat(alpha) > 0;
                    const sizes = sh.replace(/rgba?\([^)]*\)/, '').match(/-?[\d.]+px/g) ?? [];
                    return visible && sizes.some((n) => parseFloat(n) !== 0);
                  })
                  .join(',');
          const look = () => {
            // Read the end state of focus transitions (shadcn animates box-shadow), not frame one.
            for (const a of el.getAnimations()) a.finish();
            const s = getComputedStyle(el);
            const outline = s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0;
            const border = parseFloat(s.borderTopWidth) > 0 ? s.borderColor : '';
            return `${outline ? s.outline : ''}|${paintedShadows(s.boxShadow)}|${border}`;
          };
          const focusedLook = look();
          el.blur();
          const restLook = look();
          el.focus();
          const ring = focusedLook !== restLook;
          // A per-element id, so two look-alike controls side by side are told apart.
          el.dataset.focusStop ??= String(document.querySelectorAll('[data-focus-stop]').length);
          const name = el.getAttribute('aria-label') ?? el.textContent?.trim().slice(0, 40);
          return { id: `${el.tagName}#${el.dataset.focusStop}:${name}`, ring };
        });
        if (!stop) break; // left the page (browser chrome): fine
        expect(stop.ring, `no focus indicator on ${stop.id}`).toBe(true);
        seen.push(stop.id);
      }
      // Not trapped: no stop repeats back-to-back.
      for (let i = 1; i < seen.length; i++)
        if (seen[i] !== 'dev-only') expect(seen[i], `stuck on ${seen[i]}`).not.toBe(seen[i - 1]);
    });
  }
});
