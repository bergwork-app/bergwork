// Shared steps of the text-box-over-shape specs (way A): a grey page with a white page box, a drawn rectangle, the
// Text tool, Properties, ink masks of displayed page boxes, other programs' renders and the saved file's FreeTexts.
import { test, expect, type Page, type TestInfo } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import * as PDFLib from 'pdf-lib';
import { PDFDocument, degrees, rgb } from 'pdf-lib';
import { decodePng, type DecodedPng } from '../../helpers/drag-composition-pixels';
import { openLayers, openPdfTools, openPropertySection, selectPdfTool, uploadPdf } from '../util';
import { shippedDefaults, waitIdle } from './editor';
import { SHAPE_FRAME_OFF } from './selection-chrome';

export const SWITCH = { name: 'oo-pdf-text-over-shape', value: 'freetext' };
export const withSwitch = (baseURL: string) => {
  const state = shippedDefaults(baseURL);
  state.origins[0].localStorage.push(SWITCH);
  return state;
};

export const TEXT = 'Raum fett 123';
export const BOLD = { start: 5, end: 9 };
export const SIZE = 22;
export const W = 595, H = 420;
// Boxes in PDF pt from the top left of the displayed page: [x, y, w, h].
export const NORMAL_BOX = [40, 70, 240, 110] as const;
export const SHAPE_BOX = [315, 70, 240, 110] as const;
export const TEXT_AT = { dx: 20, dy: 30 };
export type Box = readonly [number, number, number, number];
/** The inside of a box, without the drawn rectangle's border (ink there is the text's only). */
export const inside = (box: Box): Box => [box[0] + 6, box[1] + 6, box[2] - 12, box[3] - 12];
export type Pt = { x: number; y: number };

export const surfaceOf = (page: Page) => page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-page-surface');
export const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision ?? -1));
export const lastPath = (page: Page) => page.evaluate(() => (window as any).__fernworkLastLivePdfTransaction?.normalEditPath || null);
export const lastFreeText = (page: Page) => page.evaluate(() => (window as any).__fernworkTextBoxFreeTextLast || null);

export async function settle(page: Page) {
  await page.evaluate(() => (window as any).__fernworkPdfSession?.kernel?.idle?.());
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 60_000 });
  await waitIdle(page, 60_000);
  await page.waitForTimeout(1000);
}

export async function greyPage(info: TestInfo, { rotate = 0, whiteBox = true } = {}) {
  const file = info.outputPath(rotate ? 'grey-page-rotated.pdf' : 'grey-page.pdf');
  const doc = await PDFDocument.create();
  // A rotated page is stored upright-swapped: displayed W×H after /Rotate 90.
  const sheet = rotate ? doc.addPage([H, W]) : doc.addPage([W, H]);
  if (rotate) sheet.setRotation(degrees(rotate));
  sheet.drawRectangle({ x: 0, y: 0, width: sheet.getWidth(), height: sheet.getHeight(), color: rgb(0.84, 0.87, 0.91) });
  if (whiteBox) {
    // The page text's white box, as the drawn rectangle's white: the same text is compared on the same background
    // (other programs print the drawn rectangle since it carries /F 4).
    const [x, y, w, h] = NORMAL_BOX;
    // /Rotate 90 shows user point (u, v) at display point (v, u).
    if (rotate === 90) sheet.drawRectangle({ x: y, y: x, width: h, height: w, color: rgb(1, 1, 1) });
    else sheet.drawRectangle({ x, y: H - y - h, width: w, height: h, color: rgb(1, 1, 1) });
  }
  writeFileSync(file, await doc.save({ useObjectStreams: false }));
  return file;
}

