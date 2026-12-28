// Point Cloud viewer: open XYZ → render → wheel zooms toward the cursor → right-drag pans the grabbed point →
// left-drag orbits → Top lock → viewing/clip box (on/off, show/hide, resize handle, move, rotate ring) → colour
// modes → measuring. Camera code is the real CursorCameraController; these numbers pin its feel.
import { test, expect, type Page } from '@playwright/test';
import { cellDiff, fixture, stageStats, type StageStats } from './geo-helpers';
import * as ui from './geo-ui';

const V = 'pointcloud' as const;
const ORANGE: [number, number, number, number] = [255, 90, 0, 45];
const GREEN_RING: [number, number, number, number] = [140, 207, 0, 45];
const SOLID: [number, number, number, number] = [139, 92, 246, 60];
const BLUE: [number, number, number, number] = [18, 194, 255, 50];
const stats = (page: Page, colors: Record<string, [number, number, number, number]> = {}) =>
  stageStats(page, ui.stage(page, V), { css: ui.stageCss(V), colors: { orange: ORANGE, ring: GREEN_RING, solid: SOLID, blue: BLUE, ...colors } });

test.use({ viewport: { width: 1440, height: 900 } });

async function openCloud(page: Page) {
  // Bigger points than the 0.025 default (pixels with the orthographic camera) so the pixel statistics are robust.
  await page.addInitScript(() => { try { localStorage.setItem('oo-pcv-point-size', '1'); } catch { /* ignore */ } });
  await ui.gotoViewer(page, V);
  await ui.openFile(page, V, fixture('cloud.xyz'));
  await ui.waitLoaded(page, V);
  await ui.clearStage(page, V);
  await page.waitForTimeout(400);
}
async function stageBox(page: Page) { return (await ui.stage(page, V).boundingBox())!; }
const width = (s: StageStats) => s.bbox!.x1 - s.bbox!.x0;
const height = (s: StageStats) => s.bbox!.y1 - s.bbox!.y0;
async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }, button: 'left' | 'right' | 'middle' = 'left') {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down({ button });
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 6 });
  await page.mouse.move(to.x, to.y, { steps: 6 });
  await page.mouse.up({ button });
  await page.waitForTimeout(450);
}

