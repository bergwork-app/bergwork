import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { decodePng, type DecodedPng } from '../../helpers/drag-composition-pixels';
import { openPdfTools, selectAllObjects, uploadPdf } from '../util';
import { SHAPE_FRAME_OFF } from './selection-chrome';

// Wave 20 (d): "text verschieben und sobald ich ihn loslasse springt er zurück und dafür verschiebt es einen anderen
// text". An ordinary office document (LibreOffice Writer export of test/fixtures/office-report.fodt: header and footer
// on two pages, centred title lines whose text starts the header's, a multi-line italic paragraph, a blue line), a
// real mouse drag with intermediate steps, and the oracle the user has: every object of the page
// before and after (native inspection, not the selection the app reports) and the rendered page (pixels outside the
// moved line must not change). The earlier drag specs had one movable object per page or read only the dragged one.
export const artifacts = path.resolve('test/artifacts/pdf-office-text-drag');
export const pdfPath = path.join(artifacts, 'office-report.pdf');
const PAGE_W = 595.304;
const PAGE_H = 841.89;

type Bounds = { left: number; bottom: number; right: number; top: number };
export type NativeObject = { stableId: string; type: string; bounds: Bounds; fill: string; text: string };

export function writeFixture() {
  mkdirSync(artifacts, { recursive: true });
  writeFileSync(pdfPath, Buffer.from(readFileSync(path.resolve('test/fixtures/office-report.pdf.base64'), 'utf8'), 'base64'));
}

export async function nativeObjects(page: Page): Promise<NativeObject[]> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await page.evaluate(async () => {
        const engine = (window as any).__fernworkPdfDebugRuntime?.engine;
        if (!engine) throw new Error('PDFium debug runtime is required');
        const result = await engine.inspectPage({ pageIndex: 0 });
        return result.objects.map((object: any) => {
          const b = object.pageBounds || object.bounds;
          const c = object.fillColor;
          const fill = c ? '#' + [c.r, c.g, c.b].map((v: number) => Number(v).toString(16).padStart(2, '0')).join('') : '';
          return { stableId: String(object.stableId), type: String(object.typeName || object.kind || object.type),
            bounds: { left: b.left, bottom: b.bottom, right: b.right, top: b.top }, fill, text: String(object.text || '') };
        });
      });
    } catch (error) {
      if (attempt >= 5 || !/not open/.test(String(error))) throw error;
      await page.waitForTimeout(1000);
    }
  }
}

export async function settle(page: Page) {
  // "Text not applied" is an offer that stands until the user decides, not work in progress.
  await expect.poll(() => page.evaluate(() => [...document.querySelectorAll('.oo-pdf-session-notice:not([aria-label="Text not applied"]), .oo-pdf-busy, [aria-busy="true"]')]
    .filter(node => { const r = node.getBoundingClientRect(); return r.width > 0 && r.height > 0 &&
      !node.classList.contains('oo-pdf-progressive-inspection'); }).length), { timeout: 30_000 }).toBe(0);
  await expect.poll(() => page.locator('.oo-pdf-drag-composition, .oo-pdf-release-outline').count(), { timeout: 15_000 }).toBe(0);
  await page.waitForTimeout(400);
  await expectTextStoreParity(page, 'after settle');
}

/**
 * Umbau U2c1: the text-object store holds exactly `doc.textEdits` for every open document (debug hook
 * `__fernworkTextStoreParity`). Called after every step of the @everyday drivers (settle, the mouse helpers). Without
 * the debug flag (`__fernworkPdfDebug`) there is no hook and nothing to check; with the flag the hook must be there.
 */
export async function expectTextStoreParity(page: Page, step = '') {
  const result = await page.evaluate(() => {
    const w = window as any;
    if (!w.__fernworkPdfDebug || !document.querySelector('.oo-pdf-shell')) return null;
    if (typeof w.__fernworkTextStoreParity !== 'function') return { ok: false, hook: 'missing' };
    w.__fernworkTextStoreParityChecks = (w.__fernworkTextStoreParityChecks || 0) + 1;
    return w.__fernworkTextStoreParity();
  }).catch(error => (/closed|destroyed|navigat/i.test(String(error)) ? null : Promise.reject(error)));
  if (result) expect(result.ok, `text-object store = doc.textEdits (${step}): ${JSON.stringify(result).slice(0, 800)}`).toBe(true);
  await recordObjectDeltaStats(page);
}

/**
 * Umbau U5e: the object-delta counters of the page so far (`__fernworkObjectDeltaStats`: deltas and rebuilds by
 * reason), kept as `object-delta-stats.json` in the test's output folder, so the everyday sequence tells how often and
 * why a page was rebuilt whole. Diagnostics only, never fails a test.
 */
