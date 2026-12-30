import { test, expect, Page, Locator } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PDFDocument, PDFName, StandardFonts, degrees as degreesOf, pushGraphicsState, popGraphicsState,
  concatTransformationMatrix, drawObject } from 'pdf-lib';
import { chooseFont, clickAndDownload, openLayers, openPdfTools, uploadPdf, selectAllObjects } from './util';
import { tempo } from '../support/tempo';

// PDF-F1: the inline text editor against the page. The stand-in for the user's CAD plan label "Neubau Rampe": a
// non-embedded TrueType Arial (WinAnsi, as CAD exports write it), 6 pt, turned 301°, on a grey fill; next to it the
// same words horizontal on the same grey.
async function turnedArialLabelPdf({ text = 'Neubau Rampe', degrees = 301, grey = 0.85 } = {}) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([200, 160]);
  // Arial is metric-compatible with Helvetica: pdf-lib's Helvetica AFM gives the /Widths.
  const helvetica = await pdf.embedFont(StandardFonts.Helvetica);
  const widths: number[] = [];
  for (let code = 32; code <= 126; code += 1) widths.push(Math.round(helvetica.widthOfTextAtSize(String.fromCharCode(code), 1000)));
  const context = pdf.context;
  const descriptor = context.register(context.obj({
    Type: 'FontDescriptor', FontName: 'Arial', Flags: 32, FontBBox: [-665, -325, 2000, 1040],
    ItalicAngle: 0, Ascent: 905, Descent: -212, CapHeight: 716, StemV: 80,
  }));
  const font = context.register(context.obj({
    Type: 'Font', Subtype: 'TrueType', BaseFont: 'Arial', Encoding: 'WinAnsiEncoding',
    FirstChar: 32, LastChar: 126, Widths: widths, FontDescriptor: descriptor,
  }));
  const resources = page.node.Resources() || context.obj({});
  resources.set(PDFName.of('Font'), context.obj({ F1: font }));
  page.node.set(PDFName.of('Resources'), resources);
  const radians = degrees * Math.PI / 180;
  const [cos, sin] = [Math.cos(radians), Math.sin(radians)].map(value => value.toFixed(6));
  const minusSin = (-Math.sin(radians)).toFixed(6);
  const ops = [
    'q', `${grey} g`, '20 20 160 120 re f', 'Q',
    'BT', '/F1 6 Tf', '0 g', `${cos} ${sin} ${minusSin} ${cos} 80 110 Tm`, `(${text}) Tj`, 'ET',
    'BT', '/F1 6 Tf', '0 g', '1 0 0 1 110 40 Tm', `(${text}) Tj`, 'ET',
  ].join('\n');
  page.node.set(PDFName.of('Contents'), context.register(context.flateStream(ops)));
  return pdf.save({ useObjectStreams: false });
}

async function openFixture(page: Page, path: string, { pdfiumTextEdit = false } = {}) {
  await page.goto('/');
  await page.evaluate(flag => {
    try { localStorage.clear(); localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off');
      localStorage.setItem('oo-cookie-dismissed-v1', '1'); sessionStorage.clear();
      // PDFium draws the line while it is typed (the default); `dom` is the DOM editor (also `?textEditRenderer=dom`).
      localStorage.setItem('oo-pdf-text-edit-renderer', flag ? 'pdfium' : 'dom'); } catch {}
  }, pdfiumTextEdit);
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.status || ''), { timeout: 120_000 }).toBe('open');
  await selectAllObjects(page);
  await page.evaluate(() => document.querySelectorAll('.toast, .oo-consent-notice').forEach(node => node.remove()));
}

// Share of differing pixels (any channel > 24) among the pixels that carry ink in either picture.
async function inkDifference(page: Page, before: Buffer, after: Buffer) {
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
    let ink = 0;
    let differing = 0;
    for (let index = 0; index < pa.length; index += 4) {
      const dark = (data: Uint8ClampedArray) => data[index] + data[index + 1] + data[index + 2] < 400;
      if (dark(pa) || dark(pb)) ink += 1;
      if (Math.max(Math.abs(pa[index] - pb[index]), Math.abs(pa[index + 1] - pb[index + 1]), Math.abs(pa[index + 2] - pb[index + 2])) > 24) differing += 1;
    }
    return ink ? differing / ink : 0;
  }, [before.toString('base64'), after.toString('base64')]);
}

// Only the page and the text drawn on it: no frame, handles, caret or selection (as run-text-fidelity.mjs).
const TEXT_ONLY_CSS = `
.oo-pdf-resize, .oo-pdf-rotate-handle, .oo-pdf-mini-toolbar, [role="tooltip"], .oo-pdf-hit-cycle-hint, .oo-pdf-stack-chip, .oo-pdf-mini-stat { visibility: hidden !important; }
.oo-pdf-textbox, .oo-pdf-textbox:hover, .oo-pdf-textbox.is-selected, [data-selection-key].is-overlap-candidate {
  outline: none !important; box-shadow: none !important; border-color: transparent !important; background-color: transparent !important; }
.oo-pdf-textbox.is-selected::before { display: none !important; }
.oo-pdf-oriented-hit-surface { opacity: 0 !important; }
.oo-pdf-textbox textarea { border-color: transparent !important; caret-color: transparent !important; box-shadow: none !important; }
.oo-pdf-positioned-caret, .oo-pdf-positioned-selection { display: none !important; }
`;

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

test.describe('inline text editor against the page (PDF-F1)', () => {
  test('a turned Arial label opens at its own width and on its own background', async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const fixture = testInfo.outputPath('turned-arial-label.pdf');
    writeFileSync(fixture, await turnedArialLabelPdf());
    await openFixture(page, fixture);
    const label = page.locator('.oo-pdf-textbox.has-oriented-hit-surface[data-source-text="Neubau Rampe"]');
    await zoomTo(page, label, 400);
    await label.dblclick();
    const editor = page.locator('.oo-pdf-textbox.is-oriented-editing textarea');
    await expect(editor).toBeFocused({ timeout: 15_000 });
    const facts = await editor.evaluate(node => {
      const style = getComputedStyle(node);
      return { fontSize: parseFloat(style.fontSize), letterSpacing: parseFloat(style.letterSpacing) || 0, background: style.backgroundColor };
    });
    // Liberation Sans has Arial's advances: the run needs no squeezing. Before the fix the target was the turned
    // label's page-aligned box, which is much narrower than the line, and the glyphs were pushed together by the
    // clamp (-0.12 em per gap).
    expect(Math.abs(facts.letterSpacing) / facts.fontSize).toBeLessThan(0.02);
    // The label sits on grey (0.85 = 217); the editor must not put a white box over it.
    const channels = (facts.background.match(/[\d.]+/g) || []).slice(0, 3).map(Number);
    expect(channels.length).toBe(3);
    for (const channel of channels) expect(Math.abs(channel - 217)).toBeLessThanOrEqual(6);
  });

  test('the horizontal twin keeps its width in the editor too', async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const fixture = testInfo.outputPath('turned-arial-label.pdf');
    writeFileSync(fixture, await turnedArialLabelPdf());
    await openFixture(page, fixture);
    const line = page.locator('.oo-pdf-textbox:not(.has-oriented-hit-surface)[data-source-text="Neubau Rampe"]');
    await zoomTo(page, line, 400);
    await line.dblclick();
    const editor = line.locator('textarea');
    await expect(editor).toBeFocused({ timeout: 15_000 });
    const facts = await editor.evaluate(node => {
      const style = getComputedStyle(node);
      return { fontSize: parseFloat(style.fontSize), letterSpacing: parseFloat(style.letterSpacing) || 0 };
    });
    expect(Math.abs(facts.letterSpacing) / facts.fontSize).toBeLessThan(0.02);
  });

  test('prototype "one renderer": PDFium draws the turned label while it is edited (flag textEditRenderer=pdfium)', async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const fixture = testInfo.outputPath('turned-arial-label.pdf');
    writeFileSync(fixture, await turnedArialLabelPdf());
    await openFixture(page, fixture, { pdfiumTextEdit: true });
    const label = page.locator('.oo-pdf-textbox.has-oriented-hit-surface[data-source-text="Neubau Rampe"]');
    await zoomTo(page, label, 400);
    await page.addStyleTag({ content: TEXT_ONLY_CSS });
    const box = (await label.boundingBox())!;
    const clip = { x: box.x - 12, y: box.y - 12, width: box.width + 24, height: box.height + 24 };
    await page.mouse.move(2, 2);
    const pageShot = await page.screenshot({ clip, animations: 'disabled', caret: 'hide' });
    await label.dblclick();
    const editor = page.locator('textarea[data-text-edit-renderer="pdfium"]');
    await expect(editor).toBeFocused({ timeout: 15_000 });
    await expect.poll(() => page.evaluate(() => ((window as any).__fernworkTextEditPreviewLog || [])
      .filter((entry: any) => entry.supported && entry.paintedAt).length), { timeout: 20_000 }).toBeGreaterThan(0);
    await page.mouse.move(2, 2);
    const editorShot = await page.screenshot({ clip, animations: 'disabled', caret: 'hide' });
    // The open editor is the page itself: no other font, no box, no shift.
    expect(await inkDifference(page, pageShot, editorShot)).toBeLessThan(0.01);
    expect(await editor.evaluate(node => getComputedStyle(node).color)).toBe('rgba(0, 0, 0, 0)');
    await page.keyboard.press('End');
    await page.keyboard.type('X');
    await expect.poll(() => page.evaluate(() => ((window as any).__fernworkTextEditPreviewLog || [])
      .some((entry: any) => entry.text === 'Neubau RampeX' && entry.supported && entry.paintedAt)), { timeout: 20_000 }).toBe(true);
    await expect(page.locator('[data-text-edit-renderer="pdfium"] canvas').first()).toBeVisible();
  });

});

