import { test } from '@playwright/test';

import { ROUTES } from './routes';
import { expectNoAxeViolations, open } from './support';

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`axe · ${scheme}`, () => {
    test.use({ colorScheme: scheme });
    for (const route of ROUTES) {
      test(`${route.name} has no WCAG 2.1 AA violations`, async ({ page }) => {
        await open(page, route.path, route.mock);
        await route.after?.(page);
        await expectNoAxeViolations(page);
      });
    }
  });
}
