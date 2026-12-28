// Way A, piece 3 of new-text-box-lands-behind-drawn-shapes: the editor paths of a text box written as FreeText over a
// drawn shape (switch on). Each test starts from a grey page with a white drawn rectangle and a text box written on it
// (the FreeText), does one thing a user does with a text box, and checks the picture, the commit path and Undo.
import { test, expect, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { clickAndDownload, openLayers, openPdfTools, openPropertySection, selectPdfTool, uploadFontThroughPicker } from './util';
import {
  NORMAL_BOX, SHAPE_BOX, SIZE, TEXT, TEXT_AT, boxDiff, drawRect, greyPage, historyStep, inkMask, inside, lastFreeText, lastPath,
  openEditor, openSaved, retype, revision, savedAnnotations, selectBox, settle, surfaceOf, withSwitch, writeText,
  type Box, type Pt,
} from './support/text-over-shape';

test.use({ storageState: async ({ baseURL }, use) => use(withSwitch(baseURL!)) });
test.describe.configure({ timeout: 240_000 });

type Editor = Awaited<ReturnType<typeof openEditor>>;
const FREE_TEXT = '[data-text-box-free-text]';
const LOWER = [315, 250, 240, 110] as const;

/** The grey page, the drawn rectangle and the FreeText on it. */
async function start(page: Page, info: Parameters<typeof greyPage>[0]) {
  const editor = await openEditor(page, await greyPage(info));
  await drawRect(page, editor.at, SHAPE_BOX);
  await writeText(page, editor.at, SHAPE_BOX);
  expect(await lastPath(page)).toBe('text-box-freetext');
  await expect(surfaceOf(page).locator(FREE_TEXT)).toHaveCount(1);
  return { ...editor, written: await editor.shot('0-written.png') };
}

/** Selects the FreeText with a click on its text (Select tool). */
async function clickText(page: Page, at: Editor['at'], box: Box = SHAPE_BOX) {
  await page.keyboard.press('Escape');
  await selectPdfTool(page, 'Select');
  const p = await at(box[0] + TEXT_AT.dx + 8, box[1] + TEXT_AT.dy + SIZE * 0.5);
  await page.mouse.click(p.x, p.y);
  await expect(surfaceOf(page).locator(`${FREE_TEXT}.is-selected`)).toHaveCount(1, { timeout: 10_000 });
}

async function committed(page: Page, before: number) {
  await expect.poll(() => revision(page), { timeout: 60_000 }).toBeGreaterThan(before);
  await settle(page);
}

async function drag(page: Page, from: Pt, to: Pt) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + (to.x - from.x) / 3, from.y + (to.y - from.y) / 3, { steps: 4 });
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up();
}

/** Red pixels (r high, g and b low) of a box: a text coloured red. */
function redIn(image: Awaited<ReturnType<Editor['shot']>>, box: Box) {
  const scale = image.width / 595;
  let red = 0;
  for (let y = Math.floor(box[1] * scale); y < Math.ceil((box[1] + box[3]) * scale); y += 1) {
    for (let x = Math.floor(box[0] * scale); x < Math.ceil((box[0] + box[2]) * scale); x += 1) {
      const i = (y * image.width + x) * 4;
      if (image.rgba[i] > 150 && image.rgba[i + 1] < 90 && image.rgba[i + 2] < 90) red += 1;
    }
  }
  return red;
}

/** Mean darkness (0..765) of a box's ink pixels: lighter with opacity. */
function inkDarkness(image: Awaited<ReturnType<Editor['shot']>>, box: Box) {
  const scale = image.width / 595;
  let sum = 0, count = 0;
  for (let y = Math.floor(box[1] * scale); y < Math.ceil((box[1] + box[3]) * scale); y += 1) {
    for (let x = Math.floor(box[0] * scale); x < Math.ceil((box[0] + box[2]) * scale); x += 1) {
      const i = (y * image.width + x) * 4;
      const value = image.rgba[i] + image.rgba[i + 1] + image.rgba[i + 2];
      if (value < 700) { sum += 765 - value; count += 1; }
    }
  }
  return count ? sum / count : 0;
}

test('mini toolbar: Bold on the selected text box writes the FreeText anew; Undo gives it back', async ({ page }, info) => {
  const { at, shot, written } = await start(page, info);
  await clickText(page, at);
  const bar = page.locator('.oo-pdf-mini-toolbar').filter({ visible: true }).first();
  await expect(bar).toBeVisible({ timeout: 10_000 });
  const before = await revision(page);
  await bar.locator('[aria-label="Bold"]').first().click();
  await committed(page, before);
  info.annotations.push({ type: 'fragment after Bold', description: JSON.stringify(await lastFreeText(page)) });
  expect(await lastPath(page)).toBe('text-box-freetext');
  const bold = await shot('1-bold.png');
  expect(inkMask(bold, inside(SHAPE_BOX)).count).toBeGreaterThan(inkMask(written, inside(SHAPE_BOX)).count * 1.1);
  await historyStep(page, 'Undo');
  expect(boxDiff(written, await shot('2-undo.png'), SHAPE_BOX)).toBeLessThanOrEqual(20);
});

