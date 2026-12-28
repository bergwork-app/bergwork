import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { startHandoffSampling, HANDOFF_CLEAN_CSS, type HandoffResult } from './commit-handoff-sampler';
import { shippedDefaults } from './support/editor';
import { openEveryday, settle } from './support/everyday';

// Umbau U5f: a line dragged onto another page is drawn there by TextEditObject (the page's own line list leaves it out,
// see movedTextEdits in the shell), which had a drag of its own next to TextItem's (interaction/text-item-drag.js). This
// spec holds what that object does with the mouse, so moving it onto the shared building block shows every change:
// drag it on its new page, resize it by a corner handle, Undo each step, drag it back to page 1 and Undo. Every release
// on page 2 is filmed (commit-handoff-sampler.ts): once a frame has left the old picture, none shows it again. The
// pictures after each release are attached (the report keeps them for a passed test too).
// Faults seen on main while writing it, all fixed: a resize there showed the line twice (a second text object for it on
// the page), dragged back to page 1 it left a text object without ink on page 2, and a double click on it unmounted the
// editor (a page error).
// Shipped defaults (snapping and mini toolbar on), a real mouse with intermediate steps.
test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)) });

const PAGE = { width: 400, height: 300 };
// Only page content counts in the film: handles stay usable but invisible, frames, outlines and chips are hidden.
const CLEAN_CSS = `${HANDOFF_CLEAN_CSS}
.oo-pdf-resize, .oo-pdf-rotate-handle, .oo-pdf-rotate-handle::after, .oo-pdf-rotate-zone, .oo-pdf-rotate-control {
  visibility: visible !important; filter: opacity(0) !important; }
.oo-pdf-release-outline, .oo-pdf-release-outline-frame, .oo-pdf-selection-actions, .oo-pdf-selection-frame,
.oo-pdf-alt-distances, .oo-pdf-snap-guides, .oo-pdf-gesture-readout, [class*="-chip"] { visibility: hidden !important; }`;
const MOVED = 'Carry this line over.';

async function writeTwoPages(testInfo: TestInfo) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const first = pdf.addPage([PAGE.width, PAGE.height]);
  first.drawText(MOVED, { x: 40, y: 200, size: 18, font, color: rgb(0, 0, 0) });
  first.drawText('This line stays.', { x: 40, y: 120, size: 18, font, color: rgb(0, 0, 0) });
  pdf.addPage([PAGE.width, PAGE.height]).drawText('Second page.', { x: 40, y: 250, size: 18, font, color: rgb(0, 0, 0) });
  const file = testInfo.outputPath('two-pages.pdf');
  writeFileSync(file, await pdf.save({ useObjectStreams: false }));
  return file;
}

type Box = { x: number; y: number; width: number; height: number };
type Bounds = { left: number; bottom: number; right: number; top: number };

const sheet = (page: Page, index: number) => page.locator('.oo-pdf-sheet').nth(index).locator('.oo-pdf-page-surface');
// Every text object of the moved line on a page (a TextItem of the page's line list too).
const movedOn = (page: Page, index: number) => sheet(page, index).locator(`.oo-pdf-textbox[data-source-text="${MOVED}"]`);
// The moved line's own object on page 2: TextEditObject, an edited text keyed by its page-1 key.
const moved = (page: Page) => sheet(page, 1).locator(`.oo-pdf-textbox.is-edited[data-source-text="${MOVED}"]`);
const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));

async function box(locator: Locator): Promise<Box> {
  const value = await locator.boundingBox();
  if (!value) throw new Error('Element has no box.');
  return value;
}

