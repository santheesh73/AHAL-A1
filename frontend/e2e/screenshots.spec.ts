// Review screenshots (kickoff §6): every route, light and dark, 1280 and 375 px wide.
// Opt-in so the regular e2e run stays fast: SCREENSHOTS=1 pnpm e2e screenshots
import { test } from '@playwright/test';

import { ROUTES } from './routes';
import { hideDevOverlays, open } from './support';

const DIR = 'e2e/screenshots/F0';

test.skip(!process.env.SCREENSHOTS, 'set SCREENSHOTS=1 to render review screenshots');

for (const scheme of ['light', 'dark'] as const) {
  for (const width of [1280, 375]) {
    test.describe(`${scheme} ${width}`, () => {
      test.use({ colorScheme: scheme, viewport: { width, height: width === 375 ? 812 : 900 } });
      for (const route of ROUTES) {
        test(route.name, async ({ page }) => {
          await open(page, route.path, route.mock);
          await hideDevOverlays(page);
          await page.screenshot({ path: `${DIR}/${route.name}-${scheme}-${width}.png`, fullPage: true });
        });
      }
    });
  }
}