/** The editor at work on one page: points in displayed page pt, screenshots of the page surface. */
export async function openEditor(page: Page, file: string) {
  await page.setViewportSize({ width: 1400, height: 1000 });
  await openPdfTools(page, 'document');
  await uploadPdf(page, file);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await expect(surfaceOf(page).locator('canvas.oo-pdf-page-canvas')).toHaveAttribute('data-render-revision', '0', { timeout: 30_000 });
  const displayWidth = await page.evaluate(() => (document.querySelector('.oo-pdf-sheet .oo-pdf-page-surface') as HTMLElement)
    .getBoundingClientRect().width);
  const zoom = displayWidth / W;
  const at = async (x: number, y: number): Promise<Pt> => {
    const surface = (await surfaceOf(page).boundingBox())!;
    return { x: surface.x + x * zoom, y: surface.y + y * zoom };
  };
  const shot = async (name: string): Promise<DecodedPng> => {
    await page.keyboard.press('Escape');
    await page.mouse.move(4, 4);
    await settle(page);
    const surface = (await surfaceOf(page).boundingBox())!;
    const chrome = await page.addStyleTag({ content: SHAPE_FRAME_OFF + ' .oo-pdf-page-surface *:not(canvas):not(img) { outline-color: transparent !important; border-color: transparent !important; box-shadow: none !important; } .oo-pdf-resize, .oo-pdf-rotate-handle { visibility: hidden !important; }' });
    const buffer = await page.screenshot({ path: test.info().outputPath(name), clip: surface });
    await chrome.evaluate(node => (node as Element).remove());
    return decodePng(new Uint8Array(buffer));
  };
  return { zoom, at, shot };
}

/**
 * Text ink of a box given in displayed page pt, as a mask with its size. Without `darkBelow` a pixel is ink when it
 * covers more than half the way from the box's background (its brightest grey) to its darkest ink, so the same text on
 * white and on grey gives the same mask (pdf.js does not print the drawn rectangle: the FreeText's text lies on grey).
 */
export function inkMask(image: DecodedPng, box: Box, pageWidth = W, darkBelow?: number) {
  const scale = image.width / pageWidth;
  const left = Math.max(0, Math.floor(box[0] * scale)), top = Math.max(0, Math.floor(box[1] * scale));
  const right = Math.min(image.width, Math.ceil((box[0] + box[2]) * scale));
  const bottom = Math.min(image.height, Math.ceil((box[1] + box[3]) * scale));
  const width = right - left, height = bottom - top;
  const level = new Float32Array(width * height);
  let lightest = 0, darkest = 765;
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const i = ((top + y) * image.width + left + x) * 4;
    const value = image.rgba[i] + image.rgba[i + 1] + image.rgba[i + 2];
    level[y * width + x] = value;
    lightest = Math.max(lightest, value);
    darkest = Math.min(darkest, value);
  }
  const threshold = darkBelow ?? (lightest - darkest > 150 ? (lightest + darkest) / 2 : -1);
  const mask = new Uint8Array(width * height);
  let count = 0;
  for (let index = 0; index < level.length; index += 1) {
    if (level[index] < threshold) { mask[index] = 1; count += 1; }
  }
  return { mask, width, height, count };
}

/** Pixels of two equal boxes that differ by more than 48 in a channel. */
export function boxDiff(a: DecodedPng, b: DecodedPng, box: Box) {
  expect(b.width).toBe(a.width);
  const scale = a.width / W;
  let count = 0;
  for (let y = Math.floor(box[1] * scale); y < Math.ceil((box[1] + box[3]) * scale); y += 1) {
    for (let x = Math.floor(box[0] * scale); x < Math.ceil((box[0] + box[2]) * scale); x += 1) {
      const i = (y * a.width + x) * 4;
      if (Math.max(Math.abs(a.rgba[i] - b.rgba[i]), Math.abs(a.rgba[i + 1] - b.rgba[i + 1]),
        Math.abs(a.rgba[i + 2] - b.rgba[i + 2])) > 48) count += 1;
    }
  }
  return count;
}

