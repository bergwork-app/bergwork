// Findings of the independent review of the geo viewers (reviews/viewers-geo3d.md, 2026-10-14).
import { test, expect, type Page, type Locator } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { cellDiff, fixture, solidPng, stageStats } from './geo-helpers';
import * as ui from './geo-ui';

async function open(page: Page, v: ui.GeoViewer, name: string) {
  await ui.gotoViewer(page, v);
  await ui.openFile(page, v, fixture(name));
  await ui.waitLoaded(page, v);
}
const phone = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };

/** Decode two PNGs in the page and count pixels that differ by more than 24 in any channel. */
async function pngDiff(page: Page, a: Buffer, b: Buffer) {
  return page.evaluate(async ([x, y]) => {
    const load = async (b64: string) => { const i = new Image(); i.src = 'data:image/png;base64,' + b64; await i.decode(); const c = document.createElement('canvas'); c.width = i.width; c.height = i.height; const g = c.getContext('2d')!; g.drawImage(i, 0, 0); return g.getImageData(0, 0, i.width, i.height).data; };
    const [p, q] = [await load(x), await load(y)];
    if (p.length !== q.length) return Infinity;
    let n = 0;
    for (let k = 0; k < p.length; k += 4) if (Math.max(Math.abs(p[k] - q[k]), Math.abs(p[k + 1] - q[k + 1]), Math.abs(p[k + 2] - q[k + 2])) > 24) n++;
    return n;
  }, [a.toString('base64'), b.toString('base64')]);
}
async function exportPng(page: Page, v: ui.GeoViewer) {
  await page.locator(`#tab-${v} [data-export]`).click();
  const dl = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: /View as PNG/ }).click();
  return readFileSync(await (await dl).path()!);
}
const rect = async (l: Locator) => (await l.boundingBox())!;
const overlap = (a: { x: number; y: number; width: number; height: number }, b: typeof a) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

test.describe('Review 1: point cloud full screen on phones', () => {
  test.use(phone);
  test('Display popover offers Full screen and it fills the screen with the viewer frame', async ({ page }) => {
    await open(page, 'pointcloud', 'cloud.xyz');
    await page.locator('#tab-pointcloud .gv-bottombar [data-pcv-display]').tap();
    const full = page.locator('.fw-popover').getByRole('button', { name: 'Full screen' });
    await expect(full).toBeVisible();
    // Measured once the popover's scale-in animation has settled (it opens at 98 %).
    await expect.poll(async () => (await rect(full)).height).toBeGreaterThanOrEqual(44);
    await full.tap();
    await expect.poll(() => page.evaluate(() => document.fullscreenElement?.id || '')).toBe('pcv-shell');
  });
});

test.describe('Review 2: IFC PNG contains only the model', () => {
  test.use({ viewport: { width: 1440, height: 900 } });
  test('selection highlight and measurement lines/labels are not exported', async ({ page }) => {
    await open(page, 'ifc', 'walls.ifc');
    await ui.clearStage(page, 'ifc');
    const clean = await exportPng(page, 'ifc');
    await ui.setTool(page, 'ifc', 'pick');
    const s = await stageStats(page, ui.stage(page, 'ifc'), { css: ui.stageCss('ifc') });
    const box = await rect(ui.stage(page, 'ifc'));
    await page.mouse.click(box.x + (s.bbox!.x0 + s.bbox!.x1) / 2, box.y + s.bbox!.y0 + (s.bbox!.y1 - s.bbox!.y0) * 0.8);
    await expect(ui.selectionPanel(page, 'ifc')).toContainText('IFC Type');
    expect(cellDiff(s, await stageStats(page, ui.stage(page, 'ifc'), { css: ui.stageCss('ifc') }))).toBeGreaterThan(0); // highlight on screen
    await ui.setTool(page, 'ifc', 'measure');
    for (const fx of [0.3, 0.7]) {
      const x = box.x + s.bbox!.x0 + (s.bbox!.x1 - s.bbox!.x0) * fx, y = box.y + s.bbox!.y0 + (s.bbox!.y1 - s.bbox!.y0) * 0.6;
      await page.mouse.move(x, y); await page.mouse.click(x, y); await page.waitForTimeout(200);
    }
    await expect(ui.measurementRows(page, 'ifc')).toHaveCount(1);
    await page.mouse.move(box.x + 5, box.y + 5);
    await page.waitForTimeout(400);
    const dirty = await exportPng(page, 'ifc');
    expect(await pngDiff(page, clean, dirty)).toBeLessThan(200);
  });
});

