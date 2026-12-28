// Selection frame follows the object (PDF-A16), the fidelity oracle of PDF-T8: the frame the user sees (the centres of
// its corner handles) must enclose the object's own outline with a small tolerance and fit it tightly (IoU), for turned
// text, images, paths drawn with a turned matrix, paths whose points are turned (CAD plans), Form XObjects and lines.
// Synthetic fixture first (support/selection-fixtures.mjs, known geometry), then the private CAD plan, where the outline
// is read from the path the editor draws for the object.
import { existsSync } from 'node:fs';
import { test, expect, Page } from '@playwright/test';
import { deviceOptions, gotoEditor, openPdf, editorState, waitIdle } from './support/editor';
import { selectionFixture, SELECTION_OBJECTS } from './support/selection-fixtures.mjs';
import { privatePdf, MISSING_PRIVATE_PDF } from './util';

type Point = { x: number; y: number };

const CAD_PLAN = privatePdf('cad-plan');

async function startEditPdf(page: Page) {
  const main = page.locator('.oo-pdf-tool-group-select > .oo-pdf-split-main').filter({ visible: true }).first();
  await expect(main).toBeEnabled({ timeout: 60_000 });
  if (await main.getAttribute('aria-pressed') !== 'true') await main.click();
  await expect.poll(async () => (await editorState(page)).tool).toBe('select');
}

/** PDF user space (842 × 595 pt fixture pages, origin bottom left) to the screen. */
async function toScreen(page: Page, points: Point[], pageIndex = 0) {
  const box = (await page.locator('.oo-pdf-sheet').nth(pageIndex).boundingBox())!;
  const scale = box.width / 842;
  return points.map(point => ({ x: box.x + point.x * scale, y: box.y + (595 - point.y) * scale }));
}

/** The selection frame as drawn: the centres of the selected object's corner handles (or a line's two end handles). */
async function drawnFrame(page: Page) {
  return page.evaluate(() => {
    const visible = (node: Element) => {
      const rect = node.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && getComputedStyle(node).visibility !== 'hidden';
    };
    const centre = (node: Element) => {
      const rect = node.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    };
    const owner = [...document.querySelectorAll('.oo-pdf-viewport [data-selection-key]')]
      .find(node => node.classList.contains('is-selected') || node.getAttribute('aria-pressed') === 'true');
    if (!owner) return { corners: [], ends: [], key: '' };
    return {
      key: owner.getAttribute('data-selection-key') || '',
      corners: [...owner.querySelectorAll('.oo-pdf-resize')].filter(visible).map(centre),
      ends: [...owner.querySelectorAll('.oo-pdf-line-end')].filter(visible).map(centre),
    };
  });
}

/** Outline of the selected path as the editor draws it, sampled along the path on screen. */
async function drawnPathOutline(page: Page) {
  return page.evaluate(() => {
    const owner = document.querySelector('.oo-pdf-viewport .oo-pdf-native-object.is-selected');
    const path = owner?.querySelector('.oo-pdf-native-path-outline path, .oo-pdf-native-path-hit path') as SVGPathElement | null;
    if (!path) return [];
    const matrix = path.getScreenCTM();
    const length = path.getTotalLength();
    const points: { x: number; y: number }[] = [];
    for (let i = 0; i <= 400; i += 1) {
      const p = path.getPointAtLength(length * i / 400);
      const s = new DOMPoint(p.x, p.y).matrixTransform(matrix!);
      points.push({ x: s.x, y: s.y });
    }
    return points;
  });
}

// Geometry of convex polygons.
const cross = (o: Point, a: Point, b: Point) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
function hull(points: Point[]) {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  if (sorted.length < 3) return sorted;
  const lower: Point[] = [];
  for (const p of sorted) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop(); lower.push(p); }
  const upper: Point[] = [];
  for (const p of [...sorted].reverse()) { while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop(); upper.push(p); }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}
const area = (polygon: Point[]) => Math.abs(polygon.reduce((sum, p, i) => {
  const q = polygon[(i + 1) % polygon.length];
  return sum + p.x * q.y - q.x * p.y;
}, 0)) / 2;
function clip(subject: Point[], clipper: Point[]) {
  // Sutherland–Hodgman; both counter-clockwise (hull order).
  let output = subject;
  for (let i = 0; i < clipper.length && output.length; i += 1) {
    const a = clipper[i];
    const b = clipper[(i + 1) % clipper.length];
    const input = output;
    output = [];
    for (let j = 0; j < input.length; j += 1) {
      const p = input[j];
      const q = input[(j + 1) % input.length];
      const pin = cross(a, b, p) >= 0;
      const qin = cross(a, b, q) >= 0;
      if (pin) output.push(p);
      if (pin !== qin) {
        const t = cross(a, b, p) / (cross(a, b, p) - cross(a, b, q));
        output.push({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
      }
    }
  }
  return output;
}
/** Distance by which `point` lies outside the convex polygon (0 inside). */
function outside(polygon: Point[], point: Point) {
  let worst = 0;
  for (let i = 0; i < polygon.length; i += 1) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];
    const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    worst = Math.max(worst, -cross(a, b, point) / length);
  }
  return worst;
}