test('Properties: colour and opacity write the FreeText anew; Undo gives it back', async ({ page }, info) => {
  const { at, shot, written } = await start(page, info);
  const { details, editor } = await selectBox(page, at, SHAPE_BOX);
  let before = await revision(page);
  await editor.focus();
  await editor.press('Control+a');
  await page.getByLabel('Rich text color', { exact: true }).fill('#cc0000');
  await editor.press('Control+Enter');
  await committed(page, before);
  info.annotations.push({ type: 'fragment after colour', description: JSON.stringify(await lastFreeText(page)) });
  expect(await lastPath(page)).toBe('text-box-freetext');
  const red = await shot('1-red.png');
  expect(redIn(red, inside(SHAPE_BOX))).toBeGreaterThan(200);
  // Opacity: the text gets lighter.
  const again = await selectBox(page, at, SHAPE_BOX);
  if (await again.details.getByRole('button', { name: 'Appearance', exact: true }).count()) {
    await openPropertySection(again.details, 'Appearance');
  }
  const opacity = again.details.getByLabel('Opacity', { exact: true });
  before = await revision(page);
  await opacity.fill('0.5');
  await opacity.press('Tab');
  await committed(page, before);
  expect(await lastPath(page)).toBe('text-box-freetext');
  info.annotations.push({ type: 'fragment after opacity', description: JSON.stringify(await lastFreeText(page)) });
  const light = await shot('2-opacity.png');
  expect(inkDarkness(light, inside(SHAPE_BOX))).toBeLessThan(inkDarkness(red, inside(SHAPE_BOX)) * 0.9);
  // Undo of the opacity gives the red text back. (Text alignment is not offered for a created text box's layer in
  // Properties, page text or FreeText alike.)
  await historyStep(page, 'Undo');
  expect(boxDiff(red, await shot('3-undo-opacity.png'), SHAPE_BOX)).toBeLessThanOrEqual(20);
  void details;
  void written;
});

test('resize with the corner handle reflows the FreeText; Undo gives it back', async ({ page }, info) => {
  const { at, shot, written } = await start(page, info);
  await clickText(page, at);
  const handle = surfaceOf(page).locator(`${FREE_TEXT}.is-selected .oo-pdf-resize.e, ${FREE_TEXT}.is-selected .oo-pdf-resize.se`).first();
  const box = (await handle.boundingBox())!;
  const before = await revision(page);
  // Narrower: the text wraps onto two lines.
  await drag(page, { x: box.x + box.width / 2, y: box.y + box.height / 2 }, { x: box.x - 90, y: box.y + box.height / 2 });
  await committed(page, before);
  expect(await lastPath(page)).toBe('text-box-freetext');
  const narrow = await shot('1-narrow.png');
  expect(boxDiff(written, narrow, SHAPE_BOX)).toBeGreaterThan(50);
  expect(inkMask(narrow, inside(SHAPE_BOX)).count).toBeGreaterThan(inkMask(written, inside(SHAPE_BOX)).count * 0.8);
  await historyStep(page, 'Undo');
  expect(boxDiff(written, await shot('2-undo.png'), SHAPE_BOX)).toBeLessThanOrEqual(20);
});

test('move with the mouse: the FreeText goes where it is dropped; Undo brings it back', async ({ page }, info) => {
  const { at, shot, written } = await start(page, info);
  await clickText(page, at);
  const from = await at(SHAPE_BOX[0] + TEXT_AT.dx + 30, SHAPE_BOX[1] + TEXT_AT.dy + SIZE * 0.5);
  const to = await at(SHAPE_BOX[0] + TEXT_AT.dx + 30, LOWER[1] + TEXT_AT.dy + SIZE * 0.5);
  const before = await revision(page);
  await drag(page, from, to);
  await committed(page, before);
  expect(await lastPath(page)).toBe('text-box-freetext');
  const moved = await shot('1-moved.png');
  expect(inkMask(moved, inside(SHAPE_BOX)).count).toBeLessThan(50);
  expect(inkMask(moved, inside(LOWER)).count).toBeGreaterThan(inkMask(written, inside(SHAPE_BOX)).count * 0.8);
  await historyStep(page, 'Undo');
  expect(boxDiff(written, await shot('2-undo.png'), SHAPE_BOX)).toBeLessThanOrEqual(20);
});

