// A text box of ours is written, dragged and written again, with and without a rest between. Two pictures of it meet here: the
// one of the text just written, kept until the page has painted it, and the one that goes with the pointer (annotation-lift.js).
import { expect, test, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import { decodePng } from '../helpers/drag-composition-pixels';
import { gotoEditor, openPdf, recordToasts, shippedDefaults, waitIdle } from './support/editor';
import { saved } from './support/text-box';
import { selectPdfTool } from './util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), viewport: { width: 1280, height: 900 } });
test.setTimeout(120_000);
const SIZE = 700;
const CHROME = `.oo-pdf-object { outline-color: transparent !important; box-shadow: none !important; background: transparent !important; border-color: transparent !important }
  .oo-pdf-resize, .oo-pdf-rotate-handle, .oo-pdf-rotate-zone, .oo-pdf-mini-toolbar, .oo-pdf-selection-actions, .oo-pdf-stack-chip, .oo-pdf-pointer-chip,
  [class*="snap"], [class*="guide"], [class*="outline"] { opacity: 0 !important }`;
type Point = { x: number; y: number };
async function letters(page: Page, middle: Point) {
  const image = decodePng(await page.screenshot({ clip: { x: Math.round(middle.x - 100), y: Math.round(middle.y - 18), width: 200, height: 36 }, scale: 'css' }));
  let count = 0;
  for (let i = 0; i < image.rgba.length; i += 4) if (Math.max(image.rgba[i], image.rgba[i + 1], image.rgba[i + 2]) < 120) count += 1;
  return count;
}

for (const rest of [0, 1500]) test(`written, dragged, written again (${rest ? 'with a rest' : 'at once'}): one text, where it was let go`, async ({ page }, info) => {
  const pdf = await PDFDocument.create(), file = info.outputPath('blank.pdf');
  pdf.addPage([SIZE, SIZE]);
  writeFileSync(file, await pdf.save());
  const recorder = await recordToasts(page);
  await page.addInitScript(() => { (window as any).__fernworkPdfDebug = true; });
  await gotoEditor(page);
  await openPdf(page, file);
  const sheet = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!, scale = sheet.width / SIZE;
  const text = page.locator('.oo-pdf-object.type-text').first(), field = page.locator('.oo-pdf-object.type-text textarea');
  await selectPdfTool(page, 'Text');
  await page.mouse.click(sheet.x + 110 * scale, sheet.y + 140 * scale);
  await expect(page.locator('textarea:focus')).toHaveCount(1);
  await page.keyboard.type('WWWW');
  await page.keyboard.press('Escape');
  await waitIdle(page);
  await selectPdfTool(page, 'Select');
  await page.addStyleTag({ content: CHROME });
  const middleOf = async () => { const box = (await text.boundingBox())!; return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; };

  let place = await middleOf(), wanted = 'WWWW';
  for (const by of [{ x: 150, y: 200 }, { x: 60, y: -110 }]) {
    // Written: one more letter at the end.
    await page.mouse.dblclick(place.x, place.y);
    await expect(field).toBeFocused();
    await page.keyboard.press('End');
    await page.keyboard.type('W');
    wanted += 'W';
    await page.keyboard.press('Escape');
    if (rest) { await waitIdle(page); await page.waitForTimeout(rest); }
    // Dragged.
    await expect(field).toHaveCount(0);
    const from = await middleOf(), there = { x: from.x + by.x, y: from.y + by.y };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(there.x, there.y, { steps: 10 });
    await expect.poll(async () => [await letters(page, from), await letters(page, there) > 40 * wanted.length],
      { message: `${wanted} held: nothing at the old place, drawn at the pointer`, timeout: 10_000 }).toEqual([0, true]);
    await page.screenshot({ path: info.outputPath(`gezogen-${wanted.length}.png`) });
    await page.mouse.up();
    if (rest) await waitIdle(page);
    await expect.poll(async () => { const now = await middleOf(); return Math.hypot(now.x - there.x, now.y - there.y) < 6; }).toBe(true);
    expect(await letters(page, from), `${wanted} let go: not back at the old place`).toBe(0);
    place = await middleOf();
  }
  await page.mouse.dblclick(place.x, place.y);
  await expect(field).toBeFocused();
  expect(await field.inputValue(), 'the field has every letter').toBe(wanted);
  await page.keyboard.press('Escape');
  await waitIdle(page);
  const inFile = await page.evaluate(async () => {
    const { objects } = await (window as any).__fernworkPdfDebugRuntime.engine.inspectPage({ pageIndex: 0 });
    return objects.map((object: any) => String(object.text || '').trim()).filter(Boolean);
  });
  expect(inFile, 'one text in the document').toEqual([wanted]);
  expect(await letters(page, place), 'drawn there').toBeGreaterThan(40 * wanted.length);
  expect(recorder.toasts.filter(toast => toast.type === 'error')).toEqual([]);
});

// The page's own picture stands over the tiles for a moment after a release, and the object's content is hidden under it. A field opened
// in that moment was hidden, too, and stayed without the focus: End and Escape went to the object. Here it opens in that very frame.
for (const what of ['text box', 'shape']) test(`a double click right after a ${what} is let go: its field takes the keys`, async ({ page }, info) => {
  const pdf = await PDFDocument.create(), file = info.outputPath('blank.pdf');
  pdf.addPage([SIZE, SIZE]);
  writeFileSync(file, await pdf.save());
  await gotoEditor(page);
  await openPdf(page, file);
  const sheet = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!, scale = sheet.width / SIZE;
  const at = (x: number, y: number) => [sheet.x + x * scale, sheet.y + y * scale] as const;
  await selectPdfTool(page, what === 'shape' ? 'Rect' : 'Text');
  if (what === 'shape') {
    await page.mouse.move(...at(110, 140));
    await page.mouse.down();
    await page.mouse.move(...at(250, 220), { steps: 6 });
    await page.mouse.up();
  } else {
    await page.mouse.click(...at(110, 140));
    await expect(page.locator('textarea:focus')).toHaveCount(1);
    await page.keyboard.type('WWWW');
    await page.keyboard.press('Escape');
  }
  await waitIdle(page);
  await selectPdfTool(page, 'Select');
  const object = page.locator('.oo-pdf-object').first(), box = (await object.boundingBox())!;
  const from = { x: what === 'shape' ? box.x + 1 : box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.evaluate(() => {
    const seen = new MutationObserver(() => {
      const shown = document.querySelector('.oo-pdf-object.is-committed-picture-shown');
      if (!shown) return;
      seen.disconnect();
      (window as any).__openedUnderPicture = true;
      shown.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
    });
    seen.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['class'] });
  });
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 90, from.y + 120, { steps: 10 });
  await page.mouse.up();
  await page.waitForFunction(() => (window as any).__openedUnderPicture === true);
  const field = object.locator('textarea');
  await expect(field).toBeFocused();
  await waitIdle(page);
  await expect(field, 'still when the picture has gone').toBeFocused();
  await page.keyboard.press('End');
  await page.keyboard.type('X');
  await expect(field).toHaveValue(what === 'shape' ? 'X' : 'WWWWX');
  await page.keyboard.press('Escape');
  await expect(field).toHaveCount(0);
});