// ---- PDF-F1 step 1/2: the preview runs the commit's own writer, drawn by the worker ----------------------------------

// A Word export's line (test/fixtures/generate-text-edit-renderer-fixture.py): an embedded TrueType subset named like
// Times New Roman, kerned with TJ, without digits.
const WORD_LINE = 'Gerechtigkeit und Frieden in der Welt';
function wordLikeFixture(testInfo: { outputPath: (name: string) => string }) {
  const path = testInfo.outputPath('pdf-text-edit-renderer.pdf');
  writeFileSync(path, Buffer.from(readFileSync(resolve('test/fixtures/pdf-text-edit-renderer.pdf.base64'), 'utf8'), 'base64'));
  return path;
}

// A CAD label with horizontal scaling (Tz 66.632 %, as the CAD plan's), Helvetica 20 pt.
async function scaledLabelPdf() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([240, 120]);
  const helvetica = await pdf.embedFont(StandardFonts.Helvetica);
  const resources = page.node.Resources() || pdf.context.obj({});
  resources.set(PDFName.of('Font'), pdf.context.obj({ F1: helvetica.ref }));
  page.node.set(PDFName.of('Resources'), resources);
  const ops = ['BT', '/F1 20 Tf', '66.632 Tz', '0 g', '1 0 0 1 40 50 Tm', '(788.70) Tj', 'ET'].join('\n');
  page.node.set(PDFName.of('Contents'), pdf.context.register(pdf.context.flateStream(ops)));
  return pdf.save({ useObjectStreams: false });
}

// Pixels that differ by more than 24 in any channel (any pixel, not only ink).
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

const previewLog = (page: Page) => page.evaluate(() => ((window as any).__fernworkTextEditPreviewLog || []) as any[]);

// Changes the worker's preview replies on their way to the editor: what a key cost (including rendering, excluding the proof),
// and whether the caret's places come with the picture.
async function adjustPreviewReplies(page: Page, options: { costMs: number; dropCaret?: boolean }) {
  await page.addInitScript(({ costMs, dropCaret }) => {
    const add = Worker.prototype.addEventListener;
    const change = (value: any, depth = 0): void => {
      if (!value || typeof value !== 'object' || depth > 3) return;
      if (value.timing && 'writeMs' in value.timing && 'renderMs' in value.timing) {
        // The editor measures write + render - proof. A real slow proof or render
        // must not choose which of the two test cases we exercise.
        value.timing.writeMs = costMs;
        value.timing.renderMs = 0;
        value.timing.proofMs = 0;
        if (dropCaret) value.caret = null;
      }
      for (const key of ['result', 'value', 'payload', 'data']) change(value[key], depth + 1);
    };
    Worker.prototype.addEventListener = function (this: Worker, type: string, listener: any, listenerOptions?: any) {
      return add.call(this, type, type === 'message'
        ? (event: MessageEvent) => { change(event.data); return listener.call(this, event); } : listener, listenerOptions);
    } as any;
  }, { costMs: options.costMs, dropCaret: options.dropCaret === true });
}

async function waitForPreviewOf(page: Page, text: string) {
  await expect.poll(async () => (await previewLog(page))
    .some(entry => entry.text === text && entry.supported && !entry.superseded && entry.paintedAt), { timeout: 30_000 }).toBe(true);
}

// Types `typed` at the end of the line, photographs the open editor, commits, waits until the committed page itself
// is on screen (the preview overlays are gone) and photographs again.
async function typedAgainstCommitted(page: Page, line: Locator, sourceText: string, typed: string,
  testInfo: { outputPath: (name: string) => string }) {
  // Only the sheet: a toast (the font substitution notice) must not cover the committed line.
  await page.addStyleTag({ content: `${TEXT_ONLY_CSS}
body * { visibility: hidden !important; }
.oo-pdf-sheet, .oo-pdf-sheet * { visibility: visible !important; }
.oo-pdf-sheet .oo-pdf-mini-toolbar, .oo-pdf-sheet .oo-pdf-mini-toolbar *, .oo-pdf-sheet .oo-pdf-resize,
.oo-pdf-sheet .oo-pdf-rotate-handle, .oo-pdf-sheet [role="tooltip"], .oo-pdf-sheet [role="tooltip"] *,
.oo-pdf-sheet .oo-pdf-text-overflow-warning, .oo-pdf-sheet .oo-pdf-text-overflow-warning * { visibility: hidden !important; }` });
  const box = (await line.boundingBox())!;
  const clip = { x: box.x - 12, y: box.y - 12, width: box.width * 1.6 + 24, height: box.height + 24 };
  await line.dblclick();
  const editor = page.locator('textarea[data-text-edit-renderer="pdfium"]');
  await expect(editor).toBeFocused({ timeout: 15_000 });
  await waitForPreviewOf(page, sourceText);
  await page.keyboard.press('End');
  await page.keyboard.type(typed, { delay: 60 });
  await waitForPreviewOf(page, sourceText + typed);
  await page.mouse.move(2, 2);
  await page.waitForTimeout(400);
  const typedShot = await page.screenshot({ clip, animations: 'disabled', caret: 'hide' });
  const revision = await page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0);
  await page.keyboard.press('Control+Enter');
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0), { timeout: 60_000 })
    .toBeGreaterThan(revision);
  // The last preview stays until the committed page has painted; only then is the page itself on screen.
  await expect(page.locator('canvas[data-text-edit-overlay]')).toHaveCount(0, { timeout: 30_000 });
  await page.waitForTimeout(1500);
  const committedShot = await page.screenshot({ clip, animations: 'disabled', caret: 'hide' });
  writeFileSync(testInfo.outputPath('typed.png'), typedShot);
  writeFileSync(testInfo.outputPath('committed.png'), committedShot);
  return { typedShot, committedShot, log: await previewLog(page) };
}

/** The saved file holds the line once, as Poppler reads it. */
async function expectSavedText(page: Page, text: string) {
  // typedAgainstCommitted shows the sheet alone.
  await page.addStyleTag({ content: 'body button[aria-label="Save PDF"], body button[aria-label="Save PDF"] * { visibility: visible !important; }' });
  const saved = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).first().click(), 'one-renderer-saved');
  const lines = execFileSync('pdftotext', ['-layout', saved.path, '-'], { encoding: 'utf8' }).replace(/[ \t]+/gu, ' ');
  expect(lines.split(text).length - 1, `"${text}" once in the saved file`).toBe(1);
}