test('mixed multi-selection: the FreeText and the rectangle move together', async ({ page }, info) => {
  const { at, shot, written } = await start(page, info);
  await clickText(page, at);
  // Shift+click on the rectangle's lower part (no text there).
  const rect = await at(SHAPE_BOX[0] + 200, SHAPE_BOX[1] + SHAPE_BOX[3] - 10);
  await page.keyboard.down('Shift');
  await page.mouse.click(rect.x, rect.y);
  await page.keyboard.up('Shift');
  await expect(surfaceOf(page).locator('.oo-pdf-object.is-selected')).toHaveCount(2, { timeout: 10_000 });
  const from = await at(SHAPE_BOX[0] + TEXT_AT.dx + 30, SHAPE_BOX[1] + TEXT_AT.dy + SIZE * 0.5);
  const before = await revision(page);
  await drag(page, from, await at(SHAPE_BOX[0] + TEXT_AT.dx + 30, LOWER[1] + TEXT_AT.dy + SIZE * 0.5));
  await committed(page, before);
  const moved = await shot('1-moved-together.png');
  expect(inkMask(moved, inside(SHAPE_BOX)).count).toBeLessThan(50);
  // The rectangle (its white) and the text (its ink) are at the lower place.
  expect(inkMask(moved, inside(LOWER)).count).toBeGreaterThan(inkMask(written, inside(SHAPE_BOX)).count * 0.8);
  await historyStep(page, 'Undo');
  expect(boxDiff(written, await shot('2-undo.png'), SHAPE_BOX)).toBeLessThanOrEqual(20);
});

test('paint order: Send backward puts the text behind the rectangle, Bring forward over it', async ({ page }, info) => {
  const { at, shot, written } = await start(page, info);
  await clickText(page, at);
  let before = await revision(page);
  await page.keyboard.press('Control+BracketLeft');
  await committed(page, before);
  const behind = await shot('1-behind.png');
  expect(inkMask(behind, inside(SHAPE_BOX)).count).toBeLessThan(50);
  await clickRectThenText(page, at);
  before = await revision(page);
  await page.keyboard.press('Control+BracketRight');
  await committed(page, before);
  expect(boxDiff(written, await shot('2-front.png'), SHAPE_BOX)).toBeLessThanOrEqual(20);
});

/** With the text behind the rectangle a click on it selects the rectangle: select the text in Layers instead. */
async function clickRectThenText(page: Page, at: Editor['at']) {
  await page.keyboard.press('Escape');
  await openLayers(page, 'Layers');
  const row = page.locator('.oo-pdf-layer-item').filter({ hasText: TEXT }).first();
  await row.locator('.oo-pdf-layer-row').click();
  await expect(surfaceOf(page).locator(`${FREE_TEXT}.is-selected`)).toHaveCount(1, { timeout: 10_000 });
  void at;
}

test('copy and paste, and Ctrl+D, make more FreeText text boxes with their own names', async ({ page }, info) => {
  const { at } = await start(page, info);
  await clickText(page, at);
  await page.keyboard.press('Control+c');
  let before = await revision(page);
  await page.keyboard.press('Control+v');
  await committed(page, before);
  await expect(surfaceOf(page).locator(FREE_TEXT)).toHaveCount(2, { timeout: 10_000 });
  await clickText(page, at);
  before = await revision(page);
  await page.keyboard.press('Control+d');
  await committed(page, before);
  await expect(surfaceOf(page).locator(FREE_TEXT)).toHaveCount(3, { timeout: 10_000 });
  const saved = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'copies');
  writeFileSync(info.outputPath('copies.pdf'), saved.bytes);
  const annotations = await savedAnnotations(saved.bytes);
  expect(annotations.freeTexts).toHaveLength(3);
  expect(new Set(annotations.freeTexts.map(item => item.NM)).size).toBe(3);
});

test('a page text box moved onto a drawn shape lies over it', async ({ page }, info) => {
  const editor = await openEditor(page, await greyPage(info));
  await drawRect(page, editor.at, LOWER);
  await writeText(page, editor.at, NORMAL_BOX);
  expect(await lastPath(page)).toBe('semantic-kernel-session');
  const written = await editor.shot('0-page-text.png');
  await clickText(page, editor.at, NORMAL_BOX).catch(async () => {
    // A page-text box is no FreeText: it is selected without the marker.
    const p = await editor.at(NORMAL_BOX[0] + TEXT_AT.dx + 8, NORMAL_BOX[1] + TEXT_AT.dy + SIZE * 0.5);
    await page.mouse.click(p.x, p.y);
  });
  const from = await editor.at(NORMAL_BOX[0] + TEXT_AT.dx + 30, NORMAL_BOX[1] + TEXT_AT.dy + SIZE * 0.5);
  const to = await editor.at(LOWER[0] + TEXT_AT.dx + 30, LOWER[1] + TEXT_AT.dy + SIZE * 0.5);
  const before = await revision(page);
  await drag(page, from, to);
  await committed(page, before);
  const moved = await editor.shot('1-on-the-shape.png');
  expect(inkMask(moved, inside(LOWER)).count).toBeGreaterThan(inkMask(written, inside(NORMAL_BOX)).count * 0.8);
  await expect(surfaceOf(page).locator(FREE_TEXT)).toHaveCount(1);
  await historyStep(page, 'Undo');
  expect(boxDiff(written, await editor.shot('2-undo.png'), NORMAL_BOX)).toBeLessThanOrEqual(20);
});

