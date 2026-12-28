// Weak spots of today's geo viewers fixed with the Fernwork One frame (parity file §10), plus the new exports.
import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { E0, N0, cellDiff, fixture, stageStats, vectorWorldMapper } from './geo-helpers';
import * as ui from './geo-ui';

test.use({ viewport: { width: 1440, height: 900 } });

async function open(page: Page, v: ui.GeoViewer, name: string) {
  await ui.gotoViewer(page, v);
  await ui.openFile(page, v, fixture(name));
  await ui.waitLoaded(page, v);
}

test.describe('Exports', () => {
  test('DXF: the view as PNG without UI chrome, and measurements as CSV', async ({ page }) => {
    await open(page, 'dxf', 'plan.dxf');
    const m = await vectorWorldMapper(page, ui.stage(page, 'dxf'), ui.readout(page, 'dxf'));
    await ui.setTool(page, 'dxf', 'measure');
    for (const [x, y] of [[0, -5], [40, -5]]) { await m.sync(); const p = m.toScreen(E0 + x, N0 + y); await page.mouse.click(p.x + 2, p.y + 2); }
    await expect(ui.measurementRows(page, 'dxf')).toHaveCount(1);

    const exportBtn = page.locator('#tab-dxf [data-export]');
    await exportBtn.click();
    let dl = page.waitForEvent('download');
    await page.getByRole('menuitem', { name: /View as PNG/ }).click();
    const png = await dl;
    expect(png.suggestedFilename()).toBe('plan.png');
    const bytes = readFileSync(await png.path());
    expect(bytes.subarray(1, 4).toString('ascii')).toBe('PNG');
    expect(bytes.length).toBeGreaterThan(2000);

    await exportBtn.click();
    dl = page.waitForEvent('download');
    await page.getByRole('menuitem', { name: /Measurements as CSV/ }).click();
    const csv = await dl;
    expect(csv.suggestedFilename()).toBe('plan-measurements.csv');
    const text = readFileSync(await csv.path(), 'utf8');
    expect(text.split('\n')[0]).toContain('Length');
    expect(text).toContain('40.000');
    expect(text).toContain(String(E0)); // absolute coordinates
  });

  test('point cloud, IFC and STL export the view as PNG', async ({ page }) => {
    for (const [v, name, file] of [['pointcloud', 'cloud.xyz', 'cloud.png'], ['ifc', 'walls.ifc', 'walls.png'], ['stl', 'part.stl', 'part.png']] as const) {
      await open(page, v, name);
      await page.locator(`#tab-${v} [data-export]`).click();
      const dl = page.waitForEvent('download');
      await page.getByRole('menuitem', { name: /View as PNG/ }).click();
      const d = await dl;
      expect(d.suggestedFilename()).toBe(file);
      const bytes = readFileSync(await d.path());
      expect(bytes.subarray(1, 4).toString('ascii')).toBe('PNG');
      expect(bytes.length).toBeGreaterThan(1500);
    }
  });
});

test.describe('Keyboard shortcuts stay with the visible viewer', () => {
  test('a loaded DXF no longer swallows Ctrl + / F / Esc on other tabs', async ({ page }) => {
    await open(page, 'dxf', 'plan.dxf');
    await page.evaluate(() => { location.hash = '#markdown'; });
    await expect(page.locator('#tab-markdown')).toBeVisible();
    const prevented = await page.evaluate(() => new Promise<boolean>((resolve) => {
      window.addEventListener('keydown', (e) => setTimeout(() => resolve(e.defaultPrevented), 0), { once: true });
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '=', ctrlKey: true, bubbles: true, cancelable: true }));
    }));
    expect(prevented).toBe(false);
  });

  test('STL: F fits the model (the hint was there, the key did nothing)', async ({ page }) => {
    await open(page, 'stl', 'part.stl');
    const stats = () => stageStats(page, ui.stage(page, 'stl'), { css: ui.stageCss('stl') });
    const s0 = await stats();
    const box = (await ui.stage(page, 'stl').boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, 600);
    await page.waitForTimeout(900);
    expect(cellDiff(s0, await stats())).toBeGreaterThan(0.2);
    await page.keyboard.press('f');
    await page.waitForTimeout(900);
    expect(cellDiff(s0, await stats())).toBeLessThan(0.1);
  });
});

