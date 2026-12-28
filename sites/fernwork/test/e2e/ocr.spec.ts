import { test, expect } from '@playwright/test';
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { openPdfTools, uploadPdf, switchTab, clearToasts, clickAndDownload, fixturePath,
  openPdfJsNodeDocument, closeToolsDrawer } from './util';

function command(name: string, args: string[]) {
  const result = spawnSync(name, args, { encoding: 'utf8' });
  expect(result.status, `${name}: ${result.stderr}`).toBe(0);
  return result.stdout;
}

function popplerRenders(pdf: string, prefix: string) {
  command('pdftoppm', ['-r', '96', pdf, prefix]);
  return [1, 2, 3].map(page => readFileSync(`${prefix}-${page}.ppm`));
}

// Two single-spaced paragraphs side by side, like a two-column report page.
const LEFT_COLUMN = [
  'Apples grow in the northern valley',
  'where farmers carry baskets to the',
  'market once the rain returns every',
  'autumn morning and children play',
  'beside the river until the bakers',
  'open their doors on Saturday.',
];
const RIGHT_COLUMN = [
  'Engineers design modern bridges',
  'while trains leave the station at',
  'every hour and musicians rehearse',
  'until midnight so that doctors can',
  'visit patients at noon and pilots',
  'check the weather reports again.',
];

// A scanned two-column page: vector text rendered to a 150 dpi image, so
// the PDF has no text layer and Tesseract has to find the columns.
async function makeTwoColumnScan(dir: string) {
  const vector = await PDFDocument.create();
  const font = await vector.embedFont(StandardFonts.Helvetica);
  const page = vector.addPage([612, 420]);
  LEFT_COLUMN.forEach((line, index) => page.drawText(line, { x: 40, y: 360 - index * 15, size: 12, font }));
  RIGHT_COLUMN.forEach((line, index) => page.drawText(line, { x: 320, y: 360 - index * 15, size: 12, font }));
  const vectorPath = join(dir, 'two-column-vector.pdf');
  writeFileSync(vectorPath, await vector.save());
  command('pdftoppm', ['-r', '150', '-png', '-singlefile', vectorPath, join(dir, 'two-column')]);
  const scan = await PDFDocument.create();
  const image = await scan.embedPng(readFileSync(join(dir, 'two-column.png')));
  scan.addPage([612, 420]).drawImage(image, { x: 0, y: 0, width: 612, height: 420 });
  const scanPath = join(dir, 'two-column-scan.pdf');
  writeFileSync(scanPath, await scan.save());
  return scanPath;
}