/** PDFium's text objects on page `pageIndex` whose text starts like the moved line, with their page bounds (pt). */
async function pdfiumLines(page: Page, pageIndex: number): Promise<Bounds[]> {
  return page.evaluate(async ({ pageIndex, start }) => {
    const engine = (window as any).__fernworkPdfDebugRuntime?.engine;
    if (!engine) throw new Error('PDFium debug runtime is required');
    const { objects } = await engine.inspectPage({ pageIndex });
    return objects.filter((o: any) => String(o.text || '').replace(/\s+/g, ' ').trim().startsWith(start))
      .map((o: any) => {
        const b = o.paintedPageBounds || o.pageBounds || o.bounds;
        return { left: b.left, bottom: b.bottom, right: b.right, top: b.top };
      });
  }, { pageIndex, start: MOVED.slice(0, 10) });
}

/** The texts of PDFium's text objects on page `pageIndex` that start like the moved line. */
async function pdfiumTexts(page: Page, pageIndex: number): Promise<string[]> {
  return page.evaluate(async ({ pageIndex, start }) => {
    const engine = (window as any).__fernworkPdfDebugRuntime?.engine;
    if (!engine) throw new Error('PDFium debug runtime is required');
    const { objects } = await engine.inspectPage({ pageIndex });
    return objects.map((o: any) => String(o.text || '').replace(/\s+/g, ' ').trim()).filter((text: string) => text.startsWith(start));
  }, { pageIndex, start: MOVED.slice(0, 10) });
}

/** For each page: the lines starting like the moved line in the editor's page inspection (what the page's line list
 * is built from) against PDFium now, and the keys of the text objects of the line on the page. */
async function linesListedPerPage(page: Page) {
  return page.evaluate(async start => {
    const runtime = (window as any).__fernworkPdfDebugRuntime;
    const sheets = [...document.querySelectorAll('.oo-pdf-sheet')];
    const out: { pageIndex: number; pageId: string; listed: string[]; now: string[]; keys: (string | undefined)[] }[] = [];
    for (const [pageIndex, sheet] of sheets.entries()) {
      const pageId = (sheet as HTMLElement).dataset.pageId || '';
      const inspection = runtime?.pageInspections?.get(pageId);
      const listed = (inspection?.textLines || []).filter((line: any) => String(line.text || '').startsWith(start))
        .map((line: any) => line.stableId);
      const { objects } = await runtime.engine.inspectPage({ pageIndex });
      const now = objects.filter((o: any) => String(o.text || '').trim().startsWith(start)).map((o: any) => o.stableId);
      const keys = [...sheet.querySelectorAll('.oo-pdf-textbox')]
        .filter(el => String((el as HTMLElement).dataset.sourceText || '').startsWith(start))
        .map(el => (el as HTMLElement).dataset.sourceId);
      out.push({ pageIndex, pageId, listed, now, keys });
    }
    return out;
  }, MOVED.slice(0, 10));
}

/** A commit after `from` has landed and the page is quiet again. */
async function committed(page: Page, from: number) {
  await expect.poll(() => revision(page), { timeout: 60_000 }).toBeGreaterThan(from);
  await expect(page.locator('.oo-pdf-shell')).toHaveAttribute('data-live-commit-count', '0', { timeout: 60_000 });
  await settle(page);
}

async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }, steps = 16) {
  await page.mouse.move(from.x, from.y, { steps: 3 });
  await page.mouse.down();
  for (let step = 1; step <= steps; step += 1) {
    await page.mouse.move(from.x + (to.x - from.x) * step / steps, from.y + (to.y - from.y) * step / steps);
    await page.waitForTimeout(16);
  }
  await page.waitForTimeout(250);
}

/** One filmed gesture: press, move, release; returns the hand-off verdict after the commit landed. */
async function filmed(page: Page, testInfo: TestInfo, name: string, clip: Box, from: { x: number; y: number }, to: { x: number; y: number }) {
  const before = await revision(page);
  const run = await startHandoffSampling(page, { clip });
  await drag(page, from, to);
  await run.mark();
  await page.mouse.up();
  const result: HandoffResult = await run.finish({ settle: () => committed(page, before) });
  const { frames, before: b, after, oldFrame, filmstrip, ...summary } = result;
  console.log(`[moved-text] ${name}: ${JSON.stringify({ ...summary, oldFrames: summary.oldFrames.slice(0, 5) })}`);
  if (oldFrame) await testInfo.attach(`${name}-old-frame`, { body: oldFrame, contentType: 'image/png' });
  if (after) await testInfo.attach(`${name}-after`, { body: after, contentType: 'image/png' });
  return result;
}

