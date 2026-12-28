import { privateAlias } from '../support/private-docs.mjs';
import { test, Page } from '@playwright/test';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { openRealPdf } from './real-pdf-util';
import { startFlickerSampling, stopFlickerSampling } from './tile-flicker-sampler';
import { clickZoom, MISSING_PRIVATE_PDF, privatePdf } from './util';

// Diagnostic matrix (not part of the regular suite): scripted zoom and pan on
// real documents at DPR 1 and 2, counting blank and flash frames per scenario
// with the frame sampler. Enable with FERNWORK_TILE_FLICKER_MEASURE=1; files
// via FERNWORK_TILE_FLICKER_FILES (comma separated), results as JSON into
// FERNWORK_TILE_FLICKER_OUT.
const ENABLED = process.env.FERNWORK_TILE_FLICKER_MEASURE === '1';
const FILES = (process.env.FERNWORK_TILE_FLICKER_FILES ||
  privatePdf('cad-plan-small'))
  .split(',').map(item => item.trim()).filter(Boolean).map(item => resolve(item));
const OUT = process.env.FERNWORK_TILE_FLICKER_OUT || '/tmp/fw-tile-flicker';
const DPRS = (process.env.FERNWORK_TILE_FLICKER_DPR || '1,2').split(',').map(Number);

async function viewportCenter(page: Page) {
  const box = await page.locator('.oo-pdf-viewport').boundingBox();
  if (!box) throw new Error('Missing viewport');
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function wheelZoom(page: Page, steps: number, deltaY: number, gapMs: number) {
  const center = await viewportCenter(page);
  await page.mouse.move(center.x, center.y);
  await page.keyboard.down('Control');
  for (let index = 0; index < steps; index += 1) {
    await page.mouse.wheel(0, deltaY);
    await page.waitForTimeout(gapMs);
  }
  await page.keyboard.up('Control');
}

async function scriptedScroll(page: Page, frames: number, dx: number, dy: number) {
  await page.locator('.oo-pdf-viewport').evaluate((node: HTMLElement, { frames, dx, dy }) => new Promise<void>((resolve) => {
    let count = 0;
    const step = () => {
      node.scrollLeft += dx;
      node.scrollTop += dy;
      count += 1;
      if (count >= frames) resolve();
      else requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }), { frames, dx, dy });
}

const SCENARIOS: Array<{ name: string; run: (page: Page) => Promise<void> }> = [
  { name: 'zoom-wheel-fast', run: async (page) => {
    await wheelZoom(page, 6, -100, 20);
    await page.waitForTimeout(1500);
    await wheelZoom(page, 6, 100, 20);
  } },
  { name: 'zoom-wheel-slow', run: async (page) => {
    await wheelZoom(page, 4, -100, 450);
    await page.waitForTimeout(800);
    await wheelZoom(page, 4, 100, 450);
  } },
  { name: 'zoom-buttons', run: async (page) => {
    const zoomIn = page.getByRole('button', { name: 'Zoom in' }).first();
    const zoomOut = page.getByRole('button', { name: 'Zoom out' }).first();
    for (let index = 0; index < 3; index += 1) { await zoomIn.click(); await page.waitForTimeout(250); }
    await page.waitForTimeout(800);
    for (let index = 0; index < 3; index += 1) { await zoomOut.click(); await page.waitForTimeout(250); }
  } },
  { name: 'pan-wheel-fast', run: async (page) => {
    const center = await viewportCenter(page);
    await page.mouse.move(center.x, center.y);
    for (let index = 0; index < 24; index += 1) { await page.mouse.wheel(40, 160); await page.waitForTimeout(16); }
    await page.waitForTimeout(800);
    for (let index = 0; index < 24; index += 1) { await page.mouse.wheel(-40, -160); await page.waitForTimeout(16); }
  } },
  { name: 'pan-drag-fast', run: async (page) => {
    await scriptedScroll(page, 40, 25, 70);
    await page.waitForTimeout(600);
    await scriptedScroll(page, 40, -25, -70);
  } },
];

async function settle(page: Page, ms = 2500) {
  await page.waitForTimeout(ms);
}

for (const dpr of DPRS) {
  test.describe(`tile flicker measure dpr ${dpr}`, () => {
    test.use({ deviceScaleFactor: dpr, viewport: { width: 1440, height: 900 } });
    for (const [index, file] of FILES.entries()) {
      test(`${privateAlias(basename(file), index)} @dpr${dpr}`, async ({ page }) => {
        test.skip(!ENABLED, 'Diagnostic matrix; set FERNWORK_TILE_FLICKER_MEASURE=1');
        test.skip(!existsSync(file), MISSING_PRIVATE_PDF);
        test.setTimeout(420_000);
        await page.addInitScript(() => { (window as any).__fernworkPdfDebug = true; });
        await openRealPdf(page, file);
        await page.getByRole('button', { name: /^Pan$/ }).first().click().catch(() => {});
        await page.waitForFunction(() => !!document.querySelector('.oo-pdf-page-canvas[data-render-scale]'), null, { timeout: 60_000 });
        // Tiles only exist above ~1.35x on ordinary pages: zoom in until they do.
        for (let index = 0; index < 8; index += 1) {
          if (await page.locator('canvas.oo-pdf-page-tile.is-ready').count()) break;
          await clickZoom(page, 'in');
          await page.waitForTimeout(700);
        }
        await settle(page, 4000);
        const results: Record<string, unknown> = {};
        for (const scenario of SCENARIOS) {
          await startFlickerSampling(page);
          await scenario.run(page);
          await settle(page);
          const stats = await stopFlickerSampling(page);
          results[scenario.name] = stats;
          console.log(`[flicker] ${basename(file)} dpr${dpr} ${scenario.name}: frames=${stats.frames} blank=${stats.blankFrames} flash=${stats.flashFrames} lowres=${stats.lowResFrames} fade=${stats.fadeFrames} maxGap=${stats.maxFrameGapMs} peakCanvasMB=${Math.round(stats.peakCanvasBytes / 1048576)}`);
        }
        const memory = await page.evaluate(() => {
          const runtime = (window as any).__fernworkPdfDebugRuntime || null;
          const canvases = [...document.querySelectorAll<HTMLCanvasElement>('canvas.oo-pdf-page-tile, canvas.oo-pdf-page-canvas')];
          return { cacheBytes: runtime?.cache?.byteSize ?? null, cacheEntries: runtime?.cache?.size ?? null,
            tileCacheBytes: runtime?.tileBitmaps?.byteSize ?? null,
            canvasCount: canvases.length,
            canvasBytes: canvases.reduce((sum, canvas) => sum + canvas.width * canvas.height * 4, 0),
            heap: (performance as any).memory?.usedJSHeapSize ?? null };
        });
        console.log(`[flicker] ${basename(file)} dpr${dpr} memory ${JSON.stringify(memory)}`);
        mkdirSync(OUT, { recursive: true });
        writeFileSync(join(OUT, `${process.env.FERNWORK_TILE_FLICKER_LABEL || 'run'}-${basename(file)}-dpr${dpr}.json`),
          JSON.stringify({ file, dpr, results, memory }, null, 2));
      });
    }
  });
}
