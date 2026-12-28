// Shapefile viewer: zipped bundle → polygons drawn, .dbf attributes (UTF-8 via .cpg) in the selection, layers,
// real-world coordinates (needed for background maps).
import { test, expect, type Page } from '@playwright/test';
import { E0, N0, fixture, lonLatToTile, solidPng, stageStats, utmToLonLat, vectorWorldMapper } from './geo-helpers';
import * as ui from './geo-ui';

const V = 'shape' as const;
const stats = (page: Page) => stageStats(page, ui.stage(page, V), { css: ui.stageCss(V) });

async function openParcels(page: Page) {
  await ui.gotoViewer(page, V);
  await ui.openFile(page, V, fixture('parcels.zip'));
  await ui.waitLoaded(page, V);
}

test.describe('Shapefile viewer', () => {
  test('opens a zipped shapefile, shows parcels and their attributes', async ({ page }) => {
    await openParcels(page);
    await expect(ui.layerRows(page, V)).toHaveCount(1);
    await expect(ui.layerRows(page, V).first()).toContainText('parcels');
    const s = await stats(page);
    expect(s.ink).toBeGreaterThan(20_000); // filled polygons
    const box = (await ui.stage(page, V).boundingBox())!;
    const bb = s.bbox!;
    // Parcel 127/4 spans 0…40 m, 127/5 spans 40…70 m of the 70 m wide extent.
    const at = (fx: number) => ({ x: box.x + bb.x0 + (bb.x1 - bb.x0) * fx, y: box.y + (bb.y0 + bb.y1) / 2 });

    await ui.setTool(page, V, 'pick');
    let p = at(20 / 70);
    await page.mouse.click(p.x, p.y);
    const sel = ui.selectionPanel(page, V);
    await expect(sel).toContainText('127/4');
    await expect(sel).toContainText('Gemeinde Musterstadt');
    await expect(sel).toContainText('1250.5');
    p = at(55 / 70);
    await page.mouse.click(p.x, p.y);
    await expect(sel).toContainText('127/5');
    await expect(sel).toContainText('Müller');

    await page.keyboard.press('Escape');
    await ui.layerToggle(page, V, 'parcels').uncheck();
    await expect.poll(async () => (await stats(page)).ink).toBeLessThan(500);
  });

  test('coordinates are the file\'s real UTM coordinates, so background tiles land on the parcels', async ({ page }) => {
    const requests: { z: number; x: number; y: number }[] = [];
    await page.route('https://tiles.versatiles.org/**', async (route) => {
      const m = /tiles\/satellite-raster\/(\d+)\/(\d+)\/(\d+)/.exec(route.request().url());
      if (m) requests.push({ z: +m[1], x: +m[2], y: +m[3] });
      await route.fulfill({ status: 200, contentType: 'image/png', body: solidPng([255, 0, 255]), headers: { 'access-control-allow-origin': '*' } });
    });
    await openParcels(page);
    const m = await vectorWorldMapper(page, ui.stage(page, V), ui.readout(page, V));
    const box = (await ui.stage(page, V).boundingBox())!;
    const centre = await m.read(box.x + box.width / 2, box.y + box.height / 2);
    // The parcels span E0…E0+70, N0…N0+30: the view centre is their centre.
    expect(Math.abs(centre.x - (E0 + 35))).toBeLessThan(2);
    expect(Math.abs(centre.y - (N0 + 15))).toBeLessThan(2);

    await ui.setBackground(page, V, 'satellite');
    await expect(ui.crsPicker(page)).toBeVisible();
    await ui.chooseCrs(page, '25832');
    await expect.poll(() => requests.length).toBeGreaterThan(0);
    const z = Math.max(...requests.map((r) => r.z));
    const { lon, lat } = utmToLonLat(E0 + 35, N0 + 15, 32);
    const want = lonLatToTile(lon, lat, z);
    expect(requests.some((r) => r.z === z && r.x === want.x && r.y === want.y)).toBe(true);
  });
});
