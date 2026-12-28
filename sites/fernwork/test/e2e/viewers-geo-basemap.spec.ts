import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fixture, solidPng } from './geo-helpers';
import * as ui from './geo-ui';

const mapInfo = '#tab-dxf .gv-map-info';
const raster = 'https://tiles.versatiles.org/**';
const headers = { 'access-control-allow-origin': '*' };
const png = solidPng([255, 0, 255]);

async function open(page: Page) {
  await ui.gotoViewer(page, 'dxf');
  await ui.openFile(page, 'dxf', fixture('plan.dxf'));
  await ui.waitLoaded(page, 'dxf');
}

async function satellite(page: Page) {
  await open(page);
  await ui.setBackground(page, 'dxf', 'satellite');
  await ui.chooseCrs(page, '25832');
}

test('migrates all six saved map choices without confusing flat colours or loading the map for a new file', async ({ page }) => {
  const calls: string[] = [];
  page.on('request', r => { if (/maplibre-gl|tiles\.(openfreemap|versatiles)\.org/.test(r.url())) calls.push(new URL(r.url()).pathname); });
  await page.route(/^https:/, r => r.abort());
  await page.addInitScript(() => localStorage.setItem('oo-vec-bg-dxf', JSON.stringify({
    backgroundStyle: 'mapbox-satellite-streets', crsSpec: 'EPSG:25832', basemapOpacity: 0.6,
  })));
  await ui.gotoViewer(page, 'dxf');
  const styles = await page.evaluate(async () => {
    const mod = '/tools/js/viewers/basemap-tiles.js';
    const { migrateBackground } = await import(mod);
    return ['streets', 'light', 'dark', 'outdoors', 'satellite', 'satellite-streets'].map(key =>
      migrateBackground({ backgroundStyle: 'mapbox-' + key })).concat(
      ['light', 'dark'].map(backgroundStyle => migrateBackground({ backgroundStyle })),
      ['light', 'dark'].map(backgroundStyle => migrateBackground({ backgroundStyle, version: 2 })));
  });
  expect(styles).toEqual(['streets', 'light', 'dark', 'outdoors', 'satellite', 'satellite-labels', 'flat-light', 'flat-dark', 'light', 'dark']);
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('oo-vec-bg-dxf')!).backgroundStyle)).toBe('satellite-labels');
  await ui.openFile(page, 'dxf', fixture('plan.dxf'));
  await ui.waitLoaded(page, 'dxf');
  expect(calls).toEqual([]);
});

for (const status of [404, 204]) {
  test('satellite detail ' + status + ' keeps only the overview with a notice, credits and a credited PNG', async ({ page }) => {
    const hosts = new Set<string>();
    await page.route(/^https:/, r => {
      const u = new URL(r.request().url());
      hosts.add(u.host);
      return r.fulfill(u.pathname.includes('/12/') ? { headers, body: png, contentType: 'image/png' } : { headers, status });
    });
    await satellite(page);
    const info = page.locator(mapInfo);
    await expect(info).toContainText(/overview/i);
    await info.getByRole('button', { name: 'Map sources' }).click();
    await expect(page.getByRole('link', { name: 'VersaTiles sources' })).toHaveAttribute('href', 'https://versatiles.org/sources/');
    await expect(page.getByRole('link', { name: 'Style & licences' })).toHaveAttribute('href', 'https://docs.versatiles.org/basics/tilesets.html#satellite');
    await page.keyboard.press('Escape');
    expect([...hosts]).toEqual(['tiles.versatiles.org']);
    const stage = ui.stage(page, 'dxf');
    const h = await stage.evaluate(el => (el as HTMLCanvasElement).height);
    await page.evaluate(() => {
      const draw = CanvasRenderingContext2D.prototype.fillText;
      CanvasRenderingContext2D.prototype.fillText = function (text, x, y, maxWidth) {
        if (text.includes('versatiles.org/sources/')) document.body.dataset.pngCredit = text;
        draw.call(this, text, x, y, maxWidth);
      };
    });
    const files = page.waitForEvent('download');
    await page.locator('#tab-dxf [data-export]').click();
    await page.getByRole('menuitem', { name: /View as PNG/ }).click();
    const file = await files;
    expect(readFileSync(await file.path()).readUInt32BE(20)).toBeGreaterThan(h);
    await expect(page.locator('body')).toHaveAttribute('data-png-credit', /VersaTiles sources .*https:\/\/versatiles.org\/sources\//);
  });
}

test('429 pauses the provider across style changes and leaves the drawing usable', async ({ page }) => {
  let calls = 0;
  await page.route(raster, r => {
    calls++;
    return r.fulfill({ headers: { ...headers, 'retry-after': '90', 'access-control-expose-headers': 'Retry-After' }, status: 429 });
  });
  await satellite(page);
  await expect(page.locator(mapInfo)).toContainText(/later/i);
  const n = calls;
  expect(n).toBeGreaterThan(0);
  await ui.setBackground(page, 'dxf', 'flat-light');
  await ui.setBackground(page, 'dxf', 'satellite');
  await expect(page.locator(mapInfo)).toContainText(/later/i);
  expect(calls).toBe(n);
  await ui.layerToggle(page, 'dxf', 'WALLS').uncheck();
  await expect(ui.layerToggle(page, 'dxf', 'WALLS')).not.toBeChecked();
});

test('without WebGL 2 the drawing stays usable and no tiles are sent', async ({ page }) => {
  let calls = 0;
  await page.route(/^https:/, r => { calls++; return r.abort(); });
  await page.addInitScript(() => {
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...args: unknown[]) {
      return type === 'webgl2' ? null : Reflect.apply(getContext, this, [type, ...args]);
    } as typeof getContext;
  });
  await satellite(page);
  await expect(page.locator(mapInfo)).toContainText('WebGL 2');
  await ui.setBackground(page, 'dxf', 'flat-light');
  await expect(page.locator(mapInfo)).toBeHidden();
  expect(calls).toBe(0);
});

