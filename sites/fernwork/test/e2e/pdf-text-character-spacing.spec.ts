import { test, expect, Page, TestInfo } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { PDFDocument, PDFName } from 'pdf-lib';
import { openPdfTools, uploadPdf, selectAllObjects } from './util';
import { waitIdle } from './support/editor';

// Character and word spacing (Tc, Tw) survive Bold (interne Notiz shaped-frame-loses-tc-tw): a source line turned
// into a shaped text frame by a style change lost them, so Bold on a justified line (Tw, as office writers set it) or
// a letter-spaced one (Tc) drew it shorter and closed its word gaps. The frame keeps them in its Block (writer, cold
// verifier, layout), in the saved file (PDFium's glyph origins, Poppler's word widths), after Undo, Redo and a reload.
//
// The line is digits, space and period in Arial without its font program: Liberation Sans Bold, the editor's face for
// it, has the same advances, so Bold moves no glyph. Tolerance: 0.5 % of the line's extent + 0.05 pt (HarfBuzz
// 1/2048 em against /Widths 1/1000 em, float32 matrices); a Poppler word gets 1 % + 0.1 pt (its box is ink-based).
// Losing `1 Tc` moves the last glyph by 13 pt × 2.5 (18 % of the extent), losing `3 Tw` by 6 pt × 2.5 (8 %).

const PAGE = { width: 420, height: 300 };
const K = 2.5;
const LINE = '120 345 678.90';

/** The line at 10 pt × 2.5 with `tc` Tc and `tw` Tw, as a justified or letter-spaced office line. */
async function spacedLinePdf(tc: number, tw: number) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([PAGE.width, PAGE.height]);
  const widths = Array.from({ length: 26 }, (_, index) => [0, 14, 15].includes(index) ? 278 : 556); // 32..57: space . /
  const font = pdf.context.register(pdf.context.obj({ Type: 'Font', Subtype: 'TrueType', BaseFont: 'Arial',
    Encoding: 'WinAnsiEncoding', FirstChar: 32, LastChar: 57, Widths: widths }));
  page.node.set(PDFName.of('Resources'), pdf.context.obj({ Font: { F0: font } }));
  page.node.addContentStream(pdf.context.register(pdf.context.flateStream(
    `BT 0 g ${tc} Tc ${tw} Tw /F0 10 Tf ${K} 0 0 ${K} 30 150 Tm (${LINE})Tj ET`,
  )));
  return pdf.save({ useObjectStreams: false });
}

/** Distances of the glyph origins of `text` from the first along the (level) baseline, as PDFium reads them. */
function pdfiumAlong(file: string, text: string): number[] {
  const result = JSON.parse(execFileSync(process.execPath,
    ['test/helpers/inspect-native-text-characters.mjs', file, text], { encoding: 'utf8' }));
  const xs = result.characters.filter((character: any) => character.value.trim()).map((character: any) => character.origin[0]);
  return xs.map((x: number) => x - xs[0]);
}

function expectPositions(actual: number[], expected: number[], what: string) {
  expect(actual.length, `${what}: glyph count`).toBe(expected.length);
  const tolerance = 0.005 * expected.at(-1)! + 0.05;
  actual.forEach((value, index) => expect(Math.abs(value - expected[index]),
    `${what}: glyph ${index} at ${value.toFixed(2)} pt, expected ${expected[index].toFixed(2)} pt (± ${tolerance.toFixed(2)})`)
    .toBeLessThanOrEqual(tolerance));
}

/** Poppler's word boxes of the line: their widths. */
function popplerWidths(file: string) {
  const xml = execFileSync('pdftotext', ['-bbox', file, '-'], { encoding: 'utf8' });
  return [...xml.matchAll(/<word xMin="([\d.]+)" yMin="[\d.]+" xMax="([\d.]+)" yMax="[\d.]+">([^<]*)<\/word>/gu)]
    .map(item => ({ word: item[3], width: Number(item[2]) - Number(item[1]), xMin: Number(item[1]) }));
}

