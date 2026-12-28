import { test, expect, Page, TestInfo } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { PDFDocument, PDFName } from 'pdf-lib';
import { openPdfTools, uploadPdf, selectAllObjects, privatePdf, openLayers, MISSING_PRIVATE_PDF } from './util';
import { waitIdle } from './support/editor';

// Horizontal scaling (Tz) survives every change of a text frame (Inbox 2026-11-12, w12-recovery): a CAD label turned
// into a shaped frame by a style change lost its 66.632 Tz, Bold on "788.70" of CAD plan drew it 1.54× as wide.
// The scale is part of the frame (Block metadata, writer, cold verifier), so Bold, Italic, a new size and typing keep
// the label's width, in the saved file (PDFium's and Poppler's glyph positions) and on the screen, also after Undo,
// Redo and a reload.
//
// Tolerance: CAD sets each glyph on its own (Td) a little off the font's advance (3.1251 instead of 3.0071 text
// units), while the frame lays the label out with the face's advances; Liberation Sans, the editor's face for Arial,
// has Arial's widths. So the label's extent along the baseline stays within 3 %, each glyph within 3 % of the extent.
// Bold ink is a little wider than regular (strokes), so the screen's ink extent gets 6 %. Losing Tz is +50 %.

const CAD_PLAN = privatePdf('cad-plan');
const PAGE = { width: 420, height: 300 };
const K = 2.5;
const TZ = 0.66632;

/**
 * Two CAD labels as CAD plan writes them (66.632 Tz, one Tj per character, each label after a space, Arial
 * without its font program); the first turned as in the plan, the second level. Only the Tm is scaled ×2.5.
 */
async function cadLabelsPdf() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([PAGE.width, PAGE.height]);
  const widths = Array.from({ length: 26 }, (_, index) => [0, 14, 15].includes(index) ? 278 : 556); // 32..57: space . /
  const font = pdf.context.register(pdf.context.obj({ Type: 'Font', Subtype: 'TrueType', BaseFont: 'Arial',
    Encoding: 'WinAnsiEncoding', FirstChar: 32, LastChar: 57, Widths: widths }));
  page.node.set(PDFName.of('Resources'), pdf.context.obj({ Font: { F0: font } }));
  const state = 'BT .443 g 0 Tc 0 Tw 66.632 Tz 0 Tr /F0 8.1576 Tf';
  page.node.addContentStream(pdf.context.register(pdf.context.flateStream([
    `${state} ${.495459 * K} ${-.868631 * K} ${.868631 * K} ${.495459 * K} 300 240 Tm`,
    '( )Tj 1.3988 .0303 Td (7)Tj 3.0071 -0.0557 Td (8)Tj 3.1251 .1504 Td (8)Tj 3.0068 -0.0576 Td (.)Tj',
    '1.6078 -0.0879 Td (7)Tj 3.0063 -0.0566 Td (0)Tj ET',
    `${state} ${K} 0 0 ${K} 60 120 Tm`,
    '( )Tj 1.399 .0312 Td (7)Tj 3.0065 -0.0581 Td (8)Tj 3.1255 .1514 Td (8)Tj',
    '3.0067 -0.0562 Td (.)Tj 1.6075 -0.0889 Td (6)Tj 3.0066 -0.0566 Td (4)Tj ET',
  ].join('\n'))));
  return pdf.save({ useObjectStreams: false });
}

type Origin = { text: string, x: number, y: number };

/** The glyph origins of `text` in a PDF, as PDFium reads them. */
function pdfiumOrigins(file: string, text: string): Origin[] {
  const result = JSON.parse(execFileSync(process.execPath,
    ['test/helpers/inspect-native-text-characters.mjs', file, text], { encoding: 'utf8' }));
  return result.characters.map((character: any) => ({ text: character.value, x: character.origin[0], y: character.origin[1] }));
}

/** Distances along the baseline (unit vector from the first to the last origin of the source) from the first glyph. */
function along(origins: Origin[], direction: { x: number, y: number }) {
  return origins.map(origin => (origin.x - origins[0].x) * direction.x + (origin.y - origins[0].y) * direction.y);
}

