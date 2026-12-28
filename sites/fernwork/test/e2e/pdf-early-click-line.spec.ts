// Umbau U1d1 (docs/pdf/UMBAU-2026-11.md, "U1d-Schnitt", principle "nicht raten"): a click that comes before the page's
// line list (the PDFium inspection's lines) is not bound by text search to a PDF.js row. It waits for the line list and
// then acts on the line under the pointer, as if the lines had been there; meanwhile the page shows that the click was
// taken (a mark at the pointer), not a dead picture.
// The page's whole inspection is held in the page until the test lets it go (only the objects under the pointer are
// answered, XC-6): on every machine the click comes before the line list, as on a dense plan in its first seconds.
// The page has the same text twice ("Summe 100"); the click goes to the lower one.
import { MISSING_PRIVATE_PDF } from './util';
import { test, expect, type Page } from '@playwright/test';
import { writeFileSync, existsSync } from 'node:fs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { recordToasts, shippedDefaults } from './support/editor';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), trace: 'off', video: 'off' });
test.setTimeout(180_000);

const W = 595.28;
const H = 841.89;
// Page points (origin bottom left) of the lines and where the click goes (on the lower "Summe 100").
const LINES = [
  { text: 'Summe 100', x: 72, y: 700 },
  { text: 'Andere Zeile', x: 72, y: 610 },
  { text: 'Summe 100', x: 72, y: 520 },
];
const CLICK = { x: 100, y: 527 };

async function duplicatePdf(path: string) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([W, H]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const line of LINES) page.drawText(line.text, { x: line.x, y: line.y, size: 20, font, color: rgb(0, 0, 0) });
  writeFileSync(path, await pdf.save({ useObjectStreams: false }));
  return path;
}

// The test page of the time pairs (pdf-dirty-commit-tiles.spec.ts, "test page"): A3 landscape at 2x.
async function testPagePdf(path: string) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([2400, 1600]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  page.drawText('Erste Zeile Hallo', { x: 120, y: 1480, size: 28, font, color: rgb(0, 0, 0) });
  page.drawText('Zweite Zeile Welt', { x: 120, y: 1400, size: 28, font, color: rgb(0, 0, 0) });
  page.drawText('Dritte Zeile', { x: 120, y: 1320, size: 28, font, color: rgb(0, 0, 0) });
  page.drawRectangle({ x: 700, y: 1300, width: 180, height: 90, color: rgb(0.2, 0.4, 0.8) });
  page.drawRectangle({ x: 980, y: 1260, width: 140, height: 140, color: rgb(0.85, 0.2, 0.15) });
  for (let index = 0; index < 12; index += 1) {
    page.drawText(`Rand ${index}`, { x: 1500 + (index % 4) * 200, y: 300 + Math.floor(index / 4) * 120, size: 22, font });
    page.drawLine({ start: { x: 100, y: 100 + index * 40 }, end: { x: 1300, y: 140 + index * 40 }, thickness: 2, color: rgb(0.3, 0.3, 0.3) });
  }
  writeFileSync(path, await pdf.save({ useObjectStreams: false }));
  return path;
}

/**
 * Debug flag, the page's whole inspections held while `__holdInspections` is set (hit inspections pass), and a sampler
 * that notes, per animation frame, every text selection, the first text row and the first PDFium line on the page and
 * the click mark (times from `__t0`, set when the file is chosen).
 */
