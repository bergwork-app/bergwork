// A Hebrew line whose letters are stored in another order than they stand (presentations write it in pieces): a new font, Bold or typed
// text mixed up its words and dates (2026-12-25). The change is refused in a clear sentence, the page and the file stay as they are,
// and the document goes on. The line above it, stored as it stands, with a date in it, takes both.
import { expect, test, type Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { gotoEditor, openPdf, recordToasts, shippedDefaults, waitIdle } from './support/editor';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), trace: 'off', video: 'off' });
const FILE = fileURLToPath(new URL('../fixtures/smoke/right-to-left-lines.pdf', import.meta.url));
const lines = (page: Page) => page.locator('.oo-pdf-textbox[data-source-text], .oo-pdf-object.type-text').filter({ visible: true });
const depth = (page: Page) => page.evaluate(() => Number(document.querySelector<HTMLElement>('.oo-pdf-shell')?.dataset.historyDepth));
/** Lines from the top of the page. */
async function lineAt(page: Page, nth: number) {
  const boxes = (await Promise.all((await lines(page).all()).map(each => each.boundingBox()))).filter(box => box).sort((a, b) => a!.y - b!.y);
  return boxes[nth]!;
}
for (const change of ['Bold', 'typing'] as const) test(`a right-to-left line stored in another order: ${change} is refused, the document goes on`, async ({ page }) => {
  await page.addInitScript(() => { Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined }); });
  const recorder = await recordToasts(page);
  await gotoEditor(page);
  await openPdf(page, FILE);
  const edit = page.getByRole('button', { name: 'Edit PDF', exact: true }).first();
  if (await edit.getAttribute('aria-pressed') !== 'true') await edit.click();
  await expect.poll(() => lines(page).count(), { timeout: 30_000 }).toBeGreaterThanOrEqual(6);
  const box = await lineAt(page, 4); // "12 ABC" and a Hebrew word
  const clip = { x: box.x - 4, y: box.y - 4, width: box.width + 60, height: box.height + 8 };
  const before = await page.screenshot({ clip });
  if (change === 'Bold') { await page.mouse.click(box.x + box.width - 10, box.y + box.height / 2); await page.locator('.oo-pdf-mini-toolbar button[aria-label="Bold"]').first().click(); }
  else { await page.mouse.dblclick(box.x + box.width - 10, box.y + box.height / 2); await page.keyboard.press('End'); await page.keyboard.type('א'); }
  if (change === 'typing') {
    // Typed text is kept in a card until the person decides.
    await page.keyboard.press('Escape');
    await expect(page.getByText(/right-to-left line .* Nothing was changed/u)).toBeVisible({ timeout: 20_000 });
    await page.getByRole('button', { name: 'Discard', exact: true }).click();
  } else await expect.poll(() => recorder.toasts.map(toast => toast.text).join('\n'), { timeout: 20_000 }).toMatch(/right-to-left line .* Nothing was changed/u);
  await waitIdle(page);
  await page.keyboard.press('Escape');
  await page.mouse.move(5, 5);
  expect(await depth(page)).toBe(0);
  await expect.poll(async () => (await page.screenshot({ clip })).equals(before), { message: 'the line looks as before', timeout: 10_000 }).toBe(true);
  // Goes on: another line gets smaller, and the file is saved.
  const other = await lineAt(page, 3);
  await page.mouse.click(other.x + 10, other.y + other.height / 2);
  await page.locator('.oo-pdf-mini-toolbar button[aria-label*="Decrease"]').first().click();
  await expect.poll(() => depth(page)).toBe(1);
  await waitIdle(page);
  const saved = page.waitForEvent('download', { timeout: 30_000 });
  await page.keyboard.press('Control+s');
  expect(await (await saved).path()).toBeTruthy();
});