test.describe('inline text editor drawn by PDFium: preview = commit (PDF-F1 step 1/2)', () => {
  test('a slow preview keeps the next line below the first and shows the committed frame after typing stops', async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    await adjustPreviewReplies(page, { costMs: 350 });
    await openFixture(page, wordLikeFixture(testInfo), { pdfiumTextEdit: true });
    const line = page.locator(`.oo-pdf-textbox[data-source-text="${WORD_LINE}"]`);
    await zoomTo(page, line, 200);
    await page.addStyleTag({ content: TEXT_ONLY_CSS });
    const box = (await line.boundingBox())!;
    const clip = { x: box.x - 4, y: box.y - 4, width: box.width + 8, height: box.height * 3 };
    await line.dblclick();
    await waitForPreviewOf(page, WORD_LINE);
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await previewLog(page)).some(entry => entry.reason === 'slow')).toBe(true);
    await page.keyboard.type('Frieden');
    const field = line.locator('textarea');
    await expect(field).toBeFocused();
    await expect(field).toHaveValue(`${WORD_LINE}\nFrieden`);
    await expect(field).not.toHaveAttribute('data-positioned-text', 'true');
    await waitForPreviewOf(page, `${WORD_LINE}\nFrieden`);
    await page.mouse.move(2, 2);
    const typed = await page.screenshot({ clip, animations: 'disabled', caret: 'hide' });
    const revision = await page.evaluate(() => (window as any).__fernworkPdfSession.revision);
    await page.keyboard.press('Control+Enter');
    await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession.revision)).toBeGreaterThan(revision);
    await expect(page.locator('canvas[data-text-edit-overlay]')).toHaveCount(0);
    const committed = await page.screenshot({ clip, animations: 'disabled', caret: 'hide' });
    expect(await differingPixels(page, typed, committed)).toBe(0);
  });

  test('after a slow frame has caught up, the next key stays visible and a composition can finish before the next frame', async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    await adjustPreviewReplies(page, { costMs: 350 });
    await openFixture(page, wordLikeFixture(testInfo), { pdfiumTextEdit: true });
    const line = page.locator(`.oo-pdf-textbox[data-source-text="${WORD_LINE}"]`);
    await zoomTo(page, line, 200);
    await line.dblclick();
    await waitForPreviewOf(page, WORD_LINE);
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await previewLog(page)).some(entry => entry.reason === 'slow')).toBe(true);
    await page.keyboard.type('Neu');
    const text = `${WORD_LINE}\nNeu`;
    await waitForPreviewOf(page, text);
    const field = line.locator('textarea');
    await expect(field).toHaveAttribute('data-text-edit-renderer', 'pdfium');
    // Keep the worker from drawing the new letter. The field must already show it.
    await page.evaluate(() => {
      const send = Worker.prototype.postMessage;
      const held: (() => void)[] = [];
      Worker.prototype.postMessage = function (message: any, transfer?: any) {
        if (message?.type === 'textEditPreview' && message.payload?.op === 'render') {
          held.push(() => send.call(this, message, transfer));
        } else send.call(this, message, transfer);
      };
      (window as any).releaseDrafts = () => { Worker.prototype.postMessage = send; held.forEach(deliver => deliver()); };
    });
    await page.keyboard.type('e');
    await expect(field).toHaveValue(text + 'e');
    const visible = () => field.evaluate(node => {
      const style = getComputedStyle(node);
      return style.opacity !== '0' && !/^(transparent|rgba\(.*?, 0\))$/.test(style.color);
    });
    await expect.poll(visible).toBe(true);
    await page.evaluate(() => (window as any).releaseDrafts());
    await waitForPreviewOf(page, text + 'e');

    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.imeSetComposition', { text: ' Ze', selectionStart: 3, selectionEnd: 3 });
    await expect(field).toHaveValue(text + 'e Ze');
    await page.waitForTimeout(600); // longer than the pause that normally starts another preview
    expect(await visible()).toBe(true);
    await expect(page.locator('canvas[data-text-edit-overlay]')).toHaveCount(0);
    await cdp.send('Input.insertText', { text: ' Zeile' });
    await waitForPreviewOf(page, text + 'e Zeile');
    await expect(field).toHaveAttribute('data-text-edit-renderer', 'pdfium');
    await expect(field).toBeFocused();
  });

  test('letters typed into a kerned subset line: what the editor shows is what the commit writes, 0 pixels', async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    await openFixture(page, wordLikeFixture(testInfo), { pdfiumTextEdit: true });
    const line = page.locator(`.oo-pdf-textbox[data-source-text="${WORD_LINE}"]`);
    await zoomTo(page, line, 300);
    const { typedShot, committedShot, log } = await typedAgainstCommitted(page, line, WORD_LINE, ' Frieden', testInfo);
    // The commit keeps the kerned words where they are and writes the new ones in the subset (positioned pieces).
    expect(await differingPixels(page, typedShot, committedShot)).toBe(0);
    expect(log.filter(entry => entry.supported && entry.route).map(entry => entry.route)).toContain('replaced');
  });

  test('digits the subset lacks: what the editor shows is what the commit writes, 0 pixels', async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    await openFixture(page, wordLikeFixture(testInfo), { pdfiumTextEdit: true });
    const line = page.locator(`.oo-pdf-textbox[data-source-text="${WORD_LINE}"]`);
    await zoomTo(page, line, 300);
    const before = await page.screenshot({ animations: 'disabled', caret: 'hide' });
    const { typedShot, committedShot } = await typedAgainstCommitted(page, line, WORD_LINE, ' 2026', testInfo);
    expect(await differingPixels(page, typedShot, committedShot)).toBe(0);
    expect(await differingPixels(page, before, await page.screenshot({ animations: 'disabled', caret: 'hide' })), 'the digits are painted').toBeGreaterThan(200);
    await expectSavedText(page, `${WORD_LINE} 2026`);
  });


  test('a line with completed digits opened again: the next edit shows what the commit writes, 0 pixels', async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    await openFixture(page, wordLikeFixture(testInfo), { pdfiumTextEdit: true });
    const line = page.locator(`.oo-pdf-textbox[data-source-text="${WORD_LINE}"]`);
    await zoomTo(page, line, 300);
    await typedAgainstCommitted(page, line, WORD_LINE, ' 2026', testInfo);
    const text = WORD_LINE + ' 2026';
    const changed = page.locator(`.oo-pdf-textbox[data-current-text="${text}"]`);
    await expect(changed).toBeVisible();
    await page.evaluate(() => { (window as any).__fernworkTextEditPreviewLog = []; });
    const second = await typedAgainstCommitted(page, changed, text, '7', testInfo);
    const pixels = await differingPixels(page, second.typedShot, second.committedShot);
    console.log('reopened ink', pixels, second.log.map(item => item.route || item.reason));
    expect(pixels).toBe(0);
    await expectSavedText(page, `${text}7`);
  });

  // The field may need more room than the selection. Compare the actual handle centres in page coordinates.
  for (const suffix of ['t', '6']) {
    test(`corner handles stay on the line through its first commit (${suffix})`, async ({ page }, testInfo) => {
      test.setTimeout(120_000);
      await openFixture(page, wordLikeFixture(testInfo), { pdfiumTextEdit: true });
      const line = page.locator(`.oo-pdf-textbox[data-source-text="${WORD_LINE}"]`);
      await zoomTo(page, line, 200);
      const corners = async (stage: string) => {
        const selected = page.locator('.oo-pdf-textbox.is-selected');
        const rect = await selected.evaluate(node => {
          const sheet = node.closest('.oo-pdf-sheet')!.getBoundingClientRect();
          return ['nw', 'se'].flatMap(which => {
            const r = node.querySelector(`:scope > .oo-pdf-resize.${which}`)!.getBoundingClientRect();
            if (!r.width || !r.height) throw new Error('invisible handle');
            return [r.left + r.width / 2 - sheet.left, r.top + r.height / 2 - sheet.top];
          });
        });
        const box = (await selected.boundingBox())!;
        await page.screenshot({ path: testInfo.outputPath(stage + '.png'), caret: 'hide',
          clip: { x: box.x - 24, y: box.y - 24, width: box.width + 48, height: box.height + 48 } });
        return rect;
      };
      await line.click();
      await page.mouse.move(2, 2);
      // A native move and snapping use the baseline rectangle. Only the handles use the ink.
      const nativeRect = () => line.evaluate(node => {
        const sheet = node.closest('.oo-pdf-sheet')!.getBoundingClientRect();
        const r = node.getBoundingClientRect();
        return [r.left - sheet.left, r.top - sheet.top, r.width, r.height];
      });
      const hit = await nativeRect();
      const before = await corners('selected');
      await line.dblclick();
      await waitForPreviewOf(page, WORD_LINE);
      await page.mouse.move(2, 2);
      const opened = await corners('open');
      expect(await nativeRect()).toEqual(hit);
      await page.keyboard.press('End');
      await page.keyboard.type(suffix);
      await waitForPreviewOf(page, WORD_LINE + suffix);
      const typed = await corners('typed');
      const revision = () => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0);
      const initial = await revision();
      await page.keyboard.press('Escape');
      await expect.poll(revision, { timeout: 60_000 }).toBeGreaterThan(initial);
      await expect(page.locator('canvas[data-text-edit-overlay]')).toHaveCount(0, { timeout: 30_000 });
      await expect(page.locator('.oo-pdf-textbox.is-selected')).toHaveAttribute('data-current-text', WORD_LINE + suffix);
      const committed = await corners('committed');
      const diff = (a: number[], b: number[]) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));
      const log = await previewLog(page);
      const info = JSON.stringify({ before, opened, typed, committed, routes: log.map(row => row.route) });
      console.log('corners', info);
      expect(typed[2], info).toBeGreaterThan(opened[2]);
      expect.soft(diff(before, opened), info).toBeLessThanOrEqual(0.5);
      expect(diff(typed, committed), info).toBeLessThanOrEqual(0.5);
    });
  }

  // interne Notiz caret-missing-substitute-font: a character the line's font does not have (a subset font holds only the
  // used ones), and a row above in the same box: no caret at all until the line was opened again.
  const openNearbyRow = async (page: Page, testInfo: { outputPath: (name: string) => string }) => {
    const file = wordLikeFixture(testInfo);
    const doc = await PDFDocument.load(readFileSync(file));
    doc.getPage(0).drawText('Nearby line', { x: 80, y: 735, size: 12 });
    writeFileSync(file, await doc.save());
    await openFixture(page, file, { pdfiumTextEdit: true });
    const line = page.locator(`.oo-pdf-textbox[data-source-text="${WORD_LINE}"]`);
    await zoomTo(page, line, 200);
    await line.dblclick();
    await waitForPreviewOf(page, WORD_LINE);
    await page.keyboard.press('End');
    return line;
  };
  // Types "7", which the font does not have, and waits for PDFium's picture of it. A page that took over 50 ms to load when
  // the line was opened gets the browser's text instead (`substitute-slow-page`): open the line again, which measures
  // anew. A machine that stays that slow has not measured this way; the test says so instead of turning red.
  const typeMissingDigit = async (page: Page, line: Locator) => {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const since = (await previewLog(page)).length;
      await page.keyboard.type('7');
      let state = '';
      await expect.poll(async () => {
        const log = (await previewLog(page)).slice(since).filter(entry => !entry.look && !entry.committedPicture);
        if (log.some(entry => entry.supported === false && entry.reason === 'substitute-slow-page')) state = 'given up';
        else if (log.some(entry => entry.text === `${WORD_LINE}7` && entry.supported && !entry.superseded && entry.paintedAt)) state = 'drawn';
        return state;
      }, { timeout: 30_000, message: 'the missing digit is drawn or given up' }).not.toBe('');
      if (state === 'drawn') return;
      await page.keyboard.press('Backspace');
      await page.keyboard.press('Escape');
      await expect(line.locator('textarea')).toHaveCount(0);
      const opened = (await previewLog(page)).length;
      await line.dblclick();
      await expect.poll(async () => (await previewLog(page)).slice(opened).some(entry => entry.supported && entry.paintedAt), { timeout: 30_000 }).toBe(true);
      await page.keyboard.press('End');
    }
    test.skip(true, 'not measured: the page took over 50 ms to load in five openings, PDFium does not draw a substitute font then');
  };

  test('characters missing in the font keep the caret: typing, spaces, arrows, selection, Backspace', async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    await adjustPreviewReplies(page, { costMs: 0 });
    const line = await openNearbyRow(page, testInfo);
    const mark = () => page.evaluate(() => {
      const shape = document.querySelector('[data-text-edit-renderer="pdfium-caret"]')?.firstElementChild;
      const box = shape?.getBoundingClientRect();
      return box ? { kind: shape!.localName, x: box.x, width: box.width } : null;
    });
    // The caret once the picture of `text` is up and the mark has followed the keys (`kind`, and moved past `from`).
    const caretAfter = async (what: string, kind: 'polyline' | 'polygon', moved: (x: number) => boolean) => {
      await expect.poll(async () => { const now = await mark(); return !!now && now.kind === kind && moved(now.x); },
        { timeout: 20_000, message: what }).toBe(true);
      return (await mark())!;
    };
    const type = async (text: string, whole: string) => { await page.keyboard.type(text); await waitForPreviewOf(page, whole); };
    const start = (await mark())!.x;
    await typeMissingDigit(page, line);
    const digit = await caretAfter('after the missing character', 'polyline', x => x > start + 2);
    await type(' ', `${WORD_LINE}7 `);
    const space = await caretAfter('after a space at the end', 'polyline', x => x > digit.x + 1);
    await type('ß', `${WORD_LINE}7 ß`);
    const end = await caretAfter('after a second missing character', 'polyline', x => x > space.x + 2);
    await page.keyboard.press('ArrowLeft');
    const inside = await caretAfter('between the space and the last character', 'polyline', x => x < end.x - 2);
    expect(Math.abs(inside.x - space.x), 'where the space ended').toBeLessThan(3);
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    await caretAfter('before the missing character', 'polyline', x => Math.abs(x - start) < 3);
    await page.keyboard.press('Shift+ArrowRight');
    const selection = await caretAfter('the missing character selected', 'polygon', () => true);
    expect(selection.width).toBeGreaterThan(2);
    await page.keyboard.press('Backspace');
    await waitForPreviewOf(page, `${WORD_LINE} ß`);
    await caretAfter('after deleting it', 'polyline', x => Math.abs(x - start) < 3);
    await page.keyboard.press('Home');
    await caretAfter('at the start of the line', 'polyline', x => x < start - 100);
  });

  test('a picture without places for the caret: the field shows its own caret and selection', async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    await adjustPreviewReplies(page, { costMs: 0, dropCaret: true });
    const line = await openNearbyRow(page, testInfo);
    await typeMissingDigit(page, line);
    const field = line.locator('textarea');
    await expect(field).toHaveAttribute('data-text-edit-renderer', 'pdfium');
    await expect(field).toHaveAttribute('data-own-caret', 'true');
    expect(await field.evaluate(node => getComputedStyle(node).caretColor)).toMatch(/^rgb\(/);
    expect(await field.evaluate(node => getComputedStyle(node, '::selection').backgroundColor)).not.toMatch(/^rgba\(.*, 0\)$|^transparent$/);
  });

  // On a slow machine the editor gives PDFium up for an edit (two keys in a row over 300 ms, `reason: 'slow'`) and shows the
  // browser's text (interne Notiz text-preview-gives-up-when-slow). Both ways must show the text and the caret and
  // save the same line. The reported cost of a key is set, so the machine's load does not choose the way: nothing for
  // PDFium's picture, 350 ms for the browser's text. The first case takes the browser's text only when the editor
  // itself logged that it was too slow (the page's loading time counts too).
  for (const slow of [false, true]) {
    test(`a nearby row does not hide the caret on a reopened shaped line${slow ? ', PDFium given up as too slow' : ''}`, async ({ page }, testInfo) => {
      test.setTimeout(120_000);
      await adjustPreviewReplies(page, { costMs: slow ? 350 : 0 });
      const file = wordLikeFixture(testInfo);
      const doc = await PDFDocument.load(readFileSync(file));
      // The row above shares the horizontal range and sits within the frame reader's search margin.
      doc.getPage(0).drawText('Nearby line', { x: 80, y: 735, size: 12 });
      writeFileSync(file, await doc.save());
      await openFixture(page, file, { pdfiumTextEdit: true });
      const line = page.locator(`.oo-pdf-textbox[data-source-text="${WORD_LINE}"]`);
      await zoomTo(page, line, 200);

      // Waits until the text is on screen, and returns the way it got there in this edit (log entries from `since` on).
      const shown = async (text: string, since: number, opening = false) => {
        let way = '';
        await expect.poll(async () => {
          const log = (await previewLog(page)).slice(since).filter(entry => !entry.look && !entry.committedPicture);
          if (log.some(entry => entry.supported === false && /slow/.test(entry.reason || ''))) way = 'browser';
          // Forced: the picture of the opened line and of the first key still come, the second slow key gives PDFium up.
          else if ((!slow || opening) && log.some(entry => entry.text === text && entry.supported && !entry.superseded && entry.paintedAt)) way = 'pdfium';
          return way;
        }, { timeout: 30_000, message: `"${text}" on screen` }).not.toBe('');
        return way as 'pdfium' | 'browser';
      };
      // The caret the user sees: drawn over PDFium's picture, drawn with the browser's glyphs, or the field's own.
      const caretAt = async (text: string, way: 'pdfium' | 'browser') => {
        const read = () => page.evaluate(() => {
          const field = document.activeElement as HTMLTextAreaElement;
          const visible = (color: string) => !/^rgba\(.*, 0\)$|^transparent$/.test(color);
          const over = document.querySelector('[data-text-edit-renderer="pdfium-caret"] polyline.oo-pdf-positioned-caret');
          const own = document.querySelector('.oo-pdf-positioned-text line.oo-pdf-positioned-caret');
          const drawn = over || own;
          const style = getComputedStyle(field);
          const glyphs = [...document.querySelectorAll('.oo-pdf-positioned-text text')].map(node => node.textContent).join('');
          let x = drawn?.getBoundingClientRect().x ?? 0;
          let y = drawn?.getBoundingClientRect().y ?? 0;
          let seen = drawn ? visible(getComputedStyle(drawn).stroke) && getComputedStyle(drawn).visibility === 'visible' : false;
          if (!drawn && field.tagName === 'TEXTAREA') {
            // The browser's own caret has no box: the end of the text before it, in the field's font.
            const context = document.createElement('canvas').getContext('2d')!;
            context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
            x = field.getBoundingClientRect().x + context.measureText(field.value.slice(0, field.selectionStart)).width;
            y = field.getBoundingClientRect().y;
            seen = visible(style.caretColor) && field.selectionStart === field.selectionEnd;
          }
          const text = own || glyphs ? glyphs : visible(style.color) ? field.value : '';
          return { x, y, seen, drawnBy: over ? 'pdfium' : own ? 'glyphs' : 'field', text: text.replace(/\u00a0/g, ' '), end: field.selectionStart === field.value?.length };
        });
        // The editor may give PDFium up between the picture and this look: judge what is there now.
        let at = await read();
        await expect.poll(async () => { at = await read(); return at.seen && at.end; }, { timeout: 10_000, message: `caret after "${text}" (${way})` }).toBe(true);
        if (at.drawnBy !== 'pdfium') expect(at.text, 'the browser\'s glyphs are visible').toBe(text);
        if (way === 'browser') expect(at.drawnBy, 'no caret of the picture that was given up').not.toBe('pdfium');
        return at;
      };

      let since = (await previewLog(page)).length;
      await line.dblclick();
      await shown(WORD_LINE, since, true);
      await page.keyboard.press('End');
      await page.keyboard.type(' 2026');
      const changed = WORD_LINE + ' 2026';
      const first = await shown(changed, since);
      // The digits are not in the line's font, and the row above stands in the same box: the caret was gone here
      // (interne Notiz caret-missing-substitute-font). It moves with the arrow keys and back.
      const end = await caretAt(changed, first);
      await page.keyboard.press('ArrowLeft');
      const caretX = () => page.evaluate(() => document.querySelector('[data-text-edit-renderer="pdfium-caret"] polyline.oo-pdf-positioned-caret, .oo-pdf-positioned-text line.oo-pdf-positioned-caret')?.getBoundingClientRect().x ?? null);
      if (end.drawnBy !== 'field') await expect.poll(caretX, { message: 'one character to the left' }).toBeLessThan(end.x - 2);
      await page.keyboard.press('End');
      if (end.drawnBy !== 'field') await expect.poll(caretX, { message: 'back at the end' }).toBeGreaterThan(end.x - 1);
      // The browser fallback already has no PDFium overlay before committing. Reopen
      // the line on the new page, not the draft while the worker is still writing it.
      const revision = await page.evaluate(() => (window as any).__fernworkPdfSession.revision);
      await page.keyboard.press('Control+Enter');
      await expect(page.locator('.oo-pdf-page-surface').first()).toHaveAttribute('data-shown-revision', String(revision + 1), { timeout: 30_000 });
      await expect(page.locator('canvas[data-text-edit-overlay]')).toHaveCount(0, { timeout: 30_000 });
      since = (await previewLog(page)).length;
      await page.locator(`.oo-pdf-textbox[data-current-text="${changed}"]`).dblclick();
      // PDFium is given up after two slow pictures in a row. A key before the picture of the opened line replaces that
      // picture: one slow one then, PDFium's text stays on screen, and the case would wait for the browser's in vain.
      await shown(changed, since, true);
      await page.keyboard.press('End');
      await page.keyboard.type('7');
      const way = await shown(changed + '7', since);
      const before = await caretAt(changed + '7', way);
      await page.keyboard.type('8');
      const next = await shown(changed + '78', since);
      const after = await caretAt(changed + '78', next);
      if (slow) expect([first, next], 'both edits were given up').toEqual(['browser', 'browser']);
      if (after.drawnBy === before.drawnBy) {
        expect(after.x).toBeGreaterThan(before.x + 2);
        expect(Math.abs(after.y - before.y)).toBeLessThan(0.5);
      }
      await page.keyboard.press('Escape');
      await expect(page.locator(`.oo-pdf-textbox[data-current-text="${changed}78"]`)).toBeVisible();
      await expect(page.locator('.oo-pdf-textbox[data-current-text="Nearby line"]')).toBeVisible();
      // The saved file holds the line once, and its neighbour.
      const saved = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).first().click(), 'nearby-row');
      const text = execFileSync('pdftotext', ['-layout', saved.path, '-'], { encoding: 'utf8' }).replace(/\s+/g, ' ');
      expect(text.split(`${changed}78`).length - 1, 'the edited line, once').toBe(1);
      expect(text).toContain('Nearby line');
      testInfo.annotations.push({ type: 'way', description: `${first}, ${next} (${before.drawnBy} -> ${after.drawnBy})` });
      console.log(`[way] slow=${slow}: ${first}, ${next}; caret ${before.drawnBy} -> ${after.drawnBy}`);
    });
  }

  test('typing before the frame writer answers still paints the newest edit', async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    // Hold the real opening reply until the next draft has also reached the worker.
    await page.addInitScript(() => {
      const w = window as any;
      w.__fernworkPdfDebug = true;
      const listen = Worker.prototype.addEventListener;
      const replies: Array<() => void> = [];
      Worker.prototype.addEventListener = function(this: Worker, type: string, listener: any, ...rest: any[]) {
        if (type !== 'message' || typeof listener !== 'function') return (listen as any).call(this, type, listener, ...rest);
        return (listen as any).call(this, type, (event: MessageEvent) => {
          if (w.holdFrame && event.data?.result?.reason === 'text-frame') {
            replies.push(() => listener.call(this, event));
            w.heldFrames = replies.length;
          } else listener.call(this, event);
        }, ...rest);
      };
      w.releaseFrames = () => {
        w.holdFrame = false;
        for (const reply of replies) reply();
      };
    });
    await openFixture(page, wordLikeFixture(testInfo), { pdfiumTextEdit: true });
    const line = page.locator(`.oo-pdf-textbox[data-source-text="${WORD_LINE}"]`);
    await zoomTo(page, line, 200);
    await line.dblclick();
    await waitForPreviewOf(page, WORD_LINE);
    await page.keyboard.press('End');
    await page.keyboard.type(' 2026');
    const changed = WORD_LINE + ' 2026';
    await waitForPreviewOf(page, changed);
    await page.keyboard.press('Control+Enter');
    await expect(page.locator('canvas[data-text-edit-overlay]')).toHaveCount(0, { timeout: 30_000 });
    // Another font makes the line a frame in the file that the page still shows as a line; typing and Bold keep it a line.
    await page.locator(`.oo-pdf-textbox[data-current-text="${changed}"]`).click();
    await openLayers(page, 'Properties');
    await chooseFont(page.locator('.oo-pdf-layer-item.is-active').first(), 'Liberation Sans');
    await expect.poll(() => page.evaluate(async text => (await (window as any).__fernworkPdfDebugRuntime?.engine?.inspectPage({ pageIndex: 0 }))
      ?.objects.some((object: any) => object.textFrame === true && String(object.text).trim() === text), changed), { timeout: 30_000, message: 'the line is a frame' }).toBe(true);
    await page.evaluate(() => { (window as any).holdFrame = true; });
    await page.locator(`.oo-pdf-textbox[data-current-text="${changed}"]`).dblclick();
    await page.waitForFunction(() => (window as any).heldFrames === 1, null, { timeout: 5000 });
    await page.keyboard.press('End');
    await page.keyboard.type('7');
    await page.waitForFunction(() => (window as any).heldFrames === 2, null, { timeout: 5000 });
    await page.evaluate(() => (window as any).releaseFrames());
    await waitForPreviewOf(page, changed + '7');
    expect((await previewLog(page)).at(-1)?.text).toBe(changed + '7');
    await page.keyboard.press('Escape');
    await expect(page.locator(`.oo-pdf-textbox[data-current-text="${changed}7"]`)).toBeVisible();
  });

  test('the turned Arial label: typed = committed, 0 pixels', { tag: '@critical' }, async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    const fixture = testInfo.outputPath('turned-arial-label.pdf');
    writeFileSync(fixture, await turnedArialLabelPdf());
    await openFixture(page, fixture, { pdfiumTextEdit: true });
    const label = page.locator('.oo-pdf-textbox.has-oriented-hit-surface[data-source-text="Neubau Rampe"]');
    await zoomTo(page, label, 400);
    await page.addStyleTag({ content: TEXT_ONLY_CSS });
    const box = (await label.boundingBox())!;
    // Turned 301°: the line grows down and to the right.
    const clip = { x: box.x - 12, y: box.y - 12, width: box.width * 1.8 + 24, height: box.height * 1.8 + 24 };
    await label.dblclick();
    await waitForPreviewOf(page, 'Neubau Rampe');
    await page.keyboard.press('End');
    await page.keyboard.type(' Nord', { delay: 60 });
    await waitForPreviewOf(page, 'Neubau Rampe Nord');
    await page.mouse.move(2, 2);
    await page.waitForTimeout(400);
    const typedShot = await page.screenshot({ clip, animations: 'disabled', caret: 'hide' });
    const revision = await page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0);
    await page.keyboard.press('Control+Enter');
    await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0), { timeout: 60_000 })
      .toBeGreaterThan(revision);
    await expect(page.locator('canvas[data-text-edit-overlay]')).toHaveCount(0, { timeout: 30_000 });
    await page.waitForTimeout(1500);
    const committedShot = await page.screenshot({ clip, animations: 'disabled', caret: 'hide' });
    expect(await differingPixels(page, typedShot, committedShot)).toBe(0);
  });

  test('latency: the worker draws each key itself, key to picture within budget', async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    await openFixture(page, wordLikeFixture(testInfo), { pdfiumTextEdit: true });
    const line = page.locator(`.oo-pdf-textbox[data-source-text="${WORD_LINE}"]`);
    await zoomTo(page, line, 300);
    await line.dblclick();
    await waitForPreviewOf(page, WORD_LINE);
    await page.keyboard.press('End');
    await page.evaluate(() => {
      const area = document.activeElement as HTMLTextAreaElement;
      (window as any).__keys = [];
      area.addEventListener('keydown', event => (window as any).__keys.push(event.timeStamp), true);
    });
    const typed = ' und Frieden';
    const messung = tempo.start();
    for (const character of typed) {
      await page.keyboard.type(character);
      await page.waitForTimeout(120);
    }
    await waitForPreviewOf(page, WORD_LINE + typed);
    await page.waitForTimeout(300);
    const keys: number[] = await page.evaluate(() => (window as any).__keys);
    const origin: number = await page.evaluate(() => performance.timeOrigin);
    let frames: any[] = [];
    for (const worker of page.workers()) {
      const found = await worker.evaluate(() => (globalThis as any).__fernworkTextEditPreviewFrames || null).catch(() => null);
      if (found?.length) frames = found;
    }
    // Every key's picture came from the worker (OffscreenCanvas), not through the main thread.
    const latencies = keys.map((at, index) => {
      const expected = WORD_LINE + typed.slice(0, index + 1);
      const frame = frames.filter(entry => entry.frameAtEpoch && String(entry.text).startsWith(expected) &&
        entry.paintedAtEpoch - origin >= at).sort((a, b) => a.frameAtEpoch - b.frameAtEpoch)[0];
      return frame ? frame.frameAtEpoch - origin - at : Infinity;
    }).sort((a, b) => a - b);
    testInfo.annotations.push({ type: 'key-to-picture-ms', description: latencies.map(value => value.toFixed(1)).join(', ') });
    expect(latencies.every(Number.isFinite)).toBe(true);
    const median = latencies[Math.floor(latencies.length / 2)];
    const p95 = latencies[Math.min(latencies.length - 1, Math.round(0.95 * (latencies.length - 1)))];
    messung.unter('key to picture, median', median, 60);
    messung.unter('key to picture, p95', p95, 100);
    const log = await previewLog(page);
    expect(log.filter(entry => entry.supported && entry.route).every(entry => entry.drawnBy === 'worker')).toBe(true);
  });

  test('horizontal scaling (Tz 66.6 %): caret and selection sit on the glyphs PDFium draws', async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const fixture = testInfo.outputPath('scaled-label.pdf');
    writeFileSync(fixture, await scaledLabelPdf());
    await openFixture(page, fixture, { pdfiumTextEdit: true });
    const label = page.locator('.oo-pdf-textbox[data-source-text="788.70"]');
    await zoomTo(page, label, 300);
    await page.addStyleTag({ content: TEXT_ONLY_CSS.replace('.oo-pdf-positioned-caret, .oo-pdf-positioned-selection { display: none !important; }', '') });
    // Ink of the label on the page, before the editor opens.
    const box = (await label.boundingBox())!;
    const clip = { x: box.x - 30, y: box.y - 10, width: box.width * 2 + 60, height: box.height + 20 };
    await page.mouse.move(2, 2);
    const inkOf = async (png: Buffer) => page.evaluate(async b64 => {
      const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = canvas.getContext('2d')!;
      context.drawImage(bitmap, 0, 0);
      const data = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
      let left = Infinity; let right = -Infinity;
      for (let index = 0; index < data.length; index += 4) {
        if (data[index] + data[index + 1] + data[index + 2] > 300) continue;
        const x = (index / 4) % bitmap.width;
        left = Math.min(left, x); right = Math.max(right, x);
      }
      return { left, right, scale: bitmap.width };
    }, png.toString('base64'));
    const ink = await inkOf(await page.screenshot({ clip }));
    await label.dblclick();
    await waitForPreviewOf(page, '788.70');
    const caretX = async () => page.evaluate(() => {
      const shape = document.querySelector('[data-text-edit-renderer="pdfium-caret"] polyline, [data-text-edit-renderer="pdfium-caret"] polygon');
      if (!shape) return null;
      const rect = shape.getBoundingClientRect();
      return { left: rect.left, right: rect.right };
    });
    await page.keyboard.press('End');
    await expect.poll(async () => (await caretX())?.left ?? null).not.toBeNull();
    const end = (await caretX())!;
    const inkRight = clip.x + ink.right * clip.width / ink.scale;
    const inkLeft = clip.x + ink.left * clip.width / ink.scale;
    // Without Tz the caret would stand half a label (1.5 times its width) to the right.
    expect(Math.abs(end.left - inkRight)).toBeLessThan((inkRight - inkLeft) * 0.08);
    await page.keyboard.press('Home');
    await page.keyboard.press('Shift+End');
    await expect.poll(async () => (await caretX())?.right ?? 0).toBeGreaterThan(end.left - 2);
    const selection = (await caretX())!;
    expect(Math.abs(selection.left - inkLeft)).toBeLessThan((inkRight - inkLeft) * 0.08);
    expect(Math.abs(selection.right - inkRight)).toBeLessThan((inkRight - inkLeft) * 0.08);
  });
});