const clipOf = (surface: Box, viewport: { width: number; height: number }): Box => {
  const x = Math.max(0, surface.x);
  const y = Math.max(0, surface.y);
  return { x, y, width: Math.min(viewport.width - x, surface.width), height: Math.min(viewport.height - y, surface.height) };
};

async function undo(page: Page) {
  const before = await revision(page);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+z');
  await expect.poll(() => revision(page), { timeout: 60_000 }).not.toBe(before);
  await expect(page.locator('.oo-pdf-shell')).toHaveAttribute('data-live-commit-count', '0', { timeout: 60_000 });
  await settle(page);
}

/** Opens the two pages; page errors are printed (an error unmounts the editor, and the trace may not hold it). */
async function openTwoPages(page: Page, testInfo: TestInfo) {
  const errors: string[] = [];
  page.on('pageerror', error => {
    errors.push(error.message);
    console.log(`[moved-text] pageerror: ${error.stack || error.message}`);
  });
  await openEveryday(page, await writeTwoPages(testInfo));
  await expect(sheet(page, 1)).toBeVisible({ timeout: 30_000 });
  await page.addStyleTag({ content: CLEAN_CSS });
  return errors;
}

/** Drags the line from page 1 onto page 2; from then on TextEditObject draws it there. */
async function moveOntoSecondPage(page: Page, testInfo: TestInfo) {
  const source = movedOn(page, 0);
  await expect(source).toHaveCount(1, { timeout: 30_000 });
  const second = await box(sheet(page, 1));
  const line = await box(source);
  const before = await revision(page);
  const from = { x: line.x + line.width * 0.4, y: line.y + line.height / 2 };
  await drag(page, from, { x: from.x, y: second.y + second.height * 0.45 }, 24);
  await page.mouse.up();
  await committed(page, before);
  await expect(movedOn(page, 1)).toHaveCount(1, { timeout: 30_000 });
  await expect(moved(page)).toHaveCount(1);
  await expect(movedOn(page, 0)).toHaveCount(0);
  expect(await pdfiumLines(page, 0)).toHaveLength(0);
  expect(await pdfiumLines(page, 1)).toHaveLength(1);
  await testInfo.attach('onto-page-2', { body: await page.screenshot({ clip: await box(sheet(page, 1)) }), contentType: 'image/png' });
}

/** Moves the line on page 2 by (dx, dy) px, filmed. */
async function moveOnSecondPage(page: Page, testInfo: TestInfo, dx: number, dy: number) {
  const landed = await box(moved(page));
  const clip = clipOf(await box(sheet(page, 1)), page.viewportSize()!);
  const grab = { x: landed.x + landed.width * 0.4, y: landed.y + landed.height / 2 };
  return { landed, clip, film: await filmed(page, testInfo, 'move', clip, grab, { x: grab.x + dx, y: grab.y + dy }) };
}

/** Widens the selected line on page 2 by its south-east handle, filmed. */
async function resizeOnSecondPage(page: Page, testInfo: TestInfo, clip: Box, dx: number) {
  const handle = moved(page).locator('.oo-pdf-resize.se');
  await expect(handle).toHaveCount(1, { timeout: 15_000 });
  const corner = await box(handle);
  const at = { x: corner.x + corner.width / 2, y: corner.y + corner.height / 2 };
  return filmed(page, testInfo, 'resize', clip, at, { x: at.x + dx, y: at.y });
}

// Hides the moved line's own DOM text (its inline text or snapshot); what stays is the page's picture, PDFium's ink.
const DOM_TEXT_HIDDEN = `.oo-pdf-textbox.is-edited .oo-pdf-text-inline, .oo-pdf-textbox.is-edited .oo-pdf-text-snapshot {
  visibility: hidden !important; }`;