test.describe('Review 3: STL presets stay labelled on narrower desktops', () => {
  for (const width of [1280, 820]) {
    test(`Front and Top keep their text at ${width} px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await open(page, 'stl', 'part.stl');
      for (const name of ['Front', 'Top']) {
        const b = page.locator(`#tab-stl .gv-tools [data-action="${name.toLowerCase()}"]`);
        await expect(b).toHaveText(name);
        expect((await rect(b.locator('.gv-btn__label'))).width).toBeGreaterThan(15);
      }
    });
  }
});

test.describe('Review 4: zoom buttons work in the DXF/Shapefile 3D view', () => {
  test.use({ viewport: { width: 1440, height: 900 } });
  test('HUD + and − dolly the 3D camera', async ({ page }) => {
    await open(page, 'dxf', 'plan.dxf');
    await ui.setViewMode(page, 'dxf', '3d');
    const s3 = ui.stage(page, 'dxf', '3d');
    // The hatch is measured: the whole drawing may grow past the stage edges.
    const stats = () => stageStats(page, s3, { css: ui.stageCss('dxf'), colors: { blue: [128, 128, 255, 70] } });
    const hw = (s: Awaited<ReturnType<typeof stats>>) => s.boxes.blue!.x1 - s.boxes.blue!.x0;
    await expect.poll(async () => (await stats()).ink, { timeout: 30_000 }).toBeGreaterThan(800);
    const a = await stats();
    await page.locator('#tab-dxf .gv-zoom [data-zoom="in"]').click();
    await page.waitForTimeout(900);
    const b = await stats();
    expect(hw(b)).toBeGreaterThan(hw(a) * 1.12);
    await page.locator('#tab-dxf .gv-zoom [data-zoom="out"]').click();
    await page.waitForTimeout(900);
    expect(Math.abs(hw(await stats()) - hw(a))).toBeLessThan(6);
  });
});

test.describe('Review 5: closed panels are not in the tab order', () => {
  test.use({ viewport: { width: 1440, height: 900 } });
  test('IFC: closing Details makes its buttons unreachable; opening restores them', async ({ page }) => {
    await open(page, 'ifc', 'walls.ifc');
    const insp = page.locator('#tab-ifc .gv-insp');
    const deselect = insp.getByRole('button', { name: 'Deselect' });
    await page.locator('#tab-ifc [data-toggle-panel="inspector"]').click();
    await expect(insp).toHaveAttribute('inert', '');
    for (let i = 0; i < 8; i++) {
      await page.keyboard.press('Tab');
      expect(await insp.evaluate((el) => el.contains(document.activeElement))).toBe(false);
    }
    await page.locator('#tab-ifc [data-toggle-panel="inspector"]').click();
    await expect(insp).not.toHaveAttribute('inert', '');
    await deselect.focus();
    await expect(deselect).toBeFocused();
  });
});