// ---- PDF-F1 step 3: mouse, IME and phone in the PDFium-drawn editor ---------------------------------------------------

// Client point of caret stop `index` (the drawn caret line's middle), read by moving the field's caret there.
async function caretStopPoint(page: Page, index: number) {
  await page.evaluate(at => {
    const field = document.querySelector('textarea[data-text-edit-renderer="pdfium"]') as HTMLTextAreaElement;
    field.setSelectionRange(at, at);
    field.dispatchEvent(new Event('selectionchange'));
  }, index);
  return page.evaluate(() => {
    const shape = document.querySelector<SVGPolylineElement>('[data-text-edit-renderer="pdfium-caret"] polyline.oo-pdf-positioned-caret');
    const points = String(shape?.getAttribute('points') || '').trim().split(/\s+/).map(pair => pair.split(',').map(Number));
    const svg = shape?.ownerSVGElement?.getBoundingClientRect();
    if (!svg || points.length < 2) return null;
    return { x: svg.left + (points[0][0] + points[1][0]) / 2, y: svg.top + (points[0][1] + points[1][1]) / 2 };
  });
}
const fieldSelection = (page: Page) => page.locator('textarea[data-text-edit-renderer="pdfium"]')
  .evaluate((node: HTMLTextAreaElement) => [node.selectionStart, node.selectionEnd]);