/** Dark pixels of `a` and `b` together, and the pixels that differ between them (as the one-renderer spec counts). */
async function inkAgainst(page: Page, a: Buffer, b: Buffer) {
  return page.evaluate(async ([a64, b64]) => {
    const load = async (data: string) => createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const [first, second] = await Promise.all([load(a64), load(b64)]);
    const read = (bitmap: ImageBitmap) => {
      const canvas = new OffscreenCanvas(first.width, first.height);
      const context = canvas.getContext('2d')!;
      context.drawImage(bitmap, 0, 0);
      return context.getImageData(0, 0, first.width, first.height).data;
    };
    const [pa, pb] = [read(first), read(second)];
    let inkA = 0, inkB = 0, differing = 0;
    for (let index = 0; index < pa.length; index += 4) {
      const dark = (data: Uint8ClampedArray) => data[index] + data[index + 1] + data[index + 2] < 400;
      if (dark(pa)) inkA += 1;
      if (dark(pb)) inkB += 1;
      if (Math.max(Math.abs(pa[index] - pb[index]), Math.abs(pa[index + 1] - pb[index + 1]),
        Math.abs(pa[index + 2] - pb[index + 2])) > 24) differing += 1;
    }
    return { inkA, inkB, differing };
  }, [a.toString('base64'), b.toString('base64')]);
}

/**
 * The line on page 2 as the page shows it, and with its DOM text hidden (only the page's picture, PDFium's ink). With one
 * renderer per line the two are the same picture; DOM text over PDFium's picture adds a second, slightly offset ink.
 */
async function inkOfMovedLine(page: Page, testInfo: TestInfo, name: string) {
  await settle(page);
  const line = await box(moved(page));
  const surface = await box(sheet(page, 1));
  const pad = 10;
  const x = Math.max(surface.x, line.x - pad), y = Math.max(surface.y, line.y - pad);
  const clip = { x, y, width: Math.min(surface.x + surface.width, line.x + line.width + pad) - x,
    height: Math.min(surface.y + surface.height, line.y + line.height + pad) - y };
  const domText = await moved(page).evaluate(node => [...node.querySelectorAll('.oo-pdf-text-inline, .oo-pdf-text-snapshot')]
    .map(child => `${child.className}:${getComputedStyle(child).display}/${getComputedStyle(child).visibility}`).join(','));
  const shown = await page.screenshot({ clip });
  const style = await page.addStyleTag({ content: DOM_TEXT_HIDDEN });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const pdfiumOnly = await page.screenshot({ clip });
  await style.evaluate(node => (node as Element).remove());
  const ink = await inkAgainst(page, shown, pdfiumOnly);
  console.log(`[moved-text] ink ${name}: ${JSON.stringify({ ...ink, domText })}`);
  await testInfo.attach(`${name}-shown`, { body: shown, contentType: 'image/png' });
  await testInfo.attach(`${name}-pdfium-only`, { body: pdfiumOnly, contentType: 'image/png' });
  return ink;
}

const near = (actual: number, expected: number, tolerance: number, what: string) =>
  expect(Math.abs(actual - expected), `${what}: ${actual.toFixed(1)} vs ${expected.toFixed(1)}`).toBeLessThanOrEqual(tolerance);