// Opened before the drag was in the document, the field was drawn from the page as it stood: the text and the caret at the old place as
// well, until the first key (hand test of 2026-12-27). On this small page the drag is written in a moment, so it is held back here.
for (const how of ['before the drag is written', 'and written in before the drag is written', 'after a rest']) test(`a box is dragged, opened ${how}: one text and the caret where it was let go`, async ({ page }, info) => {
  const pdf = await PDFDocument.create(), file = info.outputPath('blank.pdf');
  pdf.addPage([SIZE, SIZE]);
  writeFileSync(file, await pdf.save());
  await page.addInitScript(() => { (window as any).__fernworkPdfDebug = true; });
  await gotoEditor(page);
  await openPdf(page, file);
  const sheet = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!, scale = sheet.width / SIZE;
  const text = page.locator('.oo-pdf-object.type-text').first(), field = text.locator('textarea');
  await selectPdfTool(page, 'Text');
  await page.mouse.click(sheet.x + 110 * scale, sheet.y + 140 * scale);
  await expect(page.locator('textarea:focus')).toHaveCount(1);
  await page.keyboard.type('WWWWWW');
  await page.keyboard.press('Escape');
  await waitIdle(page);
  await selectPdfTool(page, 'Select');
  await page.addStyleTag({ content: CHROME });
  await page.waitForTimeout(500);
  const box = (await text.boundingBox())!, from = { x: box.x + box.width / 2, y: box.y + box.height / 2 }, there = { x: from.x + 160, y: from.y + 230 };
  const letter = await letters(page, from) / 6, held = how !== 'after a rest', early = how.startsWith('and written');
  let wanted = 'WWWWWW';
  const stands = async (when: string) => {
    expect(await letters(page, from), `nothing at the old place, ${when}`).toBe(0);
    const ink = await letters(page, there) / letter;
    expect(ink, `one text where it was let go, ${when}`).toBeGreaterThan(wanted.length * 0.8);
    expect(ink, `one text where it was let go, ${when}`).toBeLessThan(wanted.length * 1.4);
  };
  expect(letter).toBeGreaterThan(40);
  const drawn = () => page.evaluate(() => ((window as any).__fernworkTextEditPreviewLog || []).filter((entry: any) => entry.writtenText && entry.supported).length);
  await page.evaluate(hold => {
    const it = window as any, { kernel } = it.__fernworkPdfDebugRuntime, execute = kernel.execute;
    it.__fernworkTextEditPreviewLog = [];
    it.__heldChanges = 0;
    if (!hold) return;
    const gate = new Promise<void>(open => { it.__writeHeldChanges = open; });
    kernel.execute = async function (...args: unknown[]) { it.__heldChanges += 1; await gate; return execute.apply(kernel, args); };
  }, held);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(there.x, there.y, { steps: 10 });
  await page.mouse.up();
  if (!held) { await waitIdle(page); await page.waitForTimeout(1500); }
  await page.mouse.dblclick(there.x, there.y);
  await expect(field).toBeFocused();
  if (held) {
    await expect.poll(() => page.evaluate(() => (window as any).__heldChanges), 'the drag waits').toBe(1);
    await page.waitForTimeout(1500);
    await page.screenshot({ path: info.outputPath('zug-wartet.png') });
    await stands('while the drag waits');
    if (early) {
      const before = await letters(page, there);
      await page.keyboard.press('End');
      await page.keyboard.type('W');
      wanted += 'W';
      await expect.poll(async () => (await letters(page, there) - before) / letter, 'the letter shows at once').toBeGreaterThan(0.6);
      await stands('written in while the drag waits');
      await page.screenshot({ path: info.outputPath('zug-wartet-getippt.png') });
    }
    await page.evaluate(() => (window as any).__writeHeldChanges());
  }
  await expect.poll(drawn, 'the field is drawn').toBeGreaterThan(0);
  await waitIdle(page);
  await page.keyboard.press('End');
  for (const pause of [0, 1500]) {
    await page.waitForTimeout(pause);
    await page.screenshot({ path: info.outputPath(`offen-${pause}.png`) });
    await stands(`${pause} ms later`);
    const caret = (await page.locator('.oo-pdf-positioned-caret').boundingBox())!;
    expect(Math.abs(caret.y + caret.height / 2 - there.y), 'the caret is in it').toBeLessThan(12);
    expect(caret.x).toBeGreaterThan(there.x);
  }
  await page.keyboard.type('W');
  wanted += 'W';
  await expect(field).toHaveValue(wanted);
  await page.keyboard.press('Escape');
  await waitIdle(page);
  await page.waitForTimeout(600);
  await stands('written and left');
});

