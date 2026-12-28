import { expect, Page, test, TestInfo } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, StandardFonts } from 'pdf-lib';
import {
  clickAndDownload, openPdfJsNodeDocument, openPdfTools, openToolbarPopover, selectAllObjects, selectPdfTool, uploadPdf,
} from './util';

// What the draw, markup, text and comment tools add must reach paper in other programs too: Acrobat sets the Print
// flag (/F 4, notes /F 28) on every comment it creates, and Ghostscript (-dPrinted), pdf.js (print intent), Acrobat
// and most printer drivers leave out annotations without it. Until 06.12.2026 only a new FreeText got the flag.

const LINES = [
  'The first line of this page gets a highlight.',
  'The second line of this page gets an underline.',
  'The third line of this page is struck through.',
];
const PAGE = { width: 612, height: 792 };

async function makeFixture(path: string) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([PAGE.width, PAGE.height]);
  LINES.forEach((line, index) => page.drawText(line, { x: 72, y: 730 - index * 24, size: 14, font }));
  writeFileSync(path, await pdf.save({ useObjectStreams: false }));
}

async function revision(page: Page) {
  return page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
}

async function settled(page: Page, before: number) {
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBeGreaterThan(before);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
  expect(await page.evaluate(() => (window as any).__fernworkLastLivePdfError || '')).toBe('');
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

async function markLine(page: Page, tool: string, line: number) {
  const before = await revision(page);
  await selectPdfTool(page, tool);
  const box = await page.locator('.oo-pdf-reading-text').nth(line).boundingBox();
  if (!box) throw new Error(`Reading line ${line} has no box.`);
  await page.mouse.move(box.x + box.width * 0.1, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.8, box.y + box.height / 2, { steps: 12 });
  await page.mouse.up();
  await settled(page, before);
}

/** A drag over the page from one fraction of its size to another. */
async function drag(page: Page, tool: string, from: [number, number], to: [number, number]) {
  const before = await revision(page);
  await selectPdfTool(page, tool);
  const box = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
  await page.mouse.move(box.x + box.width * from[0], box.y + box.height * from[1]);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * to[0], box.y + box.height * to[1], { steps: 10 });
  await page.mouse.up();
  await settled(page, before);
}

/** A filled rectangle, as in the report (a white box over a grey page was missing on paper). */
async function drawFilledRect(page: Page) {
  await selectPdfTool(page, 'Rect');
  await page.getByLabel('Rect options').getByLabel('Fill color', { exact: true }).evaluate((input: HTMLInputElement) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '#2563eb');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await drag(page, 'Rect', [0.1, 0.3], [0.4, 0.42]);
}

async function pageClick(page: Page, at: [number, number]) {
  const box = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
  await page.mouse.click(box.x + box.width * at[0], box.y + box.height * at[1]);
}

/** Markup › Text box in the given style (Box or Typewriter) places a FreeText annotation. */
async function addFreeText(page: Page, style: string, at: [number, number], text: string) {
  const before = await revision(page);
  const panel = await openToolbarPopover(page, 'Markup');
  await panel.getByRole('button', { name: 'Text box', exact: true }).click();
  await page.getByRole('radiogroup', { name: 'Text box style' }).getByRole('radio', { name: style }).click();
  await pageClick(page, at);
  const editor = page.locator('.oo-pdf-inline-textarea').first();
  await expect(editor).toBeFocused({ timeout: 15_000 });
  await page.keyboard.type(text);
  await page.keyboard.press('ControlOrMeta+Enter');
  await settled(page, before);
}

async function addComment(page: Page, at: [number, number], text: string) {
  const before = await revision(page);
  await selectPdfTool(page, 'Comment');
  await pageClick(page, at);
  const textarea = page.locator('.oo-pdf-comment-popover textarea').first();
  await expect(textarea).toBeVisible({ timeout: 5_000 });
  await textarea.fill(text);
  await textarea.blur();
  await settled(page, before);
}

async function savePdf(page: Page, name: string) {
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
  return clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), name);
}

type Annotation = { subtype: string; flags: number | null; rect: number[] };

