// A signature whose name was typed in the bar can be dragged as soon as it is placed. Its text field was open first, and the drag marked letters
// (click test 2026-12-26). With the name still to be written the field opens as before; later a double-click opens
// Properties, where the name stands and can be changed.
import { expect, test } from '@playwright/test';
import { shippedDefaults, waitIdle } from './support/editor';
import { openPdfTools, selectPdfTool, uploadPdf } from './util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), viewport: { width: 1280, height: 860 } });

for (const name of ['A. Muster', '']) test(name ? 'placed with a name, a signature is dragged at once; a double-click opens its name in Properties' : 'placed without a name, a signature asks for it', async ({ page }) => {
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'text-basic.pdf');
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await selectPdfTool(page, 'Visual signature');
  if (name) await page.getByLabel('Visual signature options').getByLabel('Text').fill(name);
  const sheet = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!, spot = { x: sheet.x + sheet.width * 0.5, y: sheet.y + sheet.height * 0.6 };
  await page.mouse.click(spot.x, spot.y);
  const signature = page.locator('.oo-pdf-object.type-signature').first(), text = signature.locator('textarea');
  await expect(signature).toBeVisible();
  if (!name) { await expect(text).toBeFocused(); return; }
  await waitIdle(page, 30_000);
  await expect(text).toHaveCount(0);
  await expect(signature).toHaveClass(/is-selected/);
  const placed = (await signature.boundingBox())!;
  await page.mouse.move(spot.x, spot.y);
  await page.mouse.down();
  await page.mouse.move(spot.x + 90, spot.y + 60, { steps: 8 });
  await page.mouse.up();
  await waitIdle(page, 30_000);
  const moved = (await signature.boundingBox())!;
  expect(Math.abs(moved.x - placed.x - 90) + Math.abs(moved.y - placed.y - 60), 'it went along').toBeLessThan(16);
  await page.mouse.dblclick(moved.x + moved.width / 2, moved.y + moved.height / 2);
  const written = page.locator('.oo-pdf-inspector').getByRole('textbox', { name: 'Text', exact: true });
  await expect(written).toHaveValue(name);
  await written.fill('B. Beispiel');
  await page.keyboard.press('Tab');
  await waitIdle(page, 30_000);
  await expect(signature).toHaveAttribute('aria-label', /B\. Beispiel/);
});