/** The two ink masks aligned at their ink boxes' top left: ink pixels that only one of them has. */
export function alignedInkDiff(a: ReturnType<typeof inkMask>, b: ReturnType<typeof inkMask>) {
  const origin = (m: ReturnType<typeof inkMask>) => {
    let minX = Infinity, minY = Infinity;
    for (let y = 0; y < m.height; y += 1) for (let x = 0; x < m.width; x += 1) {
      if (m.mask[y * m.width + x]) { minX = Math.min(minX, x); minY = Math.min(minY, y); }
    }
    return { x: minX, y: minY };
  };
  const oa = origin(a), ob = origin(b);
  let differing = 0;
  for (let y = 0; y < a.height; y += 1) for (let x = 0; x < a.width; x += 1) {
    const bx = x - oa.x + ob.x, by = y - oa.y + ob.y;
    const inB = bx >= 0 && by >= 0 && bx < b.width && by < b.height ? b.mask[by * b.width + bx] : 0;
    if (a.mask[y * a.width + x] !== inB) differing += 1;
  }
  return { differing, inkA: a.count, inkB: b.count };
}

export async function drawRect(page: Page, at: (x: number, y: number) => Promise<Pt>, box: Box) {
  await selectPdfTool(page, 'Rect');
  const bar = page.locator('.oo-pdf-contextbar.tool-rect');
  await bar.getByLabel('Fill color').fill('#ffffff');
  const fill = bar.getByLabel('Fill', { exact: true });
  if (!await fill.isChecked()) await fill.check();
  const before = await revision(page);
  const from = await at(box[0], box[1]);
  const to = await at(box[0] + box[2], box[1] + box[3]);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 10 });
  await page.mouse.up();
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBeGreaterThan(before);
  await settle(page);
  await page.keyboard.press('Escape');
}

/** Writes TEXT with the Text tool at a box; returns the ms from Ctrl+Enter to the commit's revision. */
export async function writeText(page: Page, at: (x: number, y: number) => Promise<Pt>, box: Box) {
  const before = await revision(page);
  await selectPdfTool(page, 'Text');
  const size = page.getByLabel('Text options', { exact: true }).locator('input[aria-label="Size"]').first();
  await size.fill(String(SIZE));
  await size.press('Enter');
  const p = await at(box[0] + TEXT_AT.dx, box[1] + TEXT_AT.dy);
  await page.mouse.click(p.x, p.y);
  await expect(page.locator('.oo-pdf-inline-textarea').first()).toBeFocused({ timeout: 15_000 });
  await page.keyboard.type(TEXT, { delay: 15 });
  // What the user sees while typing (before Ctrl+Enter).
  await page.waitForTimeout(600);
  const surface = (await surfaceOf(page).boundingBox())!;
  const typing = decodePng(new Uint8Array(await page.screenshot({
    path: test.info().outputPath(`typing-${box[0]}-${box[1]}.png`), clip: surface })));
  // 'pdfium': the typed picture is PDFium's (the textarea's glyphs are transparent); else the textarea draws them.
  const typedRenderer = await page.locator('.oo-pdf-inline-textarea').first().getAttribute('data-text-edit-renderer') || 'dom';
  const started = Date.now();
  await page.keyboard.press('Control+Enter');
  await expect.poll(() => revision(page), { timeout: 30_000, intervals: [20, 50, 100] }).toBeGreaterThan(before);
  const committedMs = Date.now() - started;
  await settle(page);
  await page.keyboard.press('Escape');
  return { committedMs, typedRenderer, typingInk: inkMask(typing, inside(box), W, 700).count };
}

