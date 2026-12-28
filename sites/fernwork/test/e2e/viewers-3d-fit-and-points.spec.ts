// 3D viewers frame the whole model on portrait phone stages (the fit used to look only at the vertical field of
// view and cut models off left and right), and the point cloud's point size slider changes the drawn points.
import { test, expect, type Page } from '@playwright/test';
import { fixture, stageStats } from './geo-helpers';
import * as ui from './geo-ui';

test.describe('fit on a portrait phone stage', () => {
  test.use({ viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  test.setTimeout(150_000);

  async function expectInside(page: Page, v: ui.GeoViewer, mode: '2d' | '3d' = '2d') {
    // A few redraws: damping and the settled resize may still move the camera.
    await page.waitForTimeout(800);
    // (The bottom bar's focus ring may overlap the stage after a tap; it is not part of the scene.)
    const s = await stageStats(page, ui.stage(page, v, mode), { css: `${ui.stageCss(v)} .gv-bottombar { visibility: hidden !important; }` });
    expect(s.bbox, `${v}: something is drawn`).not.toBeNull();
    const b = s.bbox!;
    expect(b.x0, `${v}: left edge`).toBeGreaterThan(2);
    expect(b.y0, `${v}: top edge`).toBeGreaterThan(2);
    expect(s.w - 1 - b.x1, `${v}: right edge`).toBeGreaterThan(2);
    expect(s.h - 1 - b.y1, `${v}: bottom edge`).toBeGreaterThan(2);
  }

  for (const [v, file] of [['stl', 'part.stl'], ['ifc', 'walls.ifc'], ['pointcloud', 'cloud.xyz']] as const) {
    test(`${v}: the opened model is entirely in view`, async ({ page }) => {
      await ui.gotoViewer(page, v);
      await ui.openFile(page, v, fixture(file));
      await ui.waitLoaded(page, v);
      await expectInside(page, v);
    });
  }

  test('stl: Front and Top presets keep the model in view', async ({ page }) => {
    // A narrow portrait window with a mouse: the presets sit in the frame bar there.
    await page.setViewportSize({ width: 820, height: 1000 });
    await ui.gotoViewer(page, 'stl');
    await ui.openFile(page, 'stl', fixture('part.stl'));
    await ui.waitLoaded(page, 'stl');
    for (const preset of ['front', 'top'] as const) {
      await ui.stlView(page, preset);
      await expectInside(page, 'stl');
    }
  });

  test('dxf 3D: the plan fits the stage width', async ({ page }) => {
    await ui.gotoViewer(page, 'dxf');
    await ui.openFile(page, 'dxf', fixture('plan.dxf'));
    await ui.waitLoaded(page, 'dxf');
    await ui.setViewMode(page, 'dxf', '3d');
    await expectInside(page, 'dxf', '3d');
  });
});

test('point cloud: the point size slider makes the points bigger', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await ui.gotoViewer(page, 'pointcloud');
  await ui.openFile(page, 'pointcloud', fixture('cloud.xyz'));
  await ui.waitLoaded(page, 'pointcloud');
  const ink = async () => (await stageStats(page, ui.stage(page, 'pointcloud'), { css: ui.stageCss('pointcloud') })).ink;
  const slider = page.locator('#pcv-point-size');
  expect(Number(await slider.inputValue())).toBeGreaterThanOrEqual(2); // default: visible dots, not 1 px specks
  await ui.pcPointSize(page, 1);
  await page.waitForTimeout(400);
  const small = await ink();
  await ui.pcPointSize(page, 4);
  await page.waitForTimeout(400);
  const big = await ink();
  expect(big).toBeGreaterThan(small * 2);
});

test('stl: zooming out stops before the model shrinks to a dot', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await ui.gotoViewer(page, 'stl');
  await ui.openFile(page, 'stl', fixture('part.stl'));
  await ui.waitLoaded(page, 'stl');
  const out = page.locator('#tab-stl .gv-zoom [data-zoom="out"]');
  for (let i = 0; i < 40; i++) await out.click();
  await page.waitForTimeout(800);
  const s = await stageStats(page, ui.stage(page, 'stl'), { css: ui.stageCss('stl') });
  expect(s.bbox).not.toBeNull();
  // 8× the fitted distance still leaves a recognisable model (a few dozen pixels wide), not a speck.
  expect(s.bbox!.x1 - s.bbox!.x0).toBeGreaterThan(20);
});
