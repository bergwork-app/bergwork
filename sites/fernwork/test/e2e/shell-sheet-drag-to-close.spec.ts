import { test, expect } from '@playwright/test';

// The switcher sheet could only be dragged closed by its 20 px grab strip; dragging the title row (where a thumb goes)
// did nothing, and a cancelled drag left the sheet hanging half way. Dragging the head now works too, and a cancel
// snaps it back.

test.use({ viewport: { width: 412, height: 839 }, hasTouch: true, isMobile: true });

test('the switcher sheet closes when its title row is dragged down', async ({ page }) => {
  await page.addInitScript(() => { localStorage.setItem('oo-cookie-dismissed-v1', '1'); });
  await page.goto('/tools/text-tools#json');
  await page.locator('#fw-switcher').click();
  const sheet = page.getByRole('dialog', { name: 'All tools' });
  await expect(sheet).toBeVisible();
  // Let the slide-in finish before measuring the title row.
  await expect.poll(() => sheet.evaluate((el) => el.getAnimations({ subtree: true }).filter((a) => a.playState === 'running').length)).toBe(0);
  const title = (await sheet.locator('.fw-sheet__title').boundingBox())!;
  // A short drag snaps back.
  await page.mouse.move(title.x + 10, title.y + title.height / 2);
  await page.mouse.down();
  await page.mouse.move(title.x + 10, title.y + 40, { steps: 4 });
  await page.mouse.up();
  await expect(sheet).toBeVisible();
  expect(await sheet.evaluate((el) => el.style.transform)).toBe('');
  // A long drag closes it.
  await page.mouse.move(title.x + 10, title.y + title.height / 2);
  await page.mouse.down();
  await page.mouse.move(title.x + 10, title.y + 200, { steps: 6 });
  await page.mouse.up();
  await expect(sheet).toBeHidden();

  // A cancelled drag (system gesture) snaps back instead of leaving the sheet half way down.
  await page.locator('#fw-switcher').click();
  await expect(sheet).toBeVisible();
  await expect.poll(() => sheet.evaluate((el) => el.getAnimations({ subtree: true }).filter((a) => a.playState === 'running').length)).toBe(0);
  await page.mouse.move(title.x + 10, title.y + title.height / 2);
  await page.mouse.down();
  await page.mouse.move(title.x + 10, title.y + 150, { steps: 4 });
  expect(await sheet.evaluate((el) => el.style.transform)).not.toBe('');
  await sheet.locator('.fw-sheet__head').dispatchEvent('pointercancel');
  expect(await sheet.evaluate((el) => el.style.transform)).toBe('');
  await expect(sheet).toBeVisible();
});
