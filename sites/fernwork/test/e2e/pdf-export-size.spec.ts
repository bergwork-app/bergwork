import { test, expect, type Page } from '@playwright/test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  PDFArray, PDFDocument, PDFName, PDFRef, PDFString, StandardFonts,
  drawObject, popGraphicsState, pushGraphicsState, scale, translate,
} from 'pdf-lib';
import {
  ARTIFACTS, extractPdfText, openPdfTools, parsePdf, switchTab, uploadPdf, validatePdfWithExternalReaders,
} from './util';

// Exports used to be written by PDFium / pdf-lib without object streams and
// with every shared resource copied once per page, so an edited export of an
// object-stream PDF grew to 2-2.5x its source (BSI report 2.46 MB -> 6.04 MB,
// arXiv merge 3.2 MB -> 5.1 MB). The fixture is object-stream packed and has
// many small objects (links) plus one incompressible image on every page.
const PAGE_COUNT = 30;

async function objectStreamFixture(dir: string) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  let seed = 1234567;
  const noise = new Uint8Array(96 * 96 * 3).map(() => {
    seed = (seed * 1103515245 + 12345) >>> 0;
    return seed >>> 24;
  });
  const image = pdf.context.register(pdf.context.flateStream(noise, {
    Type: 'XObject', Subtype: 'Image', Width: 96, Height: 96, ColorSpace: 'DeviceRGB', BitsPerComponent: 8,
  }));
  for (let pageIndex = 0; pageIndex < PAGE_COUNT; pageIndex += 1) {
    const page = pdf.addPage([595, 842]);
    page.drawText(`Object stream page ${pageIndex + 1}`, { x: 50, y: 790, size: 18, font });
    page.node.setXObject(PDFName.of('Noise'), image);
    page.pushOperators(pushGraphicsState(), translate(420, 700), scale(96, 96), drawObject('Noise'), popGraphicsState());
    const annots: PDFRef[] = [];
    for (let index = 0; index < 24; index += 1) {
      const y = 740 - index * 26;
      page.drawText(`Link ${index + 1} on page ${pageIndex + 1}`, { x: 50, y, size: 10, font });
      annots.push(pdf.context.register(pdf.context.obj({
        Type: 'Annot', Subtype: 'Link', Rect: [50, y - 2, 200, y + 10], Border: [0, 0, 0],
        A: { Type: 'Action', S: 'URI', URI: PDFString.of(`https://example.com/p${pageIndex + 1}/l${index + 1}`) },
      })));
    }
    page.node.set(PDFName.of('Annots'), pdf.context.obj(annots));
  }
  const path = join(dir, 'object-streams.pdf');
  writeFileSync(path, await pdf.save({ useObjectStreams: true }));
  return path;
}

function renderPage(path: string, pageNumber: number, dir: string, name: string) {
  const out = join(dir, `${name}.png`);
  const result = spawnSync('mutool', ['draw', '-q', '-r', '48', '-o', out, path, String(pageNumber)], { encoding: 'utf8' });
  expect(result.status, result.stderr).toBe(0);
  return readFileSync(out);
}

function pageRotations(path: string) {
  const info = spawnSync('pdfinfo', ['-f', '1', '-l', '999', path], { encoding: 'utf8' });
  expect(info.status, info.stderr).toBe(0);
  return [...info.stdout.matchAll(/^Page\s+\d+\s+rot:\s+(\d+)/gm)].map(match => Number(match[1]));
}

async function openDocumentPanel(page: Page) {
  await switchTab(page, 'document');
}