test.describe('OCR tab', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => { try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } sessionStorage.clear(); } catch {} });
  });

  test('T3 OCR UI renders and start button reacts', async ({ page }) => {
    await openPdfTools(page, 'ocr');
    await uploadPdf(page, 'scanned.pdf');
    await switchTab(page, 'ocr');
    await clearToasts(page);

    await expect(page.getByLabel('Language')).toBeVisible();
    await expect(page.locator('.oo-pdf-drawer').getByLabel('Pages')).toBeVisible();
    await expect(page.getByRole('button', { name: /^Run OCR$/ })).toBeVisible();

    if (process.env.SKIP_OCR === '1') {
      test.info().annotations.push({ type: 'skipped', description: 'SKIP_OCR=1' });
      return;
    }

    await page.locator('.oo-pdf-drawer').getByLabel('Pages').fill('1');
    await page.getByRole('button', { name: /^Run OCR$/ }).click();
    await expect(page.locator('.oo-pdf-output')).not.toHaveValue('', { timeout: 180_000 });
  });

  test('Make searchable adds invisible Unicode text, survives reload, and is undoable', async ({ page }) => {
    test.setTimeout(240_000);
    const source = fixturePath('ocr-image-only-rotated.pdf');
    expect(command('pdftotext', [source, '-']).trim()).toBe('');
    await openPdfTools(page, 'ocr');
    await uploadPdf(page, source);
    await switchTab(page, 'ocr');
    await page.getByRole('button', { name: 'Make searchable' }).click();
    await expect(page.locator('.oo-pdf-mini-stat', { hasText: /Searchable text added:/ })).toBeVisible({ timeout: 180_000 });
    const recognized = await page.locator('.oo-pdf-output').inputValue();
    const recognizedWords = recognized.replace(/--- Page \d+ ---/gu, '').match(/[\p{L}\p{N}]{3,}/gu) || [];
    expect(recognizedWords.length).toBeGreaterThan(0);
    await switchTab(page, 'find');
    await page.getByRole('searchbox', { name: 'Find in PDF' }).fill(recognizedWords[0]!);
    await expect(page.locator('.oo-pdf-search-count')).toHaveText(/[1-9]\d*\/[1-9]\d*/u, { timeout: 30_000 });

    const exported = await clickAndDownload(page,
      () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'ocr-searchable');
    const extracted = command('pdftotext', [exported.path, '-']).toLocaleLowerCase();
    const extractedPages = extracted.split('\f').slice(0, 3);
    expect(extractedPages).toHaveLength(3);
    for (const text of extractedPages) expect(text).toContain('searchable pdf');
    const recognizedWord = recognizedWords.find(word => extracted.includes(word.toLocaleLowerCase()));
    expect(recognizedWord).toBeTruthy();
    const pdfjs = await openPdfJsNodeDocument(exported.bytes);
    const firstItems = (await (await pdfjs.getPage(1)).getTextContent()).items as any[];
    const rotatedItems = (await (await pdfjs.getPage(2)).getTextContent()).items as any[];
    const firstTransform = firstItems.find(item => String(item.str || '').trim().length >= 3)?.transform;
    const rotatedTransform = rotatedItems.find(item => String(item.str || '').trim().length >= 3)?.transform;
    expect(Math.abs(firstTransform?.[0] || 0)).toBeGreaterThan(Math.abs(firstTransform?.[1] || 0) * 2);
    expect(Math.abs(rotatedTransform?.[1] || 0)).toBeGreaterThan(Math.abs(rotatedTransform?.[0] || 0) * 2);
    const thirdItems = (await (await pdfjs.getPage(3)).getTextContent()).items as any[];
    const thirdTransform = thirdItems.find(item => String(item.str || '').trim().length >= 3)?.transform;
    expect(Math.abs(thirdTransform?.[1] || 0)).toBeGreaterThan(Math.abs(thirdTransform?.[0] || 0) * 2);
    await pdfjs.destroy();
    const dir = mkdtempSync(join(tmpdir(), 'fernwork-ocr-'));
    const originalPixels = popplerRenders(source, join(dir, 'original'));
    const exportedPixels = popplerRenders(exported.path, join(dir, 'exported'));
    for (let index = 0; index < originalPixels.length; index += 1) {
      expect(Buffer.compare(originalPixels[index], exportedPixels[index])).toBe(0);
    }

    await closeToolsDrawer(page);
    await page.getByRole('button', { name: 'Undo' }).click();
    const undone = await clickAndDownload(page,
      () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'ocr-undone');
    expect(command('pdftotext', [undone.path, '-']).trim()).toBe('');
    await page.getByRole('button', { name: 'Redo' }).click();
    await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
    await page.reload();
    await page.waitForFunction(() => !!document.querySelector('.oo-pdf-sheet canvas'));
    const recovered = await clickAndDownload(page,
      () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'ocr-recovered');
    expect(command('pdftotext', [recovered.path, '-']).toLocaleLowerCase()).toContain(recognizedWord!.toLocaleLowerCase());
  });

  test('Make searchable rejects a document changed during recognition', async ({ page }) => {
    test.setTimeout(240_000);
    await openPdfTools(page, 'ocr');
    await uploadPdf(page, 'ocr-image-only-rotated.pdf');
    await switchTab(page, 'ocr');
    // A warm OCR worker recognises this one-line page in well under a second,
    // faster than the rotation below can land. Hold recognition open so the
    // document really changes while OCR runs.
    await page.evaluate(() => { (window as any).__fernworkOcrRecognizeDelayMs = 6000; });
    const searchable = page.getByRole('button', { name: 'Make searchable' });
    await searchable.click();
    await expect(searchable).toBeDisabled();
    await expect(page.locator('.oo-pdf-mini-stat', { hasText: /OCR page 1/u })).toBeVisible({ timeout: 30_000 });
    await closeToolsDrawer(page);
    const rotate = page.getByRole('button', { name: 'Rotate page right' });
    await expect(rotate).toBeEnabled({ timeout: 30_000 });
    await rotate.click();
    await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
    await switchTab(page, 'ocr');
    await expect(searchable).toBeEnabled({ timeout: 180_000 });
    const exported = await clickAndDownload(page,
      () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'ocr-stale-rejected');
    expect(command('pdftotext', [exported.path, '-']).trim()).toBe('');
  });
  test('Make searchable writes columns in reading order with a subset font', async ({ page }) => {
    test.setTimeout(240_000);
    const dir = mkdtempSync(join(tmpdir(), 'fernwork-ocr-columns-'));
    const source = await makeTwoColumnScan(dir);
    expect(command('pdftotext', [source, '-']).trim()).toBe('');
    await openPdfTools(page, 'ocr');
    await uploadPdf(page, source);
    await switchTab(page, 'ocr');
    await page.getByRole('button', { name: 'Make searchable' }).click();
    await expect(page.locator('.oo-pdf-mini-stat', { hasText: /Searchable text added:/ })).toBeVisible({ timeout: 180_000 });
    await closeToolsDrawer(page);
    const exported = await clickAndDownload(page,
      () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'ocr-two-columns');

    const words = (text: string): string[] => text.toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
    const extracted = words(command('pdftotext', [exported.path, '-']));
    const expected = words([...LEFT_COLUMN, ...RIGHT_COLUMN].join(' '));
    const found = expected.filter(word => extracted.includes(word));
    expect(found.length / expected.length).toBeGreaterThan(0.9);
    // Column order (as pdftotext reads the vector original): every left-column
    // line comes before the first right one.
    const position = (line: string) => {
      const head = words(line).slice(0, 3);
      return extracted.findIndex((_, index) => head.every((word, offset) => extracted[index + offset] === word));
    };
    const lastLeft = Math.max(...LEFT_COLUMN.map(position));
    const firstRight = Math.min(...RIGHT_COLUMN.map(position).filter(index => index >= 0));
    expect(lastLeft).toBeGreaterThanOrEqual(0);
    expect(lastLeft).toBeLessThan(firstRight);
    // The text layer itself is written column by column (Tesseract block
    // order), so content-order extraction reads the columns too.
    const raw = words(command('pdftotext', ['-raw', exported.path, '-']));
    const rawPosition = (line: string) => {
      const head = words(line).slice(0, 3);
      return raw.findIndex((_, index) => head.every((word, offset) => raw[index + offset] === word));
    };
    expect(Math.max(...LEFT_COLUMN.map(rawPosition))).toBeLessThan(Math.min(...RIGHT_COLUMN.map(rawPosition).filter(index => index >= 0)));
    // Each line is one line of text, not words scattered over several.
    const lines = command('pdftotext', [exported.path, '-']).split('\n').map(line => line.trim()).filter(Boolean);
    expect(lines).toContain(LEFT_COLUMN[1]);
    expect(lines).toContain(RIGHT_COLUMN[1]);

    // The OCR font is embedded as a small subset, not the whole Noto Sans.
    const fonts = command('pdffonts', [exported.path]).split('\n').filter(line => /NotoSans/u.test(line));
    expect(fonts).toHaveLength(1);
    expect(fonts[0]).toMatch(/^[A-Z]{6}\+NotoSans-Regular\s+CID TrueType\s+Identity-H\s+yes\s+yes\s+yes/u);
    expect(statSync(exported.path).size - statSync(source).size).toBeLessThan(60_000);
  });
});
