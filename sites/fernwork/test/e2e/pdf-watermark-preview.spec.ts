import { test, expect, Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { clickAndDownload, closeToolsDrawer, fixturePath, openPdfTools, switchTab, uploadPdf } from './util';

// W1 (start check 2026-11-13): the Watermark panel's preview showed the text turned and cut off while the file got it
// upright and whole. The preview now draws what the stamp writer puts in the file; angle, size and opacity act on both.

type Mark = { box: [number, number, number, number]; strength: number };

// Where a page raster differs from the unstamped page, as fractions of the page, and how dark the stamp is (0–1).
function markFromRasters(width: number, height: number, before: ArrayLike<number>, after: ArrayLike<number>): Mark {
  let [x0, y0, x1, y1, darkest] = [width, height, -1, -1, 0];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const delta = before[y * width + x] - after[y * width + x];
      if (delta <= 8) continue;
      darkest = Math.max(darkest, delta);
      x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
    }
  }
  return { box: [x0 / width, y0 / height, (x1 + 1) / width, (y1 + 1) / height], strength: darkest / 255 };
}

function grayRaster(path: string, dpi: number, out: string) {
  execFileSync('pdftoppm', ['-gray', '-singlefile', '-r', String(dpi), '-f', '1', '-l', '1', path, out]);
  const bytes = readFileSync(`${out}.pgm`);
  const header = /^P5\s+(\d+)\s+(\d+)\s+255\s/u.exec(bytes.subarray(0, 40).toString('latin1'))!;
  return { width: Number(header[1]), height: Number(header[2]), pixels: bytes.subarray(header[0].length) };
}

// The preview's watermark layer: its painted pixels as a box of the page, and their strongest coverage.
async function previewMark(page: Page): Promise<Mark> {
  const layer = page.locator('.oo-pdf-drawer .oo-pdf-watermark-layer');
  await expect(layer).toHaveAttribute('data-stamp-state', 'ready', { timeout: 15_000 });
  return layer.evaluate((canvas: HTMLCanvasElement) => {
    const { width, height } = canvas;
    const data = canvas.getContext('2d')!.getImageData(0, 0, width, height).data;
    let [x0, y0, x1, y1, strongest] = [width, height, -1, -1, 0];
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const alpha = data[(y * width + x) * 4 + 3];
        // Coverage of a near-black stamp on white, comparable to the darkening of the file's raster.
        const darkening = alpha * (1 - data[(y * width + x) * 4] / 255);
        if (darkening <= 8) continue;
        strongest = Math.max(strongest, darkening);
        x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
      }
    }
    return { box: [x0 / width, y0 / height, (x1 + 1) / width, (y1 + 1) / height] as [number, number, number, number], strength: strongest / 255 };
  });
}

// A range input as a user drags it: the value React sees through its input event.
async function setRange(page: Page, name: string, value: number) {
  await page.locator('.oo-pdf-drawer').getByRole('slider', { name }).evaluate((input: HTMLInputElement, next) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, String(next));
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } sessionStorage.clear(); localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {}
  });
});

for (const { angle, size, opacity } of [{ angle: '45°', size: 80, opacity: 0.4 }, { angle: '0°', size: 60, opacity: 0.18 }]) {
  test(`the watermark preview is the file: ${angle}, ${size}% size (W1)`, async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    await openPdfTools(page, 'watermark');
    await uploadPdf(page, 'text-basic.pdf');
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
    await switchTab(page, 'watermark');
    const drawer = page.locator('.oo-pdf-drawer');
    await drawer.locator('input[placeholder="Draft"]').fill('VERTRAULICH');
    await drawer.getByRole('radiogroup', { name: 'Angle' }).getByRole('radio', { name: angle, exact: true }).click();
    await setRange(page, 'Size', size);
    await setRange(page, 'Opacity', opacity);
    await expect(drawer.getByRole('slider', { name: 'Size' })).toHaveValue(String(size));
    const preview = await previewMark(page);
    await page.locator('.oo-pdf-drawer .oo-pdf-stamp-preview').screenshot({ path: testInfo.outputPath(`preview-${size}.png`) });

    await drawer.getByRole('button', { name: 'Add watermark', exact: true }).click();
    await expect(page.locator('.oo-pdf-operation-notice')).toContainText('Applied to 2 of 2 pages', { timeout: 60_000 });
    await closeToolsDrawer(page);
    const saved = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), `wm-preview-${size}`);
    const before = grayRaster(fixturePath('text-basic.pdf'), 40, testInfo.outputPath('before'));
    const after = grayRaster(saved.path, 40, testInfo.outputPath('after'));
    const file = markFromRasters(before.width, before.height, before.pixels, after.pixels);

    // Same place and extent on the page (within ~3 % of the page), the same darkness.
    for (let i = 0; i < 4; i += 1) expect(Math.abs(preview.box[i] - file.box[i]), `box ${i}: preview ${preview.box} file ${file.box}`).toBeLessThan(0.03);
    expect(Math.abs(preview.strength - file.strength), `strength: preview ${preview.strength} file ${file.strength}`).toBeLessThan(0.08);
    const [x0, y0, x1, y1] = file.box;
    if (angle === '45°') {
      // Turned: as tall as it is wide on the page's scale, and nowhere cut off.
      expect((y1 - y0) * 842).toBeGreaterThan((x1 - x0) * 595 * 0.6);
      expect(x0).toBeGreaterThan(0.05);
      expect(x1).toBeLessThan(0.95);
    } else {
      expect((y1 - y0) * 842).toBeLessThan((x1 - x0) * 595 * 0.3);
    }
  });
}
