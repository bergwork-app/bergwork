import { test, expect } from '@playwright/test';

// A kit dialog, sheet or command bar stops being modal the moment it closes: keys and taps right after closing reach
// the page (the exit animation plays on an inert copy). Canvas lost the first keystrokes after "New board…" (F8).

test('a click and typing right after a kit dialog closes reach the page', async ({ page }) => {
  await page.addInitScript(() => { localStorage.setItem('oo-cookie-dismissed-v1', '1'); });
  await page.goto('/tools/text-tools#json');
  const field = page.locator('#json-input');
  await field.fill('');
  const box = (await field.boundingBox())!;
  const shellPath = '/assets/kit/shell.js';
  await page.evaluate(async (path) => {
    const { openDialog } = await import(path);
    openDialog({ title: 'Name the board', body: '<input class="fw-input" id="dlg-name" value="Board">', actions: [{ label: 'Create', primary: true }] });
  }, shellPath);
  const dialog = page.getByRole('dialog', { name: 'Name the board' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Create' }).click();
  // No wait: the page is live at once (the old dialog stayed modal ~170 ms while it animated out).
  await page.mouse.click(box.x + 40, box.y + 20);
  await page.keyboard.type('{"a":1}', { delay: 0 });
  await expect(field).toHaveValue('{"a":1}');
  // The exit copy never takes the pointer.
  const r = (await page.locator('#json-validate').boundingBox())!;
  expect(await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('#json-validate') != null, [r.x + r.width / 2, r.y + r.height / 2])).toBe(true);
});

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true });

  test('a tap right after the All-tools sheet closes reaches the page', async ({ page }) => {
    await page.addInitScript(() => { localStorage.setItem('oo-cookie-dismissed-v1', '1'); });
    await page.goto('/tools/text-tools#json');
    await page.locator('#fw-switcher').tap();
    const sheet = page.getByRole('dialog', { name: 'All tools' });
    await expect(sheet).toBeVisible();
    await sheet.getByRole('button', { name: 'Close' }).tap();
    const r = (await page.locator('#json-validate').boundingBox())!;
    const hit = await page.evaluate(([x, y]) => {
      const el = document.elementFromPoint(x, y);
      return { onButton: el?.closest('#json-validate') != null, inert: !!el?.closest('[inert]') };
    }, [r.x + r.width / 2, r.y + r.height / 2]);
    expect(hit).toEqual({ onButton: true, inert: false });
    await expect(page.locator('dialog.fw-sheet')).toHaveCount(0);
  });
});
