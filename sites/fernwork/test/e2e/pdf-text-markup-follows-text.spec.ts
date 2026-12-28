import { expect, Locator, Page, test, type TestInfo } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFString, StandardFonts } from 'pdf-lib';
import { clickAndDownload, openLayers, openPdfTools, parsePdf, selectAllObjects, selectPdfTool, uploadPdf } from './util';
import { LIVE_OBJECT_EDIT_IDLE_MS } from '../../../../packages/pdf-editor/src/pdf-editor/model/edit-timing.js';

// Text markup is a property of its text: marks follow the run they lie on,
// go away with it, and a reading selection over marked text shows the mark
// as pressed (a click removes it from exactly that range) or mixed.

const LINES = [
  'Marked words follow their text run.',
  'This second line stays where it is.',
];
const PAGE = { width: 595, height: 842 };
const FONT_SIZE = 16;
const BASELINES = [740, 700];

async function makeFixture(path: string, { importedHighlight = false } = {}) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([PAGE.width, PAGE.height]);
  LINES.forEach((line, index) => page.drawText(line, { x: 72, y: BASELINES[index], size: FONT_SIZE, font }));
  if (importedHighlight) {
    // A highlight another application made over "Marked words".
    const left = 72;
    const right = 72 + font.widthOfTextAtSize('Marked words', FONT_SIZE);
    const bottom = BASELINES[0] - 4;
    const top = BASELINES[0] + 13;
    const appearance = pdf.context.register(pdf.context.stream(
      `1 0.95 0.3 rg ${left} ${bottom} ${right - left} ${top - bottom} re f`,
      { Type: 'XObject', Subtype: 'Form', BBox: [left, bottom, right, top] },
    ));
    const annotation = pdf.context.register(pdf.context.obj({
      Type: 'Annot', Subtype: 'Highlight',
      Rect: [left, bottom, right, top],
      QuadPoints: [left, top, right, top, left, bottom, right, bottom],
      C: [1, 0.95, 0.3], CA: 0.5, T: PDFString.of('Reviewer'), Contents: PDFString.of('Check this'),
      AP: { N: appearance },
    }));
    page.node.set(PDFName.of('Annots'), pdf.context.obj([annotation]));
  }
  writeFileSync(path, await pdf.save());
}

async function openFixture(page: Page, path: string) {
  await page.addInitScript(() => {
    try {
      localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); }
      sessionStorage.clear();
      localStorage.setItem('oo-cookie-dismissed-v1', '1');
    } catch {}
  });
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await expect(page.locator('.oo-pdf-reading-text')).toHaveCount(LINES.length, { timeout: 30_000 });
}

const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));

async function waitForRevisionAbove(page: Page, value: number) {
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBeGreaterThan(value);
  await expect(page.locator('.oo-pdf-shell')).toHaveAttribute('data-live-commit-count', '0', { timeout: 30_000 });
}

/** Selects characters [start, end) of a reading line, as a drag over them would. */
async function selectReadingRange(page: Page, line: number, start: number, end: number) {
  await page.evaluate(([index, from, to]) => {
    const node = document.querySelectorAll('.oo-pdf-reading-text')[index]?.firstChild;
    if (!node) throw new Error(`Reading line ${index} is missing.`);
    window.getSelection()!.setBaseAndExtent(node, from, node, to);
  }, [line, start, end]);
  await page.locator('.oo-pdf-reading-layer').first().dispatchEvent('pointerup');
  const menu = page.getByRole('toolbar', { name: 'Selected text' });
  await expect(menu).toBeVisible();
  return menu;
}

async function markRange(page: Page, line: number, start: number, end: number, type: 'Highlight' | 'Underline' | 'Strikethrough') {
  const before = await revision(page);
  const menu = await selectReadingRange(page, line, start, end);
  await menu.getByRole('button', { name: type, exact: true }).click();
  await waitForRevisionAbove(page, before);
}

async function box(locator: Locator) {
  const value = await locator.boundingBox();
  if (!value) throw new Error('Element has no box.');
  return value;
}