function expectPopplerWords(actual: ReturnType<typeof popplerWidths>, expected: ReturnType<typeof popplerWidths>, what: string) {
  expect(actual.map(item => item.word), `${what}: Poppler words`).toEqual(expected.map(item => item.word));
  actual.forEach((item, index) => {
    const source = expected[index];
    const tolerance = 0.01 * source.width + 0.1;
    expect(Math.abs(item.width - source.width), `${what}: Poppler width of "${item.word}" ${item.width.toFixed(2)} pt, source ${source.width.toFixed(2)} pt`)
      .toBeLessThanOrEqual(tolerance);
    // The word gaps: each word starts where the source's did, relative to the first.
    const offset = (item.xMin - actual[0].xMin) - (source.xMin - expected[0].xMin);
    expect(Math.abs(offset), `${what}: Poppler start of "${item.word}" off by ${offset.toFixed(2)} pt`).toBeLessThanOrEqual(0.005 * (expected.at(-1)!.xMin - expected[0].xMin) + 0.1);
  });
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

async function committed(page: Page, from: number, what: string) {
  await expect.poll(() => revision(page), { timeout: 120_000 }).toBeGreaterThan(from);
  await page.waitForTimeout(1_500);
  expect(await recovery(page), `${what}: editing stays on`).toEqual({ editingBlocked: false, error: null });
  await waitIdle(page, 60_000);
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

async function bold(page: Page) {
  const line = page.locator(`.oo-pdf-textbox[data-current-text*="678.90"]`).first();
  await line.scrollIntoViewIfNeeded();
  await line.click();
  const bar = page.locator('.oo-pdf-mini-toolbar').first();
  await expect(bar).toBeVisible({ timeout: 30_000 });
  const from = await revision(page);
  await bar.getByRole('button', { name: 'Bold', exact: true }).click();
  await committed(page, from, 'Bold');
}

async function historyStep(page: Page, name: 'Undo' | 'Redo') {
  const from = await revision(page);
  await page.getByRole('button', { name, exact: true }).first().click();
  await committed(page, from, name);
}

async function pageShot(page: Page, testInfo: TestInfo, name: string) {
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.mouse.move(2, 2);
  await waitIdle(page, 60_000);
  await page.waitForTimeout(800);
  await page.locator('.oo-pdf-page-surface').first().screenshot({ path: testInfo.outputPath(`screen-${name}.png`) });
}

test.describe('character and word spacing (Tc, Tw) of a line survive Bold', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  for (const { tc, tw } of [{ tc: 1, tw: 3 }, { tc: 0, tw: 3 }]) {
    test(`Bold on a line with ${tc} Tc ${tw} Tw keeps its length and word gaps, after Undo, Redo and a reload`, async ({ page }, testInfo) => {
      test.setTimeout(420_000);
      const fixture = testInfo.outputPath('spaced-line.pdf');
      writeFileSync(fixture, await spacedLinePdf(tc, tw));
      const source = pdfiumAlong(fixture, LINE.replace(/ /gu, ''));
      const sourceWords = popplerWidths(fixture);
      expect(sourceWords.map(item => item.word)).toEqual(LINE.split(' '));
      await openFixture(page, fixture);
      await pageShot(page, testInfo, 'source');
      const checkExport = async (name: string) => {
        const file = await exportPdf(page, testInfo, name);
        expectPositions(pdfiumAlong(file, LINE.replace(/ /gu, '')), source, `${name}, PDFium`);
        expectPopplerWords(popplerWidths(file), sourceWords, `${name}, Poppler`);
      };

      await bold(page);
      await pageShot(page, testInfo, 'bold');
      await checkExport('bold');
      await historyStep(page, 'Undo');
      await checkExport('undo');
      await historyStep(page, 'Redo');
      await checkExport('redo');
      await page.waitForTimeout(2_000); // the workspace writes its record, as a user who reloads a moment later
      await page.reload();
      await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 120_000 });
      await waitIdle(page, 60_000);
      await checkExport('reload');
    });
  }
});
