// A new text box (Insert > Text) grows with what is typed. It did so no longer once a word of it was made bold: what was typed after
// it could not be seen, and on leaving the box it stood on a second line, below the frame and in the saved file.
import { test, expect, type Locator, type Page, type TestInfo } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import { clickAndDownload, openPdfTools, selectPdfTool, uploadPdf } from './util';
import { shippedDefaults, waitIdle } from './support/editor';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)) });
test.describe.configure({ timeout: 120_000 });

const PAGE = { width: 595, height: 420 };
const surfaceOf = (page: Page) => page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-page-surface');
const boxOf = (page: Page) => page.locator('.oo-pdf-object.type-text');
const fieldOf = (page: Page) => boxOf(page).locator('textarea.oo-pdf-inline-textarea');

async function settle(page: Page) {
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 60_000 });
  await waitIdle(page, 60_000);
}

async function openEmpty(page: Page, info: TestInfo) {
  const path = info.outputPath('empty.pdf'), doc = await PDFDocument.create();
  doc.addPage([PAGE.width, PAGE.height]);
  writeFileSync(path, await doc.save());
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
}

async function newBox(page: Page, text: string) {
  await selectPdfTool(page, 'Text');
  const at = (await surfaceOf(page).boundingBox())!;
  await page.mouse.click(at.x + 120, at.y + 150);
  await expect(fieldOf(page)).toBeFocused();
  await page.keyboard.type(text, { delay: 25 });
}

/** Where `text` ends on screen, when it is written at the start of the box in the box's plain font. */
async function widthOf(page: Page, text: string) {
  return page.evaluate(value => {
    const context = document.createElement('canvas').getContext('2d')!;
    context.font = '18px Helvetica, Arial, sans-serif';
    return context.measureText(value).width;
  }, text);
}

async function doubleClickWord(page: Page, target: Locator, before: string, word: string) {
  const box = (await target.boundingBox())!, zoom = (await surfaceOf(page).boundingBox())!.width / PAGE.width;
  const middle = await widthOf(page, before) + await widthOf(page, word) / 2;
  await page.mouse.dblclick(box.x + 4 + middle * zoom, box.y + 14 * zoom);
}

/** Dark pixels in a part of the page, `x` and `y` in px from the corner of the box. */
async function ink(page: Page, clip: { x: number; y: number; width: number; height: number }) {
  const png = (await page.screenshot({ clip, caret: 'hide' })).toString('base64');
  return page.evaluate(async data => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height), context = canvas.getContext('2d')!;
    context.drawImage(bitmap, 0, 0);
    const { data: px } = context.getImageData(0, 0, bitmap.width, bitmap.height);
    let dark = 0;
    // The text only: its own colour here is black or red, the frame and the marks are blue.
    for (let i = 0; i < px.length; i += 4) if (px[i + 2] < 110 && px[i + 1] < 110) dark += 1;
    return dark;
  }, png);
}

type Word = { text: string; x: number; y: number };
async function savedWords(page: Page, info: TestInfo, name = 'saved.pdf') {
  const path = info.outputPath(name);
  writeFileSync(path, (await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click())).bytes);
  const words: Word[] = [...execFileSync('pdftotext', ['-bbox', path, '-'], { encoding: 'utf8' })
    .matchAll(/<word xMin="([\d.]+)" yMin="([\d.]+)"[^>]*>([^<]*)<\/word>/gu)].map(m => ({ text: m[3], x: Number(m[1]), y: Number(m[2]) }));
  return { path, words };
}
const lines = (words: Word[]) => new Set(words.map(word => Math.round(word.y / 6))).size;

const STYLES: Record<string, (page: Page) => Promise<void>> = {
  bold: page => page.keyboard.press('Control+b'),
  italic: page => page.keyboard.press('Control+i'),
  'another font': async page => {
    await page.locator('.oo-pdf-mini-toolbar').getByRole('combobox', { name: 'Font', exact: true }).click();
    await page.getByRole('listbox', { name: 'Font' }).getByRole('option', { name: /^Times/u }).first().click();
  },
  'another colour': async page => {
    await page.locator('.oo-pdf-mini-toolbar input[type="color"]').first().evaluate((node: HTMLInputElement) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(node, '#c00000');
      node.dispatchEvent(new Event('input', { bubbles: true }));
      node.dispatchEvent(new Event('change', { bubbles: true }));
    });
  },
};

const FACES: Record<string, RegExp> = { bold: /Bold/u, italic: /Italic|Oblique/u, 'another font': /Times|Tinos|Serif/u };

