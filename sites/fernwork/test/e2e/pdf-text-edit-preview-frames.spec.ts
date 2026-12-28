import { test, expect, Page, Locator } from '@playwright/test';
import { existsSync, writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts, rgb, degrees, pushGraphicsState, popGraphicsState, concatTransformationMatrix, drawObject } from 'pdf-lib';
import { openPdfTools, uploadPdf, selectAllObjects, privatePdf, MISSING_PRIVATE_PDF, privateText } from './util';

const DENSE_PLAN_A = privatePdf('dense-plan-a');
const CAD_PLAN = privatePdf('cad-plan');

// PDF-A15 step 2b (Rückmeldung 2026-11-12: schon beim Bearbeiten soll das spätere Ergebnis zu sehen sein): a line that becomes
// a text frame while it is typed (Enter, characters styled with Ctrl+B/I/U) is drawn by PDFium from the commit's own
// writer on a private page, not by the browser: the open editor shows exactly what the commit writes (0 pixels), and
// the frame does not wrap in the old line's width (Inbox 2026-11-12 w12-hold).

const PAGE_W = 420;
const PAGE_H = 300;

async function simplePdf() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([PAGE_W, PAGE_H]);
  const helvetica = await pdf.embedFont(StandardFonts.Helvetica);
  page.drawText('Erste Zeile Hallo', { x: 40, y: 250, size: 18, font: helvetica, color: rgb(0, 0, 0) });
  page.drawText('Zweite Zeile Welt', { x: 40, y: 200, size: 18, font: helvetica, color: rgb(0, 0, 0) });
  page.drawText('Dritte Zeile', { x: 40, y: 150, size: 18, font: helvetica, color: rgb(0, 0, 0) });
  return pdf.save({ useObjectStreams: false });
}

// Three lines of a tight paragraph (12 pt at a 14 pt pitch, ~2 pt between the lines): a selected line there is tinted
// with side edges instead of framed (selection-frame-tight-line-reads-as-underline), and edited only its side edges.
async function tightPdf() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([PAGE_W, PAGE_H]);
  const helvetica = await pdf.embedFont(StandardFonts.Helvetica);
  page.drawText('Erste enge Zeile oben', { x: 40, y: 200, size: 12, font: helvetica, color: rgb(0, 0, 0) });
  page.drawText('Zweite enge Zeile Mitte', { x: 40, y: 186, size: 12, font: helvetica, color: rgb(0, 0, 0) });
  page.drawText('Dritte enge Zeile unten', { x: 40, y: 172, size: 12, font: helvetica, color: rgb(0, 0, 0) });
  return pdf.save({ useObjectStreams: false });
}

// A page with /Rotate 90 (a plan scanned or exported turned) with an upright line on it.
async function turnedPagePdf() {
  const pdf = await PDFDocument.create();
  const helvetica = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([300, 200]);
  page.setRotation(degrees(90));
  page.drawText('Turned page line', { x: 30, y: 100, size: 16, font: helvetica });
  page.drawText('Second line', { x: 30, y: 60, size: 16, font: helvetica });
  return pdf.save({ useObjectStreams: false });
}

// A line inside a Form XObject (Form-local text, PDF-A15 step 2d), placed by the page with a cm, and a plain line.
async function formLocalPdf() {
  const pdf = await PDFDocument.create();
  const helvetica = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([PAGE_W, PAGE_H]);
  const form = pdf.context.register(pdf.context.stream('BT /F1 18 Tf 0 6 Td (Form Zeile Hallo) Tj ET',
    { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 260, 30], Resources: { Font: { F1: helvetica.ref } } }));
  const name = page.node.newXObject('Fx', form);
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(1, 0, 0, 1, 40, 190), drawObject(name), popGraphicsState());
  page.drawText('Plain line', { x: 40, y: 120, size: 18, font: helvetica });
  return pdf.save({ useObjectStreams: false });
}

async function openFixture(page: Page, path: string, { miniToolbar = false } = {}) {
  await page.goto('/');
  await page.evaluate(toolbar => {
    try { localStorage.clear(); localStorage.setItem('oo-pdf-snap', 'off'); if (!toolbar) localStorage.setItem('oo-pdf-mini-toolbar', 'off');
      localStorage.setItem('oo-cookie-dismissed-v1', '1'); sessionStorage.clear();
      localStorage.setItem('oo-pdf-text-edit-renderer', 'pdfium'); } catch {}
  }, miniToolbar);
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.status || ''), { timeout: 120_000 }).toBe('open');
  await selectAllObjects(page);
  await page.evaluate(() => document.querySelectorAll('.toast, .oo-consent-notice').forEach(node => node.remove()));
}

