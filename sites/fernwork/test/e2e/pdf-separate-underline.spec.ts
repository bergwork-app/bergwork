// BW-UI-2: Word (and LibreOffice) draw an underline as a separate thin path below the text. That line belongs to its
// text: it follows a drag live (not only on the drop), it goes when the text is deleted, and the Underline button
// knows it (pressed, and pressing removes it instead of drawing a second line). Shipped defaults, real mouse.
import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { decodePng } from '../helpers/drag-composition-pixels';
import {
  barState, clickBar, deselect, find, inkIn, mouseClick, nativeObjects, note, openEveryday, outFile, PAGE_H, PAGE_W,
  pointOn, scaleOf, settle, surfaceBox, TAG, type NativeObject,
} from './support/everyday';
import { shippedDefaults } from './support/editor';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), trace: 'off', video: 'off' });

const HEADING = 'Quarterly figures for the board';
const OTHER = 'A plain line without any underline';
const SIZE = 14;
const BASELINE = 600;
const LEFT = 72;

async function wordLikePdf() {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const sheet = pdf.addPage([PAGE_W, PAGE_H]);
  sheet.drawText(HEADING, { x: LEFT, y: BASELINE, size: SIZE, font, color: rgb(0, 0, 0) });
  // Word's underline: a filled rectangle of its own, 1.5 pt below the baseline, as wide as the text.
  const width = font.widthOfTextAtSize(HEADING, SIZE);
  sheet.drawRectangle({ x: LEFT, y: BASELINE - 2.4, width, height: 0.9, color: rgb(0, 0, 0) });
  sheet.drawText(OTHER, { x: LEFT, y: 520, size: 12, font, color: rgb(0, 0, 0) });
  // A table rule further down, wider than any text: never an underline.
  sheet.drawRectangle({ x: LEFT, y: 470, width: 400, height: 0.7, color: rgb(0, 0, 0) });
  const file = outFile('word-like-underline.pdf');
  writeFileSync(file, await pdf.save({ useObjectStreams: false }));
  return { file, width };
}

/** The thin paths right below the heading's baseline (its underline and any second line Underline drew). */
const underlinesOf = (objects: NativeObject[], text: NativeObject) => objects.filter(o => o.type === 'path' &&
  o.bounds.top - o.bounds.bottom < 3 && Math.abs((o.bounds.right - o.bounds.left) - (text.bounds.right - text.bounds.left)) < 8 &&
  Math.abs((o.bounds.left + o.bounds.right) / 2 - (text.bounds.left + text.bounds.right) / 2) < 8 &&
  o.bounds.top <= text.bounds.bottom + 4 && o.bounds.top >= text.bounds.bottom - 6);

const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));

async function open(page: Page) {
  const { file } = await wordLikePdf();
  await openEveryday(page, file);
  const objects = await nativeObjects(page);
  const heading = find(objects, 'Quarterly');
  const lines = underlinesOf(objects, heading);
  expect(lines, 'the fixture has one separate underline below the heading').toHaveLength(1);
  return { objects, heading, line: lines[0] };
}

