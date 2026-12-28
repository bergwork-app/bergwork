// A new text box on a page with /Rotate 90, 180 or 270 reads as the user typed it (new-text-box-on-rotated-page-writes-
// sideways): each test writes the same text on an upright grey page first and compares the turned page's text with it,
// ink against ink aligned at the ink box, in the editor, in the saved file as MuPDF, Poppler, Ghostscript and pdf.js
// draw it, and after reopening; then typing on, moving, resizing and Undo keep it upright. The FreeText of a text box
// on a drawn shape (way A) and a Markup › Text box do the same. On main the text ran turned by the page's rotation and
// broke after almost every word.
import { test, expect, type Page, type TestInfo } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, degrees, rgb } from 'pdf-lib';
import { clickAndDownload, openToolbarPopover, selectPdfTool } from './util';
import {
  NORMAL_BOX, SHAPE_BOX, SIZE, TEXT_AT, alignedInkDiff, boxDiff, drawRect, foreignRenders, historyStep, inkMask,
  inside, lastPath, openEditor, openSaved, revision, settle, surfaceOf, withSwitch, writeText, type Box,
} from './support/text-over-shape';
import type { DecodedPng } from '../helpers/drag-composition-pixels';

test.use({ storageState: async ({ baseURL }, use) => use(withSwitch(baseURL!)) });
test.describe.configure({ timeout: 360_000 });

const W = 595, H = 420;
type Editor = Awaited<ReturnType<typeof openEditor>>;
type Mask = ReturnType<typeof inkMask>;
const BOX = NORMAL_BOX;
const MOVED: Box = [BOX[0], BOX[1] + 150, BOX[2], BOX[3]];
const TOOL_AT = { x: 330, y: 250 };
const TOOL_BOX: Box = [TOOL_AT.x - 6, TOOL_AT.y - 6, 230, 44];
const TOOL_TEXT = 'Schrift Probe 123';

/** A grey page shown 595×420 pt, stored with /Rotate `rotate` (turned pages are stored 420×595). */
async function plainPage(info: TestInfo, rotate: number) {
  const file = info.outputPath(`grey-${rotate}.pdf`);
  const doc = await PDFDocument.create();
  const sheet = rotate % 180 ? doc.addPage([H, W]) : doc.addPage([W, H]);
  if (rotate) sheet.setRotation(degrees(rotate));
  sheet.drawRectangle({ x: 0, y: 0, width: sheet.getWidth(), height: sheet.getHeight(), color: rgb(0.84, 0.87, 0.91) });
  writeFileSync(file, await doc.save({ useObjectStreams: false }));
  return file;
}

/** The ink box of a mask in displayed pt, relative to the masked box's top left. */
function inkBox(mask: Mask, scale: number) {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (let y = 0; y < mask.height; y += 1) for (let x = 0; x < mask.width; x += 1) {
    if (!mask.mask[y * mask.width + x]) continue;
    left = Math.min(left, x); right = Math.max(right, x + 1); top = Math.min(top, y); bottom = Math.max(bottom, y + 1);
  }
  return { left: left / scale, top: top / scale, width: (right - left) / scale, height: (bottom - top) / scale };
}

/** The same text on both: ink pixels only one of them has, at most 8 % of the ink (and the ink is there). */
function expectSameText(name: string, upright: Mask, turned: Mask, info: TestInfo, share = 0.08) {
  const diff = alignedInkDiff(upright, turned);
  info.annotations.push({ type: name, description: JSON.stringify(diff) });
  expect(upright.count, `${name}: the upright text has ink`).toBeGreaterThan(300);
  expect(diff.differing, `${name}: the turned page's text reads like the upright one`)
    .toBeLessThanOrEqual(Math.max(60, upright.count * share));
}

async function save(page: Page, info: TestInfo, name: string) {
  // The download lands in a folder all workers share: its name is this test run's own.
  const saved = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    `${name}-${info.testId}-${info.repeatEachIndex}`);
  const path = info.outputPath(`${name}.pdf`);
  writeFileSync(path, saved.bytes);
  return { path, bytes: saved.bytes };
}

async function selectText(page: Page, at: Editor['at'], box: Box) {
  await page.keyboard.press('Escape');
  await selectPdfTool(page, 'Select');
  const p = await at(box[0] + TEXT_AT.dx + 30, box[1] + TEXT_AT.dy + SIZE * 0.5);
  await page.mouse.click(p.x, p.y);
  // The selected box's handles (page text shows its corners, a FreeText its sides too).
  await expect(surfaceOf(page).locator('.oo-pdf-resize.e, .oo-pdf-resize.se').first()).toBeVisible({ timeout: 10_000 });
}

async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + (to.x - from.x) / 3, from.y + (to.y - from.y) / 3, { steps: 4 });
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up();
}

async function committed(page: Page, before: number) {
  await expect.poll(() => revision(page), { timeout: 60_000 }).toBeGreaterThan(before);
  await settle(page);
}

