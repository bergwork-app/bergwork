// A deleted text leaves nothing behind in the editor. The text was gone from the picture and from the file, but the page kept its frame: after a
// new text box was typed and deleted at once, and after a line was taken to another page and deleted, cut or emptied there
// (deleted-text-leaves-its-frame).
import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { recordToasts, shippedDefaults, waitIdle } from './support/editor';
import { openPdfTools, selectAllObjects, selectPdfTool, uploadPdf } from './util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), viewport: { width: 1440, height: 1000 } });
test.setTimeout(90_000);

/** Everything on the sheets that can be chosen, by its text, and the texts PDFium has. */
const look = (page: Page) => page.evaluate(async () => {
  const frames = [...document.querySelectorAll('.oo-pdf-sheet')].map(sheet => [...sheet.querySelectorAll('[data-selection-key]')]
    .map(node => node.getAttribute('data-current-text') ?? node.getAttribute('data-source-text') ?? node.getAttribute('aria-label') ?? node.className));
  const texts: string[] = [];
  for (const pageIndex of [0, 1]) {
    const { objects } = await (window as any).__fernworkPdfDebugRuntime.engine.inspectPage({ pageIndex });
    texts.push(objects.map((object: any) => String(object.text || '').trim()).filter(Boolean).join('|'));
  }
  return { frames, texts };
});
const settle = async (page: Page) => { await waitIdle(page, 30_000); await page.waitForTimeout(1200); await waitIdle(page, 30_000); };

async function open(page: Page, file: string) {
  const pdf = await PDFDocument.create(), font = await pdf.embedFont(StandardFonts.Helvetica);
  pdf.addPage([612, 420]).drawText('Line of the PDF', { x: 80, y: 330, size: 24, font });
  pdf.addPage([612, 420]);
  writeFileSync(file, await pdf.save({ useObjectStreams: false }));
  await page.addInitScript(() => { (window as any).__fernworkPdfDebug = true; localStorage.setItem('oo-cookie-dismissed-v1', '1'); });
  await openPdfTools(page, 'document');
  await uploadPdf(page, file);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
  await selectAllObjects(page);
  await settle(page);
}

for (const pause of [0, 1500]) test(`a new text box deleted ${pause ? 'after a while' : 'at once'} leaves no frame`, async ({ page }, info) => {
  const recorder = await recordToasts(page);
  await open(page, info.outputPath('line.pdf'));
  const before = await look(page), sheet = (await page.locator('.oo-pdf-sheet').first().boundingBox())!;
  await selectPdfTool(page, 'Text');
  await page.mouse.click(sheet.x + 200, sheet.y + 230);
  await expect(page.locator('textarea:focus')).toHaveCount(1);
  await page.keyboard.type('My text box');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(pause);
  await page.keyboard.press('Delete');
  await settle(page);
  expect(await look(page)).toEqual(before);
  await page.keyboard.press('Control+z');
  await settle(page);
  expect((await look(page)).texts[0], 'Undo brings it back').toContain('My text box');
  expect(recorder.toasts.filter(toast => toast.type === 'error')).toEqual([]);
});

for (const how of ['deleted', 'cut', 'emptied'] as const) test(`a line taken to another page and ${how} there leaves no frame`, async ({ page }, info) => {
  const recorder = await recordToasts(page);
  await open(page, info.outputPath('line.pdf'));
  const second = page.locator('.oo-pdf-sheet').nth(1), two = (await second.boundingBox())!, line = (await page.locator('.oo-pdf-textbox').first().boundingBox())!;
  const x = line.x + 30, y = line.y + line.height / 2;
  await page.mouse.click(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 30, two.y + 150, { steps: 10 });
  await page.mouse.up();
  await settle(page);
  const moved = await look(page), at = (await second.locator('[data-selection-key]').first().boundingBox())!;
  expect(moved.texts, 'the line is on page 2').toEqual(['', 'Line of the PDF']);
  if (how === 'emptied') {
    await page.mouse.dblclick(at.x + 30, at.y + at.height / 2);
    await expect(page.locator('textarea:focus')).toHaveCount(1);
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Delete');
    await page.keyboard.press('Control+Enter');
  } else {
    await page.mouse.click(at.x + 30, at.y + at.height / 2);
    await page.keyboard.press(how === 'cut' ? 'Control+x' : 'Delete');
  }
  await settle(page);
  expect(await look(page)).toEqual({ frames: [[], []], texts: ['', ''] });
  await page.keyboard.press('Control+z');
  await settle(page);
  expect(await look(page), 'Undo brings it back').toEqual(moved);
  expect(recorder.toasts.filter(toast => toast.type === 'error')).toEqual([]);
});
