// SVG and DXF zoom and pan behave at the edges: a trackpad's many small wheel events zoom smoothly instead of
// racing to the limit, zoom-out stops before the drawing becomes a dot, a panned image cannot be dragged out of the
// stage, and the zoom buttons zoom around the middle of the view.
import { test, expect, type Page } from '@playwright/test';
import { fixture } from './geo-helpers';
import * as ui from './geo-ui';

async function openSvg(page: Page) {
  await page.addInitScript(() => { try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch { /* ignore */ } });
  await page.goto('/tools/viewers.html#svg');
  await page.locator('#svgv-drop input[type="file"]').setInputFiles({
    name: 'shapes.svg', mimeType: 'image/svg+xml',
    buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300"><rect width="400" height="300" fill="#15803d"/><circle cx="100" cy="100" r="30" fill="#fff"/></svg>'),
  });
  await expect(page.locator('#svgv-canvas-wrap svg')).toBeVisible();
}
const zoomPct = async (page: Page, sel: string) => Number((await page.locator(sel).textContent())!.replace(/[^\d.]/g, ''));

test('SVG: trackpad-sized wheel events zoom gradually', async ({ page }) => {
  await openSvg(page);
  const box = (await page.locator('#svgv-canvas-wrap').boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let i = 0; i < 40; i++) await page.mouse.wheel(0, -4);
  await expect.poll(() => zoomPct(page, '#svgv-zoom-level')).toBeGreaterThan(110);
  expect(await zoomPct(page, '#svgv-zoom-level')).toBeLessThan(200);
});

test('SVG: the image cannot be dragged out of the stage', async ({ page }) => {
  await openSvg(page);
  const stage = (await page.locator('#svgv-canvas-wrap').boundingBox())!;
  await page.mouse.move(stage.x + stage.width / 2, stage.y + stage.height / 2);
  await page.mouse.down();
  await page.mouse.move(stage.x + stage.width * 3, stage.y + stage.height * 3, { steps: 8 });
  await page.mouse.up();
  const img = (await page.locator('#svgv-canvas-wrap svg').boundingBox())!;
  expect(img.x).toBeLessThan(stage.x + stage.width - 20);
  expect(img.y).toBeLessThan(stage.y + stage.height - 20);
});

test('SVG: the + button zooms around the middle of the view after a pan', async ({ page }) => {
  await openSvg(page);
  const stage = (await page.locator('#svgv-canvas-wrap').boundingBox())!;
  const cx = stage.x + stage.width / 2, cy = stage.y + stage.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx - 80, cy - 50, { steps: 4 });
  await page.mouse.up();
  const ratio = async () => {
    const r = (await page.locator('#svgv-canvas-wrap svg').boundingBox())!;
    return { x: (cx - r.x) / r.width, y: (cy - r.y) / r.height };
  };
  const before = await ratio();
  await page.locator('#tab-svg .gv-zoom [data-zoom="in"]').click();
  const after = await ratio();
  expect(Math.abs(after.x - before.x)).toBeLessThan(0.01);
  expect(Math.abs(after.y - before.y)).toBeLessThan(0.01);
});

test('DXF: zooming out stops at 5 % of the fitted view', async ({ page }) => {
  await ui.gotoViewer(page, 'dxf');
  await ui.openFile(page, 'dxf', fixture('plan.dxf'));
  await ui.waitLoaded(page, 'dxf');
  const canvas = (await ui.stage(page, 'dxf').boundingBox())!;
  await page.mouse.move(canvas.x + canvas.width / 2, canvas.y + canvas.height / 2);
  for (let i = 0; i < 60; i++) await page.mouse.wheel(0, 100);
  await expect.poll(() => zoomPct(page, '#tab-dxf .gv-zoom__value')).toBeGreaterThanOrEqual(5);
  expect(await zoomPct(page, '#tab-dxf .gv-zoom__value')).toBeLessThan(6);
});

test('SVG: editing the source keeps the zoom and pan', async ({ page }) => {
  await openSvg(page);
  for (let i = 0; i < 3; i++) await page.locator('#tab-svg .gv-zoom [data-zoom="in"]').click();
  const zoomed = await zoomPct(page, '#svgv-zoom-level');
  expect(zoomed).toBeGreaterThan(150);
  await page.locator('#svgv-source').click();
  const source = page.locator('#svgv-source-edit');
  await expect(source).toBeVisible();
  await source.evaluate((el: HTMLTextAreaElement) => {
    el.value = el.value.replace('#fff', '#000');
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await expect.poll(() => page.locator('#svgv-canvas-wrap circle').getAttribute('fill')).toBe('#000');
  expect(await zoomPct(page, '#svgv-zoom-level')).toBe(zoomed);
});