test.describe('Review 6–8: phone sheets, map controls, touch targets', () => {
  test.use(phone);

  test('a tap outside the Details sheet closes it (G4)', async ({ page }) => {
    await open(page, 'dxf', 'plan.dxf');
    const btn = page.locator('#tab-dxf [data-open-panel="inspector"]');
    await btn.tap();
    const sheet = page.locator('#tab-dxf .gv-insp');
    await expect(sheet).toHaveClass(/is-sheet/);
    const stage = await rect(ui.stage(page, 'dxf'));
    await page.touchscreen.tap(stage.x + stage.width / 2, stage.y + 40);
    await expect(sheet).not.toHaveClass(/is-sheet/);
    await expect(btn).toHaveAttribute('aria-expanded', 'false');
    await btn.tap();
    await sheet.getByText('Measurements').first().tap(); // inside: stays open
    await expect(sheet).toHaveClass(/is-sheet/);
  });

  test('320 px: map opacity and zoom HUD do not overlap', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 844 });
    await page.route('https://tiles.versatiles.org/**', (route) => route.fulfill({ status: 200, contentType: 'image/png', body: solidPng([255, 0, 255]), headers: { 'access-control-allow-origin': '*' } }));
    await open(page, 'dxf', 'plan.dxf');
    await ui.setBackground(page, 'dxf', 'satellite');
    await ui.chooseCrs(page, '25832');
    await expect(page.locator('#tab-dxf .gv-stage .gv-opacity')).toHaveCount(0);
    const op = (await ui.openMapMenu(page, 'dxf')).getByRole('slider', { name: 'Map opacity' });
    await expect(op).toBeVisible();
    // The opening animation scales the entire popover. Measure the final hit area.
    await expect.poll(async () => (await rect(op)).height).toBeGreaterThanOrEqual(44);
    expect(overlap(await rect(op), await rect(page.locator('#tab-dxf .gv-zoom')))).toBe(false);
    const st = await rect(ui.stage(page, 'dxf'));
    const o = await rect(op);
    expect(o.x + o.width).toBeLessThanOrEqual(st.x + st.width);
    await page.keyboard.press('Escape');
    await expect(op).toBeHidden();
    const zoom = page.locator('#tab-dxf .gv-zoom');
    const info = page.getByRole('button', { name: 'Map sources' });
    await expect(info).toBeVisible();
    const left = await rect(info), right = await rect(zoom);
    expect(overlap(left, right)).toBe(false);
    expect(left.width).toBeGreaterThanOrEqual(44);
    expect(left.height).toBeGreaterThanOrEqual(44);
    expect(left.y + left.height).toBeCloseTo(right.y + right.height, 0);
    expect(left.x - st.x).toBeCloseTo(st.x + st.width - right.x - right.width, 0);
    await info.tap();
    const links = page.getByRole('dialog', { name: 'Map sources' }).getByRole('link');
    await expect(links).toHaveCount(2);
    for (const link of await links.all()) expect(await link.evaluate((el: HTMLElement) => el.offsetHeight)).toBeGreaterThanOrEqual(44);
  });

  test('zoom HUD buttons and the file chip are at least 44 px on touch', async ({ page }) => {
    for (const [v, f] of [['dxf', 'plan.dxf'], ['pointcloud', 'cloud.xyz'], ['ifc', 'walls.ifc'], ['stl', 'part.stl']] as const) {
      await open(page, v, f);
      const targets = page.locator(`#tab-${v} .gv-zoom button, #tab-${v} .gv-file`);
      const n = await targets.count();
      expect(n).toBeGreaterThan(1);
      for (let i = 0; i < n; i++) {
        const r = await rect(targets.nth(i));
        expect(Math.min(r.width, r.height), `${v} target ${i}`).toBeGreaterThanOrEqual(44);
      }
    }
  });
});

test.describe('Map menu on a short touch screen', () => {
  test.use({ hasTouch: true, isMobile: true });
  test('short viewports keep the full choice of flat and online backgrounds above opacity', async ({ page }) => {
    await page.setViewportSize({ width: 844, height: 390 });
    await page.route('https://tiles.versatiles.org/**', route => route.fulfill({
      contentType: 'image/png', body: solidPng([255, 0, 255]), headers: { 'access-control-allow-origin': '*' },
    }));
    await open(page, 'dxf', 'plan.dxf');
    await ui.setBackground(page, 'dxf', 'satellite');
    await ui.chooseCrs(page, '25832');
    for (const [width, height] of [[844, 390], [568, 320], [320, 568]]) {
      await page.setViewportSize({ width, height });
      const pop = await ui.openMapMenu(page, 'dxf');
      const choices = pop.getByRole('menuitemradio');
      await expect(choices).toHaveCount(8);
      await expect.poll(() => pop.getByRole('menu').evaluate(el => el.scrollHeight - el.clientHeight)).toBe(0);
      const slider = await rect(pop.getByRole('slider'));
      expect(slider.y + slider.height).toBeLessThanOrEqual(height);
      for (const row of await choices.all()) {
        const area = await rect(row);
        expect(area.y).toBeGreaterThanOrEqual(0);
        expect(area.y + area.height).toBeLessThanOrEqual(slider.y);
        expect(area.x + area.width).toBeLessThanOrEqual(width);
        expect(await row.evaluate((el: HTMLElement) => el.offsetHeight)).toBeGreaterThanOrEqual(44);
      }
      await page.keyboard.press('Escape');
    }
  });
});