// Bounding box of the drawn selection (PDFium's glyph positions), client pixels.
const drawnSelection = (page: Page) => page.evaluate(() => {
  const shape = document.querySelector('[data-text-edit-renderer="pdfium-caret"] polygon.oo-pdf-positioned-selection');
  if (!shape) return null;
  const rect = shape.getBoundingClientRect();
  return { left: rect.left, right: rect.right };
});

test.describe('inline text editor drawn by PDFium: mouse, IME, phone (PDF-F1 step 3)', () => {
  test('mouse: double click selects a word, triple click the line, dragging and Shift+click select on PDFium\'s glyphs', async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    await openFixture(page, wordLikeFixture(testInfo), { pdfiumTextEdit: true });
    const line = page.locator(`.oo-pdf-textbox[data-source-text="${WORD_LINE}"]`);
    await zoomTo(page, line, 300);
    await line.dblclick();
    await expect(page.locator('textarea[data-text-edit-renderer="pdfium"]')).toBeFocused({ timeout: 15_000 });
    await waitForPreviewOf(page, WORD_LINE);
    const word = WORD_LINE.indexOf('Frieden');
    const stops = new Map<number, { x: number; y: number }>();
    for (const index of [2, 4, 9, 13, word, word + 3, word + 4, word + 7]) stops.set(index, (await caretStopPoint(page, index))!);
    const middle = (a: number, b: number) => ({ x: (stops.get(a)!.x + stops.get(b)!.x) / 2, y: stops.get(a)!.y });

    // Double click inside "Frieden": the word, and the drawn selection covers its glyphs.
    const inWord = middle(word + 3, word + 4);
    await page.mouse.dblclick(inWord.x, inWord.y);
    await expect.poll(() => fieldSelection(page)).toEqual([word, word + 7]);
    const drawn = (await drawnSelection(page))!;
    expect(Math.abs(drawn.left - stops.get(word)!.x)).toBeLessThan(3);
    expect(Math.abs(drawn.right - stops.get(word + 7)!.x)).toBeLessThan(3);

    // Triple click: the whole line.
    await page.mouse.click(inWord.x, inWord.y, { clickCount: 3 });
    await expect.poll(() => fieldSelection(page)).toEqual([0, WORD_LINE.length]);

    // Dragging from one glyph gap to another.
    await page.waitForTimeout(600);
    const from = middle(4, 4);
    const to = middle(13, 13);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move((from.x + to.x) / 2, to.y, { steps: 4 });
    await page.mouse.move(to.x, to.y, { steps: 4 });
    await page.mouse.up();
    await expect.poll(() => fieldSelection(page)).toEqual([4, 13]);

    // Click, then Shift+click extends from the caret.
    await page.waitForTimeout(600);
    await page.mouse.click(stops.get(2)!.x, stops.get(2)!.y);
    await expect.poll(() => fieldSelection(page)).toEqual([2, 2]);
    await page.keyboard.down('Shift');
    await page.mouse.click(stops.get(9)!.x, stops.get(9)!.y);
    await page.keyboard.up('Shift');
    await expect.poll(() => fieldSelection(page)).toEqual([2, 9]);
    const extended = (await drawnSelection(page))!;
    expect(Math.abs(extended.left - stops.get(2)!.x)).toBeLessThan(3);
    expect(Math.abs(extended.right - stops.get(9)!.x)).toBeLessThan(3);

    // A Ctrl+press inside the mark may open its context menu. Keep the range and its drawn highlight.
    await page.keyboard.down('Control');
    await page.mouse.move(stops.get(4)!.x, stops.get(4)!.y);
    await page.mouse.down();
    expect(await fieldSelection(page)).toEqual([2, 9]);
    expect(await drawnSelection(page)).toEqual(extended);
    await page.mouse.up();
    await page.mouse.click(stops.get(13)!.x, stops.get(13)!.y);
    await page.keyboard.up('Control');
    await expect.poll(() => fieldSelection(page)).toEqual([13, 13]);
  });

  test('IME: the composition is drawn by PDFium and underlined; committing it keeps the text', async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const fixture = testInfo.outputPath('turned-arial-label.pdf');
    writeFileSync(fixture, await turnedArialLabelPdf());
    await openFixture(page, fixture, { pdfiumTextEdit: true });
    const line = page.locator('.oo-pdf-textbox:not(.has-oriented-hit-surface)[data-source-text="Neubau Rampe"]');
    await zoomTo(page, line, 400);
    await line.dblclick();
    await expect(page.locator('textarea[data-text-edit-renderer="pdfium"]')).toBeFocused({ timeout: 15_000 });
    await waitForPreviewOf(page, 'Neubau Rampe');
    await page.keyboard.press('End');
    await page.keyboard.type(' ');
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.imeSetComposition', { text: 'Sü', selectionStart: 2, selectionEnd: 2 });
    await waitForPreviewOf(page, 'Neubau Rampe Sü');
    const underline = page.locator('[data-text-edit-renderer="pdfium-caret"] .oo-pdf-text-composition');
    await expect(underline).toHaveCount(1);
    // Under the two composed glyphs: from caret stop 13 to stop 15.
    const box = (await underline.boundingBox())!;
    const composing = await page.evaluate(() => {
      const shape = document.querySelector('[data-text-edit-renderer="pdfium-caret"] .oo-pdf-text-composition');
      return String(shape?.getAttribute('points') || '');
    });
    expect(composing).not.toBe('');
    expect(box.width).toBeGreaterThan(4);
    // Chrome paints its own composition background (yellow) even on transparent text: the field hides while composing.
    expect(await page.locator('textarea[data-text-edit-renderer="pdfium"]').evaluate(node => getComputedStyle(node).opacity)).toBe('0');
    const lineBox = (await line.boundingBox())!;
    const clip = { x: lineBox.x - 20, y: lineBox.y - 30, width: lineBox.width * 1.5 + 40, height: lineBox.height + 60 };
    await page.screenshot({ path: testInfo.outputPath('ime-composing.png'), clip });
    await cdp.send('Input.insertText', { text: 'Süd' });
    await waitForPreviewOf(page, 'Neubau Rampe Süd');
    await page.screenshot({ path: testInfo.outputPath('ime-committed.png'), clip });
    await expect(underline).toHaveCount(0);
    await expect(page.locator('textarea[data-text-edit-renderer="pdfium"]')).toHaveValue('Neubau Rampe Süd');
  });
});