export async function selectBox(page: Page, at: (x: number, y: number) => Promise<Pt>, box: Box, text = TEXT) {
  await page.keyboard.press('Escape');
  // A freshly opened file starts in Pan: a click selects with the Select tool.
  if (await page.getByRole('button', { name: 'Pan', exact: true }).first().getAttribute('aria-pressed') === 'true') {
    await selectPdfTool(page, 'Select');
  }
  const p = await at(box[0] + TEXT_AT.dx + 8, box[1] + TEXT_AT.dy + SIZE * 0.5);
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(700);
  await openLayers(page, 'Properties');
  const row = page.locator('.oo-pdf-layer-item.is-active').first();
  if (!await row.locator('.oo-pdf-layer-details').isVisible()) await row.locator('.oo-pdf-layer-row').click();
  const details = row.locator('.oo-pdf-layer-details').first();
  if (await details.getByRole('button', { name: 'Text', exact: true }).count()) await openPropertySection(details, 'Text');
  const editor = details.getByRole('textbox', { name: 'Rich text', exact: true });
  await expect(editor).toHaveValue(text, { timeout: 10_000 });
  return { details, editor };
}

export async function montserrat(page: Page, at: (x: number, y: number) => Promise<Pt>, box: Box) {
  const { details, editor } = await selectBox(page, at, box);
  if (await details.getByRole('button', { name: 'Font', exact: true }).count()) await openPropertySection(details, 'Font');
  const font = details.getByRole('combobox', { name: 'Font', exact: true });
  const before = await revision(page);
  await editor.focus();
  await editor.press('Control+a');
  await font.click();
  const picker = page.getByRole('listbox', { name: 'Font' });
  await picker.getByRole('searchbox', { name: 'Search fonts' }).fill('mont');
  await picker.getByRole('option', { name: 'Montserrat', exact: true }).first().click();
  await expect(font).toHaveAttribute('data-value', 'Montserrat', { timeout: 60_000 });
  await editor.press('Control+Enter');
  await expect.poll(() => revision(page), { timeout: 60_000 }).toBeGreaterThan(before);
  await settle(page);
}

export async function boldWord(page: Page, at: (x: number, y: number) => Promise<Pt>, box: Box) {
  const { details, editor } = await selectBox(page, at, box);
  const before = await revision(page);
  await editor.evaluate((element, range) => {
    const textarea = element as HTMLTextAreaElement;
    textarea.focus();
    textarea.setSelectionRange(range.start, range.end);
    textarea.dispatchEvent(new Event('select', { bubbles: true }));
  }, BOLD);
  await details.getByRole('button', { name: 'Bold', exact: true }).click();
  await editor.press('Control+Enter');
  await expect.poll(() => revision(page), { timeout: 60_000 }).toBeGreaterThan(before);
  await settle(page);
}

export async function historyStep(page: Page, name: 'Undo' | 'Redo') {
  const before = await revision(page);
  await page.getByRole('button', { name, exact: true }).click();
  await expect.poll(() => revision(page), { timeout: 30_000 }).not.toBe(before);
  await settle(page);
}

/** The saved file as other programs draw it (144 dpi): MuPDF, Poppler, Ghostscript as printed, pdf.js print. */
export async function foreignRenders(info: TestInfo, file: string, bytes: Uint8Array) {
  const out = (name: string) => info.outputPath(name);
  const run = (tool: string, args: string[]) => {
    const result = spawnSync(tool, args);
    expect(result.status, `${tool}: ${String(result.stderr).slice(0, 300)}`).toBe(0);
  };
  run('mutool', ['draw', '-r', '144', '-o', out('mupdf.png'), file, '1']);
  run('pdftoppm', ['-r', '144', '-png', '-singlefile', file, out('poppler')]);
  run('gs', ['-q', '-dNOPAUSE', '-dBATCH', '-dSAFER', '-dPrinted', '-sDEVICE=png16m', '-r144',
    `-sOutputFile=${out('gs-printed.png')}`, file]);
  const { createCanvas } = await import('@napi-rs/canvas');
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const { join } = await import('node:path');
  // The standard fonts the app ships with pdf.js (as live-edit-operation-matrix).
  const standardFontDataUrl = join(process.cwd(), 'tools/vendor/pdf-runtime/standard_fonts') + '/';
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes), useWorker: false, isEvalSupported: false, standardFontDataUrl }).promise;
  const pdfPage = await doc.getPage(1);
  const viewport = pdfPage.getViewport({ scale: 2 });
  const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
  const context = canvas.getContext('2d');
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  await pdfPage.render({ canvasContext: context, viewport, intent: 'print', annotationMode: pdfjs.AnnotationMode.ENABLE }).promise;
  writeFileSync(out('pdfjs-print.png'), canvas.toBuffer('image/png'));
  return {
    mupdf: decodePng(out('mupdf.png')),
    poppler: decodePng(out('poppler.png')),
    ghostscript: decodePng(out('gs-printed.png')),
    pdfjs: decodePng(out('pdfjs-print.png')),
  };
}