async function markBoxes(page: Page) {
  const marks = page.locator('.oo-pdf-text-markup');
  const count = await marks.count();
  return Promise.all(Array.from({ length: count }, (_, index) => box(marks.nth(index))));
}

function expectShifted(before: { x: number; y: number }[], after: { x: number; y: number }[], dx: number, dy: number, tolerance = 1.5) {
  expect(after).toHaveLength(before.length);
  before.forEach((item, index) => {
    expect(Math.abs(after[index].x - item.x - dx), `mark ${index} x`).toBeLessThan(tolerance);
    expect(Math.abs(after[index].y - item.y - dy), `mark ${index} y`).toBeLessThan(tolerance);
  });
}

type ExportedMark = { subtype: string; quads: number[][]; rect: number[]; title: string; contents: string };

function exportedMarks(doc: PDFDocument): ExportedMark[] {
  const annots = doc.context.lookup(doc.getPages()[0].node.get(PDFName.of('Annots')));
  if (!(annots instanceof PDFArray)) return [];
  return Array.from({ length: annots.size() }, (_, index) => doc.context.lookup(annots.get(index)) as PDFDict)
    .filter(annotation => ['/Highlight', '/Underline', '/StrikeOut'].includes(String(annotation.get(PDFName.of('Subtype')))))
    .map(annotation => {
      const numbers = (key: string) => {
        const array = annotation.lookup(PDFName.of(key));
        return array instanceof PDFArray
          ? array.asArray().map(item => (doc.context.lookup(item) as PDFNumber).asNumber())
          : [];
      };
      const points = numbers('QuadPoints');
      const quads = Array.from({ length: points.length / 8 }, (_, quad) => points.slice(quad * 8, quad * 8 + 8));
      const text = (key: string) => {
        const value = annotation.lookup(PDFName.of(key));
        return value && 'decodeText' in (value as any) ? (value as any).decodeText() : '';
      };
      return {
        subtype: String(annotation.get(PDFName.of('Subtype'))),
        quads,
        rect: numbers('Rect'),
        title: text('T'),
        contents: text('Contents'),
      };
    });
}

const emptyQuad = (quad: number[]) => quad.every((value, index) => Math.abs(value - quad[index % 2]) < 1e-3);
const liveQuads = (mark: ExportedMark) => mark.quads.filter(quad => !emptyQuad(quad));