async function typeOnAndCheck(page: Page, info: TestInfo, font: RegExp | null = null) {
  const before = (await boxOf(page).boundingBox())!;
  await expect(fieldOf(page)).toBeFocused();
  await page.keyboard.press('End');
  await page.keyboard.type(', punctually at noon', { delay: 25 });
  await expect(fieldOf(page)).toHaveValue('Meet in the yard, punctually at noon');
  const box = (await boxOf(page).boundingBox())!;
  expect(box.width, 'the frame grows with the text').toBeGreaterThan(before.width + 60);
  const from = await widthOf(page, 'Meet in the yard,') + 14;
  await page.screenshot({ path: info.outputPath('typed.png') });
  await expect.poll(() => ink(page, { x: box.x + from, y: box.y + 5, width: box.width - from - 12, height: box.height - 10 }),
    { message: 'what is typed can be seen' }).toBeGreaterThan(150);

  await page.keyboard.press('Escape');
  await settle(page);
  const { path, words } = await savedWords(page, info);
  await page.screenshot({ path: info.outputPath('left.png') });
  if (font) expect(execFileSync('pdffonts', [path], { encoding: 'utf8' }), 'the word has its style in the file').toMatch(font);
  expect(words.map(word => word.text).join(' ')).toBe('Meet in the yard, punctually at noon');
  expect(lines(words), JSON.stringify(words)).toBe(1);
  const left = (await boxOf(page).first().boundingBox())!;
  expect(await ink(page, { x: left.x + 10, y: left.y + left.height + 8, width: left.width - 20, height: 14 }), 'nothing below the frame').toBe(0);
}

for (const [name, apply] of Object.entries(STYLES)) {
  test(`a word in ${name}, then typed on: the new box grows, one line on the page and in the file`, async ({ page }, info) => {
    await openEmpty(page, info);
    await newBox(page, 'Meet in the yard');
    await page.waitForTimeout(400);
    await doubleClickWord(page, boxOf(page), 'Meet in the ', 'yard');
    await expect.poll(() => fieldOf(page).evaluate((node: HTMLTextAreaElement) => node.value.slice(node.selectionStart, node.selectionEnd).trim())).toBe('yard');
    await apply(page);
    await settle(page);
    await page.waitForTimeout(500);
    if (!await fieldOf(page).evaluate(node => node === document.activeElement).catch(() => false)) {
      if (!await fieldOf(page).count()) await doubleClickWord(page, boxOf(page), 'Meet in the ', 'yard');
      else await fieldOf(page).focus();
    }
    await typeOnAndCheck(page, info, FACES[name] ?? null);
  });
}

test('a box written before, a word of it bold: typed on it grows, too', async ({ page }, info) => {
  await openEmpty(page, info);
  await newBox(page, 'Meet in the yard');
  await page.keyboard.press('Escape');
  await settle(page);
  const at = (await surfaceOf(page).boundingBox())!;
  await page.mouse.click(at.x + 500, at.y + 380);
  await doubleClickWord(page, boxOf(page), 'Meet in the ', 'yard');
  await expect(fieldOf(page)).toBeFocused();
  await page.waitForTimeout(400);
  await doubleClickWord(page, boxOf(page), 'Meet in the ', 'yard');
  // Bold can be pressed once the bar has the marked word (Ctrl+B before that does nothing: not this fault).
  const bold = page.locator('.oo-pdf-mini-toolbar').getByRole('button', { name: 'Bold', exact: true });
  await expect(bold).toBeEnabled();
  await page.waitForTimeout(1000);
  await bold.click();
  await settle(page);
  await page.waitForTimeout(500);
  if (!await fieldOf(page).count()) await doubleClickWord(page, boxOf(page), 'Meet in the ', 'yard');
  await typeOnAndCheck(page, info, FACES.bold);
});

test('a box made narrow by hand still wraps after a bold word', async ({ page }, info) => {
  await openEmpty(page, info);
  await newBox(page, 'Meet in the yard');
  await page.waitForTimeout(400);
  await doubleClickWord(page, boxOf(page), 'Meet in the ', 'yard');
  await page.keyboard.press('Control+b');
  await settle(page);
  await page.keyboard.press('Escape');
  await settle(page);
  const handle = (await boxOf(page).locator('.oo-pdf-resize.e, .oo-pdf-resize.se').first().boundingBox())!;
  const x = handle.x + handle.width / 2, y = handle.y + handle.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 55, y, { steps: 8 });
  await page.mouse.up();
  await settle(page);
  const narrow = (await boxOf(page).boundingBox())!;
  const { words } = await savedWords(page, info);
  expect(lines(words), JSON.stringify(words)).toBeGreaterThan(1);
  await page.mouse.dblclick(narrow.x + 14, narrow.y + 12);
  await expect(fieldOf(page)).toBeFocused();
  await page.keyboard.press('Control+End');
  await page.keyboard.type(' now', { delay: 25 });
  await page.keyboard.press('Escape');
  await settle(page);
  expect((await boxOf(page).boundingBox())!.width, 'the width set by hand stays').toBeLessThan(narrow.width + 4);
  expect(lines((await savedWords(page, info, 'again.pdf')).words)).toBeGreaterThan(1);
});

