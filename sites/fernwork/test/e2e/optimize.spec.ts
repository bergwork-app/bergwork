import { test, expect } from '@playwright/test';
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { openPdfTools, uploadPdf, switchTab, clickAndDownload, parsePdf, clearToasts, extractPdfText,
  fixturePath, openPdfJsNodeDocument, chooseOptimizationMode } from './util';

test.describe('Optimize tab', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => { try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } sessionStorage.clear(); } catch {} });
  });

  test('T2-3 lossless optimization never grows the tiny searchable fixture', async ({ page }) => {
    await openPdfTools(page, 'optimize');
    await uploadPdf(page, 'text-basic.pdf');
    await switchTab(page, 'optimize');
    await clearToasts(page);

    await chooseOptimizationMode(page, 'vector');
    const { bytes, name } = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: 'Optimize copy' }).click(),
      'opt-vector',
    );
    expect(name).toBe('text-basic-lossless.pdf');
    expect((await parsePdf(bytes)).getPageCount()).toBe(2);
    expect(bytes.byteLength).toBeLessThanOrEqual(readFileSync(fixturePath('text-basic.pdf')).byteLength);
    expect(await extractPdfText(bytes)).toContain('Hello World');
  });

  test('an explicit raster copy is delivered after a visible size and text warning', async ({ page }) => {
    test.setTimeout(120_000);
    const sourceSize = readFileSync(fixturePath('text-basic.pdf')).byteLength;
    await openPdfTools(page, 'optimize');
    await uploadPdf(page, 'text-basic.pdf');
    await switchTab(page, 'optimize');
    await clearToasts(page);
    await chooseOptimizationMode(page, 'balanced');

    // Nothing is downloaded before the user saw the size and the text warning.
    let downloads = 0;
    page.on('download', () => { downloads += 1; });
    await page.getByRole('button', { name: 'Export raster copy' }).click();
    const choice = page.getByRole('alert', { name: 'Raster copy ready' });
    await expect(choice).toBeVisible({ timeout: 60_000 });
    await expect(choice).toContainText(/Raster copy ready: .*\+\d+% vs\./);
    await expect(choice).toContainText('cannot be selected, copied or searched');
    await expect(choice).toContainText('larger than the searchable lossless copy');
    expect(downloads).toBe(0);

    const raster = await clickAndDownload(
      page, () => choice.getByRole('button', { name: 'Download raster copy' }).click(), 'opt-raster150',
    );
    expect(raster.name).toBe('text-basic-raster150.pdf');
    expect(raster.bytes.byteLength).toBeGreaterThan(sourceSize);
    expect((await parsePdf(raster.bytes)).getPageCount()).toBe(2);
    expect((await extractPdfText(raster.bytes)).trim()).toBe('');
    const images = spawnSync('pdfimages', ['-list', raster.path], { encoding: 'utf8' });
    expect(images.status, images.stderr).toBe(0);
    expect(images.stdout.split('\n').filter(line => /\bimage\b/.test(line))).toHaveLength(2);
    await expect(choice).toBeHidden();

    // The searchable alternative stays one click away.
    await page.getByRole('button', { name: 'Export raster copy' }).click();
    await expect(choice).toBeVisible({ timeout: 60_000 });
    const lossless = await clickAndDownload(
      page, () => choice.getByRole('button', { name: /^Download lossless/ }).click(), 'opt-raster-lossless',
    );
    expect(lossless.name).toBe('text-basic-lossless.pdf');
    expect(lossless.bytes.byteLength).toBeLessThanOrEqual(sourceSize);
    expect(await extractPdfText(lossless.bytes)).toContain('Hello World');
  });

  test('image-only optimization downsamples images and retains text, links, forms, bookmarks, and pages', async ({ page }) => {
    test.setTimeout(180_000);
    const source = fixturePath('image-heavy-structured.pdf');
    const sourceSize = readFileSync(source).byteLength;
    await openPdfTools(page, 'optimize');
    await uploadPdf(page, source);
    await switchTab(page, 'optimize');
    await chooseOptimizationMode(page, 'images');
    await page.getByLabel('Image resolution').selectOption('105');
    await page.getByLabel('JPEG quality').selectOption('0.6');
    const { bytes, path, name } = await clickAndDownload(
      page, () => page.getByRole('button', { name: 'Optimize images' }).click(), 'images-only');
    expect(name).toBe('image-heavy-structured-images105.pdf');

    expect(bytes.byteLength).toBeLessThan(sourceSize * 0.7);
    const parsed = await parsePdf(bytes);
    expect(parsed.getPageCount()).toBe(1);
    expect(parsed.getForm().getField('optimizer-name')).toBeTruthy();
    expect(await extractPdfText(bytes)).toContain('SEARCHABLE STRUCTURE SURVIVES');
    const pdfjs = await openPdfJsNodeDocument(bytes);
    expect((await pdfjs.getOutline())?.[0]?.title).toBe('Image chapter');
    const annotations = await (await pdfjs.getPage(1)).getAnnotations();
    expect(annotations.some((annotation: any) => annotation.url === 'https://example.com/fernwork')).toBe(true);
    await pdfjs.destroy();
    const images = spawnSync('pdfimages', ['-list', path], { encoding: 'utf8' });
    expect(images.status, images.stderr).toBe(0);
    const dimensions = images.stdout.split('\n')
      .map(line => line.trim().split(/\s+/u))
      .filter(columns => columns[2] === 'image')
      .map(columns => [Number(columns[3]), Number(columns[4])]);
    expect(dimensions).toHaveLength(2);
    expect(new Set(dimensions.map(item => item[0])).size).toBe(2);
    expect(Math.max(...dimensions.map(item => item[0]))).toBeLessThan(1000);
    const renderPrefix = join(mkdtempSync(join(tmpdir(), 'fernwork-optimize-')), 'page');
    const render = spawnSync('pdftoppm', ['-f', '1', '-singlefile', '-r', '72', '-png', path, renderPrefix],
      { encoding: 'utf8' });
    expect(render.status, render.stderr).toBe(0);
    expect(statSync(`${renderPrefix}.png`).size).toBeGreaterThan(10_000);
  });

  // C1 (start check 2026-11-13): "Compress PDF" defaulted to lossless repacking, which saves 0–2 % on most files.
  test('the Compress PDF landing compresses images by default and shows the expected size first (C1)', { tag: '@critical' }, async ({ page }) => {
    test.setTimeout(120_000);
    const source = fixturePath('image-heavy-structured.pdf');
    const sourceSize = readFileSync(source).byteLength;
    await page.addInitScript(() => Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined }));
    await page.goto('/tools/pdf-compress');
    await expect(page.locator('main')).toContainText('Photos are recompressed to 150 dpi by default');
    await page.locator('#pdf-landing-drop input[type="file"]').setInputFiles(source);
    await page.waitForURL(/\/tools\/pdf-tools(\.html)?#optimize$/);
    await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(1, { timeout: 30_000 });
    // The Optimize panel is shown, not only chosen in a closed drawer.
    await expect(page.locator('.oo-pdf-drawer')).toHaveClass(/is-open/);
    const modes = page.getByRole('radiogroup', { name: 'Optimization mode' });
    await expect(modes.getByRole('radio', { name: /^Compress images/ })).toBeChecked();
    const expected = page.getByRole('status', { name: 'Expected size' });
    await expect(expected).toContainText(/Expected: [\d.,]+ [KM]B \(−\d+% of/u, { timeout: 60_000 });
    const { bytes, name } = await clickAndDownload(
      page, () => page.getByRole('button', { name: 'Optimize images' }).click(), 'compress-default');
    expect(name).toBe('image-heavy-structured-images150.pdf');
    expect(bytes.byteLength).toBeLessThan(sourceSize * 0.5);
    // The download is the file the estimate described.
    const percent = Number(/−(\d+)%/u.exec(await expected.textContent() || '')?.[1]);
    expect(Math.abs(Math.round((1 - bytes.byteLength / sourceSize) * 100) - percent)).toBeLessThanOrEqual(1);
    expect(await extractPdfText(bytes)).toContain('SEARCHABLE STRUCTURE SURVIVES');
  });

  test('a file that would not get smaller is given back unchanged, and the panel says so first (C1)', async ({ page }) => {
    test.setTimeout(90_000);
    const sourceSize = readFileSync(fixturePath('text-basic.pdf')).byteLength;
    await openPdfTools(page, 'optimize');
    await uploadPdf(page, 'text-basic.pdf');
    await switchTab(page, 'optimize');
    await expect(page.getByRole('status', { name: 'Expected size' })).toContainText('no smaller than the original', { timeout: 60_000 });
    const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Optimize images' }).click(), 'compress-kept');
    expect(bytes.byteLength).toBeLessThanOrEqual(sourceSize);
    expect(await extractPdfText(bytes)).toContain('Hello World');
  });
});
