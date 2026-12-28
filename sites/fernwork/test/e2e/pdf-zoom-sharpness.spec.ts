// PDF-F54: the page is drawn sharp at every zoom up to the maximum (6400 %), through tiles, within a waiting budget.
// Sharpness is measured against a reference rendered by Poppler (pdftoppm) at exactly the shown resolution, for the
// same page region: the mean squared gradient of the editor's pixels must reach 60 % of the reference's. An upscaled
// raster (a render scale capped below the zoom) spreads every edge over several pixels and drops far below that.
// Screenshots and references are compared in CSS pixels, so a phone (device pixel ratio 3, tiles rendered at 2) is
// held to the same measure.
import { MISSING_PRIVATE_PDF } from './util';
import { test, expect, Page, Browser } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { gotoEditor, openPdf, planFixture, busyNotices, editorState, appendReport, resetChrome, deviceOptions, DENSE_PLAN_A } from './support/editor';
import { systemFixture } from './support/system-fixtures.mjs';
import { tempo } from '../support/tempo';

test.use({ trace: 'off', video: 'off' });

// From setting the zoom until the region is sharp (tiles of a vector plan at any zoom).
const SHARP_BUDGET_MS = 3_000;
const SHARP_WAIT_MS = 30_000;
const SHARPNESS_FLOOR = 0.6;
// Page points (from the page's top left) with edges around them at every zoom: the plan sheet's red building, top-left
// corner of its 2 pt border; the office document's first table cell, top-left corner of its 0.5 pt border; in
// dense plan A's letter the stem of the "B" of "Bauort" (pdftotext -bbox: x 68.3, y 345.1-358.3).
const PLAN_POINT = { x: 300, y: 595 - 320 };
const OFFICE_POINT = { x: 60, y: 842 - 224 };
const DENSE_PLAN_A_POINT = { x: 69, y: 352 };
type Point = { x: number; y: number };
const CROP = 240;

async function setZoom(page: Page, zoom: number) {
  const level = page.locator('.oo-pdf-zoom-level').filter({ visible: true }).first();
  if (await level.getAttribute('aria-expanded') !== 'true') await level.click();
  const field = page.getByLabel('Zoom percent', { exact: true }).first();
  await field.fill(String(Math.round(zoom * 100)));
  await field.press('Enter');
  await expect.poll(async () => Math.abs((await editorState(page)).zoom - zoom), { timeout: 10_000 }).toBeLessThan(0.005);
  if (await level.getAttribute('aria-expanded') === 'true') await level.click();
}

/** Scrolls the page point to the middle of the viewport; returns the screen clip around it (CSS pixels). */
async function centreOn(page: Page, zoom: number, point: Point) {
  return page.evaluate(({ point, zoom, crop }) => {
    const viewport = document.querySelector('.oo-pdf-viewport') as HTMLElement;
    const sheet = document.querySelector('.oo-pdf-sheet[data-page-index="0"]') as HTMLElement;
    const v = viewport.getBoundingClientRect();
    let s = sheet.getBoundingClientRect();
    const cx = v.left + v.width / 2, cy = v.top + v.height / 2;
    viewport.scrollLeft += Math.round(s.left + point.x * zoom - cx);
    viewport.scrollTop += Math.round(s.top + point.y * zoom - cy);
    s = sheet.getBoundingClientRect();
    // The clip starts on a whole page pixel, so the reference crop lines up with it.
    const left = Math.round(s.left + point.x * zoom - crop / 2);
    const top = Math.round(s.top + point.y * zoom - crop / 2);
    return { clip: { x: left, y: top, width: crop, height: crop }, pageX: left - s.left, pageY: top - s.top };
  }, { point, zoom, crop: CROP });
}