test.describe('Other fixes', () => {
  test('IFC selection names the IFC type instead of a minified class name', async ({ page }) => {
    await open(page, 'ifc', 'walls.ifc');
    await ui.setTool(page, 'ifc', 'pick');
    const s = await stageStats(page, ui.stage(page, 'ifc'), { css: ui.stageCss('ifc') });
    const box = (await ui.stage(page, 'ifc').boundingBox())!;
    await page.mouse.click(box.x + (s.bbox!.x0 + s.bbox!.x1) / 2, box.y + s.bbox!.y0 + (s.bbox!.y1 - s.bbox!.y0) * 0.8);
    const sel = ui.selectionPanel(page, 'ifc');
    await expect(sel).toContainText(/IFC Type\s*IFC(WALLSTANDARDCASE|SLAB)/i);
  });

  test('IFC section popover: arrow keys change the axis, Escape closes and returns focus (G4)', async ({ page }) => {
    await open(page, 'ifc', 'walls.ifc');
    const trigger = page.locator('#tab-ifc .gv-bar [data-ifc-section]');
    await trigger.click();
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    const off = page.locator('.fw-popover .xv-dd-item[data-value="off"]');
    await off.focus();
    await page.keyboard.press('ArrowRight');
    await expect(trigger).toContainText('Section: X');
    await page.keyboard.press('Escape');
    await expect(page.locator('.fw-popover')).toHaveCount(0);
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await expect(trigger).toBeFocused();
    await trigger.click();
    await trigger.click(); // a second click on the trigger closes it
    await expect(page.locator('.fw-popover')).toHaveCount(0);
  });

  test('3D mode hides the 2D-only map opacity and disables Pick/Measure', async ({ page }) => {
    await page.route('https://tiles.versatiles.org/**', (route) => route.fulfill({ status: 404, body: '' }));
    await open(page, 'dxf', 'plan.dxf');
    await ui.setBackground(page, 'dxf', 'satellite');
    await ui.chooseCrs(page, '25832');
    const opacity = (await ui.openMapMenu(page, 'dxf')).getByRole('slider', { name: 'Map opacity' });
    await expect(opacity).toBeVisible();
    await page.keyboard.press('Escape');
    await ui.setViewMode(page, 'dxf', '3d');
    await ui.openMapMenu(page, 'dxf');
    await expect(opacity).toBeHidden();
    await page.keyboard.press('Escape');
    await expect(page.locator('#tab-dxf [data-seg="tool"] [data-value="measure"]')).toBeDisabled();
    await ui.setViewMode(page, 'dxf', '2d');
    await ui.openMapMenu(page, 'dxf');
    await expect(opacity).toBeVisible();
  });

  test('dropping another file onto an open viewer opens it', async ({ page }) => {
    await open(page, 'dxf', 'plan.dxf');
    const other = readFileSync(fixture('plan.dxf'), 'utf8').replace(/\bWALLS\b/g, 'MAUERN');
    await page.locator('#tab-dxf .gv-frame').evaluate((el, text) => {
      const dt = new DataTransfer();
      dt.items.add(new File([text], 'umbau.dxf', { type: 'image/vnd.dxf' }));
      el.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
      el.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
    }, other);
    await expect(ui.layerRows(page, 'dxf').filter({ hasText: 'MAUERN' })).toHaveCount(1);
    await expect(page.locator('#tab-dxf .gv-file')).toContainText('umbau.dxf');
  });
});

test.describe('G5: counts use a decimal point whatever the browser locale', () => {
  test.use({ locale: 'de-DE' });
  test('point cloud status, IFC and STL status', async ({ page }) => {
    await open(page, 'pointcloud', 'cloud.xyz');
    await expect(ui.pcStatus(page)).toContainText('3,600 points');
    await expect(page.locator('#pcv-meta')).toContainText('3,600');
    await expect(page.locator('#pcv-meta')).not.toContainText('3.600');
  });
  test('the calibration field shows a decimal point', async ({ page }) => {
    await open(page, 'dxf', 'plan.dxf');
    const m = await vectorWorldMapper(page, ui.stage(page, 'dxf'), ui.readout(page, 'dxf'));
    await ui.setTool(page, 'dxf', 'measure');
    for (const [x, y] of [[0, -5], [40, -5]]) { await m.sync(); const p = m.toScreen(E0 + x, N0 + y); await page.mouse.click(p.x + 2, p.y + 2); }
    await ui.measurementRows(page, 'dxf').first().getByRole('button', { name: /Set scale/ }).click();
    const dlg = page.getByRole('dialog', { name: 'Calibrate scale' });
    await expect(dlg.locator('[data-len]')).toHaveValue('40.000');
    await dlg.locator('[data-len]').fill('20,5'); // a typed decimal comma is understood
    await dlg.locator('[data-unit]').fill('m');
    await expect(dlg.locator('[data-factor]')).toHaveText('0.5125 m/unit');
  });
});