test.describe('inline text editor drawn by PDFium on a phone (PDF-F1 step 3)', () => {
  test.use({ viewport: { width: 412, height: 860 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });

  test('phone: tapping sets the caret on PDFium\'s glyphs, typing is drawn by PDFium, a native selection is drawn on them', async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    const fixture = testInfo.outputPath('turned-arial-label.pdf');
    writeFileSync(fixture, await turnedArialLabelPdf());
    await openFixture(page, fixture, { pdfiumTextEdit: true });
    const line = page.locator('.oo-pdf-textbox:not(.has-oriented-hit-surface)[data-source-text="Neubau Rampe"]');
    await zoomTo(page, line, 400);
    await line.tap();
    await page.keyboard.press('F2');
    const field = page.locator('textarea[data-text-edit-renderer="pdfium"]');
    await expect(field).toBeFocused({ timeout: 15_000 });
    await waitForPreviewOf(page, 'Neubau Rampe');
    const stop = (await caretStopPoint(page, 6))!;
    await page.keyboard.press('End');
    await page.touchscreen.tap(stop.x, stop.y);
    await expect.poll(() => fieldSelection(page)).toEqual([6, 6]);
    await page.keyboard.insertText('X');
    await waitForPreviewOf(page, 'NeubauX Rampe');
    // A selection the platform makes (long press, handles) is drawn on PDFium's glyphs.
    await page.evaluate(() => {
      const node = document.querySelector('textarea[data-text-edit-renderer="pdfium"]') as HTMLTextAreaElement;
      node.setSelectionRange(0, 7);
      node.dispatchEvent(new Event('selectionchange'));
    });
    await expect.poll(async () => (await drawnSelection(page)) !== null).toBe(true);
    const drawn = (await drawnSelection(page))!;
    const start = (await caretStopPoint(page, 0))!;
    expect(Math.abs(drawn.left - start.x)).toBeLessThan(3);
    await page.screenshot({ path: testInfo.outputPath('phone-editing.png') });
  });

  // PDF-F35: the selection frame grew with the typing on a desktop, but not on a phone (the field there is scaled, so its
  // width never followed the text): "NeubauX Rampe" ran out of the frame on its right.
  test('phone: the selection frame grows with the typed line (PDF-F35)', async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    const fixture = testInfo.outputPath('turned-arial-label.pdf');
    writeFileSync(fixture, await turnedArialLabelPdf());
    await openFixture(page, fixture, { pdfiumTextEdit: true });
    const line = page.locator('.oo-pdf-textbox:not(.has-oriented-hit-surface)[data-source-text="Neubau Rampe"]');
    await zoomTo(page, line, 400);
    await line.tap();
    await page.keyboard.press('F2');
    const field = page.locator('textarea[data-text-edit-renderer="pdfium"]');
    await expect(field).toBeFocused({ timeout: 15_000 });
    await waitForPreviewOf(page, 'Neubau Rampe');
    await page.keyboard.press('End');
    await page.keyboard.insertText(' Rampe Rampe Rampe');
    await waitForPreviewOf(page, 'Neubau Rampe Rampe Rampe Rampe');
    const ends = async () => page.evaluate(() => {
      const box = document.querySelector('.oo-pdf-textbox.is-selected, .oo-pdf-textbox:has(textarea)')!.getBoundingClientRect();
      const shape = document.querySelector<SVGPolylineElement>('[data-text-edit-renderer="pdfium-caret"] polyline.oo-pdf-positioned-caret');
      const points = String(shape?.getAttribute('points') || '').trim().split(/\s+/).map(pair => pair.split(',').map(Number));
      const svg = shape?.ownerSVGElement?.getBoundingClientRect();
      return { frameRight: box.right, textEnd: svg && points.length > 1 ? svg.left + points[0][0] : null };
    });
    await page.keyboard.press('End');
    await expect.poll(async () => { const e = await ends(); return e.textEnd == null ? 'no caret' : e.frameRight - e.textEnd; }).toBeGreaterThanOrEqual(-2);
    await page.screenshot({ path: testInfo.outputPath('phone-frame-grown.png') });
  });
});