/** The oracle: the frame encloses the outline (tolerance px) and fits it (IoU of frame and outline hull). */
function judge(frame: Point[], outline: Point[], tolerance: number) {
  const f = hull(frame);
  const o = hull(outline);
  const escape = Math.max(...outline.map(point => outside(f, point)));
  const inter = area(clip(o, f));
  const iou = inter / (area(f) + area(o) - inter);
  return { escape: Math.round(escape * 10) / 10, iou: Math.round(iou * 100) / 100, frameArea: Math.round(area(f)), outlineArea: Math.round(area(o)) };
}

test.describe('selection frame follows the object (PDF-A16)', () => {
  test.use({ ...deviceOptions('desktop') });

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => { try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {} });
    await gotoEditor(page);
    await openPdf(page, await selectionFixture());
    await startEditPdf(page);
  });

  // Text handles sit a little outside a flat frame on purpose (so they do not cover each other), hence its lower IoU;
  // an upright box around the same turned text scores about 0.35.
  const CASES: [keyof typeof SELECTION_OBJECTS, string, number][] = [
    ['turnedRect', 'rectangle drawn with a turned matrix', 0.72],
    ['turnedPath', 'path whose points are turned (axis-aligned matrix)', 0.72],
    ['turnedText', 'turned text', 0.6],
    ['turnedImage', 'turned image', 0.72],
    ['turnedForm', 'path inside a turned Form XObject', 0.72],
  ];
  for (const [name, label, minIou] of CASES) {
    test(`${label}: the turned frame encloses and fits the object`, async ({ page }) => {
      const object = SELECTION_OBJECTS[name];
      const [at] = await toScreen(page, [object.at]);
      await page.mouse.click(at.x, at.y);
      await expect.poll(async () => (await drawnFrame(page)).corners.length, { timeout: 10_000 }).toBe(4);
      await page.waitForTimeout(300);
      const frame = (await drawnFrame(page)).corners;
      const outline = await toScreen(page, object.outline);
      const result = judge(frame, outline, 4);
      test.info().annotations.push({ type: 'oracle', description: JSON.stringify(result) });
      expect(result.escape, `outline outside the frame by ${result.escape} px (${JSON.stringify(result)})`).toBeLessThanOrEqual(5);
      expect(result.iou, `frame does not fit the object (${JSON.stringify(result)})`).toBeGreaterThanOrEqual(minIou);
    });
  }

  test('a straight line shows only its two ends, on the line', async ({ page }) => {
    const object = SELECTION_OBJECTS.line;
    const [at] = await toScreen(page, [object.at]);
    await page.mouse.click(at.x, at.y);
    await expect.poll(async () => (await drawnFrame(page)).ends.length, { timeout: 10_000 }).toBe(2);
    const { ends, corners } = await drawnFrame(page);
    const outline = await toScreen(page, object.outline);
    expect(corners, 'no corner handles on a line').toEqual([]);
    const gap = Math.min(
      Math.hypot(ends[0].x - outline[0].x, ends[0].y - outline[0].y) + Math.hypot(ends[1].x - outline[1].x, ends[1].y - outline[1].y),
      Math.hypot(ends[0].x - outline[1].x, ends[0].y - outline[1].y) + Math.hypot(ends[1].x - outline[0].x, ends[1].y - outline[0].y));
    expect(gap, 'end handles on the line ends').toBeLessThanOrEqual(8);
  });

  test('a path with turned points resizes and rotates on its turned frame', async ({ page }) => {
    const object = SELECTION_OBJECTS.turnedPath;
    const [at] = await toScreen(page, [object.at]);
    await page.mouse.click(at.x, at.y);
    await expect.poll(async () => (await drawnFrame(page)).corners.length, { timeout: 10_000 }).toBe(4);
    const before = hull((await drawnFrame(page)).corners);
    const angle = (polygon: Point[]) => {
      // Angle of the longest edge, 0..180.
      let best = { length: 0, angle: 0 };
      for (let i = 0; i < polygon.length; i += 1) {
        const a = polygon[i]; const b = polygon[(i + 1) % polygon.length];
        const length = Math.hypot(b.x - a.x, b.y - a.y);
        if (length > best.length) best = { length, angle: ((Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI) + 180) % 180 };
      }
      return best.angle;
    };
    // Resize from a corner handle outwards, away from the centre.
    const handle = page.locator('.oo-pdf-native-object.is-selected > .oo-pdf-resize').first();
    const box = (await handle.boundingBox())!;
    const centre = { x: before.reduce((s, p) => s + p.x, 0) / before.length, y: before.reduce((s, p) => s + p.y, 0) / before.length };
    const start = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const out = { x: start.x + (start.x - centre.x) * 0.25, y: start.y + (start.y - centre.y) * 0.25 };
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move((start.x + out.x) / 2, (start.y + out.y) / 2, { steps: 4 });
    await page.mouse.move(out.x, out.y, { steps: 4 });
    await page.mouse.up();
    await waitIdle(page);
    await expect.poll(async () => area(hull((await drawnFrame(page)).corners)), { timeout: 10_000 }).toBeGreaterThan(area(before) * 1.2);
    const after = hull((await drawnFrame(page)).corners);
    expect(Math.abs(angle(after) - angle(before)), 'the frame keeps its angle when resized').toBeLessThanOrEqual(2);
    const outline = await drawnPathOutline(page);
    const fit = judge(after, outline, 4);
    expect(fit.escape, `resized path inside its frame (${JSON.stringify(fit)})`).toBeLessThanOrEqual(5);
    expect(fit.iou, `resized path fits its frame (${JSON.stringify(fit)})`).toBeGreaterThanOrEqual(0.72);

    // Rotate from just outside a corner of the turned frame (the mouse's rotate zone): the zone sits on the turned
    // frame, the angle chip shows while dragging and the frame turns with the object.
    const zone = page.locator('.oo-pdf-native-object.is-selected > .oo-pdf-rotate-zone').first();
    const r = (await zone.boundingBox())!;
    const nearest = Math.min(...after.map(p => Math.hypot(p.x - (r.x + r.width / 2), p.y - (r.y + r.height / 2))));
    expect(nearest, 'rotate zone next to a corner of the turned frame').toBeLessThanOrEqual(26);
    const c = after.reduce((s, p) => ({ x: s.x + p.x / after.length, y: s.y + p.y / after.length }), { x: 0, y: 0 });
    const r0 = { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    const radius = Math.hypot(r0.x - c.x, r0.y - c.y);
    const a0 = Math.atan2(r0.y - c.y, r0.x - c.x);
    await page.mouse.move(r0.x, r0.y);
    await page.mouse.down();
    for (let step = 1; step <= 6; step += 1) {
      const a = a0 + (20 * Math.PI / 180) * step / 6;
      await page.mouse.move(c.x + Math.cos(a) * radius, c.y + Math.sin(a) * radius);
    }
    await expect(page.locator('.oo-ui-pointer-chip'), 'angle chip while rotating').toBeVisible();
    await expect(page.locator('.oo-ui-pointer-chip')).toContainText('°');
    await page.mouse.up();
    await waitIdle(page);
    await expect.poll(async () => {
      const turned = hull((await drawnFrame(page)).corners);
      const d = Math.abs(angle(turned) - angle(after));
      return Math.min(d, 180 - d);
    }, { timeout: 10_000 }).toBeGreaterThan(15);
  });
});

