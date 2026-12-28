import { expect, test, type CDPSession, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import * as PDFLib from 'pdf-lib';
import { gotoEditor, openPdf, shippedDefaults, waitIdle } from './support/editor';
import { redAround } from './support/measure-ui';
import { clickAndDownload, clickZoom, openToolbarPopover } from './util';
import { readPageMarkup } from '../../../../packages/pdf-editor/src/pdf-editor/engine/markup-annotations.js';

// What is drawn point by point with a finger ends with Done in the tool's bar or with a double tap. Before, a double tap
// had to hit 4 px, which only stayed so in a test, and there is no Enter on a phone (coordinator 2026-12-26).
test.use({ isMobile: true, hasTouch: true, deviceScaleFactor: 2, viewport: { width: 390, height: 780 },
  storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!) as any) });
test.beforeEach(({ page }) => page.addInitScript(() => Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined })));
test.setTimeout(150_000);

type P = { x: number; y: number };
const PAGE = 400;
const CORNERS: P[] = [{ x: 80, y: 90 }, { x: 300, y: 90 }, { x: 300, y: 260 }, { x: 90, y: 250 }];
const bar = (page: Page) => page.getByRole('toolbar', { name: / options$/u });
const done = (page: Page) => bar(page).getByRole('button', { name: 'Done', exact: true });
const back = (page: Page) => bar(page).getByRole('button', { name: 'Remove last point', exact: true });

async function start(page: Page, path: string, tool: string, kind = '') {
  const plan = await PDFLib.PDFDocument.create();
  plan.addPage([PAGE, PAGE]);
  writeFileSync(path, await plan.save({ useObjectStreams: false }));
  await gotoEditor(page);
  await openPdf(page, path);
  await (await openToolbarPopover(page, 'Markup')).getByRole('button', { name: tool, exact: true }).tap();
  await expect(bar(page)).toBeVisible();
  if (kind) await bar(page).getByRole('radio', { name: kind, exact: true }).or(bar(page).getByRole('button', { name: kind, exact: true })).first().tap();
  return page.context().newCDPSession(page);
}
/** One tap of a finger; both halves are sent at once, so a slow machine does not turn it into a long press. */
async function tapAt(session: CDPSession, at: P) {
  await Promise.all([session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...at, id: 0 }] }),
    session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })]);
}
async function onScreen(page: Page, point: P) {
  const box = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
  return { x: box.x + box.width * point.x / PAGE, y: box.y + box.height * point.y / PAGE };
}
/** Taps the points one after the other, slower than a double tap. */
async function draw(page: Page, session: CDPSession, points: P[]) {
  for (const point of points) { await tapAt(session, await onScreen(page, point)); await page.waitForTimeout(500); }
}
async function saved(page: Page, name: string) {
  await waitIdle(page);
  const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).tap(), name);
  const { pages, markups } = await readPageMarkup(PDFLib, new Uint8Array(bytes)) as any;
  return [...pages[0].items, ...markups] as { kind: string; points: P[] }[];
}
const near = (points: P[], wanted: P[]) => {
  expect(points).toHaveLength(wanted.length);
  points.forEach((point, index) => {
    expect(Math.abs(point.x - wanted[index].x), `point ${index + 1}, x`).toBeLessThan(2);
    expect(Math.abs(PAGE - point.y - wanted[index].y), `point ${index + 1}, y`).toBeLessThan(2);
  });
};

for (const [tool, kind, least, stored] of [['Dimension chain', '', 2, 'chain'], ['Perimeter', '', 2, 'perimeter'], ['Area', '', 3, 'area'],
  ['Shape', 'Polyline', 2, 'polyline'], ['Shape', 'Polygon', 3, 'polygon']] as const) {
  test(`Done in the bar finishes what a finger draws: ${kind || tool}`, async ({ page }, info) => {
    const session = await start(page, info.outputPath('plan.pdf'), tool, kind);
    // A chain runs along a line, the others go round.
    const points = stored === 'chain' ? [{ x: 80, y: 200 }, { x: 180, y: 200 }, { x: 300, y: 200 }] : CORNERS;
    await expect(done(page)).toHaveCount(0);
    await draw(page, session, points.slice(0, least - 1));
    await expect(done(page)).toBeDisabled();
    await draw(page, session, points.slice(least - 1));
    await expect(done(page)).toBeEnabled();
    // One point too many, taken back.
    await draw(page, session, [{ x: 200, y: 330 }]);
    await back(page).tap();
    // The bar stays one row inside the window, and a finger hits both buttons.
    const [row, ...targets] = await Promise.all([bar(page), done(page), back(page)].map(item => item.boundingBox()));
    expect(row!.x).toBeGreaterThanOrEqual(0);
    expect(row!.x + row!.width).toBeLessThanOrEqual(390);
    for (const target of targets) expect(Math.min(target!.width, target!.height)).toBeGreaterThanOrEqual(40);
    if (process.env.PDF_SHOTS_DIR) {
      await page.screenshot({ path: `${process.env.PDF_SHOTS_DIR}/${stored}-hoch.png` });
      await page.setViewportSize({ width: 844, height: 390 });
      await page.waitForTimeout(800);
      await page.locator('.oo-pdf-viewport').evaluate(node => { node.scrollTop = node.scrollHeight * 0.3; });
      await page.waitForTimeout(500);
      await expect(done(page)).toBeInViewport({ ratio: 1 });
      await page.screenshot({ path: `${process.env.PDF_SHOTS_DIR}/${stored}-quer.png` });
      await page.setViewportSize({ width: 390, height: 780 });
      await page.waitForTimeout(800);
    }
    await done(page).tap();
    await expect(done(page), 'the bar shows the settings again').toHaveCount(0);
    const items = await saved(page, `${stored}.pdf`);
    expect(items.map(item => item.kind)).toEqual([stored]);
    near(items[0].points, points);
  });
}