/** Word boxes of the exported page in PDF user space (y up), from Poppler. */
function popplerWordBoxes(path: string) {
  const html = execFileSync('pdftotext', ['-bbox', '-f', '1', '-l', '1', path, '-'], { encoding: 'utf8' });
  return [...html.matchAll(/<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">([^<]*)<\/word>/gu)]
    .map(match => ({
      word: match[5],
      left: Number(match[1]),
      right: Number(match[3]),
      bottom: PAGE.height - Number(match[4]),
      top: PAGE.height - Number(match[2]),
    }));
}

function quadBounds(quad: number[]) {
  const xs = [quad[0], quad[2], quad[4], quad[6]];
  const ys = [quad[1], quad[3], quad[5], quad[7]];
  return { left: Math.min(...xs), right: Math.max(...xs), bottom: Math.min(...ys), top: Math.max(...ys) };
}

function expectQuadOverWord(quad: number[], word: { left: number; right: number; bottom: number; top: number }) {
  const bounds = quadBounds(quad);
  expect(Math.abs(bounds.left - word.left), 'quad left over the word').toBeLessThan(3);
  expect(Math.abs(bounds.right - word.right), 'quad right over the word').toBeLessThan(3);
  const middle = (word.bottom + word.top) / 2;
  expect(bounds.bottom).toBeLessThan(middle);
  expect(bounds.top).toBeGreaterThan(middle);
}

function textbox(page: Page, text: string) {
  return page.locator(`.oo-pdf-textbox[data-source-text*="${text}"]`).first();
}

test('highlight and underline follow their text when it is dragged and nudged, export there and undo with it', { tag: '@critical' }, async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const fixture = testInfo.outputPath('follow.pdf');
  await makeFixture(fixture);
  const fixtureWord = popplerWordBoxes(fixture).find(item => item.word === 'words')!;
  await openFixture(page, fixture);

  // "words" in the first line: highlighted, then underlined as well.
  await markRange(page, 0, 7, 12, 'Highlight');
  const again = await selectReadingRange(page, 0, 7, 12);
  await expect(again.getByRole('button', { name: 'Highlight', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(again.getByRole('button', { name: 'Underline', exact: true })).toHaveAttribute('aria-pressed', 'false');
  const beforeUnderline = await revision(page);
  await again.getByRole('button', { name: 'Underline', exact: true }).click();
  await waitForRevisionAbove(page, beforeUnderline);
  await expect(page.locator('.oo-pdf-text-markup')).toHaveCount(2);

  await selectAllObjects(page);
  const run = textbox(page, 'Marked words');
  await expect(run).toBeVisible({ timeout: 30_000 });
  const initialRun = await box(run);
  const initialMarks = await markBoxes(page);
  expect(initialMarks).toHaveLength(2);

  // Drag the run by its marked word: the press reaches the text, not the mark.
  const start = { x: initialMarks[0].x + initialMarks[0].width / 2, y: initialMarks[0].y + initialMarks[0].height / 2 };
  const beforeDrag = await revision(page);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 60, start.y + 90, { steps: 8 });
  await page.mouse.up();
  await waitForRevisionAbove(page, beforeDrag);
  await expect(page.locator('.oo-pdf-drag-composition')).toHaveCount(0, { timeout: 30_000 });
  const draggedRun = await box(run);
  const dragDx = draggedRun.x - initialRun.x;
  const dragDy = draggedRun.y - initialRun.y;
  expect(Math.hypot(dragDx, dragDy)).toBeGreaterThan(50);
  await expect.poll(async () => {
    const marks = await markBoxes(page);
    return Math.abs(marks[0].x - initialMarks[0].x - dragDx) + Math.abs(marks[0].y - initialMarks[0].y - dragDy);
  }, { timeout: 15_000 }).toBeLessThan(2);
  expectShifted(initialMarks, await markBoxes(page), dragDx, dragDy);

  // Arrow keys move the text and its marks together.
  await run.focus();
  const beforeNudge = await revision(page);
  await page.evaluate(() => {
    const at: number[] = (window as any).__arrowKeysAt = [];
    window.addEventListener('keydown', event => { if (event.key.startsWith('Arrow')) at.push(performance.now()); }, true);
  });
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('Shift+ArrowDown');
  const [right, down] = await page.evaluate(() => (window as any).__arrowKeysAt as number[]);
  await waitForRevisionAbove(page, beforeNudge);
  const nudgedRun = await box(run);
  const nudgeDx = nudgedRun.x - draggedRun.x;
  const nudgeDy = nudgedRun.y - draggedRun.y;
  expect(nudgeDx).toBeGreaterThan(5);
  expect(nudgeDy).toBeGreaterThan(5);
  await expect.poll(async () => Math.abs((await markBoxes(page))[0].x - initialMarks[0].x - dragDx - nudgeDx), { timeout: 15_000 }).toBeLessThan(1.5);
  expectShifted(initialMarks, await markBoxes(page), dragDx + nudgeDx, dragDy + nudgeDy);

  // The saved PDF has the marks over the moved word.
  const exported = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'markup-follows');
  const marks = exportedMarks(await parsePdf(exported.bytes));
  expect(marks.map(mark => mark.subtype).sort()).toEqual(['/Highlight', '/Underline']);
  const word = popplerWordBoxes(exported.path).find(item => item.word === 'words');
  expect(word, 'Poppler finds the moved word').toBeTruthy();
  expect(word!.left).toBeGreaterThan(fixtureWord.left + 30);
  expect(word!.top).toBeLessThan(fixtureWord.top - 30);
  for (const mark of marks) {
    expect(liveQuads(mark)).toHaveLength(1);
    expectQuadOverWord(liveQuads(mark)[0], word!);
  }

  // One Undo per gesture restores the text and its marks together.
  const undo = page.getByRole('button', { name: 'Undo', exact: true });
  // The two keys are one step when the second came before the first was sent off (LIVE_OBJECT_EDIT_IDLE_MS). On a busy machine
  // it comes later and each key is a step; every step takes the text and its marks back together.
  const marksAt = async (place: { x: number; y: number }) => expect.poll(async () => {
    const [mark] = await markBoxes(page);
    return Math.max(Math.abs(mark.x - initialMarks[0].x - (place.x - initialRun.x)), Math.abs(mark.y - initialMarks[0].y - (place.y - initialRun.y)));
  }, { timeout: 30_000, message: 'the marks are where the text is' }).toBeLessThan(1.5);
  await undo.click();
  await expect.poll(async () => Math.abs((await box(run)).y - draggedRun.y), { timeout: 30_000 }).toBeLessThan(1.5);
  const steppedBack = await box(run);
  await marksAt(steppedBack);
  if (Math.abs(steppedBack.x - draggedRun.x) > 1.5) {
    expect(down - right, 'keys this close are one Undo step').toBeGreaterThanOrEqual(LIVE_OBJECT_EDIT_IDLE_MS);
    expect(Math.abs(steppedBack.x - nudgedRun.x), 'only the second key was undone').toBeLessThan(1.5);
    await undo.click();
  }
  await expect.poll(async () => Math.abs((await box(run)).x - draggedRun.x), { timeout: 30_000 }).toBeLessThan(1.5);
  await marksAt(draggedRun);
  await undo.click();
  await expect.poll(async () => Math.abs((await box(run)).x - initialRun.x), { timeout: 30_000 }).toBeLessThan(1.5);
  await expect.poll(async () => Math.abs((await markBoxes(page))[0].x - initialMarks[0].x), { timeout: 30_000 }).toBeLessThan(1.5);
  expectShifted(initialMarks, await markBoxes(page), 0, 0);
  // Redo replays the drag with its marks; Undo again for the export below.
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect.poll(async () => Math.abs((await markBoxes(page))[0].x - initialMarks[0].x - dragDx), { timeout: 30_000 }).toBeLessThan(1.5);
  expectShifted(initialMarks, await markBoxes(page), dragDx, dragDy);
  await undo.click();
  await expect.poll(async () => Math.abs((await markBoxes(page))[0].x - initialMarks[0].x), { timeout: 30_000 }).toBeLessThan(1.5);

  // Undo is native as well: the saved PDF has the marks back over the word.
  const restored = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'markup-follows-undo');
  const original = popplerWordBoxes(restored.path).find(item => item.word === 'words');
  expect(Math.abs(original!.left - fixtureWord.left)).toBeLessThan(0.5);
  expect(Math.abs(original!.top - fixtureWord.top)).toBeLessThan(0.5);
  for (const mark of exportedMarks(await parsePdf(restored.bytes))) expectQuadOverWord(liveQuads(mark)[0], original!);
});

test('deleting marked text deletes its marks; Undo brings both back', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const fixture = testInfo.outputPath('delete.pdf');
  await makeFixture(fixture);
  await openFixture(page, fixture);
  await markRange(page, 0, 0, 6, 'Highlight');
  await markRange(page, 1, 5, 11, 'Strikethrough');
  await expect(page.locator('.oo-pdf-text-markup')).toHaveCount(2);

  await selectAllObjects(page);
  const run = textbox(page, 'Marked words');
  await expect(run).toBeVisible({ timeout: 30_000 });
  const runBox = await box(run);
  await page.mouse.click(runBox.x + runBox.width - 8, runBox.y + runBox.height / 2);
  await expect(run).toHaveAttribute('aria-pressed', 'true');
  const before = await revision(page);
  await page.keyboard.press('Delete');
  await waitForRevisionAbove(page, before);
  await expect(textbox(page, 'Marked words')).toHaveCount(0);
  // Only the mark on the deleted line went with it.
  await expect(page.locator('.oo-pdf-text-markup')).toHaveCount(1);
  await expect(page.locator('.oo-pdf-object.type-strikeout')).toHaveCount(1);

  const exported = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'markup-delete');
  expect(exportedMarks(await parsePdf(exported.bytes)).map(mark => mark.subtype)).toEqual(['/StrikeOut']);

  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(textbox(page, 'Marked words')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.oo-pdf-text-markup')).toHaveCount(2, { timeout: 30_000 });
  await expect(page.locator('.oo-pdf-object.type-highlight')).toHaveCount(1);
});