test('the separate underline follows its text live while it is dragged, and lands with it', { tag: TAG }, async ({ page }) => {
  const { heading, line } = await open(page);
  const a = await pointOn(page, heading, 0.4);
  const s = scaleOf(await surfaceBox(page));
  const dy = 80;
  await page.mouse.move(a.x, a.y, { steps: 5 });
  await page.waitForTimeout(80);
  await page.mouse.down();
  await page.waitForTimeout(120);
  await page.mouse.move(a.x, a.y - dy * s * 0.3, { steps: 6 });
  await page.mouse.move(a.x, a.y - dy * s, { steps: 20 });
  await page.waitForTimeout(700);
  // Held: what the user sees under the old and the new place of the line (the text box itself left out).
  const box = await surfaceBox(page);
  const held = decodePng(new Uint8Array(await page.screenshot({ path: outFile('held.png'), clip: box })));
  const lineBox = line.bounds;
  const pad = { left: lineBox.left + 4, right: lineBox.right - 4 };
  const oldPlace = inkIn(held, { ...pad, bottom: lineBox.bottom - 0.6, top: lineBox.top + 0.6 });
  const newPlace = inkIn(held, { ...pad, bottom: lineBox.bottom + dy - 0.6, top: lineBox.top + dy + 0.6 });
  await page.mouse.up();
  await settle(page);
  await deselect(page);
  const after = await nativeObjects(page);
  const moved = find(after, 'Quarterly');
  const landed = underlinesOf(after, moved);
  note('held', { oldPlace, newPlace, landed: landed.map(o => o.bounds) });
  expect(moved.bounds.bottom - heading.bounds.bottom, 'the text moved up').toBeGreaterThan(dy - 3);
  expect(landed, 'after the drop the line sits under the moved text').toHaveLength(1);
  expect({ oldPlaceDark: oldPlace.dark > 20, newPlaceDark: newPlace.dark > 20 },
    `while held the line is drawn at the new place, not the old one: ${JSON.stringify({ oldPlace, newPlace })}`)
    .toEqual({ oldPlaceDark: false, newPlaceDark: true });
});

test('the separate underline turns with its text in the picture at a rest while turning', { tag: TAG }, async ({ page }) => {
  const { heading, line } = await open(page);
  await mouseClick(page, await pointOn(page, heading, 0.4), { wait: 900 });
  const box = page.locator('[data-selection-key].is-selected').first();
  const frame = await box.boundingBox();
  // The mouse's rotate zone just outside the lower right corner: the mini toolbar above the line covers the handle.
  const zone = box.locator('.oo-pdf-rotate-zone.se');
  await expect(zone).toHaveCount(1);
  const knob = await zone.boundingBox();
  if (!frame || !knob) throw new Error('rotate zone not on screen');
  const middle = { x: frame.x + frame.width / 2, y: frame.y + frame.height / 2 };
  const start = { x: knob.x + knob.width / 2, y: knob.y + knob.height / 2 };
  const radius = Math.hypot(start.x - middle.x, start.y - middle.y);
  const angle0 = Math.atan2(start.y - middle.y, start.x - middle.x);
  const turn = (degrees: number) => ({ x: middle.x + radius * Math.cos(angle0 + degrees * Math.PI / 180),
    y: middle.y + radius * Math.sin(angle0 + degrees * Math.PI / 180) });
  await page.mouse.move(start.x, start.y, { steps: 5 });
  await page.waitForTimeout(80);
  await page.mouse.down();
  await page.waitForTimeout(120);
  for (const degrees of [5, 12, 20, 25]) {
    const p = turn(degrees);
    await page.mouse.move(p.x, p.y, { steps: 4 });
    // Only looked at (what a turn shows between rests), not judged.
    if (degrees === 12) await page.screenshot({ path: outFile('turn-moving.png'), clip: await surfaceBox(page) });
  }
  // A rest: PDFium's picture of the turned text stands in for it (PDF-A15 step 2c).
  await page.waitForTimeout(1500);
  const held = decodePng(new Uint8Array(await page.screenshot({ path: outFile('turn-held.png'), clip: await surfaceBox(page) })));
  // The outer quarters of the line's old place: the turned text and its frame are far above or below them there.
  const b = line.bounds, quarter = (b.right - b.left) / 4;
  const band = { bottom: b.bottom - 0.6, top: b.top + 0.6 };
  const oldLeft = inkIn(held, { ...band, left: b.left + 4, right: b.left + quarter });
  const oldRight = inkIn(held, { ...band, left: b.right - quarter, right: b.right - 4 });
  await page.mouse.up();
  await settle(page);
  await deselect(page);
  const after = await nativeObjects(page);
  const turned = find(after, 'Quarterly');
  const landed = after.filter(o => o.type === 'path' && o.bounds.right - o.bounds.left < 400 &&
    o.bounds.top - o.bounds.bottom > 20 && o.bounds.top - o.bounds.bottom < 140);
  const landedInk = landed.length === 1 ? inkIn(held, landed[0].bounds) : null;
  note('turn held', { oldLeft, oldRight, landed: landed.map(o => o.bounds), landedInk });
  expect(turned.bounds.top - turned.bounds.bottom, 'the text turned').toBeGreaterThan(40);
  expect(landed, 'after the release the line is turned with the text').toHaveLength(1);
  expect({ oldLeftDark: oldLeft.dark > 20, oldRightDark: oldRight.dark > 20, turnedLineDark: (landedInk?.dark ?? 0) > 40 },
    `at the rest the line is drawn turned, not at its old place: ${JSON.stringify({ oldLeft, oldRight, landedInk })}`)
    .toEqual({ oldLeftDark: false, oldRightDark: false, turnedLineDark: true });
});

