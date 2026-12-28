import { test, expect } from '@playwright/test';
import { fixturePath } from './util';

// Picking a file on the home page opened the tool chooser inside the drag-and-drop veil, dashed "drop here" frame and
// all; on a phone it looked like a drop zone that wanted another file. With files in hand the frame is gone.

test('the home chooser after picking a file shows no drop frame', async ({ page }) => {
  await page.addInitScript(() => { localStorage.setItem('oo-cookie-dismissed-v1', '1'); });
  await page.goto('/');
  await page.locator('input[type=file]').first().setInputFiles(fixturePath('text-basic.pdf'));
  const veil = page.locator('.fw-veil');
  await expect(veil.getByRole('dialog')).toBeVisible();
  expect(await veil.evaluate((el) => getComputedStyle(el, '::before').display)).toBe('none');
});
