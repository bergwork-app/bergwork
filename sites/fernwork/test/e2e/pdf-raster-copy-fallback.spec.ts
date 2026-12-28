import { test, expect } from '@playwright/test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { openPdfTools, uploadPdf, switchTab, clickAndDownload, parsePdf, clearToasts, chooseOptimizationMode } from './util';

// An uncoloured tiling pattern selected without its colour (`/Pattern cs
// /P1 scn`), as PDFium's content generator writes it: pdfjs/issue16038.pdf
// after an older edit. PDF.js throws while drawing the page, so the raster
// copy used to fail ("Cannot read properties of null (reading '0')"); PDFium
// draws it, and the raster copy now uses PDFium for such a page.
function patternWithoutColourPdf() {
  const cell = '0.8 w 0 0 m 10 10 l S';
  const content = 'q /Pattern cs /P1 scn 40 40 120 120 re f Q 0 0.6 0 rg 180 40 80 80 re f';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Pattern << /P1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    `<< /Type /Pattern /PatternType 1 /PaintType 2 /TilingType 1 /BBox [0 0 10 10] /XStep 10 /YStep 10 /Resources << >> /Length ${cell.length} >>\nstream\n${cell}\nendstream`,
  ];
  let body = '%PDF-1.7\n';
  const offsets: number[] = [];
  objects.forEach((object, index) => { offsets.push(body.length); body += `${index + 1} 0 obj\n${object}\nendobj\n`; });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return body;
}

test('a page PDF.js cannot draw is rasterised by PDFium in the raster copy', async ({ page }) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => { try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } sessionStorage.clear(); } catch {} });
  const fallbackWarnings: string[] = [];
  page.on('console', message => { if (process.env.DEBUG_CONSOLE) console.log('CONSOLE', message.type(), message.text().slice(0, 300)); if (message.text().includes('for the raster copy; using PDFium')) fallbackWarnings.push(message.text()); });
  const dir = mkdtempSync(join(tmpdir(), 'fernwork-raster-fallback-'));
  const path = join(dir, 'pattern-without-colour.pdf');
  writeFileSync(path, patternWithoutColourPdf());
  await openPdfTools(page, 'optimize');
  await uploadPdf(page, path);
  await switchTab(page, 'optimize');
  await clearToasts(page);
  await chooseOptimizationMode(page, 'balanced');
  await page.getByRole('button', { name: 'Export raster copy' }).click();
  const choice = page.getByRole('alert', { name: 'Raster copy ready' });
  await expect(choice).toBeVisible({ timeout: 60_000 });
  const raster = await clickAndDownload(
    page, () => choice.getByRole('button', { name: 'Download raster copy' }).click(), 'raster-fallback',
  );
  expect((await parsePdf(raster.bytes)).getPageCount()).toBe(1);
  const images = spawnSync('pdfimages', ['-list', raster.path], { encoding: 'utf8' });
  expect(images.status, images.stderr).toBe(0);
  expect(images.stdout.split('\n').filter(line => /\bimage\b/.test(line))).toHaveLength(1);
  // The page content is in the picture (PDFium drew it, not a blank canvas).
  const ppm = join(dir, 'page');
  expect(spawnSync('pdftoppm', ['-r', '36', '-singlefile', raster.path, ppm]).status).toBe(0);
  const data = readFileSync(`${ppm}.ppm`);
  const header = data.subarray(0, 32).toString('latin1').split(/\s+/u);
  const pixels = data.subarray(data.length - Number(header[1]) * Number(header[2]) * 3);
  let green = 0;
  for (let index = 0; index < pixels.length; index += 3) {
    if (pixels[index + 1] > 100 && pixels[index] < 80 && pixels[index + 2] < 80) green += 1;
  }
  expect(green).toBeGreaterThan(20);
  expect(fallbackWarnings.length, 'PDF.js really failed on this page').toBeGreaterThan(0);
});
