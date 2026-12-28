import { test, expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument, PDFName } from 'pdf-lib';
import { clickAndDownload, REPO_ROOT, openLayers, openPdfTools, openPropertySection, selectAllObjects, uploadPdf } from './util';
import { createAdvanceMeasurer, subsetTrueTypeFont } from '../../../../packages/pdf-editor/src/pdf-editor/ocr/truetype-subset.js';

// On the shipped page the service worker keeps a font it has loaded once and answers without the network: a font that cannot be
// loaded has to be one it does not have.
test.use({ serviceWorkers: 'block' });

// A retyped line whose embedded font lacks a glyph is rewritten in a bundled
// metric twin (Calibri -> Carlito). That font must be embedded as a subset of
// the glyphs used, not the whole 600 KB program, while every glyph still
// draws, undo/redo keep working, and a fresh reopen of the export can take
// characters the subset lacks.
test.use({ viewport: { width: 1440, height: 900 } });

const SOURCE_TEXT = 'Hello World';
const CARLITO = join(REPO_ROOT, 'tools/vendor/pdf-tools/fallback-fonts/latin/Carlito-Regular.ttf');

// A Word-style PDF: one line in a subset TrueType "Calibri" that only has the
// glyphs of SOURCE_TEXT (outlines borrowed from Carlito, its metric twin).
async function calibriSubsetFixture(path: string) {
  const carlito = new Uint8Array(readFileSync(CARLITO));
  const program = subsetTrueTypeFont(carlito, [...SOURCE_TEXT].map(char => char.codePointAt(0)!)).bytes;
  const advance = createAdvanceMeasurer(program);
  const document = await PDFDocument.create();
  const page = document.addPage([420, 300]);
  const context = document.context;
  const fontFile = context.flateStream(program, { Length1: program.byteLength });
  const descriptor = context.obj({
    Type: 'FontDescriptor', FontName: 'ABCDEE+Calibri', Flags: 32,
    FontBBox: [-503, -250, 1240, 750], ItalicAngle: 0, Ascent: 750, Descent: -250, CapHeight: 632, StemV: 80,
    FontFile2: context.register(fontFile),
  });
  const font = context.obj({
    Type: 'Font', Subtype: 'TrueType', BaseFont: 'ABCDEE+Calibri', Encoding: 'WinAnsiEncoding',
    FirstChar: 32, LastChar: 126,
    Widths: Array.from({ length: 95 }, (_, index) => Math.round(advance(String.fromCharCode(32 + index)) * 1000)),
    FontDescriptor: context.register(descriptor),
  });
  page.node.set(PDFName.of('Resources'), context.obj({ Font: { F1: context.register(font) } }));
  page.node.set(PDFName.of('Contents'), context.register(context.flateStream(
    `BT /F1 20 Tf 60 200 Td (${SOURCE_TEXT}) Tj ET`,
  )));
  writeFileSync(path, await document.save({ useObjectStreams: false }));
}

// real-pdf-util's openRealPdf with the floating toolbar's Select popover
// (every object type selectable) instead of the former single Select button.
async function openRealPdf(page: Page, path: string) {
  await page.goto('/');
  await page.evaluate(async () => {
    try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } sessionStorage.clear(); localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {}
    await new Promise<void>(done => {
      const request = indexedDB.deleteDatabase('oo-pdf-workbench');
      request.onsuccess = request.onerror = request.onblocked = () => done();
    });
  });
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await expect(page.locator('.oo-pdf-sheet').first()).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.status || ''),
    { timeout: 30_000 }).toBe('open');
  await selectAllObjects(page);
  await page.evaluate(() => document.querySelectorAll('.toast, .oo-consent-notice').forEach(node => node.remove()));
}

const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));

async function waitForCommit(page: Page, before: number) {
  await expect.poll(() => revision(page), { timeout: 60_000 }).toBeGreaterThan(before);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
}

async function exportPdf(page: Page, name: string) {
  return clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), name);
}

function fontLine(path: string, pattern: RegExp) {
  return execFileSync('pdffonts', [path], { encoding: 'utf8' }).split('\n').filter(line => pattern.test(line));
}