async function annotations(bytes: Buffer): Promise<Annotation[]> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const annots = doc.context.lookup(doc.getPage(0).node.get(PDFName.of('Annots')));
  if (!(annots instanceof PDFArray)) return [];
  return Array.from({ length: annots.size() }, (_, index) => annots.lookup(index, PDFDict)).map(annotation => {
    const flags = annotation.lookup(PDFName.of('F'));
    const rect = annotation.lookup(PDFName.of('Rect')) as PDFArray;
    return {
      subtype: String(annotation.get(PDFName.of('Subtype'))).replace(/^\//u, ''),
      flags: flags instanceof PDFNumber ? flags.asNumber() : null,
      rect: Array.from({ length: rect.size() }, (_, item) => (rect.lookup(item, PDFNumber)).asNumber()),
    };
  });
}

/** The subtypes pdf.js keeps for printing (its print intent drops annotations without the Print flag). */
async function pdfJsPrintedSubtypes(bytes: Buffer) {
  const document = await openPdfJsNodeDocument(bytes);
  const page = await document.getPage(1);
  const printed = (await page.getAnnotations({ intent: 'print' })).map((item: any) => String(item.subtype));
  const shown = (await page.getAnnotations({ intent: 'display' })).map((item: any) => String(item.subtype));
  await document.destroy();
  return { printed, shown };
}

type Raster = { width: number; height: number; data: Buffer };

/** Ghostscript renders page 1 at 72 dpi, as a printer (-dPrinted) or as a screen viewer. */
function ghostscript(pdfPath: string, out: string, printed: boolean): Raster {
  const result = spawnSync('gs', [
    '-q', '-dNOPAUSE', '-dBATCH', '-dSAFER', '-sDEVICE=ppmraw', '-r72', '-dFirstPage=1', '-dLastPage=1',
    printed ? '-dPrinted' : '-dPrinted=false', `-sOutputFile=${out}`, pdfPath,
  ], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`gs failed (${result.status}): ${result.error || result.stderr}`);
  const bytes = readFileSync(out);
  // P6 <width> <height> <max> and one whitespace byte, then RGB; Ghostscript writes a # comment line after P6.
  const fields: string[] = [];
  let offset = 0;
  while (fields.length < 4) {
    while (/\s/u.test(String.fromCharCode(bytes[offset]))) offset += 1;
    if (bytes[offset] === 0x23) {
      while (bytes[offset] !== 0x0a) offset += 1;
      continue;
    }
    let field = '';
    while (!/\s/u.test(String.fromCharCode(bytes[offset]))) field += String.fromCharCode(bytes[offset++]);
    fields.push(field);
  }
  offset += 1;
  return { width: Number(fields[1]), height: Number(fields[2]), data: bytes.subarray(offset) };
}

function pngOf(pdfPath: string, out: string, printed: boolean) {
  spawnSync('gs', ['-q', '-dNOPAUSE', '-dBATCH', '-dSAFER', '-sDEVICE=png16m', '-r72', '-dFirstPage=1', '-dLastPage=1',
    printed ? '-dPrinted' : '-dPrinted=false', `-sOutputFile=${out}`, pdfPath]);
}

/** Pixels inside a PDF rectangle (plus a margin) whose colour differs clearly between two renders. */
function differingPixels(a: Raster, b: Raster, rect: number[]) {
  const [x1, y1, x2, y2] = rect;
  const left = Math.max(0, Math.floor(Math.min(x1, x2)) - 2);
  const right = Math.min(a.width - 1, Math.ceil(Math.max(x1, x2)) + 2);
  const top = Math.max(0, Math.floor(a.height - Math.max(y1, y2)) - 2);
  const bottom = Math.min(a.height - 1, Math.ceil(a.height - Math.min(y1, y2)) + 2);
  let count = 0;
  for (let y = top; y <= bottom; y += 1) {
    for (let x = left; x <= right; x += 1) {
      const index = (y * a.width + x) * 3;
      const delta = Math.abs(a.data[index] - b.data[index]) + Math.abs(a.data[index + 1] - b.data[index + 1]) +
        Math.abs(a.data[index + 2] - b.data[index + 2]);
      if (delta > 60) count += 1;
    }
  }
  return count;
}

