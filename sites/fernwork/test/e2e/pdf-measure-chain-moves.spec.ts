import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import * as PDFLib from 'pdf-lib';
import { gotoEditor, openPdf, recordToasts, shippedDefaults, waitIdle } from './support/editor';
import { clickAndDownload, openToolbarPopover, selectPdfTool } from './util';
import { readMeasureData } from '../../../../packages/pdf-editor/src/pdf-editor/engine/measure-annotations.js';

// Dimension chains like in CAD (Rückmeldung 2026-12-22): a chosen chain can be taken and moved parallel to itself. On a part drawing its
// value field stood still while the page was scrolled, came to lie on the chain and took the press (user tour 2026-12-25).
test.describe.configure({ mode: 'parallel' });
test.beforeEach(({ page }) => page.addInitScript(() =>
  Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined })));
test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!) as any), viewport: { width: 1280, height: 760 } });

type P = { x: number; y: number };
const SIZE = { width: 1000, height: 1000 }; // square: a point of the page as shown is the same at every turn
/** Points of the page as shown, from its top left corner. */
const CHAINS: Record<string, P[]> = {
  short: [{ x: 300, y: 420 }, { x: 330, y: 420 }, { x: 360, y: 420 }],
  long: [{ x: 60, y: 420 }, { x: 400, y: 420 }, { x: 940, y: 420 }],
  upright: [{ x: 520, y: 330 }, { x: 520, y: 420 }, { x: 520, y: 470 }],
};
const chip = (page: Page) => page.locator('.oo-pdf-measure-chip');
async function onScreen(page: Page, point: P) {
  const box = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
  return { x: box.x + box.width * point.x / SIZE.width, y: box.y + box.height * point.y / SIZE.height };
}
async function chainOf(bytes: Uint8Array) {
  const { items } = (await readMeasureData(PDFLib, new Uint8Array(bytes))).pages[0];
  expect(items).toHaveLength(1);
  return items[0];
}
const save = (page: Page, name: string) => clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), name).then(({ bytes }) => bytes);

for (const rotation of [0, 270]) for (const [name, points] of Object.entries(CHAINS)) {
  test(`a chosen chain is taken and moved parallel to itself: ${name}, page turned ${rotation}°`, async ({ page }, info) => {
    test.setTimeout(180_000);
    const plan = await PDFLib.PDFDocument.create();
    plan.addPage([SIZE.width, SIZE.height]).setRotation(PDFLib.degrees(rotation));
    const path = info.outputPath('plan.pdf');
    writeFileSync(path, await plan.save({ useObjectStreams: false }));
    const recorder = await recordToasts(page);
    await gotoEditor(page);
    await openPdf(page, path);
    await (await openToolbarPopover(page, 'Markup')).getByRole('button', { name: 'Dimension chain', exact: true }).click();
    await page.keyboard.down('Alt');
    for (const point of points) { const at = await onScreen(page, point); await page.mouse.move(at.x, at.y, { steps: 3 }); await page.mouse.click(at.x, at.y); }
    await page.keyboard.up('Alt');
    await page.keyboard.press('Enter');
    await waitIdle(page);
    await selectPdfTool(page, 'Select');

    // Across the line, as the page is shown; away from the middle, where a point can be put in.
    const upright = name === 'upright', across = upright ? { x: 40, y: 0 } : { x: 0, y: 40 };
    const grab = { x: points[0].x + (points[1].x - points[0].x) * (name === 'short' ? 0.5 : 0.25), y: points[0].y + (points[1].y - points[0].y) * 0.25 };
    const clear = async (moved: number) => {
      const line = { x: grab.x + across.x * moved, y: grab.y + across.y * moved };
      const at = await onScreen(page, line), box = (await chip(page).boundingBox())!;
      const [a, b] = [await onScreen(page, points[0]), await onScreen(page, points[2])];
      const [left, right, top, bottom] = [Math.min(a.x, b.x), Math.max(a.x, b.x), Math.min(a.y, b.y), Math.max(a.y, b.y)];
      const [dx, dy] = [across.x * moved, across.y * moved];
      expect(box.x < right + dx && box.x + box.width > left + dx && box.y < bottom + dy + 1 && box.y + box.height > top + dy - 1, 'the value field lies on the chain').toBe(false);
      expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.getAttribute('class'), at)).toBe('oo-pdf-measure-hit');
      return at;
    };
    const first = await onScreen(page, grab);
    await page.mouse.click(first.x, first.y);
    await expect(chip(page)).toBeVisible();
    const value = await chip(page).locator('strong').innerText();
    await clear(0);
    // Scrolled while it is chosen: the field goes along.
    for (const by of [70, 60, -90]) {
      await page.mouse.move(640, 500);
      await page.mouse.wheel(0, by);
      await page.waitForTimeout(250);
      await clear(0);
    }
    await page.screenshot({ path: info.outputPath('1-gewaehlt.png') });

    const from = await clear(0);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + across.x / 2 + 5, from.y + across.y / 2 + 5, { steps: 5 });
    await page.keyboard.down('Alt');
    await page.mouse.move(from.x + across.x + (upright ? 0 : 25), from.y + across.y + (upright ? 25 : 0), { steps: 5 });
    await page.mouse.up();
    await page.keyboard.up('Alt');
    await waitIdle(page);
    await clear(1);
    expect(await chip(page).locator('strong').innerText()).toBe(value);
    await page.screenshot({ path: info.outputPath('2-verschoben.png') });
    const moved = await chainOf(await save(page, 'verschoben'));
    expect(Math.abs(moved.dimension.offset)).toBeGreaterThan(36);
    expect(Math.abs(moved.dimension.offset)).toBeLessThan(44);

    await page.keyboard.press('Control+z');
    await waitIdle(page);
    const back = await chainOf(await save(page, 'zurueck'));
    expect(back.dimension.offset || 0).toBeCloseTo(0, 3);
    moved.points.forEach((point: P, index: number) => {
      expect(Math.hypot(point.x - back.points[index].x, point.y - back.points[index].y), 'the measured points stay').toBeLessThan(0.05);
    });
    await page.keyboard.press('Control+Shift+z');
    await waitIdle(page);
    const again = await save(page, 'wieder-vor');
    expect((await chainOf(again)).dimension.offset).toBeCloseTo(moved.dimension.offset, 2);

    // Opened again it is taken at its new place and goes back onto its points.
    const file = info.outputPath('gespeichert.pdf');
    writeFileSync(file, again);
    await openPdf(page, file);
    await selectPdfTool(page, 'Select');
    const place = await onScreen(page, { x: grab.x + across.x, y: grab.y + across.y });
    await page.mouse.click(place.x, place.y);
    await expect(chip(page).locator('strong')).toHaveText(value);
    const at = await clear(1);
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.keyboard.down('Alt');
    await page.mouse.move(at.x - across.x, at.y - across.y, { steps: 8 });
    await page.mouse.up();
    await page.keyboard.up('Alt');
    await waitIdle(page);
    await clear(0);
    expect(Math.abs((await chainOf(await save(page, 'neu'))).dimension.offset || 0)).toBeLessThan(3);
    expect(recorder.toasts.filter(toast => toast.type.includes('error'))).toEqual([]);
    expect(recorder.errors).toEqual([]);
  });
}
