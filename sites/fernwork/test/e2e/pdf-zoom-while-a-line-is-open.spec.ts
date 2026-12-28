// Zoomed while a line is open (hand test 2026-12-27): the picture of the line kept its old size, so two texts lay on each other, the caret stood
// elsewhere, and further letters went into the old picture. What is seen after the zoom is what stands there once the line is left.
import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { decodePng } from '../helpers/drag-composition-pixels';
import { gotoEditor, openPdf, shippedDefaults } from './support/editor';
import { at, H, listen, saved, settle, W } from './support/text-box';
import { selectPdfTool } from './util';

test.describe.configure({ mode: 'parallel', timeout: 100_000 });
test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!) as any), viewport: { width: 1280, height: 900 } });
test.beforeEach(({ page }) => page.addInitScript(() => Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined })));

const zoomOf = async (page: Page) => (await page.locator('.oo-pdf-page-surface').first().boundingBox())!.width / W;
async function wheel(page: Page, steps: number) {
  await page.mouse.move(...await at(page, 100, 80));
  await page.keyboard.down('Control');
  for (let index = 0; index < Math.abs(steps); index += 1) { await page.mouse.wheel(0, steps > 0 ? -100 : 100); await page.waitForTimeout(150); }
  await page.keyboard.up('Control');
}
async function columns(page: Page, clip: { x: number; y: number; width: number; height: number }) {
  const { rgba, width } = decodePng(await page.screenshot({ clip, scale: 'css' })), dark: number[] = new Array(width).fill(0);
  for (let index = 0; index < rgba.length / 4; index += 1) if (rgba[index * 4] + rgba[index * 4 + 1] + rgba[index * 4 + 2] < 360) dark[index % width] += 1;
  return dark;
}
const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);

for (const [name, steps, first] of [['in a little', 2, 0], ['in a lot', 8, 0], ['out', -2, 3]] as const) test(`zoomed ${name}: one text, the caret behind it`, async ({ page }, info) => {
  const fine = await listen(page), doc = await PDFDocument.create(), path = info.outputPath('plan.pdf');
  doc.addPage([W, H]).drawText('A line near the top', { x: 40, y: H - 60, size: 14, font: await doc.embedFont(StandardFonts.TimesRoman) });
  writeFileSync(path, await doc.save());
  await gotoEditor(page);
  await openPdf(page, path);
  await selectPdfTool(page, 'Select');
  await page.mouse.move(...await at(page, 100, 80));
  if (first) { await wheel(page, first); await page.waitForTimeout(1_000); }
  await page.mouse.dblclick(...await at(page, 70, 56), { delay: 25 });
  await expect(page.locator('textarea[data-text-edit-renderer="pdfium"]:focus')).toHaveCount(1);
  await page.keyboard.press('End');
  await page.keyboard.type(' on', { delay: 60 });
  const before = await zoomOf(page);
  await wheel(page, steps);
  await expect.poll(async () => Math.abs(await zoomOf(page) / before - 1)).toBeGreaterThan(0.1);
  await page.waitForTimeout(2_000);
  // Zoomed out the line lies behind the bar at the top.
  if (steps < 0) { await page.mouse.wheel(0, -600); await page.waitForTimeout(800); }
  // From the top of the letters to their baseline: the frame of the chosen line runs around that.
  const clipNow = async () => { const [left, top] = await at(page, 39, 51), [right, bottom] = await at(page, 260, 60); return { x: Math.max(0, left), y: top, width: Math.min(1270, right) - Math.max(0, left), height: bottom - top }; };
  await page.screenshot({ path: info.outputPath('zoomed.png') });
  const caret = page.locator('[data-text-edit-renderer="pdfium-caret"] .oo-pdf-positioned-caret');
  const [zoomed, bar] = [await columns(page, await clipNow()), (await caret.boundingBox())!];
  // Then further letters, in the picture of the new size.
  await page.keyboard.type(' X', { delay: 60 });
  await page.waitForTimeout(1_000);
  await page.screenshot({ path: info.outputPath('typed.png') });
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Escape');
  await settle(page);
  await page.keyboard.press('Escape');
  await page.mouse.click(...await at(page, 150, 200));
  await page.waitForTimeout(1_500);
  await page.screenshot({ path: info.outputPath('left.png') });
  const clip = await clipNow(), left = await columns(page, clip), end = clip.x + left.reduce((last, count, index) => (count ? index : last), 0);
  expect(Math.abs(bar.x - end), 'the caret behind the last letter').toBeLessThan(6);
  // The caret is a dark bar of its own: the letters in front of it are compared.
  const letters = Math.floor(end - clip.x) - 2, [seen, stands] = [zoomed.slice(0, letters), left.slice(0, letters)];
  expect(Math.abs(sum(seen) - sum(stands)) / sum(stands), `dark pixels ${sum(seen)} while open, ${sum(stands)} afterwards`).toBeLessThan(0.04);
  expect(seen.filter((count, index) => Math.abs(count - stands[index]) > 3).length, 'letters at another place').toBeLessThan(6);
  await fine();
  expect((await saved(page, info, 'after')).text).toContain('A line near the top on');
});