test('re-editing in place: the typed text shows over the rectangle while typed', async ({ page }, info) => {
  const { at, shot, written } = await start(page, info);
  await clickText(page, at);
  const p = await at(SHAPE_BOX[0] + TEXT_AT.dx + 30, SHAPE_BOX[1] + TEXT_AT.dy + SIZE * 0.5);
  await page.mouse.dblclick(p.x, p.y);
  const textarea = page.locator('.oo-pdf-inline-textarea').first();
  await expect(textarea).toBeFocused({ timeout: 15_000 });
  await textarea.press('End');
  await textarea.pressSequentially(' neu', { delay: 30 });
  await page.waitForTimeout(800);
  const surface = (await surfaceOf(page).boundingBox())!;
  writeFileSync(info.outputPath('1-typing.png'), await page.screenshot({ clip: surface }));
  const typed = await page.evaluate(() => (document.querySelector('.oo-pdf-inline-textarea') as HTMLElement | null)
    ?.getAttribute('data-text-edit-renderer') || 'dom');
  info.annotations.push({ type: 'typed renderer while re-editing', description: typed });
  const before = await revision(page);
  await textarea.press('Control+Enter');
  await committed(page, before);
  expect(await lastPath(page)).toBe('text-box-freetext');
  const edited = await shot('2-edited.png');
  expect(inkMask(edited, inside(SHAPE_BOX)).count).toBeGreaterThan(inkMask(written, inside(SHAPE_BOX)).count + 100);
});

test('Delete after a page reload removes the FreeText; Undo brings it back', async ({ page }, info) => {
  const { at, shot, written, zoom } = await start(page, info);
  await page.reload();
  await openPdfTools(page, 'document');
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
  await settle(page);
  void zoom;
  await clickText(page, at);
  let before = await revision(page);
  await page.keyboard.press('Delete');
  await committed(page, before);
  expect(inkMask(await shot('1-deleted.png'), inside(SHAPE_BOX)).count).toBeLessThan(50);
  before = await revision(page);
  await historyStep(page, 'Undo');
  expect(boxDiff(written, await shot('2-undo.png'), SHAPE_BOX)).toBeLessThanOrEqual(20);
  const saved = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'reload-delete');
  expect((await savedAnnotations(saved.bytes)).freeTexts).toHaveLength(1);
  void before;
});

test('an uploaded font comes back with a reopened text box: re-editing keeps it', async ({ page }, info) => {
  const { join } = await import('node:path');
  const { spawnSync } = await import('node:child_process');
  const editor = await start(page, info);
  await selectBox(page, editor.at, SHAPE_BOX);
  await uploadFontThroughPicker(page.locator('.oo-pdf-layer-item.is-active').first(),
    join(process.cwd(), 'tools/vendor/pdf-runtime/standard_fonts', 'LiberationSans-Regular.ttf'));
  await settle(page);
  expect(await lastPath(page)).toBe('text-box-freetext');
  const first = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'uploaded-first');
  const firstFile = info.outputPath('uploaded-first.pdf');
  writeFileSync(firstFile, first.bytes);
  expect(String(spawnSync('pdffonts', [firstFile]).stdout)).toMatch(/LiberationSans/);
  const reopened = await openSaved(page, firstFile);
  await expect(surfaceOf(page).locator(FREE_TEXT)).toHaveCount(1);
  await retype(page, reopened.at, SHAPE_BOX, ' neu');
  expect(await lastPath(page)).toBe('text-box-freetext');
  const second = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'uploaded-second');
  const secondFile = info.outputPath('uploaded-second.pdf');
  writeFileSync(secondFile, second.bytes);
  const fonts = String(spawnSync('pdffonts', [secondFile]).stdout);
  info.annotations.push({ type: 'fonts after re-editing', description: fonts.slice(0, 600) });
  expect(fonts).toMatch(/LiberationSans/);
  const annotations = await savedAnnotations(second.bytes);
  expect(annotations.freeTexts).toHaveLength(1);
  expect(annotations.freeTexts[0].Contents).toBe(`${TEXT} neu`);
});

