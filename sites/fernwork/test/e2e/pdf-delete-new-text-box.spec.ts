import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { shippedDefaults, waitIdle } from './support/editor';
import { openPdfTools, selectAllObjects, selectPdfTool, uploadPdf, workerArtifacts } from './util';

// A text box made in the editor is page content, but Delete sent the removal of an annotation, which the page does not
// have: the change failed half way and the document was locked (delete-new-text-box). It goes now, from the page and from
// the file, alone and together with a line of the PDF, also a copy of it and one that was moved, styled or put on another
// page; Undo brings it back, Redo takes it away again, and the saved file is what was on the page.
const artifacts = workerArtifacts('delete-new-text-box');
mkdirSync(artifacts, { recursive: true });
test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)) });
test.describe.configure({ timeout: 150_000 });
const settle = async (page: Page) => { await waitIdle(page, 60_000); await page.waitForTimeout(700); await waitIdle(page, 60_000); };
const box = (page: Page) => page.locator('.oo-pdf-sheet .oo-pdf-object.type-text');

async function openFile(page: Page, file: string) {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.addInitScript(() => { (window as any).__fernworkPdfDebug = true; localStorage.setItem('oo-cookie-dismissed-v1', '1'); });
  await openPdfTools(page, 'document');
  await uploadPdf(page, file);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
  await selectAllObjects(page);
  await settle(page);
}
async function open(page: Page) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  doc.addPage([612, 420]).drawText('Zeile im PDF', { x: 80, y: 330, size: 24, font });
  doc.addPage([612, 420]);
  const file = path.join(artifacts, 'zeile.pdf');
  writeFileSync(file, await doc.save({ useObjectStreams: false }));
  await openFile(page, file);
  // The text box.
  const sheet = (await page.locator('.oo-pdf-sheet').first().boundingBox())!;
  await selectPdfTool(page, 'Text');
  await page.mouse.click(sheet.x + 200, sheet.y + 230);
  await expect(page.locator('textarea:focus, [contenteditable="true"]:focus')).toHaveCount(1, { timeout: 10_000 });
  await page.keyboard.type('Mein Textfeld', { delay: 20 });
  await page.mouse.click(sheet.x + 420, sheet.y + 380);
  await page.keyboard.press('Escape');
  await settle(page);
  await selectPdfTool(page, 'Select');
  await expect(box(page)).toHaveCount(1);
}
/** The texts of both pages in the file, and how many text boxes the editor shows. */
async function state(page: Page) {
  await settle(page);
  return page.evaluate(async () => {
    const texts: string[] = [];
    for (const pageIndex of [0, 1]) {
      const { objects } = await (window as any).__fernworkPdfDebugRuntime.engine.inspectPage({ pageIndex });
      texts.push(objects.map((object: any) => String(object.text || '').trim()).filter(Boolean).sort().join('|'));
    }
    return { texts, boxes: document.querySelectorAll('.oo-pdf-sheet .oo-pdf-object.type-text').length };
  });
}
type State = Awaited<ReturnType<typeof state>>;
const boxesIn = (now: State) => now.texts.join('|').split('Mein Textfeld').length - 1;
const click = async (page: Page, at: number) => {
  const place = (await box(page).nth(at).boundingBox())!;
  await page.mouse.click(place.x + place.width / 2, place.y + place.height / 2);
  await page.waitForTimeout(500);
};
async function dragBox(page: Page, dx: number, dy: number) {
  const place = (await box(page).first().boundingBox())!, x = place.x + place.width / 2, y = place.y + place.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 12 });
  await page.mouse.up();
  await settle(page);
  await page.keyboard.press('Escape');
}

/** What is done to the new box before; the box to delete is clicked then (`which`). */
const BEFORE: Record<string, { act: (page: Page) => Promise<void>; which?: number; line?: boolean }> = {
  'as it was made': { act: async () => {} },
  moved: { act: page => dragBox(page, -60, -40) },
  bold: { act: async page => { await click(page, 0); await page.keyboard.press('Control+b'); await settle(page); await page.keyboard.press('Escape'); } },
  'on another page': { act: async page => {
    const second = (await page.locator('.oo-pdf-sheet[data-page-index="1"]').boundingBox())!, place = (await box(page).first().boundingBox())!;
    await dragBox(page, 0, second.y + 90 - place.y);
  } },
  'its copy': { which: 1, act: async page => { await click(page, 0); await page.keyboard.press('Control+c'); await page.waitForTimeout(300); await page.keyboard.press('Control+v'); await settle(page); await page.keyboard.press('Escape'); } },
  'its duplicate': { which: 1, act: async page => { await click(page, 0); await page.keyboard.press('Control+d'); await settle(page); await page.keyboard.press('Escape'); } },
  'together with a line of the PDF': { act: async () => {}, line: true },
};

for (const [name, { act, which = 0, line }] of Object.entries(BEFORE)) test(`Delete takes a new text box away: ${name}`, async ({ page, browser, baseURL }, info) => {
  await open(page);
  await act(page);
  const before = await state(page);
  expect(before.boxes, 'text boxes in the editor').toBe(which + 1);
  expect(boxesIn(before), 'text boxes in the file').toBe(which + 1);
  if (line) {
    const place = (await page.locator('.oo-pdf-textbox[data-source-text="Zeile im PDF"]').boundingBox())!;
    await page.mouse.click(place.x + place.width / 2, place.y + place.height / 2);
    await page.waitForTimeout(500);
    await page.keyboard.down('Shift');
  }
  await click(page, which);
  if (line) await page.keyboard.up('Shift');
  await page.keyboard.press('Delete');
  const gone = await state(page);
  await expect(page.locator('[data-pdf-paused-session="true"]'), 'the document is not locked').toHaveCount(0);
  expect(gone.boxes, 'deleted in the editor').toBe(which);
  expect(boxesIn(gone), 'deleted in the file').toBe(which);
  expect(gone.texts[0].includes('Zeile im PDF')).toBe(!line);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+z');
  expect(await state(page), 'undone').toEqual(before);
  await page.keyboard.press('Control+y');
  expect(await state(page), 'done again').toEqual(gone);

  const download = page.waitForEvent('download', { timeout: 60_000 });
  await page.getByRole('button', { name: 'Save PDF', exact: true }).first().click();
  const saved = info.outputPath('saved.pdf');
  await (await download).saveAs(saved);
  // In a browser of its own: the tab above still edits that file, a second one beside it would open it read-only.
  const elsewhere = await browser.newContext({ baseURL, storageState: shippedDefaults(baseURL!) });
  const other = await elsewhere.newPage();
  await openFile(other, saved);
  expect((await state(other)).texts, 'the saved file').toEqual(gone.texts);
  await elsewhere.close();
});