function baselineDirection(origins: Origin[]) {
  const dx = origins.at(-1)!.x - origins[0].x;
  const dy = origins.at(-1)!.y - origins[0].y;
  const length = Math.hypot(dx, dy);
  return { x: dx / length, y: dy / length };
}

function expectPositions(actual: number[], expected: number[], scale: number, what: string) {
  expect(actual.length, `${what}: glyph count`).toBe(expected.length);
  const extent = expected.at(-1)! * scale;
  expect(actual.at(-1)! / extent, `${what}: extent along the baseline ${actual.at(-1)!.toFixed(2)} pt, expected ${extent.toFixed(2)} pt`)
    .toBeGreaterThan(0.97);
  expect(actual.at(-1)! / extent, `${what}: extent along the baseline ${actual.at(-1)!.toFixed(2)} pt, expected ${extent.toFixed(2)} pt`)
    .toBeLessThan(1.03);
  actual.forEach((value, index) => expect(Math.abs(value - expected[index] * scale),
    `${what}: glyph ${index} at ${value.toFixed(2)} pt, expected ${(expected[index] * scale).toFixed(2)} pt`).toBeLessThan(0.03 * extent));
}

/** Poppler's word box of a level word: its width. */
function popplerWidth(file: string, word: string) {
  const xml = execFileSync('pdftotext', ['-bbox', file, '-'], { encoding: 'utf8' });
  const match = [...xml.matchAll(/<word xMin="([\d.]+)" yMin="[\d.]+" xMax="([\d.]+)" yMax="[\d.]+">([^<]*)<\/word>/gu)]
    .find(item => item[3] === word);
  expect(match, `Poppler extracts "${word}"`).toBeTruthy();
  return Number(match![2]) - Number(match![1]);
}

async function exportPdf(page: Page, testInfo: TestInfo, name: string) {
  const file = testInfo.outputPath(`${name}.pdf`);
  const download = page.waitForEvent('download', { timeout: 120_000 });
  await page.getByRole('button', { name: 'Save PDF', exact: true }).click();
  await (await download).saveAs(file);
  return file;
}

const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
const recovery = (page: Page) => page.evaluate(() => {
  const state = (window as any).__fernworkPdfRecovery;
  return { editingBlocked: !!state?.editingBlocked, error: state?.error ? String(state.error.message || state.error) : null };
});

async function expectEditingOn(page: Page, when: string) {
  await page.waitForTimeout(1_500);
  expect(await recovery(page), `${when}: editing stays on`).toEqual({ editingBlocked: false, error: null });
}

async function openFixture(page: Page, path: string) {
  await page.goto('/');
  await page.evaluate(() => {
    try { localStorage.clear(); localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-cookie-dismissed-v1', '1'); sessionStorage.clear(); } catch {}
  });
  await page.reload();
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.status || ''), { timeout: 180_000 }).toBe('open');
  await selectAllObjects(page);
}

// Only the page and its text: no frame, handles or toolbars.
const TEXT_ONLY_CSS = `
.oo-pdf-resize, .oo-pdf-rotate-handle, .oo-pdf-mini-toolbar, [role="tooltip"], .oo-pdf-hit-cycle-hint, .oo-pdf-stack-chip, .oo-pdf-mini-stat { visibility: hidden !important; }
.oo-pdf-textbox, .oo-pdf-textbox:hover, .oo-pdf-textbox.is-selected, [data-selection-key].is-overlap-candidate {
  outline: none !important; box-shadow: none !important; border-color: transparent !important; background-color: transparent !important; }
/* The frame's hem and dark rim (three-tone frames, 2026-12-19) and a tight line's tint are drawn by ::before. */
.oo-pdf-textbox::before { visibility: hidden !important; }
.oo-pdf-oriented-hit-surface { opacity: 0 !important; }
`;

/**
 * The ink extent (pt) of the level label on the screen: the leftmost and rightmost dark column in the band around its
 * baseline (y = 120 pt). The screenshot stays in the test's output folder.
 */
