// IFC Model and STL / OBJ viewers: open → render → orbit/zoom → pick (IFC) → section (IFC) → measure (IFC) →
// view presets, wireframe, axes, colour, background (STL). Controls are three.js OrbitControls (damped).
import { test, expect, type Page } from '@playwright/test';
import { cellDiff, fixture, gridDiff, stageStats } from './geo-helpers';
import * as ui from './geo-ui';

test.use({ viewport: { width: 1440, height: 900 } });
const stats = (page: Page, v: 'ifc' | 'stl', colors: Record<string, [number, number, number, number]> = {}) =>
  stageStats(page, ui.stage(page, v), { css: ui.stageCss(v), colors });
async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }, button: 'left' | 'right' = 'left') {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down({ button });
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 6 });
  await page.mouse.move(to.x, to.y, { steps: 6 });
  await page.mouse.up({ button });
  await page.waitForTimeout(900); // damping settles
}

test.describe('IFC viewer', () => {
  test.setTimeout(150_000);

  async function openWalls(page: Page) {
    await ui.gotoViewer(page, 'ifc');
    await ui.openFile(page, 'ifc', fixture('walls.ifc'));
    await ui.waitLoaded(page, 'ifc');
    await page.waitForTimeout(800);
  }

  test('opens an IFC model, draws it, orbits and zooms', async ({ page }) => {
    await openWalls(page);
    await expect(ui.modelStatus(page, 'ifc')).toContainText('5 elements');
    await expect(ui.ifcModelInfo(page)).toContainText('walls.ifc');
    const s0 = await stats(page, 'ifc');
    expect(s0.ink).toBeGreaterThan(8000);
    const box = (await ui.stage(page, 'ifc').boundingBox())!;
    const c = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await drag(page, c, { x: c.x + 180, y: c.y });
    const s1 = await stats(page, 'ifc');
    expect(gridDiff(s0, s1)).toBeGreaterThan(1);
    await page.mouse.move(c.x, c.y);
    await page.mouse.wheel(0, -400);
    await page.waitForTimeout(900);
    const s2 = await stats(page, 'ifc');
    expect(s2.ink).toBeGreaterThan(s1.ink * 1.2);
    await page.keyboard.press('f');
    await page.waitForTimeout(900);
    expect(cellDiff(s0, await stats(page, 'ifc'))).toBeLessThan(0.1);
  });

  test('Pick shows the element and its property set; Esc deselects', async ({ page }) => {
    await openWalls(page);
    await ui.setTool(page, 'ifc', 'pick');
    const s = await stats(page, 'ifc');
    const box = (await ui.stage(page, 'ifc').boundingBox())!;
    // Click on drawn pixels until the south wall (the one with Pset_WallCommon) is hit.
    const sel = ui.selectionPanel(page, 'ifc');
    const bb = s.bbox!;
    let found = false;
    for (const [fx, fy] of [[0.5, 0.85], [0.35, 0.8], [0.65, 0.8], [0.5, 0.7], [0.3, 0.6], [0.7, 0.6], [0.5, 0.5], [0.2, 0.5], [0.8, 0.5]]) {
      await page.mouse.click(box.x + bb.x0 + (bb.x1 - bb.x0) * fx, box.y + bb.y0 + (bb.y1 - bb.y0) * fy);
      await page.waitForTimeout(500);
      const text = await sel.innerText();
      expect(text).not.toContain('error');
      if (/South wall/.test(text)) { found = true; break; }
    }
    expect(found).toBe(true);
    await expect(sel).toContainText('Pset_WallCommon');
    await expect(sel).toContainText('F90');
    await page.keyboard.press('Escape');
    await expect(sel).not.toContainText('South wall');
  });

  test('section plane cuts the model', async ({ page }) => {
    await openWalls(page);
    const s0 = await stats(page, 'ifc');
    await ui.ifcSection(page, 'x', 400);
    await page.waitForTimeout(600);
    const s1 = await stats(page, 'ifc');
    expect(cellDiff(s0, s1)).toBeGreaterThan(0.1);
    expect(s1.ink).toBeLessThan(s0.ink * 0.9);
    await ui.ifcSection(page, 'off');
    await page.waitForTimeout(600);
    const s2 = await stats(page, 'ifc');
    expect(cellDiff(s0, s2)).toBeLessThan(0.15);
    expect(Math.abs(s2.ink - s0.ink)).toBeLessThan(s0.ink * 0.05);
  });

  test('Measure snaps to vertices and lists the distance', async ({ page }) => {
    await openWalls(page);
    await ui.setTool(page, 'ifc', 'measure');
    const s = await stats(page, 'ifc');
    const box = (await ui.stage(page, 'ifc').boundingBox())!;
    const bb = s.bbox!;
    await page.mouse.move(box.x + bb.x0 + (bb.x1 - bb.x0) * 0.3, box.y + bb.y0 + (bb.y1 - bb.y0) * 0.6);
    await page.mouse.click(box.x + bb.x0 + (bb.x1 - bb.x0) * 0.3, box.y + bb.y0 + (bb.y1 - bb.y0) * 0.6);
    await page.waitForTimeout(300);
    await page.mouse.move(box.x + bb.x0 + (bb.x1 - bb.x0) * 0.7, box.y + bb.y0 + (bb.y1 - bb.y0) * 0.6);
    await page.mouse.click(box.x + bb.x0 + (bb.x1 - bb.x0) * 0.7, box.y + bb.y0 + (bb.y1 - bb.y0) * 0.6);
    const rows = ui.measurementRows(page, 'ifc');
    await expect(rows).toHaveCount(1);
    const v = Number(/([\d.]+)/.exec((await rows.first().innerText()).replace(/^#\d+/, ''))?.[1]);
    expect(v).toBeGreaterThan(0.5);
    expect(v).toBeLessThan(15);
  });
});

test.describe('STL / OBJ viewer', () => {
  async function openPart(page: Page, name = 'part.stl') {
    await ui.gotoViewer(page, 'stl');
    await ui.openFile(page, 'stl', fixture(name));
    await ui.waitLoaded(page, 'stl');
    await page.waitForTimeout(800);
  }

  test('opens an STL, orbits, zooms and switches view presets', async ({ page }) => {
    await openPart(page);
    await expect(ui.modelStatus(page, 'stl')).toContainText('24 triangles');
    const s0 = await stats(page, 'stl');
    expect(s0.ink).toBeGreaterThan(5000);
    const box = (await ui.stage(page, 'stl').boundingBox())!;
    const c = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await drag(page, c, { x: c.x + 150, y: c.y + 40 });
    expect(gridDiff(s0, await stats(page, 'stl'))).toBeGreaterThan(1);
    await page.mouse.wheel(0, -400);
    await page.waitForTimeout(900);
    const zoomed = await stats(page, 'stl');
    expect(zoomed.ink).toBeGreaterThan(s0.ink * 1.2);

    await ui.stlView(page, 'top');
    await page.waitForTimeout(900);
    const top = await stats(page, 'stl');
    const tw = top.bbox!.x1 - top.bbox!.x0, th = top.bbox!.y1 - top.bbox!.y0;
    expect(tw / th).toBeGreaterThan(0.85); // a square cube seen from above
    expect(tw / th).toBeLessThan(1.18);
    await ui.stlView(page, 'front');
    await page.waitForTimeout(900);
    const front = await stats(page, 'stl');
    expect(cellDiff(top, front)).toBeGreaterThan(0.1);
    await ui.stlView(page, 'iso');
    await page.waitForTimeout(900);
    expect(cellDiff(s0, await stats(page, 'stl'))).toBeLessThan(0.1);
  });

  test('wireframe, axes, mesh colour and background change the picture', async ({ page }) => {
    await openPart(page);
    const s0 = await stats(page, 'stl');
    await ui.setOption(page, 'stl', 'wireframe', true);
    await page.waitForTimeout(400);
    const wire = await stats(page, 'stl');
    expect(wire.ink).toBeLessThan(s0.ink * 0.5);
    await ui.setOption(page, 'stl', 'wireframe', false);
    await ui.setOption(page, 'stl', 'axes', true);
    await page.waitForTimeout(400);
    const axes = await stats(page, 'stl');
    expect(axes.ink).toBeGreaterThan(s0.ink + 30); // the axis lines that stick out of the part
    await ui.setOption(page, 'stl', 'axes', false);
    await ui.stlMeshColor(page, '#ff00ff');
    await page.waitForTimeout(400);
    const pink = await stats(page, 'stl', { pink: [200, 0, 200, 90] });
    expect(pink.counts.pink).toBeGreaterThan(s0.ink * 0.2);
    const bg0 = pink.bg;
    await ui.setBackground(page, 'stl', bg0[0] > 128 ? 'dark' : 'light');
    await page.waitForTimeout(400);
    const bg1 = (await stats(page, 'stl')).bg;
    expect(Math.abs(bg1[0] - bg0[0])).toBeGreaterThan(100);
  });

  test('opens an OBJ and reports a broken file', async ({ page }) => {
    await openPart(page, 'pyramid.obj');
    await expect(ui.modelStatus(page, 'stl')).toContainText('6 triangles');
    expect((await stats(page, 'stl')).ink).toBeGreaterThan(3000);
    await ui.closeFile(page, 'stl');
    await expect(ui.dropzone(page, 'stl')).toBeVisible();
    await ui.openFile(page, 'stl', { name: 'broken.stl', mimeType: 'model/stl', buffer: Buffer.alloc(50) });
    // Since f4549d41b (w13-fix-basics) viewer errors read "Could not open “broken.stl”: …".
    await expect(page.getByText(/Could not open “broken\.stl”/).first()).toBeVisible({ timeout: 60_000 });
  });
});