test('deleting a text deletes its separate underline; Undo brings both back', { tag: TAG }, async ({ page }) => {
  const { heading, objects } = await open(page);
  await mouseClick(page, await pointOn(page, heading, 0.4), { wait: 700 });
  const before = await revision(page);
  await page.keyboard.press('Delete');
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBeGreaterThan(before);
  await settle(page);
  await deselect(page);
  const after = await nativeObjects(page);
  const left = after.filter(o => o.type === 'path' && Math.abs(o.bounds.top - (BASELINE - 1.5)) < 2);
  note('after delete', { texts: after.filter(o => /text/i.test(o.type)).map(o => o.text), left: left.map(o => o.bounds) });
  expect(after.some(o => /text/i.test(o.type) && o.text.startsWith('Quarterly')), 'the heading is gone').toBe(false);
  expect(left, 'no line is left where the heading was').toEqual([]);
  expect(after.filter(o => o.type === 'path'), 'the table rule stays').toHaveLength(1);
  await page.keyboard.press('Control+z');
  await settle(page);
  await deselect(page);
  const undone = await nativeObjects(page);
  const back = find(undone, 'Quarterly');
  expect(underlinesOf(undone, back), 'Undo brings the line back with its text').toHaveLength(1);
  expect(undone.length, 'Undo restores every object').toBe(objects.length);
});

test('Underline knows the separate line: pressed on the heading, pressing removes it, no second line', { tag: TAG }, async ({ page }) => {
  const { heading } = await open(page);
  await mouseClick(page, await pointOn(page, heading, 0.4), { wait: 900 });
  const bar = await barState(page);
  note('bar', bar?.pressed);
  expect(bar?.pressed.Underline, 'Underline shows pressed for the underlined heading').toBe(true);
  const before = await revision(page);
  expect(await clickBar(page, 'Underline', { wait: 1200 })).toBe(true);
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBeGreaterThan(before);
  await settle(page);
  await deselect(page);
  const after = await nativeObjects(page);
  const text = find(after, 'Quarterly');
  note('after Underline', underlinesOf(after, text).map(o => o.bounds));
  expect(underlinesOf(after, text), 'pressing Underline took the line away (no second line)').toEqual([]);
  await mouseClick(page, await pointOn(page, text, 0.4), { wait: 900 });
  expect((await barState(page))?.pressed.Underline, 'Underline shows off now').toBe(false);
  // One Undo brings the line back, and Underline reads as on again.
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+z');
  await settle(page);
  await deselect(page);
  const undone = await nativeObjects(page);
  expect(underlinesOf(undone, find(undone, 'Quarterly')), 'Undo brings the line back').toHaveLength(1);
  await mouseClick(page, await pointOn(page, find(undone, 'Quarterly'), 0.4), { wait: 900 });
  expect((await barState(page))?.pressed.Underline, 'Underline shows on again after Undo').toBe(true);
});