test('a reading selection shows marks as pressed or mixed; pressed removes exactly the selection, mixed completes it', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const fixture = testInfo.outputPath('toggle.pdf');
  await makeFixture(fixture);
  await openFixture(page, fixture);
  const highlights = page.locator('.oo-pdf-object.type-highlight');
  const undo = page.getByRole('button', { name: 'Undo', exact: true });

  // The whole first line.
  await markRange(page, 0, 0, LINES[0].length, 'Highlight');
  await expect(highlights).toHaveCount(1);
  await expect(highlights.first().locator('rect')).toHaveCount(1);

  // "words" in it: Highlight is pressed; a click unmarks just that word.
  const word = await selectReadingRange(page, 0, 7, 12);
  await expect(word.getByRole('button', { name: 'Highlight', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(word.getByRole('button', { name: 'Underline', exact: true })).toHaveAttribute('aria-pressed', 'false');
  let before = await revision(page);
  await word.getByRole('button', { name: 'Highlight', exact: true }).click();
  await waitForRevisionAbove(page, before);
  await expect(highlights).toHaveCount(1);
  await expect(highlights.first().locator('rect')).toHaveCount(2);
  // Now the word is unmarked again.
  const unmarked = await selectReadingRange(page, 0, 7, 12);
  await expect(unmarked.getByRole('button', { name: 'Highlight', exact: true })).toHaveAttribute('aria-pressed', 'false');

  const split = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'markup-split');
  const [splitMark] = exportedMarks(await parsePdf(split.bytes));
  expect(liveQuads(splitMark)).toHaveLength(2);
  const words = popplerWordBoxes(split.path);
  const gapWord = words.find(item => item.word === 'words')!;
  const [left, right] = liveQuads(splitMark).map(quadBounds).sort((a, b) => a.left - b.left);
  expect(left.right).toBeLessThanOrEqual(gapWord.left + 1.5);
  expect(right.left).toBeGreaterThanOrEqual(gapWord.right - 1.5);
  expect(left.left).toBeLessThan(75);

  // "Marked words": partly marked, so Highlight is mixed; a click completes
  // it into the same mark instead of stacking a second one.
  const partial = await selectReadingRange(page, 0, 0, 12);
  await expect(partial.getByRole('button', { name: 'Highlight', exact: true })).toHaveAttribute('aria-pressed', 'mixed');
  before = await revision(page);
  await partial.getByRole('button', { name: 'Highlight', exact: true }).click();
  await waitForRevisionAbove(page, before);
  await expect(highlights).toHaveCount(1);
  await expect(highlights.first().locator('rect')).toHaveCount(1);
  const whole = await selectReadingRange(page, 0, 0, LINES[0].length);
  await expect(whole.getByRole('button', { name: 'Highlight', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');

  // Each change is one Undo step.
  await undo.click();
  await expect(highlights.first().locator('rect')).toHaveCount(2, { timeout: 30_000 });
  await undo.click();
  await expect(highlights.first().locator('rect')).toHaveCount(1, { timeout: 30_000 });
  await undo.click();
  await expect(highlights).toHaveCount(0, { timeout: 30_000 });

  // A mark over two lines loses one line in place: the same annotation with
  // its title and note keeps the other line.
  await page.evaluate(() => window.getSelection()?.removeAllRanges());
  await page.evaluate(() => {
    const lines = document.querySelectorAll('.oo-pdf-reading-text');
    window.getSelection()!.setBaseAndExtent(lines[0].firstChild!, 0, lines[1].firstChild!, 4);
  });
  before = await revision(page);
  await page.locator('.oo-pdf-reading-layer').first().dispatchEvent('pointerup');
  await page.getByRole('toolbar', { name: 'Selected text' }).getByRole('button', { name: 'Underline', exact: true }).click();
  await waitForRevisionAbove(page, before);
  const underlines = page.locator('.oo-pdf-object.type-underline');
  await expect(underlines.first().locator('line')).toHaveCount(2);
  const secondLine = await selectReadingRange(page, 1, 0, 4);
  await expect(secondLine.getByRole('button', { name: 'Underline', exact: true })).toHaveAttribute('aria-pressed', 'true');
  before = await revision(page);
  await secondLine.getByRole('button', { name: 'Underline', exact: true }).click();
  await waitForRevisionAbove(page, before);
  await expect(underlines).toHaveCount(1);
  await expect(underlines.first().locator('line')).toHaveCount(1);
  const trimmed = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'markup-trimmed');
  const [trimmedMark] = exportedMarks(await parsePdf(trimmed.bytes));
  expect(trimmedMark.subtype).toBe('/Underline');
  expect(trimmedMark.quads).toHaveLength(1); // Native removal must leave no collapsed surplus quad.
  expect(liveQuads(trimmedMark)).toHaveLength(1);
  expect(quadBounds(liveQuads(trimmedMark)[0]).bottom).toBeGreaterThan(BASELINES[0] - 8);

  // Reopened, the mark has one line left.
  await uploadPdf(page, trimmed.path);
  await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(2);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await expect(page.locator('.oo-pdf-object.type-underline line')).toHaveCount(1, { timeout: 30_000 });
});

test('a highlight in an imported PDF moves with the text run it lies on', async ({ page }, testInfo) => {
  test.setTimeout(150_000);
  const fixture = testInfo.outputPath('imported.pdf');
  await makeFixture(fixture, { importedHighlight: true });
  await openFixture(page, fixture);
  await expect(page.locator('.oo-pdf-object.type-highlight')).toHaveCount(1, { timeout: 30_000 });
  // The imported mark reads as pressed over its words.
  const menu = await selectReadingRange(page, 0, 0, 12);
  await expect(menu.getByRole('button', { name: 'Highlight', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.getSelection()?.removeAllRanges());

  await selectPdfTool(page, 'Select');
  const run = textbox(page, 'Marked words');
  await expect(run).toBeVisible({ timeout: 30_000 });
  const initialRun = await box(run);
  const initialMark = await box(page.locator('.oo-pdf-object.type-highlight').first());
  const before = await revision(page);
  const start = { x: initialRun.x + initialRun.width - 10, y: initialRun.y + initialRun.height / 2 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 30, start.y + 120, { steps: 8 });
  await page.mouse.up();
  await waitForRevisionAbove(page, before);
  const movedRun = await box(run);
  const dx = movedRun.x - initialRun.x;
  const dy = movedRun.y - initialRun.y;
  expect(dy).toBeGreaterThan(80);
  await expect.poll(async () => Math.abs((await box(page.locator('.oo-pdf-object.type-highlight').first())).y - initialMark.y - dy),
    { timeout: 15_000 }).toBeLessThan(1.5);

  const exported = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'markup-imported');
  const [mark] = exportedMarks(await parsePdf(exported.bytes));
  expect(mark.subtype).toBe('/Highlight');
  // The same annotation: author and note kept.
  expect(mark.title).toBe('Reviewer');
  expect(mark.contents).toBe('Check this');
  const words = popplerWordBoxes(exported.path);
  const first = words.find(item => item.word === 'Marked')!;
  const second = words.find(item => item.word === 'words')!;
  expect(first.top).toBeLessThan(BASELINES[0] - 60);
  expectQuadOverWord(liveQuads(mark)[0], { ...first, right: second.right });
});

test('a multi-selection nudge moves the marks of every selected run in one step', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const fixture = testInfo.outputPath('multi.pdf');
  await makeFixture(fixture);
  await openFixture(page, fixture);
  await markRange(page, 0, 7, 12, 'Highlight');
  await markRange(page, 1, 12, 16, 'Underline');
  await selectAllObjects(page);
  const first = textbox(page, 'Marked words');
  const second = textbox(page, 'second line');
  await expect(first).toBeVisible({ timeout: 30_000 });
  const before = { first: await box(first), second: await box(second), marks: await markBoxes(page) };
  // Both runs, not their marks (the marks are not selectable over text).
  const firstBox = await box(first);
  const secondBox = await box(second);
  await page.mouse.click(firstBox.x + firstBox.width - 6, firstBox.y + firstBox.height / 2);
  await page.keyboard.down('Shift');
  await page.mouse.click(secondBox.x + 6, secondBox.y + secondBox.height / 2);
  await page.keyboard.up('Shift');
  await expect(page.locator('.oo-pdf-textbox[aria-pressed="true"]')).toHaveCount(2);
  await expect(page.locator('.oo-pdf-object[aria-pressed="true"]')).toHaveCount(0);
  const start = await revision(page);
  await page.keyboard.press('Shift+ArrowDown');
  await waitForRevisionAbove(page, start);
  await expect.poll(async () => (await box(second)).y - before.second.y, { timeout: 15_000 }).toBeGreaterThan(5);
  const dy = (await box(first)).y - before.first.y;
  expect(Math.abs((await box(second)).y - before.second.y - dy)).toBeLessThan(1);
  await expect.poll(async () => Math.abs((await markBoxes(page))[1].y - before.marks[1].y - dy), { timeout: 15_000 }).toBeLessThan(1.5);
  expectShifted(before.marks, await markBoxes(page), 0, dy);
  // One Undo puts runs and marks back.
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(async () => Math.abs((await markBoxes(page))[0].y - before.marks[0].y), { timeout: 30_000 }).toBeLessThan(1.5);
  expectShifted(before.marks, await markBoxes(page), 0, 0);
});

test('retyping a marked run keeps its marks over the same words', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const fixture = testInfo.outputPath('retype.pdf');
  await makeFixture(fixture);
  await openFixture(page, fixture);
  // "follow" in "Marked words follow their text run."
  await markRange(page, 0, 13, 19, 'Highlight');
  await selectAllObjects(page);
  const run = textbox(page, 'Marked words');
  await expect(run).toBeVisible({ timeout: 30_000 });
  await run.dblclick();
  const editor = page.locator('.oo-pdf-textbox textarea').first();
  await expect(editor).toBeVisible();
  const start = await revision(page);
  await editor.fill('All marked words follow their text run.');
  await editor.press('Control+Enter');
  await waitForRevisionAbove(page, start);
  const exported = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'markup-retyped');
  const [mark] = exportedMarks(await parsePdf(exported.bytes));
  expect(mark.subtype).toBe('/Highlight');
  const word = popplerWordBoxes(exported.path).find(item => item.word === 'follow')!;
  expect(word).toBeTruthy();
  const bounds = quadBounds(liveQuads(mark)[0]);
  // Over "follow" again (the reading layer's measure is not the font's, so
  // allow a few points at the edges).
  expect(Math.abs(bounds.left - word.left)).toBeLessThan(6);
  expect(Math.abs(bounds.right - word.right)).toBeLessThan(6);
  // Undo restores the old text with the mark where it was.
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.locator('.oo-pdf-textbox[data-source-text*="Marked words"]').first()).toBeVisible({ timeout: 30_000 });
});