test('restores a saved session, then detaches its map before opening a different drawing', async ({ page }) => {
  await page.route(/^https:/, r => r.fulfill({ headers, body: png, contentType: 'image/png' }));
  await open(page);
  await page.evaluate(() => localStorage.setItem('oo-vec-bg-dxf', JSON.stringify({
    backgroundStyle: 'mapbox-satellite', crsSpec: 'EPSG:25832', basemapOpacity: 0.6,
  })));
  await page.reload();
  await ui.waitLoaded(page, 'dxf');
  await expect(page.locator(mapInfo)).toHaveAttribute('data-state', 'ready');
  await expect(page.locator('#tab-dxf .gv-map-brief')).toBeVisible();
  await expect((await ui.openMapMenu(page, 'dxf')).getByRole('slider')).toHaveValue('0.6');
  await page.keyboard.press('Escape');
  await ui.openFile(page, 'dxf', { name: 'another.dxf', mimeType: 'image/vnd.dxf', buffer: readFileSync(fixture('plan.dxf')) });
  await expect(page.locator('#tab-dxf .gv-file')).toContainText('another.dxf');
  await expect(page.locator(mapInfo)).toBeHidden();
  await expect(page.locator('#tab-dxf .gv-crs')).toBeHidden();
});

test('one continuous map at 70% opacity across UTM and Gauss-Krüger at 2x', async ({ page }) => {
  await page.route(/^https:/, r => r.fulfill({ headers, body: png, contentType: 'image/png' }));
  await ui.gotoViewer(page, 'dxf');
  const result = await page.evaluate(async () => {
    const viewer = '/tools/js/viewers/basemap-tiles.js', projection = '/assets/crs.js';
    const { BasemapRenderer } = await import(viewer);
    const { resolveCrs } = await import(projection);
    const canvas = document.createElement('canvas');
    canvas.width = 920;
    canvas.height = 600;
    const ctx = canvas.getContext('2d')!;
    const out: [string, string, number][] = [];
    for (const [code, east] of [['EPSG:25832', 680000], ['EPSG:31467', 3670000]] as const) {
      const crs = await resolveCrs(code);
      const view = { w: 460, h: 300, dpr: 2 };
      const map = new BasemapRenderer({ onChange: () => {} });
      map.setStyle('satellite');
      map.setOpacity(0.7);
      map.setCrs(crs);
      const draw = () => {
        ctx.setTransform(2, 0, 0, 2, 0, 0);
        ctx.fillStyle = '#141414';
        ctx.fillRect(0, 0, view.w, view.h);
        map.draw(ctx, view, null, (x: number, y: number) => ({ x: x * 100, y: -y * 100 }), { x: east, y: 5400000 });
      };
      draw();
      if (!map.state) throw new Error('No map status');
      for (let i = 0; i < 250 && map.state === 'loading'; i++) await new Promise(resolve => setTimeout(resolve, 40));
      draw();
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let seams = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (Math.abs(data[i] - 184) > 2 || Math.abs(data[i + 1] - 6) > 2 || Math.abs(data[i + 2] - 184) > 2) seams++;
      }
      out.push([code, map.state, seams]);
      map.reset();
    }
    return out;
  });
  expect(result).toEqual([['EPSG:25832', 'ready', 0], ['EPSG:31467', 'ready', 0]]);
});

