import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { disableMotion, seedDocsState, wait } from './docs-screenshot-helpers.mjs';

const baseUrl = process.env.SCREENSHOT_URL ?? 'http://127.0.0.1:8090';
const viewport = { width: 430, height: 932 };

async function verifySystemTheme(browser) {
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    colorScheme: 'light',
  });
  const page = await context.newPage();
  await page.goto(baseUrl, { waitUntil: 'networkidle' });
  await page.waitForSelector('#bottom-nav');

  const themeState = await page.evaluate(() => ({
    preference: document.documentElement.dataset.themePreference,
    hasDarkClass: document.documentElement.classList.contains('dark'),
    themeColor: document.querySelector('meta[name="theme-color"]')?.getAttribute('content'),
  }));

  assert.equal(themeState.preference, 'system');
  assert.equal(themeState.hasDarkClass, false);
  assert.equal(themeState.themeColor, '#f6efe5');

  await context.close();
}

async function verifyThemePersistence(browser) {
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    colorScheme: 'light',
  });
  const page = await context.newPage();
  await page.goto(baseUrl, { waitUntil: 'networkidle' });
  await page.waitForSelector('#bottom-nav');
  await page.locator('#tab-settings').click();
  await page.waitForSelector('#select-theme');
  await page.locator('#select-theme').click();
  await page.getByRole('option', { name: 'Dark' }).click();
  await wait(150);

  let themeState = await page.evaluate(() => ({
    hasDarkClass: document.documentElement.classList.contains('dark'),
    themeColor: document.querySelector('meta[name="theme-color"]')?.getAttribute('content'),
  }));
  assert.equal(themeState.hasDarkClass, true);
  assert.equal(themeState.themeColor, '#141417');

  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('#bottom-nav');

  themeState = await page.evaluate(() => ({
    preference: document.documentElement.dataset.themePreference,
    hasDarkClass: document.documentElement.classList.contains('dark'),
  }));
  assert.equal(themeState.preference, 'dark');
  assert.equal(themeState.hasDarkClass, true);

  await page.locator('#tab-settings').click();
  await page.waitForSelector('#select-theme');
  await page.locator('#select-theme').click();
  await page.getByRole('option', { name: 'System' }).click();
  await context.close();
}

async function verifyCriticalFlows(browser) {
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    colorScheme: 'light',
  });
  const page = await context.newPage();
  await page.goto(baseUrl, { waitUntil: 'networkidle' });
  await page.waitForSelector('#bottom-nav');
  await disableMotion(page);

  const seeded = await seedDocsState(page);
  const [, secondQueueItem] = seeded.queue;
  const [firstAsset] = seeded.assets;

  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('#bottom-nav');

  await page
    .locator('button')
    .filter({ hasText: secondQueueItem.asset.filename_original })
    .first()
    .click();
  await page.getByText('Preview — not yet live').waitFor();
  const cancelled = page.waitForResponse(response => response.url().endsWith('/api/playback/preview')
    && response.request().method() === 'DELETE');
  await page.getByRole('button', { name: 'Back to live' }).click();
  assert.equal((await cancelled).status(), 200);
  const restored = (await (await page.request.get(baseUrl + '/api/playback')).json()).state;
  assert.equal(restored.display_expires_at, seeded.playback.display_expires_at);
  assert.equal(restored.preview_asset_id, null);
  await page.locator('button').filter({ hasText: secondQueueItem.asset.filename_original }).first().click();
  await page.getByText('Preview — not yet live').waitFor();

  // A second client changes the shared preview before polling catches up.
  const previousActive = (await (await page.request.get(baseUrl + '/api/playback')).json()).state.active_asset_id;
  const other = seeded.queue[2];
  const change = await page.request.post(baseUrl + '/api/playback/preview', {
    data: { queue_item_id: other.id },
  });
  assert.equal(change.status(), 200);
  const stale = page.waitForResponse('**/api/playback/apply');
  await page.getByRole('button', { name: /^Apply$/ }).click();
  assert.equal((await stale).status(), 409);
  await page.getByText(/photo selection changed/).waitFor();
  assert.equal((await (await page.request.get(baseUrl + '/api/playback')).json()).state.active_asset_id, previousActive);
  await page.getByRole('button', { name: 'Dismiss' }).click();
  await page.getByRole('heading', { name: other.asset.filename_original }).waitFor();
  const applied = page.waitForResponse('**/api/playback/apply');
  await page.getByRole('button', { name: /^Apply$/ }).click();
  assert.equal((await applied).status(), 200);
  await page.getByText('Live', { exact: true }).first().waitFor();

  await page.locator('#tab-library').click();
  await page.waitForSelector('#library-search');
  await page.locator(`#asset-${firstAsset.id}`).click();
  await page.waitForSelector('#detail-apply-now');
  await page.getByRole('button', { name: /Edit crop/i }).click();
  const cropDialogTitle = page.getByRole('heading', { name: 'Edit crop' });
  await cropDialogTitle.waitFor();
  const zoom = page.getByRole('slider', { name: 'Crop zoom' });
  const start = await zoom.getAttribute('aria-valuenow');
  await zoom.press('ArrowRight');
  assert.notEqual(await zoom.getAttribute('aria-valuenow'), start);
  const move = page.getByRole('group', { name: 'Move photo with arrow keys' });
  const before = await move.locator('img').getAttribute('style');
  await move.press('ArrowRight');
  assert.notEqual(await move.locator('img').getAttribute('style'), before);
  await page.route('**/crop', route => route.fulfill({ status: 400, json: { error: 'Sample save failure' } }), { times: 1 });
  await page.getByRole('button', { name: 'Save crop' }).click();
  await page.locator('[role="dialog"]').last().getByText('Sample save failure').waitFor();
  await page.locator('[role="dialog"]').last().getByRole('button', { name: /close/i }).click();
  await cropDialogTitle.waitFor({ state: 'hidden' });

  await context.close();
}