/** Markup › Text box (Box) with TOOL_TEXT at TOOL_AT, 16 pt. */
async function placeTextBox(page: Page, at: Editor['at']) {
  await page.keyboard.press('Escape');
  const panel = await openToolbarPopover(page, 'Markup');
  await panel.getByRole('button', { name: 'Text box', exact: true }).click();
  await page.getByRole('radiogroup', { name: 'Text box style' }).getByRole('radio', { name: 'Box' }).click();
  const size = page.getByLabel('Text box options', { exact: true }).locator('input[aria-label="Size"]').first();
  await size.fill('16');
  await size.press('Enter');
  const before = await revision(page);
  const p = await at(TOOL_AT.x, TOOL_AT.y);
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(400);
  await page.keyboard.type(TOOL_TEXT, { delay: 10 });
  await page.keyboard.press('Control+Enter');
  await committed(page, before);
  await page.keyboard.press('Escape');
}

const zoomOf = (image: DecodedPng) => image.width / W;

/** Double click at a displayed point, type `added` at the end of the focused editor, Ctrl+Enter. */
async function typeOn(page: Page, at: Editor['at'], x: number, y: number, added: string) {
  await page.keyboard.press('Escape');
  await selectPdfTool(page, 'Select');
  const p = await at(x, y);
  await page.mouse.dblclick(p.x, p.y);
  // Reopened page text edits in its own field (PDF text: …), a Text box in the inline editor.
  const editor = page.locator('.oo-pdf-shell textarea:focus');
  await expect(editor).toBeVisible({ timeout: 15_000 });
  await page.keyboard.press('Control+End');
  await page.keyboard.type(added, { delay: 20 });
  const before = await revision(page);
  await page.keyboard.press('Control+Enter');
  await committed(page, before);
}

