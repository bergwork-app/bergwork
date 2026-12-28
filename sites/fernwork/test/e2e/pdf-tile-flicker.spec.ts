import { test, expect, Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { openPdfTools, uploadPdf, clickZoom, selectAllObjects, setSelectableType } from './util';
import { FlickerStats, startFlickerSampling, stopFlickerSampling } from './tile-flicker-sampler';

// Regression for "tiles briefly flash while they reload" (zoom, pan, edit).
// Every animation frame is sampled (see tile-flicker-sampler.ts): no visible
// page area may ever be unpainted (blank frame) or drop from a tile raster
// back to the coarse overview / nothing (flash frame). The assertions are
// about visual continuity only, never speed, so a loaded machine only makes
// the scenarios slower, not flaky.

async function writePlanFixture(path: string) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  // Large enough that the viewer tiles the page at every zoom.
  const pdfPage = doc.addPage([2400, 1600]);
  for (let row = 0; row < 16; row += 1) {
    for (let col = 0; col < 24; col += 1) {
      const shade = ((row * 7 + col * 3) % 10) / 12;
      pdfPage.drawRectangle({
        x: 20 + col * 99, y: 20 + row * 98, width: 80, height: 60,
        borderColor: rgb(0.1, 0.1, 0.1), borderWidth: 1.2,
        color: rgb(0.95 - shade * 0.4, 0.9 - shade * 0.3, 0.8),
      });
      pdfPage.drawText(`R${row}C${col}`, { x: 26 + col * 99, y: 44 + row * 98, size: 11, font });
    }
  }
  // One isolated path for the edit scenario.
  pdfPage.drawRectangle({ x: 1180, y: 700, width: 60, height: 40, color: rgb(0.85, 0.1, 0.1) });
  writeFileSync(path, await doc.save({ useObjectStreams: false }));
}

async function writeTextFixture(path: string) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.TimesRoman);
  for (let index = 0; index < 3; index += 1) {
    const pdfPage = doc.addPage([595, 842]);
    for (let line = 0; line < 60; line += 1) {
      pdfPage.drawText(`Page ${index + 1}, line ${line + 1}: the quick brown fox jumps over the lazy dog 0123456789.`, {
        x: 48, y: 800 - line * 12.6, size: 10, font,
      });
    }
  }
  writeFileSync(path, await doc.save({ useObjectStreams: false }));
}

const zoomLabel = (page: Page) => page.locator('.oo-pdf-topbar, .oo-pdf-toolbar').getByRole('button', { name: /^\d+%$/ });
async function currentZoom(page: Page) {
  return Number.parseInt((await zoomLabel(page).textContent()) || '100', 10) / 100;
}

async function zoomTo(page: Page, target: number) {
  for (let index = 0; index < 20; index += 1) {
    const zoom = await currentZoom(page);
    if (Math.abs(zoom - target) / target < 0.07) break;
    await clickZoom(page, zoom < target ? 'in' : 'out');
    await page.waitForTimeout(150);
  }
  await closeZoomPopover(page);
}

async function closeZoomPopover(page: Page) {
  const level = zoomLabel(page);
  if (await level.getAttribute('aria-expanded') === 'true') await level.click();
}

// Settled: every mounted page painted and the visible page areas covered by
// current tiles (or no tiles needed).
async function waitSettled(page: Page, label = '') {
  await page.waitForFunction(() => {
    const canvases = [...document.querySelectorAll<HTMLCanvasElement>('.oo-pdf-sheet .oo-pdf-page-canvas')];
    if (!canvases.length || canvases.some(canvas => !canvas.dataset.renderScale)) return false;
    const view = document.querySelector('.oo-pdf-viewport')!.getBoundingClientRect();
    return canvases.every((canvas) => {
      const rect = canvas.getBoundingClientRect();
      const visible = rect.bottom > view.top && rect.top < view.bottom && rect.right > view.left && rect.left < view.right;
      const layer = canvas.parentElement?.querySelector('.oo-pdf-tile-layer');
      return !visible || !layer || canvas.dataset.tileCovered === 'true';
    });
  }, null, { timeout: 60_000, polling: 400 }).catch(async (error) => {
    const state = await page.evaluate(() => [...document.querySelectorAll<HTMLCanvasElement>('.oo-pdf-sheet .oo-pdf-page-canvas')]
      .map(canvas => ({
        renderScale: canvas.dataset.renderScale, covered: canvas.dataset.tileCovered,
        tiles: [...(canvas.parentElement?.querySelectorAll<HTMLCanvasElement>('canvas.oo-pdf-page-tile') || [])]
          .map(tile => `${tile.className.replace(/oo-pdf-page-tile\s*/u, '').trim() || '-'}@${tile.dataset.renderScale}`),
      })));
    throw new Error(`Viewer did not settle ${label}: ${JSON.stringify(state)}\n${error}`);
  });
  await page.waitForTimeout(400);
}

async function sampled(page: Page, name: string, run: () => Promise<void>): Promise<FlickerStats> {
  await startFlickerSampling(page);
  await run();
  await waitSettled(page, `after ${name}`);
  return stopFlickerSampling(page);
}