test('a box with a bold word, opened and left without typing: no step, the same width', async ({ page }, info) => {
  await openEmpty(page, info);
  await newBox(page, 'Meet in the yard');
  await page.waitForTimeout(400);
  await doubleClickWord(page, boxOf(page), 'Meet in the ', 'yard');
  await page.keyboard.press('Control+b');
  await settle(page);
  await page.waitForTimeout(500);
  if (!await fieldOf(page).count()) await doubleClickWord(page, boxOf(page), 'Meet in the ', 'yard');
  await page.keyboard.press('End');
  await page.keyboard.type(', punctually at noon', { delay: 25 });
  await page.keyboard.press('Escape');
  await settle(page);
  await page.waitForTimeout(800);
  const state = async () => ({ width: Math.round((await boxOf(page).boundingBox())!.width),
    revision: await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision ?? -1)) });
  const before = await state();
  await doubleClickWord(page, boxOf(page), 'Meet ', 'in');
  await expect(fieldOf(page)).toBeFocused();
  await page.waitForTimeout(500);
  await page.keyboard.press('Escape');
  await settle(page);
  await page.waitForTimeout(800);
  expect(await state()).toEqual(before);
});

test('a bold word, typed on, two steps back, opened again and typed on: the box, the file and the file opened again agree', async ({ page }, info) => {
  await openEmpty(page, info);
  await newBox(page, 'Meet in the yard');
  await page.waitForTimeout(400);
  await doubleClickWord(page, boxOf(page), 'Meet in the ', 'yard');
  await expect.poll(() => fieldOf(page).evaluate((node: HTMLTextAreaElement) => node.value.slice(node.selectionStart, node.selectionEnd).trim())).toBe('yard');
  await page.keyboard.press('Control+b');
  await settle(page);
  await page.waitForTimeout(500);
  if (!await fieldOf(page).count()) await doubleClickWord(page, boxOf(page), 'Meet in the ', 'yard');
  await expect(fieldOf(page)).toBeFocused();
  await page.keyboard.press('End');
  await page.keyboard.type(', punctually at noon', { delay: 25 });
  const at = (await surfaceOf(page).boundingBox())!;
  const beside = async () => { await page.mouse.click(at.x + at.width * 0.8, at.y + at.height * 0.85); await expect(fieldOf(page)).toHaveCount(0); await settle(page); };
  await beside();
  await selectPdfTool(page, 'Select');
  // Back over what was typed after it and over Bold: the box as it was put down.
  for (let step = 0; step < 2; step += 1) { await page.keyboard.press('Control+z'); await settle(page); await page.waitForTimeout(500); }
  await page.screenshot({ path: info.outputPath('two-steps-back.png') });
  await doubleClickWord(page, boxOf(page), 'Meet in the ', 'yard');
  await expect(fieldOf(page)).toBeFocused();
  expect(await fieldOf(page).inputValue()).toBe('Meet in the yard');
  await page.keyboard.press('End');
  await page.keyboard.type(' again', { delay: 25 });
  await beside();
  await page.screenshot({ path: info.outputPath('typed-again.png') });
  const { path, words } = await savedWords(page, info, 'steps.pdf');
  expect(words.map(word => word.text).join(' ')).toBe('Meet in the yard again');
  expect(lines(words), JSON.stringify(words)).toBe(1);
  expect(execFileSync('pdffonts', [path], { encoding: 'utf8' }), 'Bold was taken back').not.toMatch(/Bold/u);
  await uploadPdf(page, path);
  await expect(page.locator('.oo-pdf-doc-menu-button')).toContainText('steps.pdf');
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  await settle(page);
  await selectPdfTool(page, 'Select');
  await expect.poll(() => page.locator('.oo-pdf-textbox[data-source-text], .oo-pdf-object.type-text').evaluateAll(nodes => nodes
    .map(node => node.getAttribute('data-source-text') || (node.textContent ?? '')).join(' ').replace(/\s+/gu, ' ').trim()), { timeout: 30_000 }).toBe('Meet in the yard again');
});