test('the drag is refused while the box is open: its field is drawn where the box is, and takes the keys', async ({ page }, info) => {
  const pdf = await PDFDocument.create(), file = info.outputPath('blank.pdf');
  pdf.addPage([SIZE, SIZE]);
  writeFileSync(file, await pdf.save());
  await page.addInitScript(() => { (window as any).__fernworkPdfDebug = true; });
  await gotoEditor(page);
  await openPdf(page, file);
  const sheet = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!, scale = sheet.width / SIZE;
  const text = page.locator('.oo-pdf-object.type-text').first(), field = text.locator('textarea');
  await selectPdfTool(page, 'Text');
  await page.mouse.click(sheet.x + 110 * scale, sheet.y + 140 * scale);
  await expect(page.locator('textarea:focus')).toHaveCount(1);
  await page.keyboard.type('WWWW');
  await page.keyboard.press('Escape');
  await waitIdle(page);
  await selectPdfTool(page, 'Select');
  await page.addStyleTag({ content: CHROME });
  await page.waitForTimeout(500);
  const box = (await text.boundingBox())!, from = { x: box.x + box.width / 2, y: box.y + box.height / 2 }, there = { x: from.x + 160, y: from.y + 230 };
  const alone = await letters(page, from);
  for (const worker of page.workers().filter(worker => /pdfium-worker/u.test(worker.url()))) {
    await worker.evaluate(() => { (globalThis as any).__fernworkPdfTestFailWrites = { remaining: 1, failed: 0 }; }).catch(() => {});
  }
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(there.x, there.y, { steps: 10 });
  await page.mouse.up();
  await page.mouse.dblclick(there.x, there.y);
  await expect.poll(() => page.evaluate(() => ((window as any).__fernworkPdfTakenBackChanges || []).length), 'the drag was refused').toBe(1);
  await waitIdle(page);
  await page.waitForTimeout(1500);
  await page.screenshot({ path: info.outputPath('abgelehnt.png') });
  const now = (await text.boundingBox())!;
  expect(Math.hypot(now.x + now.width / 2 - from.x, now.y + now.height / 2 - from.y), 'the box is back').toBeLessThan(6);
  await expect(field).toBeFocused();
  expect(await letters(page, there), 'nothing where it was let go').toBe(0);
  expect(await letters(page, from), 'one text, drawn').toBeGreaterThan(alone * 0.9);
  await page.keyboard.press('End');
  await page.keyboard.type('W');
  await expect(field).toHaveValue('WWWWW');
  await expect.poll(() => letters(page, from), 'the letter shows').toBeGreaterThan(alone * 1.1);
  await page.screenshot({ path: info.outputPath('getippt.png') });
  await page.keyboard.press('Escape');
  await waitIdle(page);
  await page.waitForTimeout(600);
  expect(await letters(page, there)).toBe(0);
  const inFile = await page.evaluate(async () => {
    const { objects } = await (window as any).__fernworkPdfDebugRuntime.engine.inspectPage({ pageIndex: 0 });
    return objects.map((object: any) => String(object.text || '').trim()).filter(Boolean);
  });
  expect(inFile).toEqual(['WWWWW']);
});