test('map opacity lives in Map, supports the keyboard and is absent on flat backgrounds', async ({ page }) => {
  await page.route(raster, r => r.fulfill({ headers, body: png, contentType: 'image/png' }));
  await open(page);
  const menu = await ui.openMapMenu(page, 'dxf');
  await expect(menu.getByRole('slider')).toHaveCount(0);
  await menu.getByRole('menuitemradio', { name: 'Satellite', exact: true }).click();
  await ui.chooseCrs(page, '25832');
  await expect(page.locator('#tab-dxf .gv-stage').getByRole('slider')).toHaveCount(0);
  const active = await ui.openMapMenu(page, 'dxf');
  const range = active.getByRole('slider', { name: 'Map opacity' });
  await page.keyboard.press('Tab');
  await expect(range).toBeFocused();
  await range.press('ArrowRight');
  await expect(range).toHaveValue('0.75');
  await expect(active).toContainText('75 %');
  await range.press('Escape');
  await expect(active).toBeHidden();
  await expect((await ui.openMapMenu(page, 'dxf')).getByRole('slider')).toHaveValue('0.75');
});

test('map credits collapse on interaction, open from the keyboard, return on change and time out once', async ({ page }) => {
  await page.route(raster, r => r.fulfill({ headers, body: png, contentType: 'image/png' }));
  await satellite(page);
  const brief = page.locator('#tab-dxf .gv-map-brief');
  const info = page.getByRole('button', { name: 'Map sources' });
  await expect(brief).toBeVisible();
  await expect(brief).toHaveText('VersaTiles sources');
  await ui.stage(page, 'dxf').click();
  await expect(brief).toBeHidden();
  await info.press('Enter');
  const links = page.getByRole('dialog', { name: 'Map sources' });
  await expect(links.getByRole('link', { name: 'VersaTiles sources' })).toBeFocused();
  await expect(links.getByRole('link', { name: 'Style & licences' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(info).toBeFocused();
  await ui.setBackground(page, 'dxf', 'flat-dark');
  await expect(info).toBeHidden();
  await ui.setBackground(page, 'dxf', 'satellite');
  await expect(brief).toBeVisible();
  await page.locator('#tab-dxf [data-zoom="in"]').click();
  await expect(brief).toBeHidden();
  await expect(page.locator(mapInfo)).toHaveAttribute('data-state', 'ready');
  await expect(brief).toBeHidden();
  await ui.setBackground(page, 'dxf', 'flat-dark');
  await ui.setBackground(page, 'dxf', 'satellite');
  await expect(brief).toBeVisible();
  await expect(brief).toBeHidden({ timeout: 6500 });
  await expect(info).toBeVisible();
});

test('a narrow exported map has one readable attribution line with its data source URLs', async ({ page }) => {
  await ui.gotoViewer(page, 'dxf');
  const lines = await page.evaluate(async () => {
    const source = '/tools/js/viewers/basemap-sources.js', output = '/tools/js/viewers/basemap-map.js';
    const { credits } = await import(source);
    const { creditedPng } = await import(output);
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    const rows: string[][] = [];
    const draw = CanvasRenderingContext2D.prototype.fillText;
    try {
      CanvasRenderingContext2D.prototype.fillText = function (text, x, y) {
        rows.at(-1)!.push(text);
        if (this.measureText(text).width + x > this.canvas.width || parseFloat(this.font) < 10) throw Error('Clipped or too small');
        draw.call(this, text, x, y);
      };
      for (const style of ['light', 'outdoors', 'satellite', 'satellite-labels']) {
        rows.push([]);
        creditedPng(canvas, credits(style), 1);
      }
    } finally { CanvasRenderingContext2D.prototype.fillText = draw; }
    return rows;
  });
  for (const row of lines) expect(row).toHaveLength(1);
  for (const i of [0, 1, 3]) expect(lines[i][0]).toMatch(/© OpenMapTiles.*© OpenStreetMap.*openstreetmap\.org\/copyright/);
  for (const i of [1, 2, 3]) expect(lines[i][0]).toContain('versatiles.org/sources');
  expect(lines[1][0]).toContain('mapterhorn.com/attribution');
  expect(lines[2][0]).not.toContain('OpenStreetMap');
});