async function screenInkWidth(page: Page, testInfo: TestInfo, name: string) {
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.mouse.move(2, 2);
  await waitIdle(page, 60_000);
  await page.waitForTimeout(1_000);
  const style = await page.addStyleTag({ content: TEXT_ONLY_CSS });
  try {
    const sheet = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
    const scale = sheet.width / PAGE.width;
    const clip = { x: sheet.x + 40 * scale, y: sheet.y + (PAGE.height - 120 - 35) * scale, width: 160 * scale, height: 50 * scale };
    const body = await page.screenshot({ clip });
    writeFileSync(testInfo.outputPath(`screen-${name}.png`), body);
    const columns = await page.evaluate(async data => {
      const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = canvas.getContext('2d')!;
      context.drawImage(bitmap, 0, 0);
      const pixels = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
      const inked: number[] = [];
      for (let x = 0; x < bitmap.width; x += 1) {
        for (let y = 0; y < bitmap.height; y += 1) {
          const index = (y * bitmap.width + x) * 4;
          if (Math.max(pixels[index], pixels[index + 1], pixels[index + 2]) < 190) { inked.push(x); break; }
        }
      }
      return { first: inked[0], last: inked.at(-1), width: bitmap.width };
    }, body.toString('base64'));
    expect(columns.first, `${name}: the label has ink on the screen`).toBeDefined();
    return (columns.last! - columns.first! + 1) / (columns.width / 160);
  } finally {
    await style.evaluate(node => (node as HTMLElement).remove());
  }
}

async function selectLabel(page: Page, text: string) {
  const line = page.locator(`.oo-pdf-textbox[data-current-text*="${text}"]`).first();
  await line.scrollIntoViewIfNeeded();
  await line.click();
  return line;
}

async function committed(page: Page, from: number, what: string) {
  await expect.poll(() => revision(page), { timeout: 120_000 }).toBeGreaterThan(from);
  await expectEditingOn(page, what);
  await waitIdle(page, 60_000);
}

async function miniToolbarStyle(page: Page, text: string, style: 'Bold' | 'Italic') {
  await selectLabel(page, text);
  const bar = page.locator('.oo-pdf-mini-toolbar').first();
  await expect(bar).toBeVisible({ timeout: 30_000 });
  const from = await revision(page);
  await bar.getByRole('button', { name: style, exact: true }).click();
  await committed(page, from, `${style} on "${text}"`);
}

async function historyStep(page: Page, name: 'Undo' | 'Redo') {
  const from = await revision(page);
  await page.getByRole('button', { name, exact: true }).first().click();
  await committed(page, from, name);
}