export async function recordObjectDeltaStats(page: Page) {
  const stats = await page.evaluate(() => (window as any).__fernworkObjectDeltaStats || null).catch(() => null);
  if (!stats) return;
  try {
    writeFileSync(test.info().outputPath('object-delta-stats.json'), JSON.stringify({ title: test.info().title, stats }));
  } catch {
    // diagnostics only
  }
}

export async function surfaceBox(page: Page) {
  const surface = page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-page-surface');
  const box = await surface.boundingBox();
  if (!box) throw new Error('page surface not on screen');
  return box;
}

export function toScreen(box: { x: number; y: number; width: number; height: number }, x: number, y: number) {
  return { x: box.x + x * box.width / PAGE_W, y: box.y + (PAGE_H - y) * box.height / PAGE_H };
}

/** The rendered page without selection chrome: Escape, settle, a screenshot of the page surface. */
export async function rendered(page: Page, name: string): Promise<DecodedPng> {
  await page.keyboard.press('Escape');
  // Off the page, so no hover outline is part of the picture.
  await page.mouse.move(5, 400, { steps: 2 });
  await settle(page);
  const file = path.join(artifacts, `${test.info().title.replace(/\W+/g, '-').slice(0, 60)}-${name}.png`);
  const box = await surfaceBox(page);
  // The page's content only: selection outlines, hover frames and handles are chrome, not what the PDF shows.
  const chrome = await page.addStyleTag({ content: `${SHAPE_FRAME_OFF} .oo-pdf-page-surface *::before { box-shadow: none !important; } .oo-pdf-page-surface *:not(canvas):not(img) { outline-color: transparent !important;
    border-color: transparent !important; box-shadow: none !important; } .oo-pdf-resize, .oo-pdf-rotate-handle { visibility: hidden !important; }` });
  const buffer = await page.screenshot({ path: file, clip: box });
  await chrome.evaluate(node => (node as HTMLStyleElement).remove());
  return decodePng(new Uint8Array(buffer));
}

/** Pixels (beyond 8 pt around the allowed boxes: the selection outline sits there) that differ by more than a tolerance, as page-space points (for reporting) and a count. */
export function changedOutside(before: DecodedPng, after: DecodedPng, allowed: Bounds[]) {
  expect(after.width).toBe(before.width);
  expect(after.height).toBe(before.height);
  const sx = before.width / PAGE_W;
  const sy = before.height / PAGE_H;
  const inside = (px: number, py: number) => allowed.some(b =>
    px >= (b.left - 8) * sx && px <= (b.right + 8) * sx && py >= (PAGE_H - b.top - 8) * sy && py <= (PAGE_H - b.bottom + 8) * sy);
  let count = 0;
  let first: { x: number; y: number } | null = null;
  for (let py = 0; py < before.height; py += 1) {
    for (let px = 0; px < before.width; px += 1) {
      const i = (py * before.width + px) * 4;
      const d = Math.max(Math.abs(before.rgba[i] - after.rgba[i]), Math.abs(before.rgba[i + 1] - after.rgba[i + 1]),
        Math.abs(before.rgba[i + 2] - after.rgba[i + 2]));
      if (d > 48 && !inside(px, py)) { count += 1; first ??= { x: px / sx, y: PAGE_H - py / sy }; }
    }
  }
  return { count, first };
}

/** Inked (clearly not white) pixels inside a page rectangle of the rendered page. */
export function ink(image: DecodedPng, b: Bounds) {
  const sx = image.width / PAGE_W;
  const sy = image.height / PAGE_H;
  let dark = 0;
  for (let py = Math.max(0, Math.floor((PAGE_H - b.top) * sy)); py < Math.min(image.height, Math.ceil((PAGE_H - b.bottom) * sy)); py += 1) {
    for (let px = Math.max(0, Math.floor(b.left * sx)); px < Math.min(image.width, Math.ceil(b.right * sx)); px += 1) {
      const i = (py * image.width + px) * 4;
      if (image.rgba[i] + image.rgba[i + 1] + image.rgba[i + 2] < 600) dark += 1;
    }
  }
  return dark;
}

export const shift = (b: Bounds, dx: number, dy: number): Bounds => ({ left: b.left + dx, right: b.right + dx, top: b.top + dy, bottom: b.bottom + dy });
export const describe = (o: NativeObject) => `${o.stableId} ${o.type} [${o.bounds.left.toFixed(1)}, ${o.bounds.bottom.toFixed(1)}, ${o.bounds.right.toFixed(1)}, ${o.bounds.top.toFixed(1)}]`;