test.describe('Point cloud viewer', () => {
  test('opens an XYZ cloud and draws it', async ({ page }) => {
    await openCloud(page);
    await expect(ui.pcStatus(page)).toContainText(/3,600 points/);
    const s = await stats(page);
    expect(s.ink).toBeGreaterThan(1800);
    expect(s.cells).toBeGreaterThan(1000);
  });

  test('wheel zooms toward the point under the cursor', async ({ page }) => {
    await openCloud(page);
    const box = await stageBox(page);
    const s0 = await stats(page);
    const bb = s0.bbox!;
    const P = { x: bb.x0 + (bb.x1 - bb.x0) * 0.3, y: (bb.y0 + bb.y1) / 2 };
    await page.mouse.move(box.x + P.x, box.y + P.y);
    await page.waitForTimeout(200);
    await page.mouse.wheel(0, -150);
    await page.waitForTimeout(500);
    const s1 = await stats(page);
    const k = width(s1) / width(s0);
    expect(k).toBeGreaterThan(1.15);
    expect(height(s1) / height(s0)).toBeCloseTo(k, 1);
    // A zoom about P maps every edge e to P + k (e − P).
    expect(Math.abs(P.x + k * (bb.x0 - P.x) - s1.bbox!.x0)).toBeLessThan(14);
    expect(Math.abs(P.x + k * (bb.x1 - P.x) - s1.bbox!.x1)).toBeLessThan(14);
    expect(Math.abs(P.y + k * (bb.y0 - P.y) - s1.bbox!.y0)).toBeLessThan(14);

    await page.mouse.wheel(0, 150);
    await page.waitForTimeout(500);
    expect(width(await stats(page)) / width(s0)).toBeCloseTo(1, 1);
  });

  test('right-drag pans with the grabbed point, left-drag orbits, Fit restores', async ({ page }) => {
    await openCloud(page);
    const box = await stageBox(page);
    const s0 = await stats(page);
    const c = { x: box.x + (s0.bbox!.x0 + s0.bbox!.x1) / 2, y: box.y + (s0.bbox!.y0 + s0.bbox!.y1) / 2 };
    await drag(page, c, { x: c.x + 90, y: c.y + 40 }, 'right');
    const s1 = await stats(page);
    expect(s1.bbox!.x0 - s0.bbox!.x0).toBeGreaterThan(80);
    expect(s1.bbox!.x0 - s0.bbox!.x0).toBeLessThan(100);
    expect(s1.bbox!.y0 - s0.bbox!.y0).toBeGreaterThan(30);
    expect(s1.bbox!.y0 - s0.bbox!.y0).toBeLessThan(50);
    expect(width(s1) / width(s0)).toBeCloseTo(1, 1);

    await drag(page, { x: c.x + 90, y: c.y + 40 }, { x: c.x + 250, y: c.y + 40 }, 'left');
    const s2 = await stats(page);
    expect(cellDiff(s1, s2)).toBeGreaterThan(0.2);
    expect(Math.abs(width(s2) - width(s1))).toBeGreaterThan(8); // the cloud turned

    await ui.fit(page, V);
    await page.waitForTimeout(500);
    const s3 = await stats(page);
    expect(Math.abs(s3.bbox!.x0 - s0.bbox!.x0)).toBeLessThan(6);
    expect(Math.abs(width(s3) - width(s0))).toBeLessThan(8);
  });

  test('Top lock shows the cloud from above and left-drag then pans', async ({ page }) => {
    await openCloud(page);
    const top = ui.pcButton(page, 'top');
    await top.click();
    await expect(top).toHaveAttribute('aria-pressed', 'true');
    await page.waitForTimeout(500);
    const s0 = await stats(page);
    expect(width(s0) / height(s0)).toBeGreaterThan(0.9);
    expect(width(s0) / height(s0)).toBeLessThan(1.1);
    const box = await stageBox(page);
    const c = { x: box.x + (s0.bbox!.x0 + s0.bbox!.x1) / 2, y: box.y + (s0.bbox!.y0 + s0.bbox!.y1) / 2 };
    await drag(page, c, { x: c.x + 60, y: c.y + 30 }, 'left');
    const s1 = await stats(page);
    expect(s1.bbox!.x0 - s0.bbox!.x0).toBeGreaterThan(50);
    expect(s1.bbox!.x0 - s0.bbox!.x0).toBeLessThan(70);
    expect(width(s1) / width(s0)).toBeCloseTo(1, 1);
    await top.click();
    await expect(top).toHaveAttribute('aria-pressed', 'false');
  });

  test('viewing box clips the cloud; handles resize, move and rotate it; Show/Hide keeps clipping', async ({ page }) => {
    test.setTimeout(180_000);
    await openCloud(page);
    await ui.pcButton(page, 'top').click();
    await page.waitForTimeout(400);
    const box = await stageBox(page);
    const top = await stats(page);
    const c = { x: box.x + (top.bbox!.x0 + top.bbox!.x1) / 2, y: box.y + (top.bbox!.y0 + top.bbox!.y1) / 2 };
    await page.mouse.move(c.x, c.y); // the box is created around the hovered point
    await page.mouse.wheel(0, -500);   // zoom in so the 5 m box is large on screen
    await page.waitForTimeout(500);
    const full = await stats(page);

    await ui.pcButton(page, 'box').click();
    await expect(ui.pcStatus(page)).toContainText('clipped');
    await page.waitForTimeout(400);
    const clipped = await stats(page);
    expect(clipped.counts.orange).toBeGreaterThan(30); // wireframe + face handles
    expect(clipped.counts.blue).toBeGreaterThan(10);   // centre handle

    const vis = ui.pcButton(page, 'boxVisibility');
    await expect(vis).toBeEnabled();
    const pointsOnly = async () => { await vis.click(); await page.waitForTimeout(300); const s = await stats(page); await vis.click(); await page.waitForTimeout(300); return s; };
    const hidden = await pointsOnly();
    expect(hidden.counts.orange).toBeLessThan(10);
    expect(hidden.cells).toBeLessThan(full.cells * 0.35);
    expect(hidden.cells).toBeGreaterThan(4); // some points stay visible; the count scales with the stage (full-bleed frame: 7 cells)
    await expect(ui.pcStatus(page)).toContainText('clipped');

    // Drag the x+ face handle outwards: the box (and the visible points) get wider, the x− face stays.
    let gz = (await stats(page)).boxes;
    let ob = gz.orange!, cb = gz.blue!;
    let centre = { x: box.x + (cb.x0 + cb.x1) / 2, y: box.y + (cb.y0 + cb.y1) / 2 };
    await drag(page, { x: box.x + ob.x1 - 5, y: centre.y }, { x: box.x + ob.x1 - 5 + 80, y: centre.y });
    const wider = await pointsOnly();
    expect(width(wider)).toBeGreaterThan(width(hidden) + 50);
    expect(Math.abs(wider.bbox!.x0 - hidden.bbox!.x0)).toBeLessThan(8);

    // Clicking a handle without dragging switches to rotate mode (rings); dragging the Z ring turns the box.
    gz = (await stats(page)).boxes;
    ob = gz.orange!; cb = gz.blue!;
    centre = { x: box.x + (cb.x0 + cb.x1) / 2, y: box.y + (cb.y0 + cb.y1) / 2 };
    await page.mouse.click(centre.x, box.y + ob.y0 + 5);
    await page.waitForTimeout(400);
    const rings = await stats(page);
    expect(rings.counts.ring).toBeGreaterThan(30);
    const rr = rings.boxes.orange!;
    const r = (rr.x1 - rr.x0) / 2 - 1;
    const rc = { x: box.x + (rr.x0 + rr.x1) / 2, y: box.y + (rr.y0 + rr.y1) / 2 };
    // Grab the Z ring away from the X/Y rings (seen edge-on from the top as lines through the centre) and turn 45°.
    const onRing = (deg: number) => ({ x: rc.x + r * Math.cos((deg * Math.PI) / 180), y: rc.y - r * Math.sin((deg * Math.PI) / 180) });
    await drag(page, onRing(25), onRing(70));
    const turned = await pointsOnly();
    expect(height(turned)).toBeGreaterThan(height(wider) * 1.12); // a turned rectangle has a larger bounding box

    // Back to resize mode (click a ring without dragging), leave the top view and drag the centre handle: the box
    // moves (in the oblique view the centre handle is not covered by the z+ handle).
    await page.mouse.click(onRing(70).x, onRing(70).y);
    await page.waitForTimeout(300);
    await ui.pcButton(page, 'top').click();
    await page.waitForTimeout(400);
    await drag(page, { x: box.x + 60, y: box.y + box.height - 60 }, { x: box.x + 60, y: box.y + box.height - 160 }); // tilt the view
    const before = await pointsOnly();
    gz = (await stats(page)).boxes;
    cb = gz.blue!;
    centre = { x: box.x + (cb.x0 + cb.x1) / 2, y: box.y + (cb.y0 + cb.y1) / 2 };
    await drag(page, centre, { x: centre.x - 80, y: centre.y });
    const moved = await pointsOnly();
    expect((moved.bbox!.x0 + moved.bbox!.x1) / 2 - (before.bbox!.x0 + before.bbox!.x1) / 2).toBeLessThan(-40);


    await ui.pcButton(page, 'box').click();
    await page.waitForTimeout(400);
    await expect(ui.pcStatus(page)).not.toContainText('clipped');
    expect((await stats(page)).cells).toBeGreaterThan(full.cells * 0.8);
  });

  test('colour modes and point size change the picture', async ({ page }) => {
    await openCloud(page);
    const rgb = await stats(page);
    await ui.pcColorMode(page, 'solid');
    await page.waitForTimeout(300);
    const solid = await stats(page);
    expect(solid.counts.solid).toBeGreaterThan(rgb.counts.solid * 5 + 300);
    await ui.pcColorMode(page, 'height');
    await page.waitForTimeout(300);
    const height = await stats(page);
    expect(height.counts.solid).toBeLessThan(solid.counts.solid * 0.2);
    await ui.pcPointSize(page, 2);
    await page.waitForTimeout(300);
    expect((await stats(page)).ink).toBeGreaterThan(height.ink * 1.5);
  });

  test('measures a distance between two picked points', async ({ page }) => {
    await openCloud(page);
    await ui.pcButton(page, 'top').click();
    await page.waitForTimeout(400);
    const s = await stats(page);
    const box = await stageBox(page);
    const bb = s.bbox!;
    const y = box.y + (bb.y0 + bb.y1) / 2;
    await ui.pcSetMeasure(page, true);
    await page.mouse.click(box.x + bb.x0 + (bb.x1 - bb.x0) * 0.25, y);
    await page.waitForTimeout(200);
    await page.mouse.click(box.x + bb.x0 + (bb.x1 - bb.x0) * 0.75, y);
    await ui.pcShowMeasurements(page);
    const rows = ui.measurementRows(page, V);
    await expect(rows).toHaveCount(1);
    const text = await rows.first().innerText();
    const d2 = Number(/2D\s+([\d.]+)\s*m/.exec(text)?.[1]);
    expect(d2).toBeGreaterThan(18.5);
    expect(d2).toBeLessThan(21.5);
  });
});
