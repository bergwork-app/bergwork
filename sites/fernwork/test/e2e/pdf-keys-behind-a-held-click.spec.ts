// A click right after opening, before the page's objects are read, is held and played a moment later. A key pressed in between was meant
// for what that click selects: F2 did nothing (the focus was still on the Edit PDF button), Delete could take the object chosen before.
import { writeFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { editorState, gotoEditor } from './support/editor';

const SIZE: [number, number] = [420, 220];
const TEXT = { x: 40, y: 120, size: 28 };
const label = (index: number) => `Line of page ${index + 1}`;
/** What the two pages say in the document itself: a line of a page not read yet is not on the screen either. */
const texts = (page: Page) => page.evaluate(async () => {
  const { engine } = (window as any).__fernworkPdfDebugRuntime, found: string[] = [];
  for (const pageIndex of [0, 1]) found.push((await engine.inspectPage({ pageIndex })).objects.map((item: any) => item.text || '').join(''));
  return found;
});
const line = (page: Page, index: number) => page.locator(`.oo-pdf-textbox[aria-label="PDF text: ${label(index)}"]`);
const pending = (page: Page) => page.locator('.oo-pdf-press-pending');

/** Two small pages with one line each; every reading of a page's objects takes `delayMs` longer (worker test hook). */
async function openSlowly(page: Page, path: string, { bar = true, delayMs = 4_000, bytes = null as Uint8Array | null } = {}) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let index = 0; index < 2; index += 1) pdf.addPage(SIZE).drawText(label(index), { ...TEXT, font });
  writeFileSync(path, bytes || await pdf.save());
  page.on('worker', worker => {
    if (/pdfium-worker/u.test(worker.url())) void worker.evaluate(ms => { (globalThis as any).__fernworkPdfTestInspectionDelayMs = ms; }, delayMs).catch(() => {});
  });
  await page.addInitScript(on => {
    (window as any).__fernworkPdfDebug = true;
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
    localStorage.setItem('oo-pdf-mini-toolbar', on ? 'on' : 'off');
  }, bar);
  await gotoEditor(page);
  await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(path);
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.status || ''), { timeout: 60_000 }).toBe('open');
  const select = page.locator('.oo-pdf-tool-group-select > .oo-pdf-split-main');
  await select.click();
  await expect(select).toHaveAttribute('aria-pressed', 'true');
}

/** Clicks the middle of a page's line by its place on the page: its object need not be there yet. */
async function clickLine(page: Page, index: number) {
  const sheet = (await page.locator(`.oo-pdf-sheet[data-page-index="${index}"]`).boundingBox())!;
  const scale = sheet.width / SIZE[0];
  await page.mouse.click(sheet.x + (TEXT.x + 80) * scale, sheet.y + (SIZE[1] - TEXT.y - 9) * scale);
}

for (const bar of [true, false]) {
  test(`F2 behind a held click opens the text clicked, bar ${bar ? 'on' : 'off'}`, async ({ page }, testInfo) => {
    await openSlowly(page, testInfo.outputPath('slow.pdf'), { bar });
    await clickLine(page, 0);
    await expect(pending(page), 'the click is held').toBeVisible({ timeout: 1_000 });
    await page.keyboard.press('F2');
    const editor = page.locator('.oo-pdf-shell textarea:focus');
    await expect(editor).toHaveValue(label(0), { timeout: 20_000 });
    await page.keyboard.press('Control+End');
    await page.keyboard.type(' more');
    await expect(editor).toHaveValue(`${label(0)} more`);
  });
}

/** The page 1 text is chosen, the page 2 text clicked while its page is not read yet, then the key at once. */
async function chooseFirstThenClickSecond(page: Page, path: string, slow: number) {
  await openSlowly(page, path);
  await clickLine(page, 0);
  await expect.poll(async () => (await editorState(page)).selection?.type, { timeout: 20_000 }).toBe('text');
  if (slow > 1) await (await page.context().newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: slow });
  await clickLine(page, 1);
  await expect(pending(page), 'the click is held').toBeVisible({ timeout: 3_000 });
}

for (const slow of [1, 6]) {
  test(`Delete behind a held click takes the text clicked, not the one chosen before${slow > 1 ? ', on a slow machine' : ''}`, async ({ page }, testInfo) => {
    test.setTimeout(150_000);
    await chooseFirstThenClickSecond(page, testInfo.outputPath('slow.pdf'), slow);
    await page.keyboard.press('Delete');
    await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled({ timeout: 60_000 });
    await expect.poll(() => texts(page), { timeout: 60_000 }).toEqual([label(0), '']);
  });
}

// Click test 2026-12-27 (its Schwer3.pdf, built here): 60,000 strokes and the text after them. The page's lines come long after the press; one time
// in several the press went to a row that had not become a line of the document yet, and Delete was refused.
test('Delete behind a held click on a page with very many objects takes the text clicked', async ({ page }, testInfo) => {
  test.setTimeout(150_000);
  const pdf = await PDFDocument.create(), font = await pdf.embedFont(StandardFonts.Helvetica), path = testInfo.outputPath('many.pdf');
  pdf.addPage(SIZE).drawText(label(0), { ...TEXT, font });
  const many = pdf.addPage(SIZE);
  const strokes = Array.from({ length: 60_000 }, (_, i) => `${40 + (i * 37) % 340} ${20 + (i * 53) % 60} m ${40 + (i * 71) % 340} ${20 + (i * 29) % 60} l S`);
  many.node.addContentStream(pdf.context.register(pdf.context.flateStream(`0.3 w\n${strokes.join('\n')}`)));
  many.drawText(label(1), { ...TEXT, font });
  await openSlowly(page, path, { bytes: await pdf.save() });
  await clickLine(page, 0);
  await expect.poll(async () => (await editorState(page)).selection?.type, { timeout: 20_000 }).toBe('text');
  await clickLine(page, 1);
  await expect(pending(page), 'the click is held').toBeVisible({ timeout: 3_000 });
  await page.keyboard.press('Delete');
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled({ timeout: 60_000 });
  await expect(line(page, 1)).toHaveCount(0);
  await expect(line(page, 0)).toHaveCount(1);
  await expect(page.locator('.toast-error')).toHaveCount(0);
});

test('Delete behind a held click on nothing deletes nothing', async ({ page }, testInfo) => {
  await openSlowly(page, testInfo.outputPath('slow.pdf'));
  await clickLine(page, 0);
  await expect.poll(async () => (await editorState(page)).selection?.type, { timeout: 20_000 }).toBe('text');
  const sheet = (await page.locator('.oo-pdf-sheet[data-page-index="1"]').boundingBox())!;
  await page.mouse.click(sheet.x + sheet.width * 0.8, sheet.y + sheet.height * 0.85);
  await expect(pending(page), 'the click is held').toBeVisible({ timeout: 1_000 });
  await page.keyboard.press('Delete');
  await expect(pending(page)).toHaveCount(0, { timeout: 30_000 });
  await page.waitForTimeout(3_000);
  expect(await texts(page)).toEqual([label(0), label(1)]);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
});

test('another click lets the keys behind the first one go', async ({ page }, testInfo) => {
  await openSlowly(page, testInfo.outputPath('slow.pdf'));
  await clickLine(page, 0);
  await expect(pending(page), 'the click is held').toBeVisible({ timeout: 1_000 });
  await page.keyboard.press('Delete');
  await clickLine(page, 0);
  await expect.poll(async () => (await editorState(page)).selection?.type, { timeout: 20_000 }).toBe('text');
  await page.waitForTimeout(800);
  expect(await texts(page)).toEqual([label(0), label(1)]);
});