for (const rotate of [90, 180, 270]) {
  test(`/Rotate ${rotate}: a new text box reads like on an upright page, saved, reopened, typed on, moved, resized and undone`, async ({ page }, info) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(String(error).slice(0, 300)));
    // The upright page: what the user expects to see.
    const upright = await openEditor(page, await plainPage(info, 0));
    await writeText(page, upright.at, BOX);
    const uprightShot = await upright.shot('0-upright.png');
    const uprightFile = await save(page, info, 'upright');
    const uprightRenders = await foreignRenders(info, uprightFile.path, uprightFile.bytes);
    // Reopened and typed on: a frame keeps its width, the added word may go onto a new line.
    const uprightReopened = await openSaved(page, uprightFile.path);
    await typeOn(page, uprightReopened.at, BOX[0] + TEXT_AT.dx + 30, BOX[1] + TEXT_AT.dy + SIZE * 0.5, ' neu');
    const uprightTyped = await uprightReopened.shot('0-upright-typed.png');

    const turned = await openSaved(page, await plainPage(info, rotate));
    await writeText(page, turned.at, BOX);
    const written = await turned.shot('1-written.png');
    expectSameText('editor', inkMask(uprightShot, inside(BOX)), inkMask(written, inside(BOX)), info);

    const file = await save(page, info, `turned-${rotate}`);
    const renders = await foreignRenders(info, file.path, file.bytes);
    for (const viewer of ['mupdf', 'poppler', 'ghostscript', 'pdfjs'] as const) {
      expectSameText(viewer, inkMask(uprightRenders[viewer], inside(BOX)), inkMask(renders[viewer], inside(BOX)), info);
    }

    // Reopened: the same picture; typing on keeps one upright line.
    const reopened = await openSaved(page, file.path);
    const back = await reopened.shot('2-reopened.png');
    expectSameText('reopened', inkMask(uprightShot, inside(BOX)), inkMask(back, inside(BOX)), info);
    await typeOn(page, reopened.at, BOX[0] + TEXT_AT.dx + 30, BOX[1] + TEXT_AT.dy + SIZE * 0.5, ' neu');
    const typed = await reopened.shot('3-typed.png');
    const scale = zoomOf(typed);
    const before = inkBox(inkMask(back, inside(BOX)), scale);
    const after = inkBox(inkMask(typed, inside(BOX)), scale);
    info.annotations.push({ type: 'typed', description: JSON.stringify({ before, after }) });
    expectSameText('typed', inkMask(uprightTyped, inside(BOX)), inkMask(typed, inside(BOX)), info);
    expect(Math.abs(after.left - before.left), 'typing on keeps the start of the line').toBeLessThanOrEqual(3);
    expect(Math.abs(after.top - before.top)).toBeLessThanOrEqual(3);

    // Moved 150 pt down: the same ink there, none left behind; Undo gives the picture back.
    await selectText(page, reopened.at, BOX);
    let revisionBefore = await revision(page);
    await drag(page, await reopened.at(BOX[0] + TEXT_AT.dx + 30, BOX[1] + TEXT_AT.dy + SIZE * 0.5),
      await reopened.at(BOX[0] + TEXT_AT.dx + 30, MOVED[1] + TEXT_AT.dy + SIZE * 0.5));
    await committed(page, revisionBefore);
    const moved = await reopened.shot('4-moved.png');
    expect(inkMask(moved, inside(BOX)).count, 'nothing stays behind').toBeLessThan(30);
    // Dropped between pixels, the glyph edges are drawn anew: the same lines, upright, the same size.
    expectSameText('moved', inkMask(typed, inside(BOX)), inkMask(moved, inside(MOVED)), info, 0.25);
    const movedBox = inkBox(inkMask(moved, inside(MOVED)), scale);
    info.annotations.push({ type: 'moved box', description: JSON.stringify(movedBox) });
    expect(Math.abs(movedBox.width - after.width)).toBeLessThanOrEqual(2);
    expect(Math.abs(movedBox.height - after.height)).toBeLessThanOrEqual(2);
    await historyStep(page, 'Undo');
    expect(boxDiff(typed, await reopened.shot('5-move-undone.png'), BOX)).toBeLessThanOrEqual(30);

    // Narrower by its corner handle: the text wraps anew in the narrower frame, upright; Undo gives it back.
    await selectText(page, reopened.at, BOX);
    const handle = (await surfaceOf(page).locator('.oo-pdf-resize.e, .oo-pdf-resize.se').first().boundingBox())!;
    revisionBefore = await revision(page);
    const handleAt = { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 };
    await drag(page, handleAt, { x: handleAt.x - after.width * reopened.zoom * 0.5, y: handleAt.y });
    await committed(page, revisionBefore);
    const narrow = await reopened.shot('6-narrow.png');
    const wrapped = inkBox(inkMask(narrow, inside(BOX)), scale);
    info.annotations.push({ type: 'narrow', description: JSON.stringify(wrapped) });
    expect(wrapped.height, 'the words wrap again, no line lost').toBeGreaterThanOrEqual(after.height - 2);
    expect(wrapped.height, 'the lines run across, upright').toBeLessThan(wrapped.width);
    expect(wrapped.width, 'narrower lines').toBeLessThan(after.width * 0.8);
    expect(Math.abs(wrapped.left - after.left), 'the box keeps its left edge').toBeLessThanOrEqual(3);
    expect(Math.abs(wrapped.top - after.top), 'and its first line').toBeLessThanOrEqual(3);
    await historyStep(page, 'Undo');
    expect(boxDiff(typed, await reopened.shot('7-resize-undone.png'), BOX)).toBeLessThanOrEqual(30);
    expect(errors).toEqual([]);
  });

  test(`/Rotate ${rotate}: a text box on a drawn shape (FreeText) and a Markup Text box read like on an upright page`, async ({ page }, info) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(String(error).slice(0, 300)));
    const write = async (editor: Editor) => {
      await drawRect(page, editor.at, SHAPE_BOX);
      await writeText(page, editor.at, SHAPE_BOX);
      expect(await lastPath(page)).toBe('text-box-freetext');
      await placeTextBox(page, editor.at);
    };
    const upright = await openEditor(page, await plainPage(info, 0));
    await write(upright);
    const uprightShot = await upright.shot('0-upright.png');
    const uprightFile = await save(page, info, 'upright');
    const uprightRenders = await foreignRenders(info, uprightFile.path, uprightFile.bytes);
    // Reopened, the Text box typed on (its frame keeps its width).
    const uprightReopened = await openSaved(page, uprightFile.path);
    await typeOn(page, uprightReopened.at, TOOL_AT.x + 30, TOOL_AT.y + 8, ' neu');
    const uprightTyped = await uprightReopened.shot('0-upright-textbox-typed.png');

    const turned = await openSaved(page, await plainPage(info, rotate));
    await write(turned);
    const written = await turned.shot('1-written.png');
    const file = await save(page, info, `turned-${rotate}`);
    const renders = await foreignRenders(info, file.path, file.bytes);
    for (const [name, box] of [['freetext', inside(SHAPE_BOX)], ['textbox', TOOL_BOX]] as const) {
      expectSameText(`${name} editor`, inkMask(uprightShot, box), inkMask(written, box), info);
      for (const viewer of ['mupdf', 'poppler'] as const) {
        expectSameText(`${name} ${viewer}`, inkMask(uprightRenders[viewer], box), inkMask(renders[viewer], box), info);
      }
    }
    const reopened = await openSaved(page, file.path);
    const back = await reopened.shot('2-reopened.png');
    for (const [name, box] of [['freetext', inside(SHAPE_BOX)], ['textbox', TOOL_BOX]] as const) {
      expectSameText(`${name} reopened`, inkMask(uprightShot, box), inkMask(back, box), info);
    }
    // The Text box typed on after reopening reads like the upright one typed on; Undo gives the picture back.
    await typeOn(page, reopened.at, TOOL_AT.x + 30, TOOL_AT.y + 8, ' neu');
    info.annotations.push({ type: 'textbox turn',
      description: JSON.stringify(await page.evaluate(() => (window as any).__fernworkLastLivePdfTransaction?.textTurnStates || null)) });
    const typed = await reopened.shot('3-textbox-typed.png');
    expectSameText('textbox typed', inkMask(uprightTyped, TOOL_BOX), inkMask(typed, TOOL_BOX), info);
    await historyStep(page, 'Undo');
    expect(boxDiff(back, await reopened.shot('4-textbox-undone.png'), TOOL_BOX)).toBeLessThanOrEqual(30);
    expect(errors).toEqual([]);
  });
}