test.describe('a line moved onto another page (TextEditObject)', () => {
  test.setTimeout(180_000);

  test('drag and resize it there, each release without a jump back, Undo takes back one step each', async ({ page }, testInfo) => {
    const errors = await openTwoPages(page, testInfo);
    await moveOntoSecondPage(page, testInfo);
    const scale = (await box(sheet(page, 1))).width / PAGE.width;
    const [landedPdf] = await pdfiumLines(page, 1);

    // Move it on its new page: the frame and PDFium's object follow the pointer, the page never shows the old place again.
    const { landed, clip, film: move } = await moveOnSecondPage(page, testInfo, 50, 30);
    expect(move.oldFrames, 'no frame after the release shows the line at its old place').toHaveLength(0);
    await expect(moved(page)).toHaveCount(1);
    await expect(movedOn(page, 0)).toHaveCount(0);
    const after = await box(moved(page));
    near(after.x - landed.x, 50, 8, 'frame dx (px)');
    near(after.y - landed.y, 30, 8, 'frame dy (px)');
    near(after.width, landed.width, 1, 'frame width unchanged (px)');
    const movedPdf = await pdfiumLines(page, 1);
    expect(movedPdf).toHaveLength(1);
    near((movedPdf[0].left - landedPdf.left) * scale, after.x - landed.x, 3, 'PDFium dx follows the frame (px)');
    near((landedPdf.top - movedPdf[0].top) * scale, after.y - landed.y, 3, 'PDFium dy follows the frame (px)');

    // Resize it by its south-east handle: the frame widens, the text stays one PDFium object on this page.
    const resize = await resizeOnSecondPage(page, testInfo, clip, 60);
    expect(resize.oldFrames, 'no frame after the release shows the old frame').toHaveLength(0);
    const resized = await box(moved(page));
    near(resized.width - after.width, 60, 10, 'frame widened (px)');
    near(resized.x, after.x, 2, 'left edge stays (px)');
    expect(await pdfiumLines(page, 1)).toHaveLength(1);
    expect(await pdfiumLines(page, 0)).toHaveLength(0);
    console.log(`[moved-text] text objects of the line on page 2 after the resize: ${await movedOn(page, 1).count()}`);

    // Undo: the resize, then the move on page 2, then the move onto page 2, one step each.
    await undo(page);
    const unResized = await box(moved(page));
    near(unResized.width, after.width, 2, 'Undo 1 restores the width (px)');
    near(unResized.x, after.x, 2, 'Undo 1 keeps the position (px)');
    await undo(page);
    const unMoved = await box(moved(page));
    near(unMoved.x, landed.x, 2, 'Undo 2 puts it back where it landed (x px)');
    near(unMoved.y, landed.y, 2, 'Undo 2 puts it back where it landed (y px)');
    const unMovedPdf = await pdfiumLines(page, 1);
    expect(unMovedPdf).toHaveLength(1);
    near(unMovedPdf[0].left, landedPdf.left, 1, 'Undo 2: PDFium left (pt)');
    near(unMovedPdf[0].top, landedPdf.top, 1, 'Undo 2: PDFium top (pt)');
    await undo(page);
    await expect(movedOn(page, 0)).toHaveCount(1, { timeout: 30_000 });
    await expect(movedOn(page, 1)).toHaveCount(0);
    expect(await pdfiumLines(page, 0)).toHaveLength(1);
    expect(await pdfiumLines(page, 1)).toHaveLength(0);
    expect(errors, 'no page error').toEqual([]);
  });

  test('dragged back to page 1 it is one line there again; Undo returns it to page 2', async ({ page }, testInfo) => {
    const errors = await openTwoPages(page, testInfo);
    await moveOntoSecondPage(page, testInfo);
    const landed = await box(moved(page));
    const [landedPdf] = await pdfiumLines(page, 1);

    const first = await box(sheet(page, 0));
    const from = { x: landed.x + landed.width * 0.4, y: landed.y + landed.height / 2 };
    const back = await revision(page);
    await drag(page, from, { x: from.x, y: first.y + first.height * 0.25 }, 24);
    await page.mouse.up();
    await committed(page, back);
    await expect(moved(page)).toHaveCount(0, { timeout: 30_000 });
    expect(await pdfiumLines(page, 1)).toHaveLength(0);
    expect(await pdfiumLines(page, 0)).toHaveLength(1);
    await expect(movedOn(page, 0)).toHaveCount(1);
    console.log(`[moved-text] text objects of the line on page 2 after the drag back: ${await movedOn(page, 1).count()}`);
    await testInfo.attach('back-on-page-1', { body: await page.screenshot({ clip: await box(sheet(page, 0)) }), contentType: 'image/png' });

    await undo(page);
    await expect(moved(page)).toHaveCount(1, { timeout: 30_000 });
    expect(await pdfiumLines(page, 0)).toHaveLength(0);
    const returned = await pdfiumLines(page, 1);
    expect(returned).toHaveLength(1);
    near(returned[0].left, landedPdf.left, 1, 'Undo returns it to page 2 (left pt)');
    near(returned[0].top, landedPdf.top, 1, 'Undo returns it to page 2 (top pt)');
    expect(errors, 'no page error').toEqual([]);
  });

  // Note moved-line-double-ink: on page 2 the line showed twice, 1–2 px apart, from the landing on (TextEditObject's DOM
  // text over PDFium's picture of the committed object). Once committed, PDFium alone draws it, as it does a TextItem.
  test('dragged on page 2 its ink is drawn once: PDFium\'s picture, no DOM text over it', async ({ page }, testInfo) => {
    const errors = await openTwoPages(page, testInfo);
    await moveOntoSecondPage(page, testInfo);
    const landed = await inkOfMovedLine(page, testInfo, 'landed');
    await moveOnSecondPage(page, testInfo, 50, 30);
    const dragged = await inkOfMovedLine(page, testInfo, 'dragged');
    for (const [name, ink] of [['landed', landed], ['dragged', dragged]] as const) {
      expect(ink.inkB, `${name}: PDFium draws the line (dark px without DOM text)`).toBeGreaterThan(150);
      expect(ink.differing / Math.max(ink.inkA, ink.inkB), `${name}: the DOM text adds no ink (${JSON.stringify(ink)})`)
        .toBeLessThanOrEqual(0.02);
    }
    expect(errors, 'no page error').toEqual([]);
  });

  // Note moved-line-second-object-after-resize: after a resize on page 2 the page's line list showed the line as a
  // second text object (its page-2 key, not edited) next to TextEditObject (its page-1 key), both with the same live
  // stable ID. One text object of the line on page 2, one PDFium object, Undo takes the resize back.
  test('resized on page 2 it stays one text object there', async ({ page }, testInfo) => {
    const errors = await openTwoPages(page, testInfo);
    await moveOntoSecondPage(page, testInfo);
    const { clip } = await moveOnSecondPage(page, testInfo, 50, 30);
    const before = await box(moved(page));
    await resizeOnSecondPage(page, testInfo, clip, 60);
    const objects = () => page.evaluate(start => [...document.querySelectorAll('.oo-pdf-sheet')].map(sheet =>
      [...sheet.querySelectorAll('.oo-pdf-textbox')]
        .filter(el => String((el as HTMLElement).dataset.sourceText || '').startsWith(start))
        .map(el => ({ key: (el as HTMLElement).dataset.sourceId, live: (el as HTMLElement).dataset.liveStableId,
          edited: el.classList.contains('is-edited') }))), MOVED.slice(0, 10));
    console.log(`[moved-text] after the resize: ${JSON.stringify(await objects())} ${JSON.stringify(await linesListedPerPage(page))}`);
    await expect(movedOn(page, 1)).toHaveCount(1, { timeout: 10_000 });
    await expect(moved(page)).toHaveCount(1);
    await expect(movedOn(page, 0)).toHaveCount(0);
    expect(await pdfiumLines(page, 1)).toHaveLength(1);
    expect(await pdfiumLines(page, 0)).toHaveLength(0);
    const resized = await box(moved(page));
    near(resized.width - before.width, 60, 10, 'frame widened (px)');

    await undo(page);
    near((await box(moved(page))).width, before.width, 2, 'Undo restores the width (px)');
    await expect(movedOn(page, 1)).toHaveCount(1, { timeout: 10_000 });
    expect(await pdfiumLines(page, 1)).toHaveLength(1);
    expect(await pdfiumLines(page, 0)).toHaveLength(0);
    console.log(`[moved-text] after the Undo: ${JSON.stringify(await objects())}`);
    expect(errors, 'no page error').toEqual([]);
  });

  // Note moved-line-leftover-after-the-way-back: dragged back to page 1, page 2 kept a text object of the line (its
  // page-2 key, no ink, a hit box with the line's text), 3 of 3 runs, also 30 s later.
  test('dragged back to page 1 it leaves no text object on page 2', async ({ page }, testInfo) => {
    const errors = await openTwoPages(page, testInfo);
    await moveOntoSecondPage(page, testInfo);
    const landed = await box(moved(page));
    const first = await box(sheet(page, 0));
    const from = { x: landed.x + landed.width * 0.4, y: landed.y + landed.height / 2 };
    const back = await revision(page);
    await drag(page, from, { x: from.x, y: first.y + first.height * 0.25 }, 24);
    await page.mouse.up();
    await committed(page, back);
    console.log(`[moved-text] after the way back: ${JSON.stringify(await linesListedPerPage(page))}`);
    await expect(movedOn(page, 1)).toHaveCount(0, { timeout: 10_000 });
    await expect(movedOn(page, 0)).toHaveCount(1);
    expect(await pdfiumLines(page, 1)).toHaveLength(0);
    expect(await pdfiumLines(page, 0)).toHaveLength(1);
    expect(errors, 'no page error').toEqual([]);
  });

  // Fixed (note moved-line-crash-on-double-click): a double click on the moved line unmounted the editor ("Cannot read
  // properties of null (reading 'getBoundingClientRect')" in the PDFium edit preview of the hidden page-1 TextItem).
  test('a double click on it opens its editor: Escape changes nothing, typed text commits there, Undo takes it back', async ({ page }, testInfo) => {
    const errors = await openTwoPages(page, testInfo);
    await moveOntoSecondPage(page, testInfo);
    const landed = await box(moved(page));
    const [landedPdf] = await pdfiumLines(page, 1);
    const field = moved(page).locator('textarea');
    const openEditor = async () => {
      const point = { x: landed.x + landed.width * 0.5, y: landed.y + landed.height / 2 };
      await page.mouse.move(point.x, point.y, { steps: 3 });
      await page.mouse.dblclick(point.x, point.y);
      await page.waitForTimeout(1500);
      expect(errors, 'no page error').toEqual([]);
      await expect(field).toBeFocused({ timeout: 15_000 });
    };

    const before = await revision(page);
    await openEditor();
    await expect(field).toHaveValue(MOVED);
    await page.keyboard.press('Escape');
    await expect(field).toHaveCount(0, { timeout: 15_000 });
    await settle(page);
    expect(await revision(page), 'an unchanged editor commits nothing').toBe(before);

    // Type at the end and commit: the line on page 2 carries the new text, page 1 stays empty of it.
    await openEditor();
    await page.keyboard.press('End');
    await page.keyboard.type(' Edited.');
    await expect(field).toHaveValue(`${MOVED} Edited.`);
    const typed = await revision(page);
    await page.keyboard.press('Control+Enter');
    await committed(page, typed);
    await expect(field).toHaveCount(0, { timeout: 15_000 });
    await expect(moved(page)).toHaveCount(1);
    await expect(movedOn(page, 0)).toHaveCount(0);
    expect(await pdfiumTexts(page, 1)).toEqual([`${MOVED} Edited.`]);
    expect(await pdfiumLines(page, 0)).toHaveLength(0);
    const editedPdf = await pdfiumLines(page, 1);
    near(editedPdf[0].left, landedPdf.left, 1, 'the edit keeps the line where it landed (left pt)');
    await testInfo.attach('edited-on-page-2', { body: await page.screenshot({ clip: await box(sheet(page, 1)) }), contentType: 'image/png' });

    // Undo takes back the typing only: the line is on page 2 with its old text.
    await undo(page);
    expect(await pdfiumTexts(page, 1)).toEqual([MOVED]);
    expect(await pdfiumLines(page, 0)).toHaveLength(0);
    await expect(moved(page)).toHaveCount(1);
    expect(errors, 'no page error').toEqual([]);
  });
});