/** The text object whose box holds the page point. */
export function textAt(objects: NativeObject[], x: number, y: number) {
  const hits = objects.filter(o => /text/i.test(o.type) && o.bounds.left <= x && o.bounds.right >= x && o.bounds.bottom <= y && o.bounds.top >= y);
  expect(hits, `one text object at ${x},${y}: ${hits.map(describe).join('; ')}`).toHaveLength(1);
  return hits[0];
}

export async function open(page: Page, file = pdfPath) {
  // The whole A4 page at 100 % fits on screen, so its rendered image is one screenshot.
  await page.setViewportSize({ width: 1400, height: 1200 });
  await page.addInitScript(() => {
    (window as any).__fernworkPdfDebug = true;
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
  });
  await openPdfTools(page, 'document');
  await uploadPdf(page, file);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  await selectAllObjects(page);
}

/**
 * Drags the text line at page point (x, y) by (dx, dy) page points with a real mouse and checks the page as the user
 * sees it: the line is at the target in the native objects and in the image, every other object kept its place, and
 * no pixel outside the line's old and new box changed.
 */
export async function dragLine(page: Page, label: string, at: { x: number; y: number }, dx: number, dy: number, { settleFirst = true } = {}) {
  if (settleFirst) await settle(page);
  const before = await nativeObjects(page);
  const target = textAt(before, at.x, at.y);
  const imageBefore = await rendered(page, `${label}-before`);
  const box = await surfaceBox(page);
  const grab = toScreen(box, at.x, at.y);
  const drop = toScreen(box, at.x + dx, at.y + dy);
  await page.mouse.move(grab.x, grab.y, { steps: 3 });
  await page.mouse.down();
  await page.mouse.move(grab.x + (drop.x - grab.x) * 0.3, grab.y + (drop.y - grab.y) * 0.3, { steps: 6 });
  await page.mouse.move(drop.x, drop.y, { steps: 10 });
  await page.waitForTimeout(120);
  await page.mouse.up();
  await settle(page);
  const after = await nativeObjects(page);
  const imageAfter = await rendered(page, `${label}-after`);
  const scale = box.width / PAGE_W;
  // The engine moves by whole screen pixels of the pointer: allow one screen pixel either way. With the shipped
  // defaults snapping is on and may pull the line up to its threshold (6 screen px, move-snapping.js) onto a guide.
  const snapping = await page.evaluate(() => localStorage.getItem('oo-pdf-snap') !== 'off');
  const tol = 1.5 / scale + 0.5 + (snapping ? 6 / scale : 0);
  const moved = after.find(o => o.stableId === target.stableId);
  const others = before.filter(o => o.stableId !== target.stableId);
  const displaced = others.filter(o => {
    const now = after.find(a => a.stableId === o.stableId);
    return !now || Math.abs(now.bounds.left - o.bounds.left) > 0.5 || Math.abs(now.bounds.top - o.bounds.top) > 0.5 ||
      Math.abs(now.bounds.right - o.bounds.right) > 0.5 || Math.abs(now.bounds.bottom - o.bounds.bottom) > 0.5;
  });
  const report = [
    `${label}: dragged ${describe(target)} by ${dx},${dy}`,
    `  now ${moved ? describe(moved) : 'missing'}`,
    ...displaced.map(o => `  ALSO MOVED ${describe(o)} -> ${(() => { const n = after.find(a => a.stableId === o.stableId); return n ? describe(n) : 'missing'; })()}`),
    `  objects before ${before.length}, after ${after.length}`,
  ].join('\n');
  test.info().annotations.push({ type: 'drag', description: report });
  console.log(report);
  expect(displaced.map(describe), `no other object of the page moved\n${report}`).toEqual([]);
  expect(after.length, 'the page keeps its objects').toBe(before.length);
  expect(moved, `the dragged line keeps its identity\n${report}`).toBeTruthy();
  expect(Math.abs(moved!.bounds.left - (target.bounds.left + dx)), `dragged line lands at the target (x)\n${report}`).toBeLessThan(tol);
  expect(Math.abs(moved!.bounds.top - (target.bounds.top + dy)), `dragged line lands at the target (y)\n${report}`).toBeLessThan(tol);
  const goal = shift(target.bounds, dx, dy);
  const outside = changedOutside(imageBefore, imageAfter, [target.bounds, goal, moved!.bounds]);
  expect(outside.count, `no pixel outside the moved line changed (first at ${JSON.stringify(outside.first)})`).toBeLessThan(20);
  expect(ink(imageAfter, goal), 'the line is drawn at its new place').toBeGreaterThan(ink(imageBefore, goal) + 20);
  return { before, after, imageBefore, target };
}