/** Annotation dictionaries of the saved file: every FreeText object in it, and each page's /Annots subtypes in order. */
export async function savedAnnotations(bytes: Uint8Array) {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  const name = (key: string) => PDFLib.PDFName.of(key);
  const freeTexts = pdf.context.enumerateIndirectObjects()
    .filter(([, object]) => object instanceof PDFLib.PDFDict && String(object.get(name('Subtype'))) === '/FreeText')
    .map(([ref, object]) => {
      const dict = object as PDFLib.PDFDict;
      const text = (key: string) => {
        const value = dict.get(name(key));
        return value instanceof PDFLib.PDFString || value instanceof PDFLib.PDFHexString ? value.decodeText() : '';
      };
      return {
        ref: ref.tag,
        F: Number(String(dict.get(name('F')) ?? 0)),
        NM: text('NM'),
        Contents: text('Contents'),
        RC: text('RC'),
        DS: text('DS'),
        record: text('FWTextBox'),
        hasAP: Boolean(pdf.context.lookup(dict.get(name('AP')))),
        DA: String(dict.get(name('DA')) || ''),
      };
    });
  const annots = pdf.getPages().map(sheet => {
    const array = pdf.context.lookup(sheet.node.get(name('Annots')));
    if (!(array instanceof PDFLib.PDFArray)) return [];
    return array.asArray().map(item => String((pdf.context.lookup(item) as PDFLib.PDFDict).get(name('Subtype'))));
  });
  return { freeTexts, annots };
}

/** A fresh editor (no restored workspace, no journal) with the switch on, and the file uploaded. */
export async function openSaved(page: Page, file: string) {
  await page.goto('/');
  await page.evaluate(async item => {
    localStorage.clear();
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
    localStorage.setItem(item.name, item.value);
    sessionStorage.clear();
    await Promise.all(['oo-pdf-workbench', 'oo-pdf-engine-journal'].map(name => new Promise<void>(done => {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = () => done();
      request.onerror = () => done();
      request.onblocked = () => done();
    })));
  }, SWITCH);
  return openEditor(page, file);
}

/** Double click on the box's text, type at the end, Ctrl+Enter. */
export async function retype(page: Page, at: (x: number, y: number) => Promise<Pt>, box: Box, added: string) {
  await page.keyboard.press('Escape');
  if (await page.getByRole('button', { name: 'Pan', exact: true }).first().getAttribute('aria-pressed') === 'true') {
    await selectPdfTool(page, 'Select');
  }
  const before = await revision(page);
  const p = await at(box[0] + TEXT_AT.dx + 30, box[1] + TEXT_AT.dy + SIZE * 0.5);
  await page.mouse.dblclick(p.x, p.y);
  const editor = page.locator('.oo-pdf-inline-textarea').first();
  await expect(editor).toBeFocused({ timeout: 15_000 });
  await editor.press('End');
  await editor.pressSequentially(added, { delay: 20 });
  await editor.press('Control+Enter');
  await expect.poll(() => revision(page), { timeout: 60_000 }).toBeGreaterThan(before);
  await settle(page);
}