// Only the sheet and the text drawn on it: no frame, handles, caret, selection, toasts.
const SHEET_ONLY_CSS = `
body * { visibility: hidden !important; }
.oo-pdf-sheet, .oo-pdf-sheet * { visibility: visible !important; }
.oo-pdf-sheet .oo-pdf-mini-toolbar, .oo-pdf-sheet .oo-pdf-mini-toolbar *, .oo-pdf-sheet .oo-pdf-resize,
.oo-pdf-sheet .oo-pdf-rotate-handle, .oo-pdf-sheet [role="tooltip"], .oo-pdf-sheet [role="tooltip"] *,
.oo-pdf-sheet .oo-pdf-text-overflow-warning, .oo-pdf-sheet .oo-pdf-text-overflow-warning *,
.oo-pdf-sheet .oo-pdf-hit-cycle-hint, .oo-pdf-sheet .oo-pdf-stack-chip, .oo-pdf-sheet .oo-pdf-rotate-zone,
.oo-pdf-sheet .oo-pdf-rotate-control, .oo-pdf-sheet .oo-pdf-selection-outline, .oo-pdf-sheet .oo-pdf-marquee,
.oo-pdf-sheet [class*="-chip"], .oo-pdf-sheet .oo-pdf-selection-actions { visibility: hidden !important; }
.oo-pdf-textbox, .oo-pdf-textbox:hover, .oo-pdf-textbox.is-selected, [data-selection-key].is-overlap-candidate {
  outline: none !important; box-shadow: none !important; border-color: transparent !important; background-color: transparent !important; }
.oo-pdf-textbox textarea { border-color: transparent !important; caret-color: transparent !important; box-shadow: none !important; }
.oo-pdf-positioned-caret, .oo-pdf-positioned-selection, .oo-pdf-text-composition { display: none !important; }
.oo-pdf-oriented-hit-surface { opacity: 0 !important; }
/* The frame drawn on the text box's own layers (since 2026-11-30/12-01): a tight line's side edges and tint
 * (is-tint-frame), the light hem of two-tone frames, the lock badge. A frame, not the sheet: an edited tight line
 * showed its side edges in the typed picture and the committed two-line box its hem over the next line's glyphs. */
.oo-pdf-textbox::before, .oo-pdf-textbox::after { display: none !important; }
/* The theme forces the handles' opacity: a filter hides them (as HOLD_CLEAN_CSS). */
.oo-pdf-rotate-handle, .oo-pdf-rotate-handle::after, .oo-pdf-rotate-zone, .oo-pdf-rotate-control { filter: opacity(0) !important; }
`;

// Pixels that differ by more than 24 in any channel.
async function differingPixels(page: Page, before: Buffer, after: Buffer) {
  return page.evaluate(async ([a64, b64]) => {
    const load = async (data: string) => createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const [a, b] = await Promise.all([load(a64), load(b64)]);
    const read = (bitmap: ImageBitmap) => {
      const canvas = new OffscreenCanvas(a.width, a.height);
      const context = canvas.getContext('2d')!;
      context.drawImage(bitmap, 0, 0);
      return context.getImageData(0, 0, a.width, a.height).data;
    };
    const [pa, pb] = [read(a), read(b)];
    let differing = 0;
    for (let index = 0; index < pa.length; index += 4) {
      if (Math.max(Math.abs(pa[index] - pb[index]), Math.abs(pa[index + 1] - pb[index + 1]),
        Math.abs(pa[index + 2] - pb[index + 2])) > 24) differing += 1;
    }
    return differing;
  }, [before.toString('base64'), after.toString('base64')]);
}

// Ink of a band (pixels darker than 400 in R+G+B) and its rightmost ink column: a line that wrapped loses most of
// its ink in the band and ends further left.
async function inkExtent(page: Page, shot: Buffer) {
  return page.evaluate(async data => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext('2d')!;
    context.drawImage(bitmap, 0, 0);
    const pixels = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
    let ink = 0;
    let right = -1;
    for (let index = 0; index < pixels.length; index += 4) {
      if (pixels[index] + pixels[index + 1] + pixels[index + 2] >= 400) continue;
      ink += 1;
      right = Math.max(right, (index / 4) % bitmap.width);
    }
    return { ink, right };
  }, shot.toString('base64'));
}

const previewLog = (page: Page) => page.evaluate(() => ((window as any).__fernworkTextEditPreviewLog || []) as any[]);

async function waitForPreviewOf(page: Page, text: string) {
  await expect.poll(async () => (await previewLog(page))
    .some(entry => entry.text === text && entry.supported && !entry.superseded && entry.paintedAt), { timeout: 30_000 }).toBe(true);
}

// Key → picture per draft of `route` (ms): when the worker drew it (or the reply came), from the request.
async function latencies(page: Page, route: string) {
  const log = await previewLog(page);
  const values = log.filter(entry => entry.supported && entry.route === route && entry.requestedAt != null)
    .map(entry => (entry.drawnAt ?? entry.receivedAt) - entry.requestedAt).filter(Number.isFinite).sort((a, b) => a - b);
  const at = (q: number) => values.length ? Math.round(values[Math.min(values.length - 1, Math.floor(q * values.length))]) : null;
  return { n: values.length, median: at(0.5), p95: at(0.95), max: values.length ? Math.round(values[values.length - 1]) : null };
}

