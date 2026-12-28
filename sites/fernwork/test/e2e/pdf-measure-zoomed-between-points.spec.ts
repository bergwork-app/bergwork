import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import * as PDFLib from 'pdf-lib';
import { gotoEditor, openPdf, shippedDefaults, waitIdle } from './support/editor';
import { redAround, setScale, scalePopover } from './support/measure-ui';
import { clickAndDownload, openToolbarPopover } from './util';
import { readMeasureData } from '../../../../packages/pdf-editor/src/pdf-editor/engine/measure-annotations.js';

// Measuring with the mouse while the page is zoomed between two points: the preview kept the zoom it was started with, so the
// lines stood in the old size until the measurement was finished (drawing-by-finger-had-no-end, 2026-12-26).
test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!) as any), viewport: { width: 1280, height: 860 } });
test.beforeEach(({ page }) => page.addInitScript(() => Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined })));
test.setTimeout(150_000);

type P = { x: number; y: number };
const PAGE = 600;
const MM = 25.4 / 72;
const A = { x: 150, y: 200 }, B = { x: 350, y: 200 }, C = { x: 450, y: 200 }, D = { x: 350, y: 330 }, E = { x: 150, y: 330 };

async function onScreen(page: Page, point: P) {
  const box = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
  return { x: box.x + box.width * point.x / PAGE, y: box.y + box.height * point.y / PAGE };
}
async function start(page: Page, path: string, tool: string) {
  const plan = await PDFLib.PDFDocument.create();
  plan.addPage([PAGE, PAGE]);
  writeFileSync(path, await plan.save({ useObjectStreams: false }));
  await gotoEditor(page);
  await openPdf(page, path);
  await (await openToolbarPopover(page, 'Markup')).getByRole('button', { name: tool, exact: true }).click();
}
async function click(page: Page, point: P, double = false) {
  const at = await onScreen(page, point);
  await page.mouse.move(at.x, at.y, { steps: 3 });
  if (double) await page.mouse.dblclick(at.x, at.y); else await page.mouse.click(at.x, at.y);
}
const red = async (page: Page, point: P) => redAround(page, await onScreen(page, point));
/** Zooms with Ctrl and the wheel, the pointer on the middle of what is drawn so far. */
async function zoomIn(page: Page) {
  const width = async () => (await page.locator('.oo-pdf-page-surface').first().boundingBox())!.width;
  const before = await width();
  const at = await onScreen(page, { x: 300, y: 260 });
  await page.mouse.move(at.x, at.y);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -120);
  await page.keyboard.up('Control');
  await expect.poll(width).toBeGreaterThan(before * 1.05);
  await page.waitForTimeout(1_200); // PDFium's picture has taken over from the browser's again
}
async function savedItem(page: Page) {
  await waitIdle(page);
  const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'zoomed.pdf');
  const { items } = (await readMeasureData(PDFLib, new Uint8Array(bytes))).pages[0] as any;
  expect(items).toHaveLength(1);
  return items[0] as { kind: string; points: P[]; value: number; contents: string; scale: { factor: number; ratio: number } };
}
/** What stands in the file: the points, and the value for them at the scale. */
function expectPoints(points: P[], wanted: P[]) {
  expect(points).toHaveLength(wanted.length);
  points.forEach((point, index) => {
    expect(Math.abs(point.x - wanted[index].x), `point ${index + 1}, x`).toBeLessThan(1.5);
    expect(Math.abs(PAGE - point.y - wanted[index].y), `point ${index + 1}, y`).toBeLessThan(1.5);
  });
}

test('a distance: zoomed after its first point', async ({ page }, info) => {
  await start(page, info.outputPath('plan.pdf'), 'Distance');
  await click(page, A);
  const early = await onScreen(page, { x: 250, y: 200 });
  await page.mouse.move(early.x, early.y, { steps: 3 });
  await page.waitForTimeout(600);
  await zoomIn(page);
  const at = await onScreen(page, B);
  await page.mouse.move(at.x, at.y, { steps: 3 });
  await expect.poll(() => red(page, { x: 200, y: 200 }), 'the line follows to the pointer').toBeGreaterThan(0);
  await page.waitForTimeout(800);
  expect(await red(page, { x: 200, y: 200 }), 'and stays').toBeGreaterThan(0);
  await click(page, B);
  const item = await savedItem(page);
  expect(item.kind).toBe('distance');
  expectPoints(item.points, [A, B]);
  expect(Math.abs(item.value - 200 * MM), item.contents).toBeLessThan(1);
});

// Three corners of the area before the zoom: with two there is no preview yet that could keep the old size.
for (const [tool, kind, first, last] of [['Dimension chain', 'chain', [A, B], C], ['Area', 'area', [A, B, D], E]] as const) {
  test(`${tool}: zoomed between two points, a double click ends it`, async ({ page }, info) => {
    await start(page, info.outputPath('plan.pdf'), tool);
    for (const point of first) await click(page, point);
    await zoomIn(page);
    const at = await onScreen(page, last);
    await page.mouse.move(at.x, at.y, { steps: 3 });
    await page.waitForTimeout(1_000);
    expect(await red(page, { x: 220, y: 200 }), 'the line drawn before the zoom').toBeGreaterThan(0);
    await click(page, last, true);
    const item = await savedItem(page);
    expect(item.kind).toBe(kind);
    expectPoints(item.points, [...first, last]);
    const wanted = kind === 'chain' ? 300 * MM : 200 * 130 * MM * MM;
    expect(Math.abs(item.value - wanted) / wanted, item.contents).toBeLessThan(0.02);
  });
}

test('the scale changed while a chain is drawn: the points stay, the values are in the new scale', async ({ page }, info) => {
  await start(page, info.outputPath('plan.pdf'), 'Dimension chain');
  await click(page, A);
  await click(page, B);
  await setScale(page, '100');
  await page.keyboard.press('Escape');
  await expect(scalePopover(page)).toHaveCount(0);
  await click(page, C, true);
  const item = await savedItem(page);
  expect(item.kind).toBe('chain');
  expectPoints(item.points, [A, B, C]);
  expect(Math.round(item.scale.ratio)).toBe(100);
  // 200 pt and 100 pt on the paper are 7.06 m and 3.53 m.
  expect(item.contents).toMatch(/^7[.,]0\d* \+ 3[.,]5\d* = 10[.,]\d+ m\b/u);
});