function expectContinuous(name: string, stats: FlickerStats) {
  const summary = `${name}: ${JSON.stringify({ ...stats, events: stats.events.slice(0, 4) })}`;
  if (stats.flashFrames) console.log(`[flicker] ${name} first flash ${JSON.stringify(stats.firstFlash)}`);
  // Only proves the sampler ran; a loaded machine may deliver few frames.
  expect(stats.frames, summary).toBeGreaterThan(1);
  expect(stats.blankFrames, summary).toBe(0);
  expect(stats.flashFrames, summary).toBe(0);
}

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

async function wheelPan(page: Page, steps: number, dx: number, dy: number) {
  const center = await viewportCenter(page);
  await page.mouse.move(center.x, center.y);
  for (let index = 0; index < steps; index += 1) {
    await page.mouse.wheel(dx, dy);
    await page.waitForTimeout(16);
  }
}

// Drag-style panning: the viewport scrolls once per animation frame.
async function framePan(page: Page, frames: number, dx: number, dy: number) {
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

for (const dpr of [1, 2]) {
  test.describe(`tile flicker @dpr${dpr}`, () => {
    test.use({ deviceScaleFactor: dpr, viewport: { width: 1400, height: 900 } });

    test('zooming, panning and editing a tiled plan never flash or blank a page area', async ({ page }, testInfo) => {
      test.setTimeout(300_000);
      const fixture = testInfo.outputPath('flicker-plan.pdf');
      await writePlanFixture(fixture);
      await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
      await openPdfTools(page, 'document');
      await uploadPdf(page, fixture);
      await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
      await zoomTo(page, 1.8);
      await expect.poll(() => page.locator('canvas.oo-pdf-page-tile.is-ready').count(), { timeout: 60_000 }).toBeGreaterThan(2);
      await waitSettled(page, 'initial');

      expectContinuous('zoom wheel fast', await sampled(page, 'zoom wheel fast', async () => {
        await wheelZoom(page, 6, -100, 20);
        await waitSettled(page, 'mid zoom wheel fast');
        await wheelZoom(page, 6, 100, 20);
      }));
      expectContinuous('zoom buttons', await sampled(page, 'zoom buttons', async () => {
        for (let index = 0; index < 3; index += 1) {
          await clickZoom(page, 'in');
          await page.waitForTimeout(250);
        }
        await waitSettled(page, 'mid zoom buttons');
        for (let index = 0; index < 3; index += 1) {
          await clickZoom(page, 'out');
          await page.waitForTimeout(250);
        }
        await closeZoomPopover(page);
      }));
      expectContinuous('pan wheel fast', await sampled(page, 'pan wheel fast', async () => {
        await wheelPan(page, 16, 60, 120);
        await waitSettled(page, 'mid pan wheel fast');
        await wheelPan(page, 16, -60, -120);
      }));
      expectContinuous('pan drag fast', await sampled(page, 'pan drag fast', async () => {
        await framePan(page, 30, 40, 50);
        await waitSettled(page, 'mid pan drag fast');
        await framePan(page, 30, -40, -50);
      }));

      // Post-edit: the commit re-renders the dirty tile and carries the rest;
      // no tile may drop back to the overview while that happens.
      await selectAllObjects(page);
      await setSelectableType(page, 'Paths', true);
      const redBox = page.locator('.oo-pdf-native-object[data-object-type="path"]').last();
      await redBox.scrollIntoViewIfNeeded();
      await waitSettled(page, 'before edit');
      const revision = () => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0);
      const before = await revision();
      expectContinuous('post-edit swap', await sampled(page, 'post-edit swap', async () => {
        await redBox.focus();
        await page.keyboard.press('Shift+ArrowRight');
        await page.keyboard.press('Shift+ArrowRight');
        await expect.poll(revision, { timeout: 60_000, intervals: [400] }).toBeGreaterThan(before);
      }));
    });

    test('panning across pages and zooming a text document never flash or blank a page area', async ({ page }, testInfo) => {
      test.setTimeout(240_000);
      const fixture = testInfo.outputPath('flicker-text.pdf');
      await writeTextFixture(fixture);
      await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
      await openPdfTools(page, 'document');
      await uploadPdf(page, fixture);
      await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
      // Ordinary pages switch to tiles once the page raster would exceed ~3 MP.
      await zoomTo(page, 3);
      await expect.poll(() => page.locator('canvas.oo-pdf-page-tile.is-ready').count(), { timeout: 60_000 }).toBeGreaterThan(0);
      await expect.poll(() => page.locator('.oo-pdf-sheet .oo-pdf-page-canvas[data-render-scale]').count(), { timeout: 60_000 }).toBe(3);
      await waitSettled(page, 'initial');

      expectContinuous('pan across pages', await sampled(page, 'pan across pages', async () => {
        await wheelPan(page, 24, 0, 160);
        await waitSettled(page, 'mid pan across pages');
        await wheelPan(page, 24, 0, -160);
      }));
      expectContinuous('zoom wheel slow', await sampled(page, 'zoom wheel slow', async () => {
        await wheelZoom(page, 3, -100, 400);
        await waitSettled(page, 'mid zoom wheel slow');
        await wheelZoom(page, 6, 100, 400);
      }));
    });
  });
}