test.describe('horizontal scaling (Tz) of a CAD label survives every change of its text frame', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('Bold, a new size and typing on a level 66.632 Tz label, then Undo, Redo and a reload', async ({ page }, testInfo) => {
    test.setTimeout(480_000);
    const fixture = testInfo.outputPath('cad-labels.pdf');
    writeFileSync(fixture, await cadLabelsPdf());
    const sourceOrigins = pdfiumOrigins(fixture, '788.64');
    const direction = baselineDirection(sourceOrigins);
    const source = along(sourceOrigins, direction);
    const sourcePoppler = popplerWidth(fixture, '788.64');
    await openFixture(page, fixture);
    const sourceInk = await screenInkWidth(page, testInfo, 'source');
    const checkExport = async (name: string, word: string, scale: number) => {
      const file = await exportPdf(page, testInfo, name);
      expectPositions(along(pdfiumOrigins(file, word), direction), source, scale, `${name}, PDFium`);
      const width = popplerWidth(file, word);
      expect(width / (sourcePoppler * scale), `${name}, Poppler word width ${width.toFixed(2)} pt against ${(sourcePoppler * scale).toFixed(2)} pt`)
        .toBeGreaterThan(0.97);
      expect(width / (sourcePoppler * scale), `${name}, Poppler word width ${width.toFixed(2)} pt against ${(sourcePoppler * scale).toFixed(2)} pt`)
        .toBeLessThan(1.03);
    };
    const checkScreen = async (name: string, scale: number) => {
      const ink = await screenInkWidth(page, testInfo, name);
      expect(ink / (sourceInk * scale), `${name}: ink extent on the screen ${ink.toFixed(2)} pt against ${(sourceInk * scale).toFixed(2)} pt`)
        .toBeGreaterThan(0.94);
      expect(ink / (sourceInk * scale), `${name}: ink extent on the screen ${ink.toFixed(2)} pt against ${(sourceInk * scale).toFixed(2)} pt`)
        .toBeLessThan(1.06);
    };

    await miniToolbarStyle(page, '788.64', 'Bold');
    await checkScreen('bold', 1);
    await checkExport('bold', '788.64', 1);

    // A new size from Properties: the label grows by the size's ratio, not by 1/Tz on top.
    const visibleSize = 8.1576 * K;
    await selectLabel(page, '788.64');
    const inspector = await openLayers(page, 'Properties');
    const sizeField = inspector.locator('.oo-pdf-layer-item.is-active').getByRole('textbox', { name: 'Rich text size', exact: true });
    let from = await revision(page);
    await sizeField.fill('30');
    await sizeField.press('Enter');
    await committed(page, from, 'a new size');
    const sizeScale = 30 / visibleSize;
    await checkScreen('size', sizeScale);
    await checkExport('size', '788.64', sizeScale);

    // Typing: the last digit replaced; "5" has the advance of "4". End goes to the end of the label only when the edit
    // field wraps where the page does (it wrapped after "788." when it ignored the frame's scale).
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    const box = page.locator('.oo-pdf-textbox[data-current-text*="788.64"]').first();
    await box.dblclick();
    await expect(page.locator('.oo-pdf-textbox textarea')).toBeFocused({ timeout: 15_000 });
    await page.keyboard.press('End');
    await page.keyboard.press('Backspace');
    await page.keyboard.type('5');
    from = await revision(page);
    await page.keyboard.press('Control+Enter');
    await committed(page, from, 'typing');
    await checkScreen('typed', sizeScale);
    await checkExport('typed', '788.65', sizeScale);

    await historyStep(page, 'Undo');
    await checkExport('undo', '788.64', sizeScale);
    await historyStep(page, 'Redo');
    await checkExport('redo', '788.65', sizeScale);
    await page.waitForTimeout(2_000); // the workspace writes its record, as a user who reloads a moment later
    await page.reload();
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 120_000 });
    await waitIdle(page, 60_000);
    await expectEditingOn(page, 'after the reload');
    await checkScreen('reload', sizeScale);
    await checkExport('reload', '788.65', sizeScale);
  });

  test('Italic on the turned 66.632 Tz label keeps its extent along the baseline', async ({ page }, testInfo) => {
    test.setTimeout(240_000);
    const fixture = testInfo.outputPath('cad-labels.pdf');
    writeFileSync(fixture, await cadLabelsPdf());
    const sourceOrigins = pdfiumOrigins(fixture, '788.70');
    const direction = baselineDirection(sourceOrigins);
    const source = along(sourceOrigins, direction);
    await openFixture(page, fixture);
    await miniToolbarStyle(page, '788.70', 'Italic');
    expectPositions(along(pdfiumOrigins(await exportPdf(page, testInfo, 'italic'), '788.70'), direction), source, 1, 'italic');
    await historyStep(page, 'Undo');
    await historyStep(page, 'Redo');
    expectPositions(along(pdfiumOrigins(await exportPdf(page, testInfo, 'italic-redo'), '788.70'), direction), source, 1, 'italic, redo');
  });

  test('Bold on the label 788.70 of CAD plan keeps its width', async ({ page }, testInfo) => {
    test.skip(!existsSync(CAD_PLAN), MISSING_PRIVATE_PDF);
    test.setTimeout(600_000);
    const sourceOrigins = pdfiumOrigins(CAD_PLAN, '788.70');
    const direction = baselineDirection(sourceOrigins);
    const source = along(sourceOrigins, direction);
    await openFixture(page, CAD_PLAN);
    await miniToolbarStyle(page, '788.70', 'Bold');
    const file = await exportPdf(page, testInfo, 'lageplan-bold');
    expectPositions(along(pdfiumOrigins(file, '788.70'), direction), source, 1, 'CAD plan 788.70 bold');
    expect(readFileSync(file).byteLength).toBeGreaterThan(0);
  });
});
