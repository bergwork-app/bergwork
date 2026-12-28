import { test, expect } from '@playwright/test';
import { existsSync } from 'node:fs';
import { openRealPdf } from './real-pdf-util';
import { privatePdf, MISSING_PRIVATE_PDF } from './util';

const PLAN_PDF = privatePdf('cad-plan');

test('keeps the overview painted under the tiles and flags complete current coverage', async ({ page }) => {
  test.setTimeout(90_000);
  test.skip(!existsSync(PLAN_PDF), MISSING_PRIVATE_PDF);
  await openRealPdf(page, PLAN_PDF);
  const base = page.locator('.oo-pdf-page-canvas').first();
  await expect(base).toHaveAttribute('data-render-scale', /\d/u, { timeout: 30_000 });
  await expect.poll(() => page.locator('.oo-pdf-page-tile.is-ready').count(), { timeout: 30_000 })
    .toBeGreaterThan(0);
  await expect(base).toHaveAttribute('data-tile-covered', 'true', { timeout: 30_000 });
  // The overview stays visible underneath as the fallback a fast scroll can
  // reveal before the tile layer reacts (see pdf-tile-flicker.spec.ts).
  await expect(base).toHaveCSS('visibility', 'visible');
  const retainedPixels = await base.evaluate((canvas: HTMLCanvasElement) => canvas.width * canvas.height);
  expect(retainedPixels).toBeGreaterThan(0);

  const gap = await page.locator('.oo-pdf-viewport').evaluate((node: HTMLElement) => new Promise((resolve, reject) => {
    const baseCanvas = document.querySelector<HTMLCanvasElement>('.oo-pdf-page-canvas');
    if (!baseCanvas) return reject(new Error('Missing overview canvas'));
    const observer = new MutationObserver(() => {
      if (baseCanvas.dataset.tileCovered !== 'false') return;
      window.clearTimeout(timer);
      observer.disconnect();
      resolve({ visibility: getComputedStyle(baseCanvas).visibility,
        pixels: baseCanvas.width * baseCanvas.height });
    });
    const timer = window.setTimeout(() => {
      observer.disconnect();
      reject(new Error('Overview never became visible during the tile gap'));
    }, 2_000);
    observer.observe(baseCanvas, { attributes: true, attributeFilter: ['data-tile-covered'] });
    node.scrollLeft = Math.min(node.scrollWidth - node.clientWidth, node.scrollLeft + 700);
  }));
  expect(gap).toEqual({ visibility: 'visible', pixels: retainedPixels });
  expect(await base.evaluate((canvas: HTMLCanvasElement) => canvas.width * canvas.height)).toBe(retainedPixels);

  await expect(base).toHaveAttribute('data-tile-covered', 'true', { timeout: 30_000 });
  await expect(base).toHaveCSS('visibility', 'visible');
});