function reference(file: string, zoom: number, x: number, y: number) {
  const dir = mkdtempSync(join(tmpdir(), 'zoom-ref-'));
  try {
    execFileSync('pdftoppm', ['-png', '-singlefile', '-f', '1', '-l', '1', '-r', String(72 * zoom),
      '-x', String(Math.round(x)), '-y', String(Math.round(y)), '-W', String(CROP), '-H', String(CROP), file, join(dir, 'ref')]);
    return readFileSync(join(dir, 'ref.png'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Mean squared gradient of the editor's pixels relative to the reference's (1 = as sharp). */
async function relativeSharpness(page: Page, shot: Buffer, ref: Buffer) {
  return page.evaluate(async ([a64, b64, size]) => {
    const energy = async (data: string) => {
      const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
      const canvas = new OffscreenCanvas(size, size);
      const context = canvas.getContext('2d')!;
      context.drawImage(bitmap, 0, 0, size, size);
      const px = context.getImageData(0, 0, size, size).data;
      const lum = (i: number) => 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
      let sum = 0;
      for (let y = 0; y < size - 1; y += 1) {
        for (let x = 0; x < size - 1; x += 1) {
          const i = (y * size + x) * 4;
          const gx = lum(i + 4) - lum(i), gy = lum(i + size * 4) - lum(i);
          sum += gx * gx + gy * gy;
        }
      }
      return sum / (size * size);
    };
    const [a, b] = await Promise.all([energy(a64), energy(b64)]);
    return b > 0 ? a / b : 0;
  }, [shot.toString('base64'), ref.toString('base64'), CROP] as const);
}

async function sharpAt(page: Page, file: string, zoom: number, point: Point) {
  await setZoom(page, zoom);
  const { clip, pageX, pageY } = await centreOn(page, zoom, point);
  await page.mouse.move(2, 2);
  const ref = reference(file, zoom, pageX, pageY);
  const started = Date.now();
  let ratio = 0;
  let shot: Buffer = Buffer.alloc(0);
  // Waits for the state (sharp), not for the budget: a picture that comes late is slow, one that never comes is wrong.
  while (Date.now() - started < SHARP_WAIT_MS) {
    shot = await page.screenshot({ clip, scale: 'css', animations: 'disabled', caret: 'hide' });
    ratio = await relativeSharpness(page, shot, ref);
    if (ratio >= SHARPNESS_FLOOR) break;
    await page.waitForTimeout(150);
  }
  const ms = ratio >= SHARPNESS_FLOOR ? Date.now() - started : Infinity;
  await test.info().attach(`zoom-${Math.round(zoom * 100)}.png`, { body: shot, contentType: 'image/png' });
  await test.info().attach(`zoom-${Math.round(zoom * 100)}-reference.png`, { body: ref, contentType: 'image/png' });
  return { zoom, ratio, ms };
}

async function sweep(page: Page, label: string, zooms: number[], file?: string, point: Point = PLAN_POINT) {
  file ||= await planFixture();
  await gotoEditor(page);
  await openPdf(page, file, { timeout: 120_000 });
  await expect.poll(async () => (await busyNotices(page)).length, { timeout: 60_000 }).toBe(0);
  await resetChrome(page);
  const results: Awaited<ReturnType<typeof sharpAt>>[] = [];
  const messung = tempo.start();
  for (const zoom of zooms) results.push(await sharpAt(page, file, zoom, point));
  messung.ende();
  const line = `${file.split('/').pop()} ${label}: sharp ${results.map(r => `${Math.round(r.zoom * 100)} % ` +
    `${Number.isFinite(r.ms) ? `${(r.ms / 1000).toFixed(2)} s` : 'never'} (${r.ratio.toFixed(2)})`).join(', ')} ` +
    `(floor ${SHARPNESS_FLOOR}, budget ${(SHARP_BUDGET_MS / 1000).toFixed(1)} s)`;
  appendReport('time-budgets', line);
  for (const r of results) {
    expect(r.ratio, line).toBeGreaterThanOrEqual(SHARPNESS_FLOOR);
    messung.unter(line, r.ms, SHARP_BUDGET_MS);
  }
}

test.describe('sharp at every zoom (PDF-F54)', () => {
  test('3200 % on the plan is drawn sharp within the budget', { tag: '@critical' }, async ({ page }) => {
    test.setTimeout(120_000);
    await sweep(page, 'desktop', [32]);
  });

  test('desktop: 200 % to 6400 %', async ({ page }) => {
    test.setTimeout(240_000);
    await sweep(page, 'desktop', [2, 8, 16, 24, 32, 48, 64]);
  });

  test('office document: 200 % to 6400 %', async ({ page }) => {
    test.setTimeout(240_000);
    await sweep(page, 'desktop', [2, 16, 32, 64], await systemFixture('system-pages-100.pdf'), OFFICE_POINT);
  });

  test('dense plan A: 200 % to 6400 %', { tag: '@private-slow' }, async ({ page }) => {
    test.skip(!existsSync(DENSE_PLAN_A), MISSING_PRIVATE_PDF);
    test.setTimeout(300_000);
    await sweep(page, 'desktop', [2, 16, 32, 64], DENSE_PLAN_A, DENSE_PLAN_A_POINT);
  });

  test('phone: 200 % to 6400 %', async ({ browser }: { browser: Browser }) => {
    test.setTimeout(240_000);
    const context = await browser.newContext({ ...deviceOptions('phone'), baseURL: test.info().project.use.baseURL });
    const page = await context.newPage();
    try {
      await sweep(page, 'phone', [2, 8, 16, 32, 64]);
    } finally {
      await context.close();
    }
  });
});