// ---- PDF-F1 step 3/4: what PDFium does not draw yet edits in the DOM editor, explicitly -------------------------------

// Page 1 turned by /Rotate 90; page 2: a line inside a Form XObject and a plain line next to it.
async function fallbackCasesPdf() {
  const pdf = await PDFDocument.create();
  const helvetica = await pdf.embedFont(StandardFonts.Helvetica);
  const turned = pdf.addPage([300, 200]);
  turned.setRotation(degreesOf(90));
  turned.drawText('Turned page line', { x: 30, y: 100, size: 16, font: helvetica });
  const page = pdf.addPage([300, 200]);
  const form = pdf.context.register(pdf.context.stream('BT /F1 16 Tf 0 0 Td (Form line) Tj ET',
    { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 200, 30], Resources: { Font: { F1: helvetica.ref } } }));
  const name = page.node.newXObject('Fx', form);
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(1, 0, 0, 1, 30, 140), drawObject(name), popGraphicsState());
  page.drawText('Plain line', { x: 30, y: 60, size: 16, font: helvetica });
  return pdf.save({ useObjectStreams: false });
}

test.describe('inline text editor: explicit DOM fallback where PDFium does not draw yet (PDF-F1)', () => {
  // Since PDF-A15 step 2b' a page with /Rotate is drawn by PDFium too (its display matrix, as its tiles), since step 2d
  // Form-local text (the commit's command on a copy of the document, pdf-text-edit-preview-frames).
  test('Form-local text, a /Rotate page line and a plain line edit in PDFium', async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    const fixture = testInfo.outputPath('fallback-cases.pdf');
    writeFileSync(fixture, await fallbackCasesPdf());
    // No flag: PDFium is the default.
    await page.goto('/');
    await page.evaluate(() => {
      try { localStorage.clear(); localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off');
        localStorage.setItem('oo-cookie-dismissed-v1', '1'); sessionStorage.clear(); } catch {}
    });
    await openPdfTools(page, 'document');
    await uploadPdf(page, fixture);
    await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.status || ''), { timeout: 120_000 }).toBe('open');
    await selectAllObjects(page);
    await page.evaluate(() => document.querySelectorAll('.toast, .oo-consent-notice').forEach(node => node.remove()));
    const revision = () => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0);
    const editAndCommit = async (text: string, renderer: 'pdfium' | 'dom') => {
      const line = page.locator(`.oo-pdf-textbox[data-source-text="${text}"]`).first();
      await line.scrollIntoViewIfNeeded();
      await line.dblclick();
      const field = line.locator('textarea');
      await expect(field).toBeFocused({ timeout: 15_000 });
      if (renderer === 'pdfium') {
        await waitForPreviewOf(page, text);
        await expect(field).toHaveAttribute('data-text-edit-renderer', 'pdfium');
      } else {
        // The DOM editor draws the text itself (visible colour); the worker answer (if asked) cannot turn it back.
        await expect.poll(() => field.getAttribute('data-text-edit-renderer'), { timeout: 15_000 }).toBeNull();
        await page.waitForTimeout(800);
        await expect(field).not.toHaveAttribute('data-text-edit-renderer', 'pdfium');
        expect(await field.evaluate(node => getComputedStyle(node).color)).not.toBe('rgba(0, 0, 0, 0)');
      }
      await page.keyboard.press('End');
      await page.keyboard.type(' X', { delay: 40 });
      if (renderer === 'pdfium') await waitForPreviewOf(page, `${text} X`);
      const before = await revision();
      await page.keyboard.press('Control+Enter');
      await expect.poll(revision, { timeout: 60_000 }).toBeGreaterThan(before);
      await expect(page.locator(`.oo-pdf-textbox[data-current-text="${text} X"]`).first()).toBeAttached({ timeout: 30_000 });
    };
    await editAndCommit('Turned page line', 'pdfium');
    await editAndCommit('Form line', 'pdfium');
    await editAndCommit('Plain line', 'pdfium');
    const log = await previewLog(page);
    // The Form-local line and the /Rotate page line were drawn.
    expect(log.some(entry => entry.supported && String(entry.text || '') === 'Form line X')).toBe(true);
    expect(log.some(entry => entry.supported && String(entry.text || '') === 'Turned page line X')).toBe(true);
  });
});