test('a marked run dragged to the next page takes its marks along', async ({ page }, testInfo) => {
  await checkMarkedPageChange(page, testInfo, false);
});

test('a multi-selection takes unselected text markup across pages in the same edit', async ({ page }, testInfo) => {
  await checkMarkedPageChange(page, testInfo, true);
});

async function checkMarkedPageChange(page: Page, testInfo: TestInfo, multi: boolean) {
  test.setTimeout(150_000);
  const fixture = testInfo.outputPath('pages.pdf');
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const first = pdf.addPage([400, 160]);
  first.drawText('Carry these words over.', { x: 40, y: 100, size: 16, font });
  const other = multi ? 'This line travels.' : 'This line stays.';
  first.drawText(other, { x: 40, y: 60, size: 16, font });
  pdf.addPage([400, 160]).drawText('Second page.', { x: 40, y: 100, size: 16, font });
  writeFileSync(fixture, await pdf.save());
  await page.addInitScript(() => {
    try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {}
  });
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await expect(page.locator('.oo-pdf-reading-text').first()).toBeVisible({ timeout: 30_000 });
  await markRange(page, 0, 6, 11, 'Highlight');
  await selectAllObjects(page);
  const run = textbox(page, 'Carry these');
  await expect(run).toBeVisible({ timeout: 30_000 });
  const secondSheet = page.locator('.oo-pdf-page-surface').nth(1);
  await secondSheet.scrollIntoViewIfNeeded();
  const runBox = await box(run);
  const target = await box(secondSheet);
  const start = await revision(page);
  const from = { x: runBox.x + runBox.width - 6, y: runBox.y + runBox.height / 2 };
  if (multi) {
    await page.mouse.click(from.x, from.y);
    const second = await box(textbox(page, other));
    await page.keyboard.down('Shift');
    await page.mouse.click(second.x + 6, second.y + second.height / 2);
    await page.keyboard.up('Shift');
    await expect(page.locator('.oo-pdf-textbox[aria-pressed="true"]')).toHaveCount(2);
    await expect(page.locator('.oo-pdf-object[aria-pressed="true"]')).toHaveCount(0);
  }
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x, target.y + target.height / 2, { steps: 12 });
  await page.mouse.up();
  await waitForRevisionAbove(page, start);
  await expect(secondSheet.locator('.oo-pdf-textbox[data-source-text*="Carry these"]')).toHaveCount(1, { timeout: 30_000 });
  await expect(secondSheet.locator('.oo-pdf-object.type-highlight')).toHaveCount(1, { timeout: 30_000 });
  await expect(page.locator('.oo-pdf-page-surface').first().locator('.oo-pdf-object.type-highlight')).toHaveCount(0);
  const exported = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'markup-cross-page');
  const doc = await parsePdf(exported.bytes);
  const annots = (index: number) => doc.context.lookup(doc.getPages()[index].node.get(PDFName.of('Annots')));
  const onFirst = annots(0);
  expect(!(onFirst instanceof PDFArray) || onFirst.size() === 0).toBe(true);
  expect((annots(1) as PDFArray).size()).toBe(1);
  const pageText = (index: number) => execFileSync('pdftotext', ['-f', String(index), '-l', String(index), exported.path, '-'], { encoding: 'utf8' });
  expect(pageText(1)).not.toContain('Carry these');
  expect(pageText(2).match(/Carry these words over\./gu)).toHaveLength(1);
  expect(pageText(multi ? 2 : 1)).toContain(other);
  // Undo: run and mark are back on page one.
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.locator('.oo-pdf-page-surface').first().locator('.oo-pdf-object.type-highlight')).toHaveCount(1, { timeout: 30_000 });
  await expect(secondSheet.locator('.oo-pdf-object.type-highlight')).toHaveCount(0);
}

