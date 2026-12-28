import { test, expect, type Page } from '@playwright/test';

// Fernwork One shell: every overlay trigger toggles (G4), Escape closes the top-most layer, outside clicks close,
// aria-expanded stays in sync and focus returns to the trigger. Plus the shell's navigation contract: real Recent,
// tool search incl. SEO pages and synonyms, sub-tool chips that switch today's #hash tabs.

async function fresh(page: Page, url: string) {
  await page.addInitScript(() => {
    if (sessionStorage.getItem('fw-test-init')) return;
    sessionStorage.setItem('fw-test-init', '1');
    localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); }
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
  });
  await page.goto(url);
  await expect(page.locator('header.fw-appbar')).toBeVisible();
}

async function expectToggles(page: Page, trigger: string, layer: () => ReturnType<Page['locator']>) {
  const button = page.locator(trigger);
  await button.click();
  await expect(layer()).toBeVisible();
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  // Second click on the trigger closes it (the mockup bug: Recent stayed open).
  await button.click();
  await expect(layer()).toHaveCount(0);
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  // Escape closes and returns focus to the trigger.
  await button.click();
  await expect(layer()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(layer()).toHaveCount(0);
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  await expect(button).toBeFocused();
  // Outside click closes.
  await button.click();
  await expect(layer()).toBeVisible();
  // An empty place of the page: the window is 1280 × 720, a click beside it reached the page only now and then (red in 5 of 6 nights from 2026-12-19).
  const { width, height } = page.viewportSize()!;
  await page.mouse.click(width - 60, height - 30);
  await expect(layer()).toHaveCount(0);
  await expect(button).toHaveAttribute('aria-expanded', 'false');
}

test.describe('Shell overlays (desktop)', () => {
  test('the PDF editor keeps its full-width workbench; the switcher still navigates', async ({ page }) => {
    await fresh(page, '/tools/pdf-tools');
    await expect(page.locator('.fw-rail')).toHaveCount(0);
    await page.locator('#fw-switcher').click();
    await page.locator('.fw-popover.fw-switcher a.fw-catalog__leaf', { hasText: 'JSON Formatter' }).click();
    await expect(page).toHaveURL(/\/tools\/text-tools#json$/);
  });

  test('Recent, More, switcher and search pill toggle, close on Escape and outside click', async ({ page }) => {
    await fresh(page, '/tools/text-tools#json');
    await expectToggles(page, '#fw-recent', () => page.locator('.fw-popover[aria-label="Recent"]'));
    await expectToggles(page, '#fw-more', () => page.getByRole('menu', { name: 'Settings and more' }));
    await expectToggles(page, '#fw-switcher', () => page.locator('.fw-popover.fw-switcher'));

    const pill = page.locator('#fw-cmdpill');
    await pill.click();
    const bar = page.getByRole('dialog', { name: 'Search tools' });
    await expect(bar).toBeVisible();
    await expect(pill).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Escape');
    await expect(bar).toHaveCount(0);
    await expect(pill).toHaveAttribute('aria-expanded', 'false');
    await expect(pill).toBeFocused();
    // Ctrl/Cmd+K toggles the command bar.
    await page.keyboard.press('Control+k');
    await expect(bar).toBeVisible();
    await page.keyboard.press('Control+k');
    await expect(bar).toHaveCount(0);
  });

  test('Escape closes only the top-most layer', async ({ page }) => {
    await fresh(page, '/tools/text-tools#json');
    await page.locator('#fw-more').click();
    await page.getByRole('menuitem', { name: 'Keyboard shortcuts' }).click();
    const dialog = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('header.fw-appbar')).toBeVisible();
  });

  test('rail flyouts open on hover and keyboard, close on Escape and return focus', async ({ page }) => {
    // Image Tools keeps the rail collapsed, so categories with sub-tools open a flyout.
    await page.setViewportSize({ width: 1280, height: 800 });
    await fresh(page, '/tools/image-tools');
    const textItem = page.locator('.fw-rail__item[data-cat="text"]');
    await textItem.hover();
    const flyout = page.getByRole('group', { name: 'Text' });
    await expect(flyout).toBeVisible();
    await expect(textItem).toHaveAttribute('aria-expanded', 'true');
    await expect(flyout.getByRole('link', { name: 'Regex Tester' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(flyout).toHaveCount(0);
    await expect(textItem).toHaveAttribute('aria-expanded', 'false');

    await page.mouse.move(900, 500);
    await textItem.focus();
    await page.keyboard.press('ArrowRight');
    await expect(flyout).toBeVisible();
    await expect(flyout.getByRole('link').first()).toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await expect(flyout).toHaveCount(0);
    await expect(textItem).toBeFocused();

    await textItem.focus();
    await page.keyboard.press('ArrowRight');
    await flyout.getByRole('link', { name: 'Regex Tester' }).click();
    await expect(page).toHaveURL(/\/tools\/text-tools#regex$/);
    await expect(page.locator('#tab-regex')).toBeVisible();
  });

  test('the rail can be pinned open and stays so', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await fresh(page, '/tools/crypto#hash');
    await expect(page.locator('body')).toHaveClass(/is-rail-pinned/);
    await expect(page.locator('.fw-rail__leaf[data-leaf="hash-generator"]')).toHaveAttribute('aria-current', 'page');
    await page.locator('#fw-rail-pin').click();
    await expect(page.locator('body')).not.toHaveClass(/is-rail-pinned/);
    await page.reload();
    await expect(page.locator('body')).not.toHaveClass(/is-rail-pinned/);
    // Collapsed rail: the sub-tool chips under the title take over.
    await expect(page.locator('.fw-subchips .fw-chip[aria-current="page"]')).toHaveText('Hash Generator');
  });
});

test.describe('Shell navigation', () => {
  test('sub-tool chips switch the #hash tab; back and forward work', async ({ page }) => {
    await page.setViewportSize({ width: 1100, height: 800 });
    await fresh(page, '/tools/text-tools#json');
    await expect(page.locator('#fw-page-title')).toHaveText('JSON Formatter');
    await page.locator('.fw-subchips .fw-chip', { hasText: 'Text Diff' }).click();
    await expect(page).toHaveURL(/#diff$/);
    await expect(page.locator('#tab-diff')).toBeVisible();
    await expect(page.locator('#fw-page-title')).toHaveText('Text Diff');
    await expect(page).toHaveTitle(/Text Diff/);
    await expect(page.locator('.fw-subchips .fw-chip[aria-current="page"]')).toHaveText('Text Diff');
    await page.goBack();
    await expect(page).toHaveURL(/#json$/);
    await expect(page.locator('#tab-json')).toBeVisible();
    await expect(page.locator('#fw-page-title')).toHaveText('JSON Formatter');
    await page.goForward();
    await expect(page.locator('#tab-diff')).toBeVisible();
  });

  test('Recent lists only tools really used', async ({ page }) => {
    await fresh(page, '/');
    await expect(page.locator('#continue-section')).toBeHidden();
    await page.locator('#fw-recent').click();
    await expect(page.locator('.fw-popover[aria-label="Recent"]')).toContainText('Tools you use show up here.');
    await page.keyboard.press('Escape');

    await page.goto('/tools/crypto#jwt');
    await expect(page.locator('#tab-jwt')).toBeVisible();
    await page.goto('/tools/heic-to-jpg');
    await page.goto('/');
    const items = page.locator('#continue .fw-continue__item');
    await expect(items.first()).toHaveText('HEIC to JPG');
    await expect(items.nth(1)).toHaveText('JWT Decoder');
    await items.nth(1).click();
    await expect(page).toHaveURL(/\/tools\/crypto#jwt$/);
  });

  test('command bar is a pure tool search incl. SEO pages and synonyms', async ({ page }) => {
    await fresh(page, '/tools/utilities#color');
    await page.keyboard.press('Control+k');
    const input = page.getByRole('combobox', { name: 'Search tools' });
    await input.fill('pfund in kg');
    await expect(page.locator('.fw-cmd__item').first()).toContainText('Weight Converter');
    await input.fill('2+2');
    await expect(page.locator('.fw-cmd__answer')).toHaveCount(0);
    await input.fill('heic');
    await expect(page.locator('.fw-cmd__item').first()).toContainText('HEIC to JPG');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/tools\/heic-to-jpg$/);
  });

  test('home search finds tools and the ⋯ menu carries theme and legal links', async ({ page }) => {
    await fresh(page, '/');
    await page.locator('#home-search').fill('merge pdf');
    await expect(page.locator('.fw-search-pop .fw-cmd__item').first()).toContainText('Merge PDF');
    await page.keyboard.press('Escape');
    await page.locator('#fw-more').click();
    const menu = page.getByRole('menu', { name: 'Settings and more' });
    await expect(menu.getByRole('menuitemradio', { name: 'System default' })).toHaveAttribute('aria-checked', 'true');
    await expect(menu.getByRole('menuitem', { name: 'Privacy policy' })).toHaveAttribute('href', /\/legal\/privacy$/);
    await menu.getByRole('menuitemradio', { name: 'Dark' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    expect(await page.evaluate(() => localStorage.getItem('oo-theme'))).toBe('dark');
    await page.locator('#fw-theme-toggle').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  });
});

test.describe('Shell overlays (mobile)', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test('switcher sheet, search and ⋯ menu close as expected', async ({ page }) => {
    await fresh(page, '/tools/viewers#dxf');
    await expect(page.locator('.fw-rail')).toBeHidden();
    const switcher = page.locator('#fw-switcher');
    await switcher.click();
    const sheet = page.getByRole('dialog', { name: 'All tools' });
    await expect(sheet).toBeVisible();
    await expect(switcher).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    await expect(switcher).toHaveAttribute('aria-expanded', 'false');

    await switcher.click();
    await sheet.getByRole('button', { name: 'Units', exact: true }).click();
    await sheet.getByRole('link', { name: 'Temperature', exact: true }).click();
    await expect(page).toHaveURL(/\/tools\/unit-converter#temperature$/);

    await page.locator('#fw-search-mobile').click();
    const bar = page.getByRole('dialog', { name: 'Search tools' });
    await expect(bar).toBeVisible();
    await bar.getByRole('button', { name: 'Cancel' }).click();
    await expect(bar).toHaveCount(0);

    const more = page.locator('#fw-more');
    await more.click();
    await expect(page.getByRole('menu', { name: 'Settings and more' })).toBeVisible();
    await more.click();
    await expect(page.getByRole('menu', { name: 'Settings and more' })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  });
});

test.describe('Home file chooser', () => {
  test('a file picked on home goes to the chosen tool', async ({ page }) => {
    await fresh(page, '/');
    await page.locator('#home-drop input[type="file"]').setInputFiles('test/fixtures/images/img-red.png');
    const chooser = page.getByRole('dialog', { name: /Choose a tool for img-red\.png/ });
    await expect(chooser).toBeVisible();
    await expect(chooser.locator('.fw-veil__action').first()).toBeFocused();
    await chooser.locator('.fw-veil__action[data-leaf="image-tools"]').click();
    await expect(page).toHaveURL(/\/tools\/image-tools$/);
    await expect(page.locator('.oo-img-tab:not(.oo-img-tab-add)')).toHaveCount(1);
  });

  test('Escape closes the chooser without navigating', async ({ page }) => {
    await fresh(page, '/');
    await page.locator('#home-drop input[type="file"]').setInputFiles('test/fixtures/images/img-red.png');
    const chooser = page.getByRole('dialog', { name: /Choose a tool/ });
    await expect(chooser).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(chooser).toHaveCount(0);
    await expect(page).toHaveURL(/\/$/);
  });
});
