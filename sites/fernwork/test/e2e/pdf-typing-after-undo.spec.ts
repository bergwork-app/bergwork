// Ctrl+Z, a double click on a line and typing at once: the step landed after the field had opened and closed it. The letters then chose
// tools, and Ctrl+A with Backspace took every object of the page (random walks and a probe, 2026-12-25).
import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { openEveryday, settle } from './support/everyday';
import { shippedDefaults } from './support/editor';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)) });
test.setTimeout(120_000);

const line = (page: Page, text: string) => page.locator(`.oo-pdf-textbox[data-current-text="${text}"]`).first();
const middle = async (page: Page, text: string) => { const b = (await line(page, text).boundingBox())!; return [b.x + b.width / 2, b.y + b.height / 2] as const; };
const field = (page: Page) => page.waitForFunction(() => document.activeElement?.tagName === 'TEXTAREA');
const objects = (page: Page) => page.evaluate(() => (window as any).__fernworkPdfDebugRuntime.engine.inspectPage({ pageIndex: 0 }).then((seen: any) => seen.objects.length));

/** Three lines with a change each, on a page with so much on it that a step takes longer than a double click. */
async function changed(page: Page, file: string) {
  const made = await PDFDocument.create(), sheet = made.addPage([595, 842]), font = await made.embedFont(StandardFonts.Helvetica);
  for (const [at, text] of ['Erste Zeile', 'Zweite Zeile', 'Dritte Zeile', 'Vierte Zeile'].entries()) sheet.drawText(text, { x: 60, y: 760 - at * 40, size: 18, font });
  for (let at = 0; at < 2500; at += 1) sheet.drawText(String(at % 10), { x: 40 + (at % 100) * 5, y: 500 - Math.floor(at / 100) * 12, size: 6, font });
  writeFileSync(file, await made.save());
  await openEveryday(page, file);
  const all = await objects(page);
  for (const text of ['Erste Zeile', 'Zweite Zeile', 'Dritte Zeile']) {
    await page.mouse.dblclick(...await middle(page, text), { delay: 25 });
    await field(page);
    await page.keyboard.press('Control+a');
    await page.keyboard.type(`${text} neu`);
    await page.keyboard.press('Control+Enter');
    await settle(page);
    await expect(line(page, `${text} neu`)).toBeAttached();
  }
  await page.keyboard.press('Escape');
  return all;
}

const CASES = [
  // [name, the line opened, keys, what it says in the end]
  ['typing into another line', 'Vierte Zeile', async (page: Page) => page.keyboard.type('Neuer Text', { delay: 15 }), 'Neuer Text'],
  ['Backspace in another line', 'Vierte Zeile', async (page: Page) => { for (const key of ['Backspace', 'V', 'i', 'e', 'r']) { await page.keyboard.press(key); await page.waitForTimeout(40); } }, 'Vier'],
  ['typing into the line the step takes back', 'Dritte Zeile neu', async (page: Page) => page.keyboard.type('Anders', { delay: 15 }), 'Anders'],
] as const;

for (const [name, text, keys, result] of CASES) test(`Undo, then ${name} at once: the keys stay in the field`, async ({ page }, info) => {
  const all = await changed(page, info.outputPath('zeilen.pdf')), at = await middle(page, text);
  for (let step = 0; step < 3; step += 1) await page.keyboard.press('Control+z');
  await page.mouse.dblclick(...at, { delay: 25 });
  await field(page);
  await page.keyboard.press('Control+a');
  await keys(page);
  await expect(page.locator('.oo-pdf-textbox textarea').first()).toBeFocused();
  await page.waitForTimeout(1500); // the three steps have landed
  await expect(page.locator('.oo-pdf-textbox textarea').first()).toHaveValue(result);
  await page.keyboard.press('Control+Enter');
  await settle(page);
  await expect(line(page, result)).toBeAttached();
  for (const back of ['Erste Zeile', 'Zweite Zeile', ...(text === 'Vierte Zeile' ? ['Dritte Zeile'] : ['Vierte Zeile'])]) await expect(line(page, back)).toBeAttached();
  expect(await objects(page)).toBeGreaterThanOrEqual(all);
});

test('Undo, then a look into the line it takes back: the line has its old text, and leaving it changes nothing', async ({ page }, info) => {
  await changed(page, info.outputPath('zeilen.pdf'));
  const at = await middle(page, 'Dritte Zeile neu');
  await page.keyboard.press('Control+z');
  await page.mouse.dblclick(...at, { delay: 25 });
  await field(page);
  await page.waitForTimeout(1500);
  await expect(page.locator('.oo-pdf-textbox textarea').first()).toHaveValue('Dritte Zeile');
  await page.mouse.click(60, 1000);
  await settle(page);
  await expect(line(page, 'Dritte Zeile')).toBeAttached();
  await expect(line(page, 'Zweite Zeile neu')).toBeAttached();
  await expect(page.locator('.toast')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Redo', exact: true })).toBeEnabled();
});

test('Undo, then the line it takes back typed anew before the page is read again: the text is applied', async ({ page }, info) => {
  await changed(page, info.outputPath('zeilen.pdf'));
  const at = await middle(page, 'Dritte Zeile neu');
  // The page is read again 2.5 s later than usual, as on a full machine.
  await page.evaluate(() => {
    const runtime = (window as any).__fernworkPdfDebugRuntime, read = runtime.ensurePageInspection;
    runtime.ensurePageInspection = async (...args: unknown[]) => { await new Promise(done => { setTimeout(done, 2_500); }); return read.apply(runtime, args); };
  });
  await page.keyboard.press('Control+z');
  await page.mouse.dblclick(...at, { delay: 25 });
  await field(page);
  await page.waitForTimeout(700); // the step has landed, the page is not read yet
  await page.keyboard.press('Control+a');
  await page.keyboard.type('Anders', { delay: 15 });
  await page.keyboard.press('Control+Enter');
  await expect(line(page, 'Anders')).toBeAttached({ timeout: 30_000 });
  await page.waitForTimeout(6_000);
  await settle(page);
  const refused = await page.evaluate(() => { const last = (window as any).__fernworkPdfDebugRuntime.lastRejectedCommit; return last ? JSON.stringify([last.message, last.details?.expectedText, last.details?.actualText]) : ''; });
  expect(refused, 'no change was refused').toBe('');
  await expect(page.getByRole('alert', { name: 'Text not applied' })).toHaveCount(0);
  await expect(line(page, 'Anders')).toBeAttached();
  await expect(line(page, 'Zweite Zeile neu')).toBeAttached();
});