test('rotating a marked run turns its marks with it', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const fixture = testInfo.outputPath('rotate.pdf');
  await makeFixture(fixture);
  await openFixture(page, fixture);
  await markRange(page, 0, 7, 12, 'Underline');
  await selectAllObjects(page);
  const run = textbox(page, 'Marked words');
  await expect(run).toBeVisible({ timeout: 30_000 });
  const runBox = await box(run);
  await page.mouse.click(runBox.x + runBox.width - 8, runBox.y + runBox.height / 2);
  await expect(run).toHaveAttribute('aria-pressed', 'true');
  const inspector = await openLayers(page, 'Properties');
  const before = await revision(page);
  await inspector.getByRole('button', { name: 'Rotate right', exact: true }).click();
  await waitForRevisionAbove(page, before);
  // The underline now stands upright beside the turned run.
  await expect.poll(async () => {
    const [mark] = await markBoxes(page);
    return mark.height > mark.width * 2;
  }, { timeout: 30_000 }).toBe(true);
  const exported = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'markup-rotated');
  const [mark] = exportedMarks(await parsePdf(exported.bytes));
  const quad = liveQuads(mark)[0];
  const bounds = quadBounds(quad);
  expect(bounds.top - bounds.bottom).toBeGreaterThan((bounds.right - bounds.left) * 2);
  // Text direction is down the page now: the quad's top edge (x1,y1)->(x2,y2) runs downwards.
  expect(quad[3]).toBeLessThan(quad[1] - 20);
  expect(Math.abs(quad[2] - quad[0])).toBeLessThan(0.5);
});
