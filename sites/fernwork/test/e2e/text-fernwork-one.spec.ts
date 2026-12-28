import { test, expect } from '@playwright/test';
import { resetAppState } from './util';

// 1 × 1 opaque white PNG.
const WHITE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2n3cAAAAASUVORK5CYII=',
  'base64',
);

test.describe('Text Tools — Fernwork One', () => {
  test.beforeEach(async ({ page }) => resetAppState(page));

  test.describe('in a German browser', () => {
    test.use({ locale: 'de-DE' });

    test('Word Count groups thousands with a comma, never the browser locale (G5)', async ({ page }) => {
      await page.goto('/tools/text-tools#wordcount');
      await page.locator('#wc-input').fill(Array.from({ length: 1234 }, () => 'word').join(' '));
      await expect(page.locator('#wc-words')).toHaveText('1,234');
      await expect(page.locator('#wc-chars')).toHaveText('6,169');
      await expect(page.locator('#wc-reading')).toHaveText('7 min');
    });
  });

  test('More options toggles, keeps aria-expanded in sync and reports changed settings (G4)', async ({ page }) => {
    await page.goto('/tools/text-tools#diff');
    const more = page.locator('#tab-diff').getByRole('button', { name: 'More options' });
    const panel = page.locator('#diff-more');
    await expect(more).toHaveAttribute('aria-expanded', 'false');
    await expect(panel).toBeHidden();
    await more.click();
    await expect(more).toHaveAttribute('aria-expanded', 'true');
    await expect(panel).toBeVisible();
    await page.getByLabel('Ignore case').check();
    await expect(more).toContainText('1 changed');
    await more.click();
    await expect(panel).toBeHidden();
    await expect(more).toHaveAttribute('aria-expanded', 'false');
    await expect(more).toContainText('1 changed');
  });

  test('Image to ASCII takes a dropped image and names it', async ({ page }) => {
    await page.goto('/tools/text-tools#image-ascii');
    await page.locator('#asc-img-cols').fill('20');
    const handle = await page.evaluateHandle((base64) => {
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      const transfer = new DataTransfer();
      transfer.items.add(new File([bytes], 'white.png', { type: 'image/png' }));
      return transfer;
    }, WHITE_PNG.toString('base64'));
    await page.locator('#asc-img-drop').dispatchEvent('drop', { dataTransfer: handle });
    await expect(page.locator('#asc-img-name')).toHaveText('white.png');
    await expect(page.locator('#asc-img-generate')).toBeEnabled();
    await expect.poll(async () => (await page.locator('#asc-img-preview').textContent())?.trim().split('\n').length).toBe(10);

    await page.locator('#tab-image-ascii').getByRole('button', { name: 'More options' }).click();
    await page.locator('#asc-img-contrast').fill('2');
    await expect(page.locator('#asc-img-contrast-v')).toHaveText('2.0');
    await page.locator('#asc-img-clear').click();
    await expect(page.locator('#asc-img-name')).toHaveText('Source image');
    await expect(page.locator('#asc-img-preview')).toBeEmpty();
  });

  test('copy buttons confirm inline instead of covering the content with a toast', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto('/tools/text-tools#case');
    await page.locator('#case-input').fill('hello world');
    await page.getByRole('button', { name: 'UPPERCASE' }).click();
    await page.locator('#case-copy').click();
    await expect(page.locator('#case-copy')).toContainText('Copied');
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('HELLO WORLD');
    await expect(page.locator('.toast')).toHaveCount(0);
  });

  test('the ? sheet lists the text tool shortcuts', async ({ page }) => {
    await page.goto('/tools/text-tools#json');
    await expect(page.locator('#json-input')).toBeVisible();
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('Shift+?');
    await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toContainText('Run the current text tool');
  });
  test('Choose image shows where the keyboard focus is', async ({ page }) => {
    await page.goto('/tools/text-tools#image-ascii');
    await page.locator('#asc-img-file').focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    await expect(page.locator('#asc-img-file')).toBeFocused();
    const outline = await page.locator('#asc-img-drop').evaluate((el) => getComputedStyle(el).outlineStyle);
    expect(outline).toBe('solid');
  });
});

test('the closed More options button reports restored and only real changes', async ({ page }) => {
  // Not resetAppState(): it would clear the saved options on reload.
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
    await page.goto('/tools/text-tools#diff');
    const more = page.locator('#tab-diff').getByRole('button', { name: 'More options' });
    await more.click();
    await page.getByLabel('Ignore case').check();
    await more.click();
    await page.waitForTimeout(300);
    await page.reload();
    await expect(page.locator('#diff-more')).toBeHidden();
    await expect(more).toContainText('1 changed');
    await more.click();
    await expect(more).toContainText('1 changed');

    await page.goto('/tools/text-tools#image-ascii');
    const imageMore = page.locator('#tab-image-ascii').getByRole('button', { name: 'More options' });
    await imageMore.click();
    await page.getByLabel('Color (HTML)').check();
    await expect(imageMore).toContainText('1 changed');
    await expect(imageMore).not.toContainText('2 changed');
  });