// Every word of `words` is present in Poppler's text and paints ink in both
// Poppler and MuPDF renders: a glyph missing from the subset would extract
// but draw nothing.
function assertWordsDrawn(path: string, words: string[]) {
  const directory = mkdtempSync(join(tmpdir(), 'fernwork-subset-ink-'));
  const bbox = execFileSync('pdftotext', ['-bbox', path, '-'], { encoding: 'utf8' });
  const boxes = [...bbox.matchAll(/<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">([^<]*)<\/word>/gu)]
    .map(match => ({ box: match.slice(1, 5).map(Number), text: match[5] }));
  const scale = 2;
  execFileSync('pdftoppm', ['-r', String(72 * scale), '-gray', '-singlefile', path, join(directory, 'poppler')]);
  execFileSync('mutool', ['draw', '-q', '-r', String(72 * scale), '-c', 'gray', '-o', join(directory, 'mupdf.pgm'), path, '1']);
  for (const raster of [join(directory, 'poppler.pgm'), join(directory, 'mupdf.pgm')]) {
    const bytes = readFileSync(raster);
    const header = bytes.toString('latin1', 0, 64).match(/^P5\s+(\d+)\s+(\d+)\s+(\d+)\s/u)!;
    const [width, height] = [Number(header[1]), Number(header[2])];
    const pixels = bytes.subarray(header[0].length);
    for (const word of words) {
      const hit = boxes.find(box => box.text === word);
      expect(hit, `pdftotext finds “${word}”`).toBeTruthy();
      const [left, top, right, bottom] = hit!.box.map(value => Math.round(value * scale));
      let ink = 0;
      for (let y = Math.max(0, top); y < Math.min(height, bottom); y += 1) {
        for (let x = Math.max(0, left); x < Math.min(width, right); x += 1) if (pixels[y * width + x] < 128) ink += 1;
      }
      expect(ink, `“${word}” paints in ${raster}`).toBeGreaterThan(4);
    }
  }
}

test('a bundled substitute font is embedded as a subset that still draws and extends after reopening', async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  const fixture = testInfo.outputPath('calibri-subset.pdf');
  await calibriSubsetFixture(fixture);
  const sourceSize = statSync(fixture).size;
  await openRealPdf(page, fixture);

  const run = page.locator(`.oo-pdf-textbox[data-source-text*="${SOURCE_TEXT}"]`).first();
  await expect(run).toBeAttached({ timeout: 30_000 });
  await run.click();
  await run.dblclick();
  const editor = run.locator('textarea');
  await expect(editor).toBeVisible();
  let before = await revision(page);
  await editor.press('End');
  // Each new glyph is its own word so the ink check covers it alone.
  await editor.type(' Ä w ß');
  await editor.press('Control+Enter');
  await waitForCommit(page, before);
  await expect(page.locator('.oo-pdf-session-notice', { hasText: 'Choose a font' })).toHaveCount(0);

  const edited = await exportPdf(page, 'subset-edited');
  // The line keeps its font; only what that lacks is embedded beside it.
  expect(fontLine(edited.path, /Calibri/u)).toHaveLength(1);
  const carlito = fontLine(edited.path, /Carlito/u);
  expect(carlito).toHaveLength(1);
  expect(carlito[0]).toMatch(/^[A-Z]{6}\+Carlito-Regular\s+CID TrueType\s+Identity-H\s+yes\s+yes\s+yes/u);
  expect(edited.bytes.byteLength - sourceSize, 'export growth in bytes').toBeLessThan(40 * 1024);
  assertWordsDrawn(edited.path, ['Hello', 'World', 'Ä', 'w', 'ß']);

  before = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await waitForCommit(page, before);
  const undone = await exportPdf(page, 'subset-undone');
  expect(fontLine(undone.path, /Carlito/u)).toHaveLength(0);
  expect(execFileSync('pdftotext', [undone.path, '-'], { encoding: 'utf8' })).toContain(SOURCE_TEXT);

  before = await revision(page);
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await waitForCommit(page, before);
  const redone = await exportPdf(page, 'subset-redone');
  expect(fontLine(redone.path, /Carlito/u)[0]).toMatch(/^[A-Z]{6}\+Carlito-Regular\s+CID TrueType/u);
  assertWordsDrawn(redone.path, ['Hello', 'World', 'Ä', 'w', 'ß']);

  // Fresh reopen: one line in its own font, which takes characters neither its font nor the first subset has.
  await openRealPdf(page, edited.path);
  const line = page.locator('.oo-pdf-textbox[data-source-text="Hello World Ä w ß"]');
  await expect(line).toHaveCount(1, { timeout: 30_000 });
  await line.click();
  await line.dblclick();
  before = await revision(page);
  await line.locator('textarea').press('End');
  await line.locator('textarea').type(' Ω z');
  await line.locator('textarea').press('Control+Enter');
  await waitForCommit(page, before);
  const extended = await exportPdf(page, 'subset-extended');
  // The letters completed before and now share one subset; the line's own font is still there.
  const extendedFont = fontLine(extended.path, /Carlito/u);
  expect(extendedFont).toHaveLength(1);
  expect(extendedFont[0]).toMatch(/^[A-Z]{6}\+Carlito-Regular\s+CID TrueType\s+Identity-H\s+yes\s+yes\s+yes/u);
  expect(extendedFont[0].slice(0, 6)).not.toBe(carlito[0].slice(0, 6));
  expect(fontLine(extended.path, /Calibri/u)).toHaveLength(1);
  assertWordsDrawn(extended.path, ['Hello', 'World', 'Ä', 'w', 'ß', 'Ω', 'z']);
});

test('re-editing a reopened export while its built-in font cannot be loaded explains why and works once it can', async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  const fixture = testInfo.outputPath('calibri-subset.pdf');
  await calibriSubsetFixture(fixture);
  await openRealPdf(page, fixture);
  const run = page.locator(`.oo-pdf-textbox[data-source-text*="${SOURCE_TEXT}"]`).first();
  await expect(run).toBeAttached({ timeout: 30_000 });
  await run.click();
  await run.dblclick();
  let before = await revision(page);
  await run.locator('textarea').press('End');
  await run.locator('textarea').type(' Ä');
  await run.locator('textarea').press('Control+Enter');
  await waitForCommit(page, before);
  const edited = await exportPdf(page, 'subset-offline-source');

  // Offline (or a blocked request): the full Carlito program cannot be fetched.
  let blocked = 0;
  await page.route('**/fallback-fonts/**', route => { blocked += 1; return route.abort('internetdisconnected'); });
  await openRealPdf(page, edited.path);
  const editFrame = async (suffix: string) => {
    const frame = page.locator('.oo-pdf-textbox[data-source-text*="Hello World"]').first();
    await expect(frame).toBeAttached({ timeout: 30_000 });
    await frame.scrollIntoViewIfNeeded();
    await frame.dblclick();
    const editor = page.locator('.oo-pdf-textbox textarea').first();
    await expect(editor).toBeVisible();
    await editor.press('End');
    await editor.type(suffix);
    await editor.press('Control+Enter');
  };
  before = await revision(page);
  await editFrame(' z');
  const notice = page.getByText(/This text uses Carlito, a font built into Fernwork, and it could not be loaded \(are you offline\?\)\. Nothing was changed in your PDF\. Connect to the internet and try again\./u);
  await expect(notice.first()).toBeVisible({ timeout: 30_000 });
  expect(await page.evaluate(() => (window as any).__fernworkLastTextCommitError?.code)).toBe('font-unavailable');
  await expect(page.getByText(/could not be uniquely bound/u)).toHaveCount(0);
  expect(blocked).toBeGreaterThan(0);
  // Persistent, and nothing was written.
  await page.waitForTimeout(6_000);
  await expect(notice.first()).toBeVisible();
  expect(await revision(page)).toBe(before);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');

  // Back online: the kept text goes through with the whole font available.
  await page.unroute('**/fallback-fonts/**');
  before = await revision(page);
  await page.getByRole('alert', { name: 'Text not applied' }).getByRole('button', { name: 'Try again' }).click();
  await waitForCommit(page, before);
  const retried = await exportPdf(page, 'subset-online-retry');
  expect(fontLine(retried.path, /Carlito/u)[0]).toMatch(/^[A-Z]{6}\+Carlito-Regular\s+CID TrueType/u);
  assertWordsDrawn(retried.path, ['Hello', 'World', 'Ä', 'z']);
});
