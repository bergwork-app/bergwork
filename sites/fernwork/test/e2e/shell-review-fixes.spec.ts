import { test, expect, type Page } from '@playwright/test';

// Regression specs for the independent shell review (reviews/shell.md, findings 1–10).

async function open(page: Page, url: string, { notice = false } = {}) {
  await page.addInitScript((keepNotice) => {
    if (sessionStorage.getItem('fw-review-init')) return;
    sessionStorage.setItem('fw-review-init', '1');
    localStorage.clear();
    if (!keepNotice) localStorage.setItem('oo-cookie-dismissed-v1', '1');
  }, notice);
  await page.goto(url);
  await expect(page.locator('header.fw-appbar')).toBeVisible();
}

const textFile = (name: string, body: string, mimeType: string) => ({ name, mimeType, buffer: Buffer.from(body) });

test.describe('Shell review fixes', () => {
  test('1 · home hands text files to Word Count and JSON Formatter (their inputs are hidden)', async ({ page }) => {
    await open(page, '/');
    await page.locator('#home-drop input[type="file"]').setInputFiles(textFile('hello.txt', 'hello brave new world', 'text/plain'));
    await page.locator('.fw-veil__action[data-leaf="word-count"]').click();
    await expect(page).toHaveURL(/\/tools\/text-tools#wordcount$/);
    await expect(page.locator('#wc-input')).toHaveValue('hello brave new world');

    await page.goto('/');
    await page.locator('#home-drop input[type="file"]').setInputFiles(textFile('hello.json', '{"hello":123}', 'application/json'));
    await page.locator('.fw-veil__action[data-leaf="json-formatter"]').click();
    await expect(page).toHaveURL(/\/tools\/text-tools#json$/);
    await expect(page.locator('#json-input')).toHaveValue(/"hello"/);
    await expect(page.locator('.fw-toast', { hasText: 'Couldn’t hand' })).toHaveCount(0);
  });

  test('2 · desktop switcher closes after picking a sub-tool of the same page', async ({ page }) => {
    await open(page, '/tools/text-tools#json');
    const switcher = page.locator('#fw-switcher');
    await switcher.click();
    await page.locator('.fw-popover.fw-switcher a.fw-catalog__leaf', { hasText: 'Text Diff' }).click();
    await expect(page).toHaveURL(/#diff$/);
    await expect(page.locator('#tab-diff')).toBeVisible();
    await expect(page.locator('.fw-popover.fw-switcher')).toHaveCount(0);
    await expect(switcher).toHaveAttribute('aria-expanded', 'false');
  });

  test('3 · "Skip to tool" focuses the tool without changing the sub-tool', async ({ page }) => {
    await open(page, '/tools/text-tools#diff');
    await expect(page.locator('#fw-page-title')).toHaveText('Text Diff');
    await page.locator('.fw-skip').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('main#main')).toBeFocused();
    await expect(page).toHaveURL(/#diff$/);
    await expect(page.locator('#fw-page-title')).toHaveText('Text Diff');
    await expect(page.locator('#tab-diff')).toBeVisible();
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('fw:recent') || '[]')[0]?.leaf)).toBe('text-diff');
    // An unrelated hash (in-page anchor) does not switch the current tool either.
    await page.evaluate(() => { location.hash = '#not-a-tab'; });
    await expect(page.locator('#fw-page-title')).toHaveText('Text Diff');
  });

  test('4 · one Escape closes only the dialog, not the storage notice below it', async ({ page }) => {
    await open(page, '/tools/text-tools#json', { notice: true });
    const notice = page.locator('#oo-consent-notice');
    await expect(notice).toBeVisible();
    await page.locator('#fw-cmdpill').click();
    await expect(page.getByRole('dialog', { name: 'Search tools' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'Search tools' })).toHaveCount(0);
    await expect(notice).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem('oo-cookie-dismissed-v1'))).toBeNull();

    await page.locator('#fw-more').click();
    await page.getByRole('menuitem', { name: 'Keyboard shortcuts' }).click();
    await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toHaveCount(0);
    await expect(notice).toBeVisible();
    // With no layer open, Escape dismisses the notice as before.
    await page.keyboard.press('Escape');
    await expect(notice).toHaveCount(0);
  });

  test('5 · clearing Recent from the app bar updates the home Continue row', async ({ page }) => {
    await open(page, '/tools/crypto#jwt');
    await page.goto('/');
    await expect(page.locator('#continue-section')).toBeVisible();
    await page.locator('#fw-recent').click();
    await page.locator('.fw-popover[aria-label="Recent"]').getByRole('button', { name: 'Clear' }).click();
    await expect(page.locator('#continue-section')).toBeHidden();
    await page.locator('.fw-toast').getByRole('button', { name: 'Undo' }).click();
    await expect(page.locator('#continue .fw-continue__item')).toHaveText(['JWT Decoder']);
  });

  test('6 · inline search results close when focus leaves the field', async ({ page }) => {
    await open(page, '/');
    await page.locator('#home-search').fill('json');
    await expect(page.locator('.fw-search-pop')).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(page.locator('.fw-search-pop')).toHaveCount(0);
  });

  test('7 · closing the home file chooser returns focus to the drop area', async ({ page }) => {
    await open(page, '/');
    const drop = page.locator('#home-drop');
    await drop.focus();
    await drop.locator('input[type="file"]').setInputFiles(textFile('note.txt', 'x', 'text/plain'));
    await expect(page.getByRole('dialog', { name: /Choose a tool/ })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: /Choose a tool/ })).toHaveCount(0);
    await expect(drop).toBeFocused();
  });

  test('9 · a malformed URL still gets a working 404 page', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('**/broken%FF', async (route) => {
      const res = await page.request.get('/404.html');
      await route.fulfill({ status: 404, contentType: 'text/html', body: await res.text() });
    });
    await page.goto('/broken%FF');
    await expect(page.locator('#nf-suggestions .fw-chip').first()).toBeVisible();
    await expect(page.locator('#nf-search')).toHaveAttribute('role', 'combobox');
    await expect(page.locator('#nf-path')).toContainText('broken');
    expect(errors).toEqual([]);
  });
});

test.describe('Shell review fixes (touch)', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('8 · home tool map links are 44 px touch targets', async ({ page }) => {
    await open(page, '/');
    const heights = await page.locator('#tool-map a').evaluateAll((links) => links.map((a) => a.getBoundingClientRect().height));
    expect(heights.length).toBeGreaterThan(40);
    expect(Math.min(...heights)).toBeGreaterThanOrEqual(44);
  });

  test('10 · iOS install hint is a real dialog: focus inside, Escape closes, focus returns', async ({ browser }) => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true,
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
    });
    const page = await context.newPage();
    await open(page, '/tools/crypto#hash');
    const more = page.locator('#fw-more');
    await more.click();
    await page.getByRole('menuitem', { name: 'Install as app' }).click();
    const dialog = page.getByRole('dialog', { name: 'Install Fernwork' });
    await expect(dialog).toBeVisible();
    await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest('dialog'))).toBe(true);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(more).toBeFocused();
    await context.close();
  });
});
