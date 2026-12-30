import { test, expect, Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import JSZip from 'jszip';
import { clickAndDownload, fixturePath, openPdfTools, rotatePage, selectDrawerTool, uploadPdf } from './util';

// PDF to images (start check 2026-11-13, w13-fix-pdf): pages exported as PNG or JPG at 72/150/300 dpi, several as
// one zip, drawn by PDFium; the landing pages pdf-to-jpg / pdf-to-png lead there.

type Ink = { width: number; height: number; box: [number, number, number, number]; count: number };

// Dark pixels (< 128) of a grey raster: bounding box and count.
function inkOf(width: number, height: number, gray: ArrayLike<number>): Ink {
  let [x0, y0, x1, y1, count] = [width, height, -1, -1, 0];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (gray[y * width + x] >= 128) continue;
      count += 1;
      x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
    }
  }
  return { width, height, box: [x0, y0, x1, y1], count };
}

function popplerInk(path: string, pageNumber: number, dpi: number, out: string): Ink {
  execFileSync('pdftoppm', ['-gray', '-singlefile', '-r', String(dpi), '-f', String(pageNumber), '-l', String(pageNumber), path, out]);
  const bytes = readFileSync(`${out}.pgm`);
  const header = /^P5\s+(\d+)\s+(\d+)\s+255\s/u.exec(bytes.subarray(0, 40).toString('latin1'));
  if (!header) throw new Error('Unexpected pdftoppm raster header.');
  return inkOf(Number(header[1]), Number(header[2]), bytes.subarray(header[0].length));
}

// Decodes an exported image in the browser (real PNG/JPEG decoder) and measures its ink there.
async function imageInk(page: Page, bytes: Uint8Array, type: string): Promise<Ink> {
  return page.evaluate(async ({ b64, type }) => {
    const data = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([data], { type }));
    const { width, height } = bitmap;
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext('2d')!;
    context.drawImage(bitmap, 0, 0);
    const rgba = context.getImageData(0, 0, width, height).data;
    let [x0, y0, x1, y1, count] = [width, height, -1, -1, 0];
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const i = (y * width + x) * 4;
        if (0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2] >= 128) continue;
        count += 1;
        x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
      }
    }
    return { width, height, box: [x0, y0, x1, y1] as [number, number, number, number], count };
  }, { b64: Buffer.from(bytes).toString('base64'), type });
}

// The exported page shows what Poppler draws for it: same size, ink in the same place, about as much of it.
function expectSamePage(actual: Ink, expected: Ink, label: string) {
  expect([actual.width, actual.height], label).toEqual([expected.width, expected.height]);
  expect(expected.count, label).toBeGreaterThan(50);
  // Within 1 % of the image: the fixtures use the standard Helvetica without embedding it, and PDFium and Poppler
  // substitute different faces for it.
  const slack = Math.max(4, Math.round(0.01 * Math.max(expected.width, expected.height)));
  for (let i = 0; i < 4; i += 1) expect(Math.abs(actual.box[i] - expected.box[i]), `${label} ink box`).toBeLessThanOrEqual(slack);
  expect(actual.count / expected.count, `${label} ink amount`).toBeGreaterThan(0.6);
  expect(actual.count / expected.count, `${label} ink amount`).toBeLessThan(1.6);
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    try {
      Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined });
      localStorage.setItem('oo-cookie-dismissed-v1', '1');
    } catch { /* storage off */ }
  });
});

test('the PDF to JPG landing exports every page as JPG in one zip at the chosen resolution', { tag: '@critical' }, async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  await page.goto('/tools/pdf-to-jpg');
  await page.locator('#pdf-landing-drop input[type="file"]').setInputFiles(fixturePath('bookmarked.pdf'));
  await page.waitForURL(/\/tools\/pdf-tools(\.html)?#to-jpg$/);
  await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(1, { timeout: 30_000 });
  const drawer = page.locator('.oo-pdf-drawer');
  // The landing's panel is shown, not only chosen in a closed drawer.
  await expect(drawer).toHaveClass(/is-open/);
  await expect(drawer.locator('.oo-pdf-drawer-tool.is-active')).toContainText('Export images');
  await expect(drawer.getByRole('radiogroup', { name: 'Image format' }).getByRole('radio', { name: 'JPG' })).toHaveAttribute('aria-checked', 'true');
  await drawer.getByRole('radiogroup', { name: 'Resolution' }).getByRole('radio', { name: '150 dpi' }).click();
  await expect(drawer.getByLabel('Image size')).toContainText('1240 × 1755 px');

  const zip = await clickAndDownload(page, () => drawer.getByRole('button', { name: 'Export 3 images' }).click(), 'pdf-to-jpg');
  expect(zip.name).toBe('bookmarked-jpg.zip');
  const archive = await JSZip.loadAsync(zip.bytes);
  const names = Object.keys(archive.files).sort();
  expect(names).toEqual(['bookmarked-page-1.jpg', 'bookmarked-page-2.jpg', 'bookmarked-page-3.jpg']);
  for (const [index, name] of names.entries()) {
    const bytes = await archive.file(name)!.async('uint8array');
    expect([bytes[0], bytes[1]], name).toEqual([0xff, 0xd8]);
    expectSamePage(await imageInk(page, bytes, 'image/jpeg'),
      popplerInk(fixturePath('bookmarked.pdf'), index + 1, 150, testInfo.outputPath(`poppler-${index + 1}`)), name);
  }
});

test('one page exports as a single PNG at 300 dpi', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  await openPdfTools(page, 'to-png');
  await uploadPdf(page, 'text-basic.pdf');
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await selectDrawerTool(page, 'Export images');
  const drawer = page.locator('.oo-pdf-drawer');
  await expect(drawer.getByRole('radiogroup', { name: 'Image format' }).getByRole('radio', { name: 'PNG' })).toHaveAttribute('aria-checked', 'true');
  await drawer.getByRole('radiogroup', { name: 'Resolution' }).getByRole('radio', { name: '300 dpi' }).click();
  await drawer.getByRole('radiogroup', { name: 'Pages to export' }).getByRole('radio', { name: 'Page 1' }).click();
  const png = await clickAndDownload(page, () => drawer.getByRole('button', { name: 'Export PNG' }).click(), 'pdf-to-png');
  expect(png.name).toBe('text-basic-page-1.png');
  expect([...png.bytes.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
  expectSamePage(await imageInk(page, png.bytes, 'image/png'),
    popplerInk(fixturePath('text-basic.pdf'), 1, 300, testInfo.outputPath('poppler-png')), 'page 1');
});

test('phone image size matches the rotated current page rather than page one', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'bookmarked.pdf');
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  const field = page.getByLabel('Page number', { exact: true }).first();
  await field.fill('2');
  await field.press('Enter');
  await expect(field).toHaveValue('2');
  await rotatePage(page, 'right');
  await expect(page.locator('.oo-pdf-doc-tab').getByLabel('Unsaved changes')).toBeAttached();
  await selectDrawerTool(page, 'Export images');
  const drawer = page.locator('.oo-pdf-drawer');
  await drawer.getByRole('radio', { name: 'PNG', exact: true }).click();
  await drawer.getByRole('radio', { name: '150 dpi' }).click();
  await drawer.getByRole('radio', { name: 'Page 2' }).click();
  const png = await clickAndDownload(page, () => drawer.getByRole('button', { name: 'Export PNG' }).click(), 'rotated');
  const size = await imageInk(page, png.bytes, 'image/png');
  expect(size.width).toBeGreaterThan(size.height);
  await expect(drawer.getByLabel('Image size')).toContainText(`${size.width} × ${size.height} px`);
});