async function appendPdf(page: Page, path: string, expectedPages: number) {
  await openDocumentPanel(page);
  // The thumbnail grid is virtualized; its trailing "Add" tile renders once
  // the grid is scrolled to the end.
  await page.locator('.oo-pdf-thumb-grid').evaluate(node => { node.scrollTop = node.scrollHeight; });
  await page.getByRole('button', { name: 'Append PDF or image' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add pages' });
  await expect(dialog).toBeVisible();
  const chooser = page.waitForEvent('filechooser');
  await dialog.getByRole('button', { name: 'Open PDF or image', exact: true }).click();
  await (await chooser).setFiles(path);
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(expectedPages, { timeout: 60_000 });
}

// Exports of a 30-60 page document can take longer than util's 30 s default.
async function exportDownload(page: Page, prefix: string) {
  const pending = page.waitForEvent('download', { timeout: 120_000 });
  await page.getByRole('button', { name: /^Save PDF$/ }).click();
  const download = await pending;
  const path = join(ARTIFACTS, `${prefix}-${download.suggestedFilename()}`);
  await download.saveAs(path);
  return { path, bytes: readFileSync(path) };
}

function expectPackedObjectStreams(bytes: Buffer) {
  expect(bytes.toString('latin1')).toMatch(/\/Type\s*\/ObjStm/);
}

test.describe('Export size', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => { try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } sessionStorage.clear(); } catch {} });
  });

  test('a PDFium session export keeps object streams and stays near the source size', async ({ page }) => {
    test.setTimeout(180_000);
    const dir = mkdtempSync(join(tmpdir(), 'fernwork-export-size-'));
    const source = await objectStreamFixture(dir);
    const sourceBytes = readFileSync(source);
    await openPdfTools(page, 'document');
    await uploadPdf(page, source);
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
    await openDocumentPanel(page);
    await page.getByRole('button', { name: 'Rotate all right', exact: true }).click();
    await expect.poll(() => page.evaluate(() => (window as any).__fernworkLastPdfRotationNormalize?.pages?.[0]?.rotation))
      .toBe(90);
    const { bytes, path } = await exportDownload(page, 'size-session');

    expect(bytes.byteLength, `${bytes.byteLength} vs source ${sourceBytes.byteLength}`)
      .toBeLessThanOrEqual(sourceBytes.byteLength * 1.2);
    expectPackedObjectStreams(bytes);
    expect(pageRotations(path)).toEqual(Array(PAGE_COUNT).fill(90));
    expect(await extractPdfText(bytes)).toBe(await extractPdfText(sourceBytes));
    expect(validatePdfWithExternalReaders(path).length).toBeGreaterThan(0);
  });

  test('page-copy exports share resources per source and render losslessly', async ({ page }) => {
    test.setTimeout(240_000);
    const dir = mkdtempSync(join(tmpdir(), 'fernwork-export-size-'));
    const source = await objectStreamFixture(dir);
    const sourceBytes = readFileSync(source);
    await openPdfTools(page, 'document');
    await uploadPdf(page, source);
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
    await appendPdf(page, source, PAGE_COUNT * 2);
    // Delete the first page so the export cannot fall back to source bytes.
    await page.locator('.oo-pdf-thumb-grid').evaluate(node => { node.scrollTop = 0; });
    await page.locator('.oo-pdf-thumb-label').filter({ hasText: /^1$/ }).locator('..').click();
    await page.getByRole('button', { name: 'Delete page', exact: true }).click();
    await expect(page.locator('.oo-pdf-sheet')).toHaveCount(PAGE_COUNT * 2 - 1);
    const { bytes, path } = await exportDownload(page, 'size-merge');

    expect(bytes.byteLength, `${bytes.byteLength} vs two sources ${2 * sourceBytes.byteLength}`)
      .toBeLessThanOrEqual(2 * sourceBytes.byteLength * 1.2);
    expectPackedObjectStreams(bytes);
    expect((await parsePdf(bytes)).getPageCount()).toBe(PAGE_COUNT * 2 - 1);
    expect(validatePdfWithExternalReaders(path).length).toBeGreaterThan(0);
    // Lossless: the former page 2 and the appended copy's page 30 render
    // exactly like their source pages.
    expect(renderPage(path, 1, dir, 'export-1').equals(renderPage(source, 2, dir, 'source-2'))).toBe(true);
    expect(renderPage(path, PAGE_COUNT * 2 - 1, dir, 'export-last').equals(renderPage(source, PAGE_COUNT, dir, 'source-last')))
      .toBe(true);
  });

  test('a duplicated page keeps its own annotation objects', async ({ page }) => {
    test.setTimeout(180_000);
    const dir = mkdtempSync(join(tmpdir(), 'fernwork-export-size-'));
    const source = await objectStreamFixture(dir);
    await openPdfTools(page, 'document');
    await uploadPdf(page, source);
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
    await openDocumentPanel(page);
    await page.getByRole('button', { name: /^Duplicate$/ }).click();
    await expect(page.locator('.oo-pdf-sheet')).toHaveCount(PAGE_COUNT + 1);
    const { bytes, path } = await exportDownload(page, 'size-duplicate');
    const pdf = await parsePdf(bytes);
    const annotRefs = (index: number) => {
      const annots = pdf.getPage(index).node.lookup(PDFName.of('Annots'), PDFArray);
      return annots.asArray().map(ref => (ref as PDFRef).toString());
    };
    const first = annotRefs(0);
    const second = annotRefs(1);
    expect(first).toHaveLength(24);
    expect(second).toHaveLength(24);
    expect(first.filter(ref => second.includes(ref))).toEqual([]);
    expect(validatePdfWithExternalReaders(path).length).toBeGreaterThan(0);
  });
});