test('a double tap that misses by 15 px finishes, two slow taps as close are two points', async ({ page }, info) => {
  const session = await start(page, info.outputPath('plan.pdf'), 'Perimeter');
  await draw(page, session, CORNERS.slice(0, 2));
  const last = await onScreen(page, CORNERS[2]);
  await tapAt(session, last);
  await tapAt(session, { x: last.x + 12, y: last.y + 9 });
  await expect(done(page)).toHaveCount(0);
  await page.waitForTimeout(500);
  const stayed = await onScreen(page, CORNERS[2]);
  expect(Math.hypot(stayed.x - last.x, stayed.y - last.y), 'the page neither moves nor zooms').toBeLessThan(1);
  // Slowly: the finger means two points.
  const scale = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!.width / PAGE;
  const close = [{ x: 90, y: 300 }, { x: 200, y: 300 }, { x: 200 + 12 / scale, y: 300 + 9 / scale }];
  await draw(page, session, close);
  await done(page).tap();
  const items = await saved(page, 'double.pdf');
  expect(items.map(item => item.kind)).toEqual(['perimeter', 'perimeter']);
  near(items[0].points, CORNERS.slice(0, 3));
  near(items[1].points, close);
});

test('two quick taps far apart are two points, and a double tap with too few points keeps the drawing', async ({ page }, info) => {
  const session = await start(page, info.outputPath('plan.pdf'), 'Area');
  const first = await onScreen(page, CORNERS[0]);
  await tapAt(session, first);
  await tapAt(session, { x: first.x + 10, y: first.y });
  await expect(done(page)).toBeDisabled();
  await page.waitForTimeout(500);
  const stayed = await onScreen(page, CORNERS[0]);
  expect(Math.hypot(stayed.x - first.x, stayed.y - first.y), 'the page neither moves nor zooms').toBeLessThan(1);
  // 60 px apart: the browser would count that as a double tap.
  const [b, c] = [{ x: 300, y: 90 }, { x: 300, y: 160 }];
  await tapAt(session, await onScreen(page, b));
  await tapAt(session, await onScreen(page, c));
  await expect(done(page)).toBeEnabled();
  await page.waitForTimeout(500);
  await draw(page, session, [CORNERS[3]]);
  // The first corner closes the area, also 15 px beside it.
  await tapAt(session, { x: first.x + 12, y: first.y + 9 });
  await expect(done(page)).toHaveCount(0);
  const items = await saved(page, 'area.pdf');
  expect(items.map(item => item.kind)).toEqual(['area']);
  near(items[0].points, [CORNERS[0], b, c, CORNERS[3]]);
});

test('zoomed between two points, what is drawn so far stays at its corners', async ({ page }, info) => {
  const session = await start(page, info.outputPath('plan.pdf'), 'Perimeter');
  await draw(page, session, CORNERS.slice(0, 2));
  const red = async (point: P) => redAround(page, await onScreen(page, point));
  const between = { x: 150, y: 90 };
  await expect.poll(() => red(between)).toBeGreaterThan(0);
  const before = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!.width;
  await clickZoom(page, 'in');
  const level = page.getByRole('toolbar', { name: 'PDF canvas tools' }).getByRole('button', { name: /^\d+%$/u });
  await level.tap(); // the zoom menu stays open, and a tap on the page would only close it
  await expect(level).toHaveAttribute('aria-expanded', 'false');
  await expect.poll(async () => (await page.locator('.oo-pdf-page-surface').first().boundingBox())!.width).toBeGreaterThan(before * 1.05);
  await page.waitForTimeout(1_500); // PDFium's picture has taken over from the browser's again
  expect(await red(between), 'the line after the zoom').toBeGreaterThan(0);
  expect((await page.locator('.oo-pdf-page-surface').first().boundingBox())!.width, 'still zoomed').toBeGreaterThan(before * 1.05);
  await draw(page, session, [CORNERS[2]]);
  await page.waitForTimeout(1_000);
  expect(await red({ x: 300, y: 170 }), 'the next line').toBeGreaterThan(0);
  await done(page).tap();
  near((await saved(page, 'zoomed.pdf'))[0].points, CORNERS.slice(0, 3));
});

test('with the mouse the bar keeps its settings, and a click 15 px on is a point', async ({ page }, info) => {
  await start(page, info.outputPath('plan.pdf'), 'Perimeter');
  const at = [CORNERS[0], CORNERS[1], CORNERS[2]];
  for (const point of at) { const spot = await onScreen(page, point); await page.mouse.click(spot.x, spot.y); }
  const last = await onScreen(page, CORNERS[2]);
  await page.mouse.click(last.x + 12, last.y + 9);
  await expect(done(page)).toHaveCount(0);
  await expect(bar(page).getByRole('button', { name: 'Measurement style' })).toBeVisible();
  await page.keyboard.press('Enter');
  const items = await saved(page, 'mouse.pdf');
  expect(items[0].points).toHaveLength(4);
});