async function zoomTo(page: Page, target: Locator, percent: number) {
  const level = page.locator('.oo-pdf-topbar, .oo-pdf-toolbar').getByRole('button', { name: /^\d+%$/ }).first();
  for (let step = 0; step < 40; step += 1) {
    if (Number(String(await level.textContent()).replace('%', '')) >= percent) break;
    await target.scrollIntoViewIfNeeded();
    const box = await target.boundingBox();
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -240);
    await page.keyboard.up('Control');
    await page.waitForTimeout(200);
  }
  await target.scrollIntoViewIfNeeded();
  await page.waitForTimeout(1200);
}

async function commitAndShoot(page: Page, clip: { x: number; y: number; width: number; height: number }) {
  const revision = await page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0);
  await page.keyboard.press('Control+Enter');
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0), { timeout: 60_000 })
    .toBeGreaterThan(revision);
  await expect(page.locator('canvas[data-text-edit-overlay]')).toHaveCount(0, { timeout: 30_000 });
  await page.waitForTimeout(1500);
  const shot = await page.screenshot({ clip, animations: 'disabled', caret: 'hide' });
  return shot;
}

test.describe('text frames drawn by PDFium while they are typed (PDF-A15 step 2b)', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('Enter in a source line: PDFium draws both lines, typed = committed, and the first line does not wrap', async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    const fixture = testInfo.outputPath('frames.pdf');
    writeFileSync(fixture, await simplePdf());
    await openFixture(page, fixture);
    const line = page.locator('.oo-pdf-textbox[data-source-text="Zweite Zeile Welt"]');
    await zoomTo(page, line, 200);
    await page.addStyleTag({ content: SHEET_ONLY_CSS });
    const box = (await line.boundingBox())!;
    const clip = { x: box.x - 16, y: box.y - 16, width: box.width * 1.5 + 32, height: box.height * 3 + 32 };
    // The source line's own band: after the commit it still holds the whole first line.
    const band = { x: box.x - 4, y: box.y - 4, width: box.width + 8, height: box.height + 8 };
    const sourceBand = await page.screenshot({ clip: band, animations: 'disabled', caret: 'hide' });
    await line.dblclick();
    await expect(page.locator('textarea[data-text-edit-renderer="pdfium"]')).toBeFocused({ timeout: 15_000 });
    await waitForPreviewOf(page, 'Zweite Zeile Welt');
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('und mehr', { delay: 60 });
    // Still the PDFium-drawn editor (no DOM fallback), and its picture is of both lines.
    await expect(page.locator('textarea[data-text-edit-renderer="pdfium"]')).toBeFocused();
    await waitForPreviewOf(page, 'Zweite Zeile Welt\nund mehr');
    await page.mouse.move(2, 2);
    await page.waitForTimeout(400);
    const typedShot = await page.screenshot({ clip, animations: 'disabled', caret: 'hide' });
    writeFileSync(testInfo.outputPath('typed.png'), typedShot);
    const committedShot = await commitAndShoot(page, clip);
    writeFileSync(testInfo.outputPath('committed.png'), committedShot);
    const committedBand = await page.screenshot({ clip: band, animations: 'disabled', caret: 'hide' });
    writeFileSync(testInfo.outputPath('band-before.png'), sourceBand);
    writeFileSync(testInfo.outputPath('band-after.png'), committedBand);
    const log = await previewLog(page);
    console.log(`[frames] routes ${JSON.stringify(log.filter(entry => entry.supported).map(entry => entry.route))}`);
    console.log(`[frames] unsupported ${JSON.stringify(log.filter(entry => !entry.supported).map(entry => entry.reason))}`);
    // The frame writes the first line where it was, in the same face: "Welt" did not move to the next line.
    const bandDiff = await differingPixels(page, sourceBand, committedBand);
    const typedDiff = await differingPixels(page, typedShot, committedShot);
    const [inkBefore, inkAfter] = [await inkExtent(page, sourceBand), await inkExtent(page, committedBand)];
    console.log(`[frames] band ${bandDiff} px (ink ${JSON.stringify(inkBefore)} → ${JSON.stringify(inkAfter)}), typed vs committed ${typedDiff} px, latency ${JSON.stringify(await latencies(page, 'frame'))}`);
    expect(inkAfter.ink).toBeGreaterThan(inkBefore.ink * 0.85);
    expect(inkAfter.right).toBeGreaterThan(inkBefore.right - 4);
    expect(typedDiff).toBe(0);
  });

  // enter-on-plan-line-typed-differs-from-committed (2026-12-06): Enter in a line of a tight paragraph, drawn by PDFium
  // (as in a CAD plan's table). While it is typed the line shows no tint, only its side edges; after the commit the box
  // of two lines lies over the next line. Neither the side edges nor the frame's hem are the sheet: typed = committed.
  test('Enter in a tight line: no tint while PDFium draws it, typed = committed', async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    const fixture = testInfo.outputPath('tight.pdf');
    writeFileSync(fixture, await tightPdf());
    await openFixture(page, fixture);
    const line = page.locator('.oo-pdf-textbox[data-source-text="Zweite enge Zeile Mitte"]');
    await zoomTo(page, line, 200);
    const box = (await line.boundingBox())!;
    const clip = { x: box.x - 16, y: box.y - 16, width: box.width * 1.4 + 32, height: box.height * 3 + 32 };
    await line.dblclick();
    const field = page.locator('textarea[data-text-edit-renderer="pdfium"]');
    await expect(field).toBeFocused({ timeout: 15_000 });
    await waitForPreviewOf(page, 'Zweite enge Zeile Mitte');
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('neu', { delay: 60 });
    await expect(field).toBeFocused();
    await waitForPreviewOf(page, 'Zweite enge Zeile Mitte\nneu');
    await page.mouse.move(2, 2);
    await page.waitForTimeout(400);
    // The line is tight (tinted when selected) and edited: side edges only, no tint over the paper and the glyphs.
    await expect(line).toHaveClass(/is-tint-frame/);
    await expect(line).toHaveClass(/is-tint-editing/);
    expect(await line.evaluate(node => getComputedStyle(node, '::before').backgroundColor), 'no tint layer while typed')
      .toMatch(/^rgba\(0, 0, 0, 0\)$|transparent/);
    const caretOff = await page.addStyleTag({ content: '[data-text-edit-renderer="pdfium-caret"] { display: none !important; }' });
    const edited = (await line.boundingBox())!;
    const inside = { x: edited.x + 2, y: edited.y + 1, width: edited.width - 4, height: edited.height - 2 };
    const tintShot = await page.screenshot({ clip: inside, animations: 'disabled', caret: 'hide' });
    writeFileSync(testInfo.outputPath('tight-typed-chrome.png'), tintShot);
    const bluish = await page.evaluate(async data => {
      const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = canvas.getContext('2d')!;
      context.drawImage(bitmap, 0, 0);
      const pixels = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
      let count = 0;
      for (let index = 0; index < pixels.length; index += 4) if (pixels[index + 2] - pixels[index] > 12) count += 1;
      return { count, of: pixels.length / 4 };
    }, tintShot.toString('base64'));
    expect(bluish.count, `tinted pixels in the typed line ${JSON.stringify(bluish)}`).toBe(0);
    await caretOff.evaluate(node => (node as Element).remove());
    await page.addStyleTag({ content: SHEET_ONLY_CSS });
    await page.waitForTimeout(200);
    const typedShot = await page.screenshot({ clip, animations: 'disabled', caret: 'hide' });
    writeFileSync(testInfo.outputPath('tight-typed.png'), typedShot);
    const committedShot = await commitAndShoot(page, clip);
    writeFileSync(testInfo.outputPath('tight-committed.png'), committedShot);
    const log = await previewLog(page);
    console.log(`[frames] tight routes ${JSON.stringify(log.filter(entry => entry.supported).map(entry => entry.route))}`);
    console.log(`[frames] tight unsupported ${JSON.stringify(log.filter(entry => !entry.supported).map(entry => entry.reason))}`);
    const typedDiff = await differingPixels(page, typedShot, committedShot);
    console.log(`[frames] tight typed vs committed ${typedDiff} px, bluish ${JSON.stringify(bluish)}`);
    expect(typedDiff).toBe(0);
  });

  test('typing in a frame: PDFium draws the frame while it is typed, typed = committed', async ({ page }, testInfo) => {
    test.setTimeout(240_000);
    const fixture = testInfo.outputPath('frames.pdf');
    writeFileSync(fixture, await simplePdf());
    await openFixture(page, fixture);
    const line = page.locator('.oo-pdf-textbox[data-source-text="Zweite Zeile Welt"]');
    await zoomTo(page, line, 200);
    await page.addStyleTag({ content: SHEET_ONLY_CSS });
    const box = (await line.boundingBox())!;
    const clip = { x: box.x - 16, y: box.y - 16, width: box.width * 1.5 + 32, height: box.height * 4 + 32 };
    // Make it a frame first (Enter, commit).
    await line.dblclick();
    await expect(page.locator('textarea[data-text-edit-renderer="pdfium"]')).toBeFocused({ timeout: 15_000 });
    await waitForPreviewOf(page, 'Zweite Zeile Welt');
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('und mehr', { delay: 40 });
    await waitForPreviewOf(page, 'Zweite Zeile Welt\nund mehr');
    await commitAndShoot(page, clip);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(500);
    // Now edit the frame: PDFium draws it (no DOM editor), and the open editor is the commit.
    await page.mouse.dblclick(box.x + box.width * 0.3, box.y + box.height * 0.5);
    const field = page.locator('textarea[data-text-edit-renderer="pdfium"]');
    await expect(field).toBeFocused({ timeout: 15_000 });
    await waitForPreviewOf(page, 'Zweite Zeile Welt\nund mehr');
    await field.evaluate(node => { const area = node as HTMLTextAreaElement; area.setSelectionRange(area.value.length, area.value.length); });
    await page.keyboard.type(' dazu', { delay: 60 });
    await waitForPreviewOf(page, 'Zweite Zeile Welt\nund mehr dazu');
    await page.mouse.move(2, 2);
    await page.waitForTimeout(400);
    const typedShot = await page.screenshot({ clip, animations: 'disabled', caret: 'hide' });
    writeFileSync(testInfo.outputPath('frame-typed.png'), typedShot);
    console.log(`[frames] debug ${JSON.stringify(await page.evaluate(() => {
      const log = (window as any).__fernworkTextEditPreviewLog || [];
      const last = log.filter((entry: any) => entry.supported && entry.rect).pop();
      const overlays = [...document.querySelectorAll('canvas[data-text-edit-overlay]')].map(node => {
        const box = node.getBoundingClientRect(); return [box.x, box.y, box.width, box.height, (node as HTMLCanvasElement).width]; });
      return { rect: last?.rect, scale: last?.scale, overlays };
    }))} clip ${JSON.stringify(clip)}`);
    const committedShot = await commitAndShoot(page, clip);
    writeFileSync(testInfo.outputPath('frame-committed.png'), committedShot);
    const log = await previewLog(page);
    console.log(`[frames] frame routes ${JSON.stringify(log.filter(entry => entry.supported).map(entry => entry.route))}`);
    console.log(`[frames] frame unsupported ${JSON.stringify(log.filter(entry => !entry.supported).map(entry => entry.reason))}`);
    const typedDiff = await differingPixels(page, typedShot, committedShot);
    console.log(`[frames] frame typed vs committed ${typedDiff} px, latency ${JSON.stringify(await latencies(page, 'frame'))}`);
    expect(typedDiff).toBe(0);
  });

  test('Ctrl+B on characters while editing: the styled frame goes on in PDFium, typed = committed', async ({ page }, testInfo) => {
    test.setTimeout(240_000);
    const fixture = testInfo.outputPath('frames.pdf');
    writeFileSync(fixture, await simplePdf());
    await openFixture(page, fixture, { miniToolbar: true });
    const line = page.locator('.oo-pdf-textbox[data-source-text="Erste Zeile Hallo"]');
    await zoomTo(page, line, 200);
    await page.addStyleTag({ content: SHEET_ONLY_CSS });
    const box = (await line.boundingBox())!;
    const clip = { x: box.x - 16, y: box.y - 16, width: box.width * 1.6 + 32, height: box.height + 32 };
    await line.dblclick();
    const field = page.locator('.oo-pdf-textbox textarea');
    await expect(field).toBeFocused({ timeout: 15_000 });
    await waitForPreviewOf(page, 'Erste Zeile Hallo');
    const revision = await page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0);
    await field.evaluate(node => { (node as HTMLTextAreaElement).focus(); (node as HTMLTextAreaElement).setSelectionRange(0, 5); });
    await page.waitForTimeout(400);
    await page.keyboard.press('Control+b');
    await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0), { timeout: 60_000 })
      .toBeGreaterThan(revision);
    await page.waitForTimeout(1500);
    const state = await page.evaluate(() => {
      const area = document.querySelector('.oo-pdf-textbox textarea') as HTMLTextAreaElement | null;
      return { open: !!area, renderer: area?.dataset.textEditRenderer || '', focused: document.activeElement === area,
        value: area?.value || '' };
    });
    console.log(`[frames] after Ctrl+B ${JSON.stringify(state)} log ${JSON.stringify((await previewLog(page)).slice(-6)
      .map(entry => ({ text: entry.text, supported: entry.supported, reason: entry.reason, route: entry.route })))}`);
    // The editor goes on, drawn by PDFium.
    if (!state.open) {
      await page.mouse.dblclick(box.x + box.width * 0.6, box.y + box.height * 0.5);
    }
    const pdfiumField = page.locator('textarea[data-text-edit-renderer="pdfium"]');
    await expect(pdfiumField).toBeFocused({ timeout: 15_000 });
    await pdfiumField.evaluate(node => { const area = node as HTMLTextAreaElement; area.setSelectionRange(area.value.length, area.value.length); });
    await page.keyboard.type(' neu', { delay: 60 });
    await waitForPreviewOf(page, 'Erste Zeile Hallo neu');
    await page.mouse.move(2, 2);
    await page.waitForTimeout(400);
    const typedShot = await page.screenshot({ clip, animations: 'disabled', caret: 'hide' });
    writeFileSync(testInfo.outputPath('rich-typed.png'), typedShot);
    const committedShot = await commitAndShoot(page, clip);
    writeFileSync(testInfo.outputPath('rich-committed.png'), committedShot);
    const log = await previewLog(page);
    console.log(`[frames] rich routes ${JSON.stringify(log.filter(entry => entry.supported).map(entry => entry.route))}`);
    console.log(`[frames] rich unsupported ${JSON.stringify(log.filter(entry => !entry.supported).map(entry => entry.reason))}`);
    const typedDiff = await differingPixels(page, typedShot, committedShot);
    console.log(`[frames] rich typed vs committed ${typedDiff} px, latency ${JSON.stringify(await latencies(page, 'frame'))}`);
    expect(typedDiff).toBe(0);
  });

  test('dense plan A: Enter in the title is drawn by PDFium, typed = committed, no wrap', { tag: '@private-slow' }, async ({ page }, testInfo) => {
    test.skip(!existsSync(DENSE_PLAN_A), MISSING_PRIVATE_PDF);
    test.setTimeout(900_000);
    await openFixture(page, DENSE_PLAN_A);
    const id = await page.locator(`.oo-pdf-textbox[data-source-text="${privateText('dense-plan-a', 'title')}"]`).first().getAttribute('data-source-id');
    const line = page.locator(`.oo-pdf-textbox[data-source-id="${id}"]`);
    await zoomTo(page, line, 200);
    await page.addStyleTag({ content: SHEET_ONLY_CSS });
    const box = (await line.boundingBox())!;
    const clip = { x: box.x - 16, y: box.y - 16, width: box.width * 1.4 + 32, height: box.height * 3 + 32 };
    const band = { x: box.x - 2, y: box.y - 2, width: box.width + 4, height: box.height + 4 };
    const sourceBand = await page.screenshot({ clip: band, animations: 'disabled', caret: 'hide' });
    await line.dblclick();
    await expect(page.locator('textarea[data-text-edit-renderer="pdfium"]')).toBeFocused({ timeout: 60_000 });
    await waitForPreviewOf(page, privateText('dense-plan-a', 'title'));
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Nord', { delay: 120 });
    await expect(page.locator('textarea[data-text-edit-renderer="pdfium"]')).toBeFocused();
    await waitForPreviewOf(page, `${privateText('dense-plan-a', 'title')}\nNord`);
    await page.mouse.move(2, 2);
    await page.waitForTimeout(600);
    const typedShot = await page.screenshot({ clip, animations: 'disabled', caret: 'hide' });
    writeFileSync(testInfo.outputPath('densePlanA-typed.png'), typedShot);
    const committedShot = await commitAndShoot(page, clip);
    writeFileSync(testInfo.outputPath('densePlanA-committed.png'), committedShot);
    const committedBand = await page.screenshot({ clip: band, animations: 'disabled', caret: 'hide' });
    writeFileSync(testInfo.outputPath('densePlanA-band-before.png'), sourceBand);
    writeFileSync(testInfo.outputPath('densePlanA-band-after.png'), committedBand);
    const log = (await previewLog(page)).filter(entry => entry.supported && entry.timing);
    const origin = await page.evaluate(() => performance.timeOrigin);
    console.log(`[frames] densePlanA ${JSON.stringify(log.map(entry => ({ route: entry.route, text: entry.text,
      ms: Math.round((entry.drawnAt ?? entry.receivedAt) - entry.requestedAt), worker: Math.round(entry.timing.totalMs),
      queue: Math.round(entry.timing.startedAtEpoch - origin - entry.requestedAt) })))}`);
    const bandDiff = await differingPixels(page, sourceBand, committedBand);
    const typedDiff = await differingPixels(page, typedShot, committedShot);
    const [inkBefore, inkAfter] = [await inkExtent(page, sourceBand), await inkExtent(page, committedBand)];
    // The frame sets the CAD label with its font's advances (the source's TJ spacing goes, as before this change):
    // a few pixels move, the words stay on the line.
    console.log(`[frames] densePlanA band ${bandDiff} px (ink ${JSON.stringify(inkBefore)} → ${JSON.stringify(inkAfter)}), typed vs committed ${typedDiff} px, latency ${JSON.stringify(await latencies(page, 'frame'))}`);
    expect(inkAfter.ink).toBeGreaterThan(inkBefore.ink * 0.85);
    expect(inkAfter.right).toBeGreaterThan(inkBefore.right - 4);
    expect(typedDiff).toBe(0);
  });

  // w16-leadin: Enter in the turned CAD label of CAD plan went back to the browser's editor after two keys (the
  // frame writer imported and parsed the 4683-object page per key, 150-410 ms each; the editor gives up after two keys
  // over 100 ms). Each key now takes the line's members from the copy's read-only page, the frame is built in the
  // font's kept import, and the frame route is prepared after the line's first picture.
  test('CAD plan: Enter in the turned label stays drawn by PDFium, typed = committed', { tag: '@private-slow' }, async ({ page }, testInfo) => {
    test.skip(!existsSync(CAD_PLAN), MISSING_PRIVATE_PDF);
    test.setTimeout(900_000);
    await openFixture(page, CAD_PLAN);
    const id = await page.locator('.oo-pdf-textbox[data-source-text^="788.70"]').first().getAttribute('data-source-id');
    const line = page.locator(`.oo-pdf-textbox[data-source-id="${id}"]`);
    await zoomTo(page, line, 300);
    await page.addStyleTag({ content: SHEET_ONLY_CSS });
    const box = (await line.boundingBox())!;
    const clip = { x: box.x - box.width * 2 - 16, y: box.y - 16, width: box.width * 5 + 32, height: box.height * 3 + 32 };
    await line.dblclick();
    const field = page.locator('textarea[data-text-edit-renderer="pdfium"]');
    await expect(field).toBeFocused({ timeout: 60_000 });
    const drawn = (pattern: RegExp) => expect.poll(async () => (await previewLog(page))
      .some(entry => pattern.test(String(entry.text ?? '')) && entry.supported && !entry.superseded), { timeout: 30_000 })
      .toBe(true).catch(async error => {
        console.log(`[frames] ght log ${JSON.stringify((await previewLog(page)).map(entry => [entry.text, entry.supported, entry.reason, entry.route]))}`);
        throw error;
      });
    await drawn(/^788\.70/u);
    // The line is open: what the frame route needs is prepared meanwhile (as a user reads before typing).
    await page.waitForTimeout(1500);
    // The double click selects the label's text; the caret goes behind it (End keeps the selection here).
    const sourceText = await field.inputValue();
    await field.evaluate(node => { const area = node as HTMLTextAreaElement; area.setSelectionRange(area.value.length, area.value.length); });
    await page.keyboard.press('Enter');
    await page.keyboard.type('Nord', { delay: 150 });
    await drawn(new RegExp(`^${sourceText.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}\\nNord$`, 'u'));
    const log = await previewLog(page);
    console.log(`[frames] ght log ${JSON.stringify(log.map(entry => [entry.text, entry.supported, entry.reason || '', entry.route || '',
      entry.timing ? Math.round(Number(entry.timing.writeMs || 0) + Number(entry.timing.renderMs || 0)) : null, entry.costMs ?? null]))}`);
    await expect(field).toBeFocused();
    const keys = log.filter(entry => entry.supported && entry.timing && /\n/u.test(String(entry.text)));
    console.log(`[frames] ght keys ${JSON.stringify(keys.map(entry => ({ text: entry.text, route: entry.route,
      cost: Math.round(Number(entry.timing.writeMs || 0) + Number(entry.timing.renderMs || 0)),
      ms: Math.round((entry.drawnAt ?? entry.receivedAt) - entry.requestedAt) })))}`);
    console.log(`[frames] ght unsupported ${JSON.stringify(log.filter(entry => !entry.supported).map(entry => entry.reason))}`);
    expect(log.filter(entry => !entry.supported).map(entry => entry.reason)).toEqual([]);
    expect(keys.map(entry => entry.route)).toContain('frame');
    await page.mouse.move(2, 2);
    await page.waitForTimeout(600);
    const typedShot = await page.screenshot({ clip, animations: 'disabled', caret: 'hide' });
    writeFileSync(testInfo.outputPath('ght-typed.png'), typedShot);
    const committedShot = await commitAndShoot(page, clip);
    writeFileSync(testInfo.outputPath('ght-committed.png'), committedShot);
    const typedDiff = await differingPixels(page, typedShot, committedShot);
    console.log(`[frames] ght typed vs committed ${typedDiff} px`);
    expect(typedDiff).toBe(0);
  });

  test('Form-local text (PDF-A15 step 2d): PDFium draws the line inside its Form while it is typed, typed = committed', async ({ page }, testInfo) => {
    test.setTimeout(240_000);
    const fixture = testInfo.outputPath('form-local.pdf');
    writeFileSync(fixture, await formLocalPdf());
    await openFixture(page, fixture);
    const line = page.locator('.oo-pdf-textbox[data-source-text="Form Zeile Hallo"]').first();
    await zoomTo(page, line, 200);
    await page.addStyleTag({ content: SHEET_ONLY_CSS });
    const box = (await line.boundingBox())!;
    const clip = { x: box.x - 16, y: box.y - 16, width: box.width * 1.5 + 32, height: box.height + 32 };
    await line.dblclick();
    const field = page.locator('textarea[data-text-edit-renderer="pdfium"]');
    await expect(field).toBeFocused({ timeout: 15_000 }).catch(async error => {
      console.log(`[frames] form open ${JSON.stringify((await previewLog(page)).map(entry => [entry.supported, entry.reason, entry.route]))}`);
      throw error;
    });
    await waitForPreviewOf(page, 'Form Zeile Hallo');
    await field.evaluate(node => { const area = node as HTMLTextAreaElement; area.setSelectionRange(area.value.length, area.value.length); });
    await page.keyboard.type(' Welt', { delay: 60 });
    await expect(field).toBeFocused();
    await waitForPreviewOf(page, 'Form Zeile Hallo Welt');
    await page.mouse.move(2, 2);
    await page.waitForTimeout(400);
    const typedShot = await page.screenshot({ clip, animations: 'disabled', caret: 'hide' });
    writeFileSync(testInfo.outputPath('form-typed.png'), typedShot);
    const committedShot = await commitAndShoot(page, clip);
    writeFileSync(testInfo.outputPath('form-committed.png'), committedShot);
    const log = await previewLog(page);
    console.log(`[frames] form routes ${JSON.stringify(log.filter(entry => entry.supported).map(entry => entry.route))}`);
    console.log(`[frames] form unsupported ${JSON.stringify(log.filter(entry => !entry.supported).map(entry => entry.reason))}`);
    const typedDiff = await differingPixels(page, typedShot, committedShot);
    console.log(`[frames] form typed vs committed ${typedDiff} px, latency ${JSON.stringify(await latencies(page, 'frame'))}`);
    console.log(`[frames] form timing ${JSON.stringify(log.filter(entry => entry.supported && entry.timing).map(entry => ({ text: entry.text,
      ms: Math.round((entry.drawnAt ?? entry.receivedAt) - entry.requestedAt), write: Math.round(entry.timing.writeMs),
      render: Math.round(entry.timing.renderMs), total: Math.round(entry.timing.totalMs) })))}`);
    expect(typedDiff).toBe(0);
    await expect(page.locator('.oo-pdf-textbox[data-current-text="Form Zeile Hallo Welt"]').first()).toBeAttached({ timeout: 30_000 });
  });

  test('a page with /Rotate (PDF-A15 step 2b\'): PDFium draws the line and its new paragraph, typed = committed', async ({ page }, testInfo) => {
    test.setTimeout(240_000);
    const fixture = testInfo.outputPath('turned-page.pdf');
    writeFileSync(fixture, await turnedPagePdf());
    await openFixture(page, fixture);
    const line = page.locator('.oo-pdf-textbox[data-source-text="Turned page line"]');
    await zoomTo(page, line, 200);
    await page.addStyleTag({ content: SHEET_ONLY_CSS });
    const box = (await line.boundingBox())!;
    // Turned 90°: the line runs down the screen, new lines go to the left.
    const clip = { x: box.x - box.width * 3 - 16, y: box.y - 16, width: box.width * 4 + 32, height: box.height * 1.6 + 32 };
    for (const [typed, expected] of [[' Nord', 'Turned page line Nord'], ['\nmehr', 'Turned page line Nord\nmehr']]) {
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await page.waitForTimeout(500);
      const current = (await line.boundingBox())!;
      await page.mouse.dblclick(current.x + current.width / 2, current.y + Math.min(current.height / 2, 20));
      const field = page.locator('textarea[data-text-edit-renderer="pdfium"]');
      await expect(field).toBeFocused({ timeout: 15_000 });
      await field.evaluate(node => { const area = node as HTMLTextAreaElement; area.setSelectionRange(area.value.length, area.value.length); });
      for (const part of typed.split(/(\n)/u)) {
        if (part === '\n') await page.keyboard.press('Enter');
        else if (part) await page.keyboard.type(part, { delay: 60 });
      }
      await waitForPreviewOf(page, expected);
      await page.mouse.move(2, 2);
      await page.waitForTimeout(400);
      const typedShot = await page.screenshot({ clip, animations: 'disabled', caret: 'hide' });
      writeFileSync(testInfo.outputPath(`turned-typed-${expected.length}.png`), typedShot);
      const committedShot = await commitAndShoot(page, clip);
      writeFileSync(testInfo.outputPath(`turned-committed-${expected.length}.png`), committedShot);
      const typedDiff = await differingPixels(page, typedShot, committedShot);
      console.log(`[frames] turned "${expected}" typed vs committed ${typedDiff} px`);
      expect(typedDiff).toBe(0);
    }
    const log = await previewLog(page);
    console.log(`[frames] turned routes ${JSON.stringify(log.filter(entry => entry.supported).map(entry => entry.route))}`);
    console.log(`[frames] turned unsupported ${JSON.stringify(log.filter(entry => !entry.supported).map(entry => entry.reason))}`);
  });
});