for (const leave of ['Escape', 'a click beside it', 'Escape, nothing typed']) test(`opened and left with ${leave}, before the drag is written: the text stands once where it was let go, and in the file`, async ({ page }, info) => {
  const pdf = await PDFDocument.create(), file = info.outputPath('blank.pdf');
  pdf.addPage([SIZE, SIZE]);
  writeFileSync(file, await pdf.save());
  const recorder = await recordToasts(page);
  await page.addInitScript(() => { (window as any).__fernworkPdfDebug = true; Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined }); });
  await gotoEditor(page);
  await openPdf(page, file);
  const sheet = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!, scale = sheet.width / SIZE;
  const text = page.locator('.oo-pdf-object.type-text').first(), field = text.locator('textarea');
  await selectPdfTool(page, 'Text');
  await page.mouse.click(sheet.x + 110 * scale, sheet.y + 140 * scale);
  await expect(page.locator('textarea:focus')).toHaveCount(1);
  await page.keyboard.type('WWWWWW');
  await page.keyboard.press('Escape');
  await waitIdle(page);
  await selectPdfTool(page, 'Select');
  await page.addStyleTag({ content: CHROME });
  await page.waitForTimeout(500);
  const box = (await text.boundingBox())!, from = { x: box.x + box.width / 2, y: box.y + box.height / 2 }, there = { x: from.x + 160, y: from.y + 230 };
  const letter = await letters(page, from) / 6;
  await page.evaluate(() => {
    const it = window as any, { kernel } = it.__fernworkPdfDebugRuntime, execute = kernel.execute, gate = new Promise<void>(open => { it.__writeHeldChanges = open; });
    kernel.execute = async function (...args: unknown[]) { await gate; return execute.apply(kernel, args); };
  });
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(there.x, there.y, { steps: 10 });
  await page.mouse.up();
  await page.mouse.dblclick(there.x, there.y);
  await expect(field).toBeFocused();
  const wanted = leave.endsWith('nothing typed') ? 'WWWWWW' : 'WWWWWWWW';
  await page.keyboard.press('End');
  if (wanted.length > 6) await page.keyboard.type('WW');
  await expect(field).toHaveValue(wanted);
  if (leave.startsWith('Escape')) await page.keyboard.press('Escape');
  else await page.mouse.click(sheet.x + 600 * scale, sheet.y + 620 * scale);
  await expect(field).toHaveCount(0);
  const stands = async (when: string) => {
    expect(await letters(page, from), `nothing at the old place, ${when}`).toBe(0);
    const ink = await letters(page, there) / letter;
    expect(ink, `the text as it was left, ${when}`).toBeGreaterThan(wanted.length * 0.88);
    expect(ink, `one text, ${when}`).toBeLessThan(wanted.length * 1.4);
  };
  await page.waitForTimeout(800);
  await page.screenshot({ path: info.outputPath('zu-und-zug-wartet.png') });
  await stands('while the drag waits');
  await page.evaluate(() => (window as any).__writeHeldChanges());
  await waitIdle(page);
  for (const pause of [0, 1500]) {
    await page.waitForTimeout(pause);
    await page.screenshot({ path: info.outputPath(`zu-${pause}.png`) });
    await stands(`written, ${pause} ms later`);
  }
  // In the saved file, as another program reads it.
  const { file: out } = await saved(page, info, 'gespeichert'), words = String(spawnSync('pdftotext', ['-bbox', out, '-']).stdout);
  const found = [...words.matchAll(/<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">([^<]*)</gu)];
  expect(found.map(word => word[5]), 'one text in the file').toEqual([wanted]);
  expect(Math.abs((Number(found[0][2]) + Number(found[0][4])) / 2 - (there.y - sheet.y) / scale), 'where it was let go').toBeLessThan(6);
  expect(recorder.toasts.filter(toast => toast.type === 'error')).toEqual([]);
});
