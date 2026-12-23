import { expect, type Page, test } from '@playwright/test';

import { MOCK_ONLY, open, PRED, REPO } from './support';

test('signed out → login → sign in returns to the page asked for', MOCK_ONLY, async ({ page }) => {
  await open(page, `/repos/${REPO}/prs`, 'E04:error-401');
  await expect(page).toHaveURL(/\/login\?returnTo=/);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page.getByRole('button', { name: 'Sign in with GitHub' }).click();
  await expect(page).toHaveURL(new RegExp(`/repos/${REPO}/prs(\\?|$)`));
  await expect(page.getByRole('heading', { name: /pull requests/i })).toBeVisible();
});

test('click-through: repos → overview → PRs → PR → prediction → tabs → accuracy → settings', async ({
  page,
}) => {
  await open(page, '/');
  await expect(page).toHaveURL(/\/repos$/);
  await page
    .getByRole('link', { name: /storefront/ })
    .first()
    .click();
  await expect(page).toHaveURL(new RegExp(`/repos/${REPO}(\\?|$)`));

  const nav = page.getByRole('navigation', { name: /repository/i }).first();
  await nav.getByRole('link', { name: 'Pull requests' }).click();
  await expect(page).toHaveURL(new RegExp(`/repos/${REPO}/prs`));
  await page.getByRole('link', { name: /#482/ }).first().click();
  await expect(page).toHaveURL(new RegExp(`/repos/${REPO}/prs/482`));

  await page.getByRole('link', { name: 'Open report' }).click();
  await expect(page).toHaveURL(new RegExp(`/predictions/${PRED}`));
  await page.getByRole('tab', { name: /^Unresolved/ }).click();
  await expect(page).toHaveURL(/tab=unresolved/);
  await page.getByRole('tab', { name: /^Graph/ }).click();
  await expect(page).toHaveURL(/tab=graph/);

  // Tab switches replace the history entry, so Back returns to the PR.
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/repos/${REPO}/prs/482`));

  await open(page, `/repos/${REPO}`);
  await nav.getByRole('link', { name: 'Accuracy' }).click();
  await expect(page).toHaveURL(new RegExp(`/repos/${REPO}/accuracy`));
  await nav.getByRole('link', { name: /Settings/ }).click();
  await expect(page).toHaveURL(new RegExp(`/repos/${REPO}/settings`));
});

test(
  'Mock panel: switching E05 to empty shows the empty repo list',
  MOCK_ONLY,
  async ({ page }) => {
    await open(page, '/repos');
    await expect(page.getByRole('link', { name: /storefront/ }).first()).toBeVisible();
    await page.keyboard.press('Control+Shift+M');
    const panel = page.getByRole('region', { name: 'Mock states' });
    await expect(panel).toBeVisible();
    await panel.getByLabel(/^E05 /).selectOption('empty');
    await expect(page.getByRole('heading', { name: /no repositories/i })).toBeVisible();
    await panel.getByRole('button', { name: 'Reset all' }).click();
    await expect(page.getByRole('link', { name: /storefront/ }).first()).toBeVisible();
  },
);

test('keyboard: skip link first, then the shell in reading order', async ({ page }) => {
  await open(page, `/repos/${REPO}`);
  // The route writes its default search (?window=30d) first; wait for that before tabbing.
  await expect(page).toHaveURL(/window=30d/);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page.keyboard.press('Tab');
  const skip = page.getByRole('link', { name: 'Skip to content' });
  await expect(skip).toBeFocused();
  await expect(skip).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.locator('#main')).toBeFocused();

  // From a fresh load: every stop is visible and has an accessible name.
  await page.reload();
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  const stops: string[] = [];
  for (let i = 0; i < 14; i++) {
    await page.keyboard.press('Tab');
    const focused = page.locator(':focus');
    await expect(focused).toBeVisible();
    const name = await focused.evaluate(
      (el) => el.getAttribute('aria-label') ?? (el.textContent ?? '').trim(),
    );
    expect(name, `tab stop ${i} has a name`).not.toBe('');
    stops.push(name);
  }
  expect(stops[0]).toBe('Skip to content');
  expect(stops.some((s) => /Pull requests/.test(s))).toBe(true);
});

test(
  'a 401 from a page endpoint signs out once and stays on login (no redirect loop)',
  MOCK_ONLY,
  async ({ page }) => {
    await open(page, '/repos');
    await page.keyboard.press('Control+Shift+M');
    await page
      .getByRole('region', { name: 'Mock states' })
      .getByLabel(/^E05 /)
      .selectOption('error-401');
    await expect(page).toHaveURL(/\/login\?returnTo=%2Frepos/);
    await expect(page.getByRole('button', { name: 'Sign in with GitHub' })).toBeVisible();
    await page.waitForTimeout(1500);
    await expect(page).toHaveURL(/\/login/);
  },
);

test.describe('F1 · repo list and overview', () => {
  test('search and installation filter survive a reload', async ({ page }) => {
    await open(page, '/repos?installationId=inst_01JD8Y3A1B2C&q=store');
    await page.reload();
    await expect(page).toHaveURL(/installationId=inst_01JD8Y3A1B2C/);
    await expect(page).toHaveURL(/q=store/);
    await expect(page.getByRole('searchbox', { name: 'Search repositories' })).toHaveValue('store');
  });

  test('a click on empty space in a row opens the repo', async ({ page }) => {
    await open(page, '/repos');
    await page
      .locator('tbody tr')
      .first()
      .click({ position: { x: 4, y: 4 } });
    await expect(page).toHaveURL(new RegExp(`/repos/${REPO}`));
  });

  test(
    'E05 is requested again while a repo is backfilling (polling, no reload)',
    MOCK_ONLY,
    async ({ page }) => {
      test.setTimeout(45_000);
      const listRequests: string[] = [];
      page.on('request', (r) => {
        if (new URL(r.url()).pathname === '/api/v1/repos') listRequests.push(r.url());
      });
      await open(page, '/repos', 'E05:backfilling');
      const first = listRequests.length;
      expect(first).toBeGreaterThan(0);
      await expect.poll(() => listRequests.length, { timeout: 20_000 }).toBeGreaterThan(first);
    },
  );

  test('window selector writes ?window= and marks the choice', async ({ page }) => {
    await open(page, `/repos/${REPO}`);
    await page.getByRole('button', { name: '7d' }).click();
    await expect(page).toHaveURL(/window=7d/);
    await expect(page.getByRole('button', { name: '7d' })).toHaveAttribute('aria-pressed', 'true');
  });

  test('the risk trend toggles to a table by keyboard', async ({ page }) => {
    await open(page, `/repos/${REPO}`);
    const toggle = page
      .getByRole('region', { name: 'Risk trend' })
      .getByRole('button', { name: 'View as table' });
    await toggle.focus();
    await page.keyboard.press('Enter');
    await expect(
      page.getByRole('table', { name: 'Predictions per week by risk band' }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'View as chart' })).toBeFocused();
  });
});

test.describe('F2 · PR list, PR detail and report', () => {
  test('filters survive a reload and back/forward', async ({ page }) => {
    await open(page, '/repos/' + REPO + '/prs');
    const risk = page.getByRole('group', { name: 'Risk' });
    await risk.getByRole('button', { name: 'High' }).click();
    await expect(page).toHaveURL(/band=high/);
    await page
      .getByRole('group', { name: 'Sort by' })
      .getByRole('button', { name: 'Highest risk' })
      .click();
    await expect(page).toHaveURL(/sort=risk/);
    await page.reload();
    await expect(page).toHaveURL(/band=high/);
    await expect(page).toHaveURL(/sort=risk/);
    await expect(risk.getByRole('button', { name: 'High' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await page.goBack();
    await expect(page).not.toHaveURL(/sort=risk/);
    await expect(page).toHaveURL(/band=high/);
    await page.goBack();
    await expect(page).not.toHaveURL(/band=/);
  });

  test('rows are real links: href set, click on empty space opens the PR', async ({ page }) => {
    await open(page, '/repos/' + REPO + '/prs');
    const first = page.locator('tbody tr').first().getByRole('link').first();
    await expect(first).toHaveAttribute('href', new RegExp(`/repos/${REPO}/prs/\\d+`));
    await page
      .locator('tbody tr')
      .first()
      .click({ position: { x: 4, y: 4 } });
    await expect(page).toHaveURL(new RegExp(`/repos/${REPO}/prs/\\d+$`));
  });

  test(
    'the PR list is requested again while a row is queued or running',
    MOCK_ONLY,
    async ({ page }) => {
      const calls: string[] = [];
      page.on('request', (r) => {
        if (new URL(r.url()).pathname.endsWith(`/repos/${REPO}/prs`)) calls.push(r.url());
      });
      await open(page, '/repos/' + REPO + '/prs?state=all', 'E08:mixed-status');
      const before = calls.length;
      expect(before).toBeGreaterThan(0);
      await expect.poll(() => calls.length, { timeout: 25_000 }).toBeGreaterThan(before);
    },
  );

  test('evidence expands by keyboard and the tab survives a reload', async ({ page }) => {
    await open(page, `/predictions/${PRED}`, 'E10:high');
    const toggle = page.getByRole('button', { name: /Show evidence for/ }).first();
    await toggle.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('list', { name: 'Evidence path' })).toBeVisible();
    await page.getByRole('tab', { name: /^Tests/ }).click();
    await expect(page).toHaveURL(/tab=tests/);
    await page.reload();
    await expect(page.getByRole('tab', { name: /^Tests/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });

  test('copy button copies the exact command and announces it', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await open(page, `/predictions/${PRED}?tab=tests`, 'E10:high');
    const command = await page.locator('code').first().innerText();
    await page.getByRole('button', { name: /Copy command/ }).click();
    await expect(page.getByText('Copied')).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(command);
  });

  test('Unresolved shows its count in the tab label even at 0', MOCK_ONLY, async ({ page }) => {
    await open(page, `/predictions/${PRED}`, 'E10:zero-unresolved');
    await expect(page.getByRole('tab', { name: 'Unresolved (0)' })).toBeVisible();
  });
});

test.describe('F3 · blast-radius graph', () => {
  const graphReady = (page: Page, n: number) =>
    page.waitForFunction((count) => window.__ahalCy?.nodes().length === count, n, {
      timeout: 10_000,
    });

  test(
    'E11 large (500 nodes) is interactive within 3 s of opening the tab',
    MOCK_ONLY,
    async ({ page }) => {
      await open(page, `/predictions/${PRED}`, 'E10:high,E11:large');
      const start = Date.now();
      await page.getByRole('tab', { name: 'Graph' }).click();
      await graphReady(page, 500);
      // Interactive: a tap on a node selects it and opens its details.
      const id = await page.evaluate(() => {
        const cy = window.__ahalCy!;
        const node = cy.nodes()[10]!;
        node.emit('tap');
        return node.id();
      });
      await expect(page).toHaveURL(new RegExp(`node=${id}`));
      const ms = Date.now() - start;
      test.info().annotations.push({ type: 'interactive-ms', description: String(ms) });
      expect(ms).toBeLessThanOrEqual(3000);
    },
  );

  test('a click on a node in the canvas opens its details', async ({ page }) => {
    await open(page, `/predictions/${PRED}?tab=graph`, 'E10:high');
    await graphReady(page, 43);
    const pos = await page.evaluate(() => {
      const n = window.__ahalCy!.getElementById('item_01JDA1PA01');
      const p = n.renderedPosition();
      return { x: p.x, y: p.y };
    });
    const box = (await page.getByRole('img', { name: /Blast-radius graph/ }).boundingBox())!;
    await page.mouse.click(box.x + pos.x, box.y + pos.y);
    await expect(page).toHaveURL(/node=item_01JDA1PA01/);
    await expect(page.getByRole('region', { name: 'POST /checkout' })).toBeVisible();
  });

  test('zoom and fit change the viewport', async ({ page }) => {
    await open(page, `/predictions/${PRED}?tab=graph`, 'E10:high');
    await graphReady(page, 43);
    await page.waitForTimeout(400); // layout animation
    const zoom = () => page.evaluate(() => window.__ahalCy!.zoom());
    const before = await zoom();
    await page.getByRole('button', { name: 'Zoom in' }).click();
    expect(await zoom()).toBeGreaterThan(before);
    await page.getByRole('button', { name: 'Fit graph' }).click();
    expect(await zoom()).toBeCloseTo(before, 2);
  });

  test(
    'edges differ by line style, not colour alone (UNRESOLVED dotted)',
    MOCK_ONLY,
    async ({ page }) => {
      await open(page, `/predictions/${PRED}?tab=graph`, 'E10:high,E11:large');
      await graphReady(page, 500);
      const styles = await page.evaluate(() =>
        [
          ...new Set(
            window
              .__ahalCy!.edges()
              .map((e) => `${e.classes().join(' ')}:${e.style('line-style')}`),
          ),
        ].sort(),
      );
      expect(styles).toEqual(['history:dashed', 'static:solid', 'unresolved:dotted']);
    },
  );

  test('switching the theme restyles the open canvas', async ({ page }) => {
    await open(page, `/predictions/${PRED}?tab=graph`, 'E10:high');
    await graphReady(page, 43);
    const labelColour = () =>
      page.evaluate(() => String(window.__ahalCy!.nodes()[0]!.style('color')));
    const before = await labelColour();
    const toDark = (await page.evaluate(() => document.documentElement.classList.contains('dark')))
      ? 'Light'
      : 'Dark';
    await page.getByRole('button', { name: 'Theme' }).click();
    await page.getByRole('menuitemradio', { name: toDark }).click();
    await expect.poll(labelColour).not.toBe(before);
  });

  test('filters refetch, keep the selection and survive a reload', async ({ page }) => {
    await open(page, `/predictions/${PRED}?tab=graph&node=item_01JDA1PA01`, 'E10:high');
    await expect(page.getByRole('region', { name: 'POST /checkout' })).toBeVisible();
    // Details sit on the right of the canvas at 1280 px, not below it.
    const canvasBox = (await page.getByRole('img', { name: /Blast-radius graph/ }).boundingBox())!;
    const panelBox = (await page.getByRole('region', { name: 'POST /checkout' }).boundingBox())!;
    expect(panelBox.y).toBeLessThan(canvasBox.y + canvasBox.height);
    expect(canvasBox.x + canvasBox.width - (panelBox.x + panelBox.width)).toBeLessThan(24);
    expect(panelBox.width).toBeCloseTo(320, -1);
    const requests: string[] = [];
    page.on('request', (r) => {
      if (r.url().includes('/graph')) requests.push(r.url());
    });
    await page.getByRole('checkbox', { name: 'HISTORY' }).click();
    await expect(page).toHaveURL(/source=STATIC%2CBOTH|source=STATIC,BOTH/);
    await expect.poll(() => requests.some((u) => /source=STATIC(%2C|,)BOTH/.test(u))).toBe(true);
    await expect(page).toHaveURL(/node=item_01JDA1PA01/);
    await page.reload();
    await expect(page.getByRole('checkbox', { name: 'HISTORY' })).not.toBeChecked();
    await expect(page.getByRole('region', { name: 'POST /checkout' })).toBeVisible();
  });

  test('List view works by keyboard only', async ({ page }) => {
    await open(page, `/predictions/${PRED}?tab=graph`, 'E10:high');
    await page.getByRole('button', { name: 'List view' }).focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/view=list/);
    const table = page.getByRole('table', { name: 'Graph nodes' });
    await expect(table.getByRole('row')).toHaveCount(44);
    await table.getByRole('button', { name: /POST \/checkout/ }).focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/node=item_01JDA1PA01/);
    await expect(page.getByRole('heading', { name: 'POST /checkout' })).toBeFocused();
  });
});

test.describe('F4 · feedback and settings', () => {
  test('Mark as wrong and Undo, keyboard only', async ({ page }) => {
    await open(page, `/predictions/${PRED}`, 'E10:high');
    const posts: unknown[] = [];
    page.on('request', (r) => {
      if (r.method() === 'POST' && r.url().includes('/dismissals')) posts.push(r.postDataJSON());
    });
    await page.getByRole('button', { name: 'Mark as wrong: POST /checkout' }).focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Mark as wrong' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('radio', { name: 'Test-only change' }).focus();
    await page.keyboard.press('Space');
    await expect(dialog.getByRole('radio', { name: 'Test-only change' })).toBeChecked();
    await dialog.getByRole('button', { name: 'Mark as wrong' }).focus();
    await page.keyboard.press('Enter');
    await expect(dialog).toBeHidden();
    const undo = page.getByRole('button', { name: 'Undo marking POST /checkout as wrong' });
    await expect(undo).toBeFocused();
    await expect(page.getByText('Marked wrong · Test-only change')).toBeVisible();
    expect(posts).toEqual([{ reason: 'test_only' }]);
    await expect(undo).not.toHaveAttribute('aria-disabled', 'true');
    await page.keyboard.press('Enter');
    const mark = page.getByRole('button', { name: 'Mark as wrong: POST /checkout' });
    await expect(mark).toBeFocused();
  });

  for (const viewport of [
    { width: 375, height: 667 },
    { width: 1280, height: 800 },
  ]) {
    test(`a 500-character word fits the Mark as wrong dialog at ${viewport.width} px`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await open(page, `/predictions/${PRED}`, 'E10:high');
      await page.getByRole('button', { name: 'Mark as wrong: POST /checkout' }).click();
      const dialog = page.getByRole('dialog', { name: 'Mark as wrong' });
      const note = dialog.getByRole('textbox', { name: /^Note/ });
      const submit = dialog.getByRole('button', { name: 'Mark as wrong' });
      await expect(submit).toBeVisible();
      await page.waitForTimeout(300); // the opening zoom
      const before = (await dialog.boundingBox())!;
      await note.fill('W'.repeat(500));
      const after = (await dialog.boundingBox())!;
      expect(after.width).toBeCloseTo(before.width, 0);
      expect(after.y).toBeGreaterThanOrEqual(0);
      expect(after.y + after.height).toBeLessThanOrEqual(viewport.height);
      const box = (await note.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(after.x);
      expect(box.x + box.width).toBeLessThanOrEqual(after.x + after.width);
      expect(await note.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      await expect(submit).toBeInViewport({ ratio: 1 });
    });
  }

  test('settings save sends only the changed fields with If-Match', async ({ page }) => {
    // The ETag the form was built from (mock fixture or the live row's version).
    const loaded = page.waitForResponse(
      (r) => r.request().method() === 'GET' && /\/api\/v1\/repos\/[^/]+\/settings$/.test(r.url()),
    );
    await open(page, `/repos/${REPO}/settings`);
    const etag = (await loaded).headers()['etag'];
    expect(etag).toBeTruthy();
    const patches: { body: unknown; ifMatch: string | undefined }[] = [];
    page.on('request', (r) => {
      if (r.method() === 'PATCH')
        patches.push({ body: r.postDataJSON(), ifMatch: r.headers()['if-match'] });
    });
    const save = page.getByRole('button', { name: 'Save changes' });
    await expect(save).toBeDisabled();
    await page.getByRole('spinbutton', { name: 'Comment threshold' }).fill('45');
    await expect(page.getByText('PRs scoring below 45 get a check but no comment.')).toBeVisible();
    await save.click();
    await expect(page.getByText('Settings saved')).toBeVisible();
    expect(patches).toEqual([{ body: { commentThreshold: 45 }, ifMatch: etag }]);
    await expect(save).toBeDisabled();
    // Put the seeded value back (live runs share one database).
    await page.getByRole('spinbutton', { name: 'Comment threshold' }).fill('30');
    await save.click();
    await expect(save).toBeDisabled();
    expect(patches[1]?.body).toEqual({ commentThreshold: 30 });
  });

  test('gate_not_met shows the reason on the switch', MOCK_ONLY, async ({ page }) => {
    await open(page, `/repos/${REPO}/settings`, 'E16:gate-not-met');
    const enforce = page.getByRole('switch', { name: 'Enforce test selection' });
    await enforce.click();
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(
      page.getByText(/Enforced test selection needs a completed backtest/),
    ).toBeVisible();
    await expect(enforce).toHaveAttribute('aria-invalid', 'true');
  });

  test('leaving with unsaved changes asks first', async ({ page }) => {
    await open(page, `/repos/${REPO}/settings`);
    await page.getByRole('spinbutton', { name: 'Comment threshold' }).fill('45');
    await page.getByRole('link', { name: 'Pull requests' }).first().click();
    const dialog = page.getByRole('alertdialog', { name: 'Discard unsaved changes?' });
    await dialog.getByRole('button', { name: 'Stay' }).click();
    await expect(page).toHaveURL(new RegExp(`/repos/${REPO}/settings`));
    await page.getByRole('link', { name: 'Pull requests' }).first().click();
    await dialog.getByRole('button', { name: 'Discard changes' }).click();
    await expect(page).toHaveURL(new RegExp(`/repos/${REPO}/prs`));
  });
});

test.describe('F5 · accuracy', () => {
  test('charts render as labelled images; each has a table reached by keyboard', async ({
    page,
  }) => {
    await open(page, `/repos/${REPO}/accuracy`);
    const images = page.getByRole('img', { name: /Use View as table for the values/ });
    await expect(images).toHaveCount(4);
    // Recharts drew something inside each image.
    for (const img of await images.all())
      await expect(img.locator('svg.recharts-surface').first()).toBeVisible();

    const baselines = page.getByRole('region', { name: 'Recall vs baselines' });
    const toggle = baselines.getByRole('button', { name: 'View as table' });
    await toggle.focus();
    await page.keyboard.press('Enter');
    const table = baselines.getByRole('table');
    await expect(table.getByRole('row')).toHaveCount(6);
    await expect(table.getByRole('row').nth(1)).toContainText('AHAL');
    await expect(baselines.getByRole('button', { name: 'View as chart' })).toBeFocused();
  });

  test('the preregistration fingerprint is copyable', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await open(page, `/repos/${REPO}/accuracy`);
    await page.getByRole('button', { name: 'Copy fingerprint' }).click();
    await expect(page.getByRole('button', { name: 'Copied' })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/^sha256:/);
  });
});

test.describe('F6 · long tables are virtualised (spec §12)', () => {
  test(
    'graph List view with 500 nodes renders a window, scrolls to the end and keeps Tab order',
    MOCK_ONLY,
    async ({ page }) => {
      const start = Date.now();
      await open(page, `/predictions/${PRED}?tab=graph&view=list`, 'E10:high,E11:large');
      const table = page.getByRole('table', { name: 'Graph nodes' });
      await expect(table).toHaveAttribute('aria-rowcount', '501');
      const ms = Date.now() - start;
      test.info().annotations.push({ type: 'list-500-ms', description: String(ms) });
      const rendered = () => table.locator('tbody tr[data-index]').count();
      expect(await rendered()).toBeLessThan(120);

      // Keyboard: Tab from the first row moves row by row, past the rendered window.
      await table.locator('tbody tr[data-index="0"] button').first().focus();
      for (let i = 0; i < 60; i++) await page.keyboard.press('Tab');
      const at = await page.evaluate(() =>
        Number(document.activeElement?.closest('tr[data-index]')?.getAttribute('data-index') ?? -1),
      );
      expect(at).toBeGreaterThan(5);

      // Scrolling to the bottom renders the last rows.
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await expect(table.locator('tbody tr[data-index="499"]')).toBeAttached();
      expect(await rendered()).toBeLessThan(120);

      // Opening a far-down row's details scrolls up to the panel; closing returns focus to that row.
      const far = table.locator('tbody tr[data-index="480"] button').first();
      await far.focus();
      await page.keyboard.press('Enter');
      await expect(page.locator('[data-node-details] h3')).toBeFocused();
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.getByRole('button', { name: 'Close node details' }).click();
      await expect(table.locator('tbody tr[data-index="480"] button').first()).toBeFocused();
    },
  );
});