async function instrument(page: Page) {
  await page.addInitScript(() => {
    const w = window as any;
    w.__fernworkPdfDebug = true;
    w.__heldInspections = [];
    w.__holdInspections = false;
    const post = Worker.prototype.postMessage;
    w.__guessBinds = [];
    Worker.prototype.postMessage = function (message: any, ...rest: any[]) {
      // A binding by text and position (no line's member ids): the guess the line list replaces.
      if (message?.type === 'bindSemanticText' && !message?.payload?.memberStableIds?.length) {
        w.__guessBinds.push(String(message?.payload?.sourceText || ''));
      }
      if (w.__holdInspections && message?.type === 'inspectPage' && message?.payload?.hitPoint == null) {
        w.__heldInspections.push(() => post.call(this, message, ...rest));
        return;
      }
      return post.call(this, message, ...rest);
    };
    w.__releaseInspections = () => {
      w.__holdInspections = false;
      w.__releasedAt = performance.now() - (w.__t0 || 0);
      for (const send of w.__heldInspections.splice(0)) send();
    };
    w.__seen = { selections: [] as { at: number; sourceId: string }[], firstRow: null, firstLine: null, mark: null, markAt: null };
    const sample = () => {
      const at = performance.now() - (w.__t0 || 0);
      if (w.__t0) {
        const selection = w.__fernworkDebugLog?.snapshot?.()?.pdf?.selection;
        const id = selection?.type === 'text' ? String(selection.sourceId || '') : '';
        const last = w.__seen.selections[w.__seen.selections.length - 1];
        if (id && last?.sourceId !== id) w.__seen.selections.push({ at, sourceId: id });
        if (w.__seen.firstRow == null && document.querySelector('.oo-pdf-sheet .oo-pdf-textbox[data-source-id]')) w.__seen.firstRow = at;
        if (w.__seen.firstLine == null && document.querySelector('.oo-pdf-sheet .oo-pdf-textbox[data-source-id*=":txt:native:"]')) w.__seen.firstLine = at;
        const mark = document.querySelector('.oo-pdf-press-pending') as HTMLElement | null;
        const r = mark?.getBoundingClientRect();
        if (r && r.width > 0 && w.__seen.mark == null) {
          w.__seen.mark = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
          w.__seen.markAt = at;
        }
      }
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
}

/** Chooses the file (time zero), waits for the painted page and the open session, Edit PDF on. */
async function open(page: Page, file: string, viewport = { width: 1400, height: 1100 }) {
  await page.setViewportSize(viewport);
  await page.goto('/tools/pdf-tools#document');
  await page.waitForFunction(() => !!document.querySelector('.oo-pdf-shell'));
  await page.evaluate(() => { (window as any).__t0 = performance.now(); });
  await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(file);
  await page.waitForFunction(() => {
    const canvas = document.querySelector('.oo-pdf-sheet canvas') as HTMLCanvasElement | null;
    return !!canvas && canvas.width > 0;
  }, undefined, { timeout: 120_000 });
  const painted = await page.evaluate(() => performance.now() - (window as any).__t0);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 90_000 });
  const edit = page.getByRole('button', { name: 'Edit PDF', exact: true });
  if (await edit.getAttribute('aria-pressed') !== 'true') await edit.click();
  await expect(edit).toHaveAttribute('aria-pressed', 'true');
  return painted;
}

async function screenPoint(page: Page, x: number, y: number, pageW: number, pageH: number) {
  const box = (await page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-page-surface').boundingBox())!;
  return { x: box.x + x * box.width / pageW, y: box.y + (pageH - y) * box.height / pageH };
}

/** The selected text box on the page: key, text and whether the screen point lies inside it. */
const selectedBox = (page: Page, at: { x: number; y: number }) => page.evaluate(({ x, y }) => {
  const box = document.querySelector('.oo-pdf-sheet .oo-pdf-textbox.is-selected[data-source-id]') as HTMLElement | null;
  if (!box) return null;
  const r = box.getBoundingClientRect();
  return { sourceId: box.dataset.sourceId || '', text: box.dataset.sourceText || box.textContent || '',
    hit: x >= r.left - 2 && x <= r.right + 2 && y >= r.top - 2 && y <= r.bottom + 2 };
}, at);

test('U1d1: a click 100 ms after opening, before the line list, selects the clicked line once it is there (no PDF.js row, no text search)', async ({ page }, testInfo) => {
  const toasts = await recordToasts(page);
  await instrument(page);
  await page.addInitScript(() => { (window as any).__holdInspections = true; });
  const painted = await open(page, await duplicatePdf(testInfo.outputPath('summe.pdf')));
  expect(await page.evaluate(() => (window as any).__heldInspections.length), 'the page inspection is held').toBeGreaterThan(0);
  await page.waitForTimeout(100);
  const at = await screenPoint(page, CLICK.x, CLICK.y, W, H);
  await page.mouse.move(at.x, at.y, { steps: 3 });
  const clickedAt = await page.evaluate(() => performance.now() - (window as any).__t0);
  await page.mouse.click(at.x, at.y, { delay: 40 });
  // The click is taken: a mark at the pointer while the page's lines are read (not a dead picture).
  await page.waitForTimeout(1200);
  await page.screenshot({ path: testInfo.outputPath('1-waiting.png') });
  const waiting = await page.evaluate(() => (window as any).__seen);
  await page.evaluate(() => (window as any).__releaseInspections());
  await expect.poll(() => selectedBox(page, at).then(box => box?.sourceId || ''), { timeout: 30_000 }).toContain(':txt:native:');
  await page.waitForTimeout(800);
  await page.screenshot({ path: testInfo.outputPath('2-selected.png') });
  const seen = await page.evaluate(() => (window as any).__seen);
  const box = await selectedBox(page, at);
  const trace = await page.evaluate(() => ((window as any).__fernworkStyleTrace || [])
    .filter((t: any) => /^row-follow/.test(t.step)).map((t: any) => t.step));
  const guessBinds = await page.evaluate(() => (window as any).__guessBinds);
  const result = { painted, clickedAt, waiting, seen, box, trace, guessBinds, toasts: toasts.toasts };
  await testInfo.attach('early-click', { body: JSON.stringify(result, null, 2), contentType: 'application/json' });
  console.log(`early-click ${JSON.stringify(result)}`);
  const rows = seen.selections.filter((each: any) => !each.sourceId.includes(':txt:native:'));
  const mark = waiting.mark;
  const wrong = [
    mark ? '' : 'no mark while the click waited for the lines',
    !mark || Math.hypot(mark.x - at.x, mark.y - at.y) <= 24 ? '' : `the mark is ${Math.round(Math.hypot(mark.x - at.x, mark.y - at.y))} px from the click`,
    rows.length ? `a PDF.js row was selected before the line list: ${rows.map((each: any) => each.sourceId).join(', ')}` : '',
    trace.length ? `bound by text search: ${trace.join(', ')}` : '',
    guessBinds.length ? `${guessBinds.length} binding(s) by text: ${guessBinds.join(' | ')}` : '',
    box?.hit ? '' : `the selected line is not the one under the click: ${JSON.stringify(box)}`,
    /Summe 100/.test(box?.text || '') ? '' : `selected text ${JSON.stringify(box?.text)}`,
    seen.selections.length === 1 ? '' : `selections ${JSON.stringify(seen.selections)}`,
    ...toasts.toasts.filter(t => t.type === 'error' || t.type === 'warning').map(t => `hint: ${t.text}`),
  ].filter(Boolean);
  expect(wrong, 'the early click waits for the line and selects the one under the pointer').toEqual([]);
});

// The user-visible time: from choosing the file to the first clickable text and the first PDFium line, and a click
// 100 ms after the page is painted until its line is selected. Not a budget (the cloud is no measurement); the numbers
// go to the report. FW_EARLY_CLICK_PDF (path) with FW_EARLY_CLICK_POINT ("x,y" in page points from the bottom left,
// on a text line) and FW_EARLY_CLICK_SIZE ("w,h" page points) measures another file the same way (the large plan at
// the PC, exclusive).
test('U1d1: time from opening to the first clickable line, and an early click on the test page', async ({ page }, testInfo) => {
  const own = process.env.FW_EARLY_CLICK_PDF || '';
  test.skip(Boolean(own) && !existsSync(own), MISSING_PRIVATE_PDF);
  const [px, py] = (process.env.FW_EARLY_CLICK_POINT || '').split(',').map(Number);
  const [pw, ph] = (process.env.FW_EARLY_CLICK_SIZE || '').split(',').map(Number);
  const file = own || await testPagePdf(testInfo.outputPath('test-page.pdf'));
  const point = own ? { x: px, y: py, w: pw, h: ph } : { x: 200, y: 1408, w: 2400, h: 1600 };
  await instrument(page);
  // The whole A3 test page at 100 % (a smaller window shows it scrolled, without its texts).
  const painted = await open(page, file, own ? undefined : { width: 2600, height: 1900 });
  await page.waitForTimeout(100);
  const at = await screenPoint(page, point.x, point.y, point.w, point.h);
  const size = page.viewportSize()!;
  expect(at.x > 0 && at.y > 0 && at.x < size.width && at.y < size.height, `the click point ${JSON.stringify(at)} is on screen`).toBe(true);
  await page.mouse.move(at.x, at.y, { steps: 3 });
  const clickedAt = await page.evaluate(() => performance.now() - (window as any).__t0);
  await page.mouse.click(at.x, at.y, { delay: 40 });
  await expect.poll(() => selectedBox(page, at).then(box => Boolean(box?.hit)), { timeout: 120_000 }).toBe(true);
  const selectedAt = await page.evaluate(() => performance.now() - (window as any).__t0);
  const seen = await page.evaluate(() => (window as any).__seen);
  const result = {
    file: own ? 'FW_EARLY_CLICK_PDF' : 'test page', paintedMs: Math.round(painted),
    firstRowMs: seen.firstRow == null ? null : Math.round(seen.firstRow),
    firstLineMs: seen.firstLine == null ? null : Math.round(seen.firstLine),
    clickedMs: Math.round(clickedAt), selectedMs: Math.round(selectedAt), clickToSelectedMs: Math.round(selectedAt - clickedAt),
    markMs: seen.markAt == null ? null : Math.round(seen.markAt - clickedAt), selections: seen.selections,
  };
  await testInfo.attach('first-line-time', { body: JSON.stringify(result, null, 2), contentType: 'application/json' });
  console.log(`first-line-time ${JSON.stringify(result)}`);
  expect(result.firstRowMs, 'a clickable text appeared').not.toBeNull();
});
