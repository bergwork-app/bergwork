// DXF Drawing viewer: open → render → zoom/pan → pick → measure → calibrate a chosen measurement → basemap → 3D.
// Selectors live in geo-ui.ts; these assertions were first run against today's UI (origin/main) as the
// regression proof for the redesign.
import { test, expect, type Page } from '@playwright/test';
import { E0, N0, fixture, gridDiff, lonLatToTile, solidPng, stageStats, utmToLonLat, vectorWorldMapper } from './geo-helpers';
import * as ui from './geo-ui';

const V = 'dxf' as const;
const BLUE: [number, number, number, number] = [80, 80, 255, 60]; // ACI 5 hatch at 60 % over the flat background

async function openPlan(page: Page) {
  await ui.gotoViewer(page, V);
  await ui.openFile(page, V, fixture('plan.dxf'));
  await ui.waitLoaded(page, V);
}

const worldMapper = (page: Page) => vectorWorldMapper(page, ui.stage(page, V), ui.readout(page, V));

test.describe('DXF viewer', () => {
  test('opens a DXF, draws it and toggles layers', async ({ page }) => {
    await openPlan(page);
    const names = await ui.layerRows(page, V).allInnerTexts();
    for (const layer of ['WALLS', 'TEXT', 'TREES', 'HATCH', 'DIMS']) expect(names.join(' ')).toContain(layer);
    const s0 = await stats(page);
    expect(s0.ink).toBeGreaterThan(1500);
    expect(s0.counts.blue).toBeGreaterThan(800); // the solid HATCH is filled

    await ui.layerToggle(page, V, 'HATCH').uncheck();
    await expect.poll(async () => (await stats(page)).counts.blue).toBeLessThan(50);
    await ui.layerToggle(page, V, 'HATCH').check();
    await expect.poll(async () => (await stats(page)).counts.blue).toBeGreaterThan(800);

    await ui.setOption(page, V, 'fill', false);
    await expect.poll(async () => (await stats(page)).counts.blue).toBeLessThan(s0.counts.blue * 0.3);
    await ui.setOption(page, V, 'fill', true);
  });

  test('wheel zooms toward the cursor, drag pans, F fits', async ({ page }) => {
    await openPlan(page);
    const m = await worldMapper(page);
    const p = m.toScreen(E0 + 10, N0 + 5);
    const before = await m.read(p.x, p.y);
    await page.mouse.wheel(0, -100);
    await page.mouse.move(p.x + 1, p.y);
    const after = await m.read(p.x, p.y);
    expect(after.zoom / before.zoom).toBeGreaterThan(1.1);
    // The drawing point under the cursor stays under the cursor.
    expect(Math.abs(after.x - before.x)).toBeLessThan(2 / m.scale);
    expect(Math.abs(after.y - before.y)).toBeLessThan(2 / m.scale);
    const px = after.zoom; // pixels per drawing unit

    // Pan tool: drag moves the drawing with the pointer.
    await page.mouse.move(p.x, p.y);
    await page.mouse.down();
    await page.mouse.move(p.x + 60, p.y + 30, { steps: 4 });
    await page.mouse.move(p.x + 120, p.y + 60, { steps: 4 });
    await page.mouse.up();
    const panned = await m.read(p.x, p.y);
    expect(panned.x).toBeCloseTo(before.x - 120 / px, 0);
    expect(panned.y).toBeCloseTo(before.y + 60 / px, 0);

    // Shift + drag pans with any tool.
    await ui.setTool(page, V, 'measure');
    await page.keyboard.down('Shift');
    await page.mouse.move(p.x, p.y);
    await page.mouse.down();
    await page.mouse.move(p.x - 120, p.y - 60, { steps: 6 });
    await page.mouse.up();
    await page.keyboard.up('Shift');
    await ui.setTool(page, V, 'pan');
    const back = await m.read(p.x, p.y);
    expect(back.x).toBeCloseTo(before.x, 0);

    await page.mouse.move(p.x, p.y);
    await page.keyboard.press('f');
    const fitted = await m.read(p.x + 2, p.y);
    expect(fitted.zoom).toBeCloseTo(before.zoom, 2);
  });

  test('Pick shows the entity under the pointer, Esc clears it', async ({ page }) => {
    await openPlan(page);
    const m = await worldMapper(page);
    await ui.setTool(page, V, 'pick');
    await m.sync();
    const p = m.toScreen(E0 + 20, N0 + 12.5);
    await page.mouse.click(p.x, p.y);
    const sel = ui.selectionPanel(page, V);
    await expect(sel).toContainText('LINE');
    await expect(sel).toContainText('WALLS');
    await expect(sel).toContainText('25.000');
    await page.keyboard.press('Escape');
    await expect(sel).not.toContainText('LINE');
  });

  test('measures snapped distances and calibrates with the chosen measurement', async ({ page }) => {
    await openPlan(page);
    const m = await worldMapper(page);
    await ui.setTool(page, V, 'measure');
    await m.sync();
    const click = async (wx: number, wy: number) => { await m.sync(); const p = m.toScreen(wx, wy); await page.mouse.click(p.x + 4, p.y + 3); };
    await click(E0 + 0, N0 - 5);
    await click(E0 + 40, N0 - 5);
    await click(E0 + 20, N0 + 0);
    await click(E0 + 20, N0 + 25);
    const rows = ui.measurementRows(page, V);
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText('40.000');
    await expect(rows.nth(1)).toContainText('25.000');

    // Calibrate with #1 (not the last one): 40 drawing units are 20 m.
    await ui.calibrateWith(page, V, 1, '20', 'm');
    await m.sync();
    await expect(rows.nth(0)).toContainText('20.000 m');
    await expect(rows.nth(1)).toContainText('12.500 m');
    await expect(ui.calibrationBanner(page, V)).toContainText('0.5000');

    // Re-calibrate with #2: 25 units are 50 m → factor 2.
    await ui.calibrateWith(page, V, 2, '50', 'm');
    await expect(rows.nth(0)).toContainText('80.000 m');
    await expect(rows.nth(1)).toContainText('50.000 m');

    await ui.resetCalibration(page, V);
    await expect(rows.nth(0)).toContainText('40.000');
    await expect(rows.nth(0)).not.toContainText(' m');
  });

  test('background map: CRS picker opens, tiles for the right z/x/y are drawn, style and opacity switch', async ({ page }) => {
    const requests: { style: string; z: number; x: number; y: number }[] = [];
    await page.route('https://tiles.versatiles.org/**', async (route) => {
      const m = /tiles\/([^/]+)\/(\d+)\/(\d+)\/(\d+)/.exec(route.request().url());
      if (m) requests.push({ style: m[1], z: +m[2], x: +m[3], y: +m[4] });
      await route.fulfill({ contentType: 'image/png', body: solidPng([255, 0, 255]), headers: { 'access-control-allow-origin': '*' } });
    });
    // One full tile of water, encoded as a vector polygon in the OpenMapTiles schema.
    const water = Buffer.from('1a200a05776174657212121803220e0900001a804000008040ff3f000f2880207802', 'hex');
    await page.route('https://tiles.openfreemap.org/**', (route) => {
      const path = new URL(route.request().url()).pathname;
      const headers = { 'access-control-allow-origin': '*' };
      if (path === '/planet') return route.fulfill({ headers, json: { tilejson: '3.0.0', maxzoom: 14, tiles: ['https://tiles.openfreemap.org/test/{z}/{x}/{y}.pbf'] } });
      if (path.endsWith('.json')) return route.fulfill({ headers, json: {} });
      if (path.endsWith('.png')) return route.fulfill({ headers, contentType: 'image/png', body: solidPng([0, 0, 0]) });
      const tile = /test\/(\d+)\/(\d+)\/(\d+)/.exec(path);
      if (tile) requests.push({ style: 'streets', z: +tile[1], x: +tile[2], y: +tile[3] });
      return route.fulfill({ headers, body: tile ? water : Buffer.alloc(0) });
    });
    await openPlan(page);
    await ui.setBackground(page, V, 'satellite');
    await expect(ui.crsPicker(page)).toBeVisible();
    await ui.chooseCrs(page, '25832');
    await expect(ui.crsButton(page, V)).toContainText('25832');

    await expect.poll(() => requests.filter((r) => r.style === 'satellite-raster').length).toBeGreaterThan(0);
    await expect(page.locator('#tab-dxf .gv-map-info')).toHaveAttribute('data-state', 'ready');
    const sat = requests.filter((r) => r.style === 'satellite-raster');
    const z = Math.max(...sat.map((r) => r.z));
    expect(z).toBeGreaterThanOrEqual(15);
    const { lon, lat } = utmToLonLat(E0 + 20, N0 + 10, 32);
    const want = lonLatToTile(lon, lat, z);
    expect(sat.some((r) => r.z === z && r.x === want.x && r.y === want.y)).toBe(true);

    const magenta = { magenta: [184, 6, 184, 40] as [number, number, number, number] };
    await expect.poll(async () => {
      const s = await stats(page, { colors: magenta });
      return s.counts.magenta / (s.w * s.h);
    }, { timeout: 15_000 }).toBeGreaterThan(0.4);

    await ui.setMapOpacity(page, V, 0.2);
    await expect.poll(async () => {
      const s = await stats(page, { colors: { faint: [67, 16, 67, 30], ...magenta } });
      return s.counts.faint > s.w * s.h * 0.4 && s.counts.magenta < s.w * s.h * 0.05;
    }).toBe(true);

    await ui.setMapOpacity(page, V, 1);
    await ui.setBackground(page, V, 'streets');
    await expect(ui.crsPicker(page)).toBeHidden(); // CRS is known now: no second prompt
    await expect.poll(() => requests.filter((r) => r.style === 'streets').length).toBeGreaterThan(0);
    await expect.poll(async () => {
      const s = await stats(page, { colors: { cyan: [174, 207, 226, 10] } });
      return s.counts.cyan / (s.w * s.h);
    }).toBeGreaterThan(0.2);

    await expect(page.locator('#tab-dxf .gv-map-brief')).toHaveText('© OpenMapTiles © OpenStreetMap');
    await page.getByRole('button', { name: 'Map sources' }).click();
    const sources = page.getByRole('dialog', { name: 'Map sources' });
    await expect(sources.getByRole('link')).toHaveCount(4);
    await expect(sources.getByRole('link', { name: /OpenStreetMap/ })).toHaveAttribute('href', 'https://www.openstreetmap.org/copyright');
    await page.keyboard.press('Escape');
    await ui.setBackground(page, V, 'flat-dark');
    await expect.poll(async () => (await stats(page, { colors: { cyan: [174, 207, 226, 10] } })).counts.cyan).toBeLessThan(500);
  });

  test('3D view renders and orbits, 2D comes back', async ({ page }) => {
    await openPlan(page);
    await ui.setViewMode(page, V, '3d');
    const s3 = ui.stage(page, V, '3d');
    await expect(s3).toBeVisible({ timeout: 60_000 });
    await expect.poll(async () => (await stageStatsOf(page, s3)).ink, { timeout: 30_000 }).toBeGreaterThan(800);
    const a = await stageStatsOf(page, s3);
    const box = (await s3.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 160, box.y + box.height / 2 + 90, { steps: 12 });
    await page.mouse.up();
    await page.waitForTimeout(600);
    expect(gridDiff(a, await stageStatsOf(page, s3))).toBeGreaterThan(1);
    await ui.setViewMode(page, V, '2d');
    await expect(ui.stage(page, V)).toBeVisible();
    await expect.poll(async () => (await stats(page)).ink).toBeGreaterThan(1500);
  });

  test('the opened file comes back after a reload and Close file empties the viewer', async ({ page }) => {
    await openPlan(page);
    await page.reload();
    await ui.waitLoaded(page, V);
    await expect(ui.layerRows(page, V)).toHaveCount(6);
    await ui.closeFile(page, V);
    await expect(ui.dropzone(page, V)).toBeVisible();
    await page.reload();
    await expect(ui.dropzone(page, V)).toBeVisible();
  });

  test('phone width: every control is reachable without page scroll', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openPlan(page);
    const controls = ui.toolbarControls(page, V);
    const n = await controls.count();
    expect(n).toBeGreaterThan(3);
    for (let i = 0; i < n; i++) {
      const c = controls.nth(i);
      if (!(await c.isVisible())) continue;
      await c.scrollIntoViewIfNeeded();
      const b = (await c.boundingBox())!;
      expect(b.x).toBeGreaterThanOrEqual(-1);
      expect(b.x + b.width).toBeLessThanOrEqual(391);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    expect((await stats(page)).ink).toBeGreaterThan(300);
  });
});

async function stageStatsOf(page: Page, loc: ReturnType<typeof ui.stage>) {
  return stageStats(page, loc, { css: ui.stageCss(V) });
}
/** Pixel statistics of the 2D stage; `blue` counts the filled hatch. */
async function stats(page: Page, opts: { colors?: Record<string, [number, number, number, number]> } = {}) {
  return stageStats(page, ui.stage(page, V), { css: ui.stageCss(V), colors: { blue: BLUE, ...(opts.colors || {}) } });
}