test.describe('selection frame on the CAD plan (PDF-A16, private)', () => {
  test.use({ ...deviceOptions('desktop') });
  test('the selected "615" and the diagonal road path are framed tightly', async ({ page }) => {
    test.skip(!existsSync(CAD_PLAN), MISSING_PRIVATE_PDF);
    test.setTimeout(180_000);
    await page.addInitScript(() => { try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {} });
    await gotoEditor(page);
    await openPdf(page, CAD_PLAN!, { timeout: 150_000 });
    const level = page.locator('.oo-pdf-zoom-level').filter({ visible: true }).first();
    await level.click();
    await page.getByRole('button', { name: /Fit width/ }).filter({ visible: true }).first().click();
    await page.waitForTimeout(800);
    await startEditPdf(page);
    const sheet = (await page.locator('.oo-pdf-sheet').first().boundingBox())!;
    const at = (x: number, yTop: number) => ({ x: sheet.x + x * sheet.width / 5105.28, y: sheet.y + yTop * sheet.width / 5105.28 });
    for (const [label, point] of [['615', at(4706, 929)], ['road', at(1680, 1217)]] as const) {
      await page.keyboard.press('Escape');
      await page.mouse.click(point.x, point.y);
      await expect.poll(async () => (await drawnFrame(page)).corners.length, { timeout: 10_000 }).toBe(4);
      await page.waitForTimeout(300);
      const frame = (await drawnFrame(page)).corners;
      const outline = await drawnPathOutline(page);
      expect(outline.length, `${label}: a path is selected`).toBeGreaterThan(0);
      const result = judge(frame, outline, 4);
      test.info().annotations.push({ type: `oracle ${label}`, description: JSON.stringify(result) });
      expect(result.escape, `${label}: outline outside the frame (${JSON.stringify(result)})`).toBeLessThanOrEqual(5);
      expect(result.iou, `${label}: the frame fits the object (${JSON.stringify(result)})`).toBeGreaterThanOrEqual(0.5);
    }
  });
});