async function verifyComparisonAndOffline(browser) {
  const context = await browser.newContext({
    viewport: { width: 320, height: 650 }, isMobile: true, hasTouch: true, colorScheme: 'dark',
  });
  try {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    const read = async (resource) => (await page.request.get(baseUrl + '/api/' + resource)).json();
    const old = await read('snapshot');
    await page.getByRole('button', { name: 'Preview inks' }).click();
    await page.getByAltText('Simulated ink pattern').waitFor();
    await page.getByLabel('Compare with').selectOption('graphics');
    const split = page.getByRole('slider', { name: 'Comparison divider' });
    await split.press('ArrowRight');
    assert.equal(await split.getAttribute('aria-valuenow'), '51');
    assert.equal(await page.locator('[role="dialog"] img').count(), 2);
    const inspect = page.getByRole('button', { name: /inspect.*ink dots/i });
    await inspect.press('Enter');
    await inspect.press('ArrowLeft');
    const zoom = await page.locator('[role="dialog"] img').evaluateAll(
      images => images.map(image => [image.style.transform, image.style.transformOrigin]));
    assert.deepEqual(zoom, [['scale(3)', '40% 50%'], ['scale(3)', '40% 50%']]);
    await inspect.click();
    assert.equal(await inspect.getAttribute('aria-pressed'), 'false');
    assert.equal(await page.locator('[role="dialog"]').evaluate(el => el.scrollWidth <= el.clientWidth), true);
    await page.keyboard.press('Escape');
    const current = await read('snapshot');
    assert.deepEqual(current.device_settings, old.device_settings);
    assert.equal(current.playback.state.last_rendered_at, old.playback.state.last_rendered_at);

    await page.locator('#tab-settings').click();
    await page.locator('#toggle-invert').click();
    const remote = await page.request.patch(baseUrl + '/api/settings', {
      data: { device_settings: { image_settings: { brightness: 1.15 } },
        playback_settings: { default_timeout_seconds: 123 } },
    });
    assert.equal(remote.status(), 200);
    const saved = page.waitForResponse('**/api/settings');
    await page.locator('#btn-save-settings').click();
    const result = await saved;
    assert.equal(result.status(), 200);
    assert.deepEqual(result.request().postDataJSON(), {
      device_settings: { inverted_image: !old.device_settings.inverted_image }, playback_settings: {},
    });
    const updated = await read('snapshot');
    assert.equal(updated.device_settings.image_settings.brightness, 1.15);
    assert.equal(updated.playback.settings.default_timeout_seconds, 123);

    await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
    const cached = await page.evaluate(async () => {
      const paths = [];
      for (const name of await caches.keys()) {
        const cache = await caches.open(name);
        for (const request of await cache.keys()) paths.push(new URL(request.url).pathname);
      }
      return paths;
    });
    assert.ok(cached.some((path) => path.endsWith('.js')));
    assert.ok(cached.some((path) => path.endsWith('.css')));
    assert.ok(!cached.some((path) => path.startsWith('/api/') || path.startsWith('/certs/')));
    await context.setOffline(true);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Retry connection' }).waitFor();
    await context.setOffline(false);
    await page.getByRole('button', { name: 'Preview inks' }).waitFor();
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

const browser = await chromium.launch({ headless: true });

try {
  await verifySystemTheme(browser);
  await verifyThemePersistence(browser);
  await verifyCriticalFlows(browser);
  await verifyComparisonAndOffline(browser);
  console.log('UI verification passed');
} finally {
  await browser.close();
}