/** Saves, then checks the Print flag of every annotation and what Ghostscript and pdf.js print of it. */
async function expectPrinted(page: Page, testInfo: TestInfo, fixture: string, name: string, expected: string[]) {
  const saved = await savePdf(page, name);
  const found = (await annotations(saved.bytes)).filter(item => item.subtype !== 'Popup');
  testInfo.annotations.push({ type: 'annotations', description: JSON.stringify(found) });
  expect(found.map(item => item.subtype).sort()).toEqual([...expected].sort());

  const base = ghostscript(fixture, testInfo.outputPath(`${name}-source.ppm`), false);
  const screen = ghostscript(saved.path, testInfo.outputPath(`${name}-screen.ppm`), false);
  const paper = ghostscript(saved.path, testInfo.outputPath(`${name}-printed.ppm`), true);
  pngOf(saved.path, testInfo.outputPath(`${name}-screen.png`), false);
  pngOf(saved.path, testInfo.outputPath(`${name}-printed.png`), true);
  const pixels = found.map(item => ({
    subtype: item.subtype,
    shown: differingPixels(screen, base, item.rect),
    missingOnPaper: differingPixels(screen, paper, item.rect),
  }));
  testInfo.annotations.push({ type: 'ghostscript', description: JSON.stringify(pixels) });
  const pdfJs = await pdfJsPrintedSubtypes(saved.bytes);
  testInfo.annotations.push({ type: 'pdf.js', description: JSON.stringify(pdfJs) });

  // Each of them is visible on screen, so the comparison below means something.
  for (const item of pixels) expect.soft(item.shown, `${item.subtype} drawn on screen`).toBeGreaterThan(8);
  // Acrobat's flags: Print (4) for markup, Print + NoZoom + NoRotate (28) for a note.
  for (const item of found) {
    expect.soft(item.flags, `${item.subtype} /F`).toBe(item.subtype === 'Text' ? 28 : 4);
  }
  // Ghostscript as a printer draws what it draws as a screen viewer.
  for (const item of pixels) {
    expect.soft(item.missingOnPaper, `${item.subtype} missing on paper (of ${item.shown} pixels)`)
      .toBeLessThanOrEqual(Math.max(4, item.shown * 0.02));
  }
  const withoutPopups = (types: string[]) => types.filter(type => type !== 'Popup').sort();
  expect.soft(withoutPopups(pdfJs.printed), 'pdf.js print intent').toEqual(withoutPopups(pdfJs.shown));
  expect.soft(withoutPopups(pdfJs.shown).length, 'pdf.js display intent').toBe(found.length);
  return saved;
}

test.describe('annotations our tools create are printed by other programs', () => {
  test.describe.configure({ timeout: 180_000 });

  test('shapes, freehand, text markup, text box and note carry the Print flag', async ({ page }, testInfo) => {
    const fixture = testInfo.outputPath('print-flag.pdf');
    await makeFixture(fixture);
    await openFixture(page, fixture);

    await markLine(page, 'Highlight', 0);
    await markLine(page, 'Underline', 1);
    await markLine(page, 'Strikethrough', 2);
    await drawFilledRect(page);
    await drag(page, 'Ellipse', [0.55, 0.3], [0.85, 0.42]);
    await drag(page, 'Arrow', [0.1, 0.5], [0.4, 0.6]);
    await drag(page, 'Draw', [0.55, 0.5], [0.85, 0.6]);
    await addFreeText(page, 'Box', [0.12, 0.7], 'PRINTED TEXT BOX');
    await addFreeText(page, 'Typewriter', [0.12, 0.82], 'PRINTED TYPEWRITER');
    await addComment(page, [0.75, 0.75], 'Printed note');
    await selectAllObjects(page);

    await expectPrinted(page, testInfo, fixture, 'all-tools',
      ['Highlight', 'Underline', 'StrikeOut', 'Square', 'Circle', 'Line', 'Ink', 'FreeText', 'FreeText', 'Text']);
  });

  test('a rectangle keeps the Print flag after Undo/Redo, a move and copy and paste', async ({ page }, testInfo) => {
    const fixture = testInfo.outputPath('print-flag-history.pdf');
    await makeFixture(fixture);
    await openFixture(page, fixture);

    await drawFilledRect(page);
    let before = await revision(page);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await settled(page, before);
    before = await revision(page);
    await page.getByRole('button', { name: 'Redo', exact: true }).click();
    await settled(page, before);

    await selectAllObjects(page);
    const rect = page.locator('.oo-pdf-object.type-rect').first();
    await expect(rect).toBeVisible();
    const box = (await rect.boundingBox())!;
    before = await revision(page);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 40, box.y + box.height / 2 + 120, { steps: 8 });
    await page.mouse.up();
    await settled(page, before);

    await page.keyboard.press('Control+c');
    before = await revision(page);
    await page.keyboard.press('Control+v');
    await settled(page, before);
    await expect(page.locator('.oo-pdf-object.type-rect')).toHaveCount(2);

    await expectPrinted(page, testInfo, fixture, 'rect-history', ['Square', 'Square']);
  });
});
