// Review screenshots (kickoff §6): light and dark, 1280 and 375 px wide.
// Opt-in so the regular e2e run stays fast: SCREENSHOTS=1 pnpm e2e screenshots
// SCREENSHOTS=F1|F2 renders only the states that milestone touched into e2e/screenshots/<F1|F2>/; SCREENSHOTS=1 renders
// every state into e2e/screenshots/F0/ (the F0 set).
import { test } from '@playwright/test';

import { ROUTES } from './routes';
import { hideDevOverlays, open } from './support';

const MILESTONE =
  process.env.SCREENSHOTS === 'F1' || process.env.SCREENSHOTS === 'F2' ? process.env.SCREENSHOTS : 'F0';
const DIR = `e2e/screenshots/${MILESTONE}`;
const STATES = MILESTONE === 'F0' ? ROUTES : ROUTES.filter((r) => r.milestone === MILESTONE);

test.skip(!process.env.SCREENSHOTS, 'set SCREENSHOTS=1 to render review screenshots');

for (const scheme of ['light', 'dark'] as const) {
  for (const width of [1280, 375]) {
    test.describe(`${scheme} ${width}`, () => {
      test.use({ colorScheme: scheme, viewport: { width, height: width === 375 ? 812 : 900 } });
      for (const route of STATES) {
        test(route.name, async ({ page }) => {
          await open(page, route.path, route.mock);
          await route.after?.(page);
          await hideDevOverlays(page);
          await page.screenshot({ path: `${DIR}/${route.name}-${scheme}-${width}.png`, fullPage: true });
        });
      }
    });
  }
}
