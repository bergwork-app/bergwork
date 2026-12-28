// UI driver for the geo/3D viewer specs. Every selector and click path of the DXF, Shapefile, Point Cloud, IFC
// and STL/OBJ viewers lives here, so the specs themselves only state behaviour. When the chrome moves, only this
// file changes (that is the regression proof for the Fernwork One redesign).
//
// This version drives the Fernwork One viewer frame (tools/js/viewers/geo-frame.js). The first version of this file
// (commit "test(viewers-geo3d): regression suite …") drove today's dropdown toolbars on origin/main; the assertions
// in the specs were not changed when the selectors were ported.
import { expect, type Locator, type Page } from '@playwright/test';

export type GeoViewer = 'dxf' | 'shape' | 'pointcloud' | 'ifc' | 'stl';
const tab = (page: Page, v: GeoViewer) => page.locator(`#tab-${v}`);
const popover = (page: Page) => page.locator('.fw-popover:not(.is-closing)').last();
const isPhone = (page: Page) => (page.viewportSize()?.width ?? 1440) < 768;

export async function gotoViewer(page: Page, v: GeoViewer) {
  await page.addInitScript(() => {
    try {
      localStorage.setItem('oo-cookie-dismissed-v1', '1');
      if (!localStorage.getItem('oo-theme')) localStorage.setItem('oo-theme', 'light');
    } catch { /* ignore */ }
  });
  await page.goto(`/tools/viewers.html#${v}`);
  await expect(tab(page, v)).toBeVisible();
}

export async function openFile(page: Page, v: GeoViewer, path: string | { name: string; mimeType: string; buffer: Buffer }) {
  await tab(page, v).locator('input[type=file]').first().setInputFiles(path);
}

export async function waitLoaded(page: Page, v: GeoViewer) {
  const t = tab(page, v);
  if (v === 'dxf' || v === 'shape') {
    await expect(t.locator('.gv-frame')).toBeVisible({ timeout: 60_000 });
    await expect.poll(() => t.locator('.dxfv-layer-row').count(), { timeout: 60_000 }).toBeGreaterThan(0);
  } else if (v === 'pointcloud') {
    await expect(page.locator('#pcv-status')).toContainText(/points|pts/, { timeout: 60_000 });
    await expect(page.locator('#pcv-loading')).toBeHidden();
  } else if (v === 'ifc') {
    await expect(page.locator('#ifcv-status')).toContainText(/elements/, { timeout: 120_000 });
  } else {
    await expect(page.locator('#stlv-status')).toContainText(/triangles/, { timeout: 120_000 });
  }
  await expect(t.locator('.fw-progress-overlay')).toHaveCount(0, { timeout: 30_000 });
  await page.waitForTimeout(400);
}

/** The element the scene is drawn into (2D canvas or WebGL canvas). */
export function stage(page: Page, v: GeoViewer, mode: '2d' | '3d' = '2d'): Locator {
  if (v === 'dxf' || v === 'shape') return mode === '3d' ? tab(page, v).locator('.dxfv-3d-wrap canvas') : tab(page, v).locator('canvas.dxfv-canvas');
  if (v === 'pointcloud') return page.locator('#pcv-wrap canvas.pcv-canvas');
  if (v === 'ifc') return page.locator('#ifcv-canvas-wrap canvas');
  return page.locator('#stlv-canvas-wrap canvas');
}

/** CSS applied while a stage screenshot is taken: hides floating chrome that sits on top of the scene. */
export function stageCss(v: GeoViewer): string {
  const common = '.gv-zoom, .fw-toasts, .toast-container, .fw-popover { visibility: hidden !important; }';
  if (v === 'pointcloud') return `${common} .pcv-hud, .pcv-cursor { visibility: hidden !important; }`;
  return common;
}

/**
 * Give the scene the whole stage (today's equivalent: collapse the point cloud's floating Measures panel). The frame's
 * inspector pushes the stage instead of covering it, so this just closes it.
 */
export async function clearStage(page: Page, v: GeoViewer) {
  const t = tab(page, v).locator('[data-toggle-panel="inspector"]');
  if (!isPhone(page) && (await t.count()) && (await t.getAttribute('aria-pressed')) === 'true') {
    await t.click();
    await page.waitForTimeout(500); // panel transition + settled resize (G1)
  }
}

async function openPop(page: Page, trigger: Locator): Promise<Locator> {
  const pop = popover(page);
  await expect(async () => {
    if (!(await pop.isVisible()) || (await trigger.getAttribute('aria-expanded')) !== 'true') await trigger.click();
    await expect(pop).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 10_000 });
  return pop;
}
async function closePop(page: Page) {
  if (!(await page.locator('.fw-popover').count())) return;
  await page.keyboard.press('Escape');
  await expect(page.locator('.fw-popover')).toHaveCount(0);
}
const firstVisible = async (loc: Locator) => {
  const n = await loc.count();
  for (let i = 0; i < n; i++) if (await loc.nth(i).isVisible()) return loc.nth(i);
  return loc.first();
};

// ───────────────────────────── vector viewers (DXF / Shapefile) ─────────────────────────────
export function readout(page: Page, v: GeoViewer): Locator { return tab(page, v).locator('.dxfv-status'); }
export async function setTool(page: Page, v: GeoViewer, tool: 'pan' | 'pick' | 'measure' | 'orbit') {
  const seg = v === 'ifc' ? 'ifc-tool' : 'tool';
  const opt = tab(page, v).locator(`[data-seg="${seg}"] .fw-seg__opt[data-value="${tool}"]`);
  await opt.click();
  await expect(opt).toHaveAttribute('aria-checked', 'true');
}
export async function fit(page: Page, v: GeoViewer) {
  if (v === 'pointcloud') { await page.locator('#pcv-fit').click(); return; }
  await tab(page, v).locator('.gv-zoom [data-zoom="fit"]').click();
}
export async function setViewMode(page: Page, v: GeoViewer, mode: '2d' | '3d') {
  const opt = tab(page, v).locator(`[data-seg="view"] .fw-seg__opt[data-value="${mode}"]`);
  if (await opt.isVisible()) { await opt.click(); return; }
  const pop = await openPop(page, await firstVisible(tab(page, v).locator('[data-gv-options], [data-gv-options-mobile]')));
  await pop.locator(`[data-seg="view-m"] .fw-seg__opt[data-value="${mode}"]`).click();
  await closePop(page);
}
export async function setOption(page: Page, v: GeoViewer, name: 'snap' | 'fill' | 'ignore2d' | 'wireframe' | 'flat' | 'axes', on: boolean) {
  const sel = { snap: '.dxfv-snap', fill: '.dxfv-fill', ignore2d: '.dxfv-ignore-2d', wireframe: '#stlv-wireframe', flat: '#stlv-flat', axes: '#stlv-axes' }[name];
  const trigger = v === 'stl' ? tab(page, v).locator('[data-stl-options]') : tab(page, v).locator('[data-gv-options], [data-gv-options-mobile]');
  const pop = await openPop(page, await firstVisible(trigger));
  const box = pop.locator(sel);
  if ((await box.isChecked()) !== on) await box.click();
  await closePop(page);
}
const BG_LABELS: Record<string, string> = {
  'flat-dark': 'Dark', 'flat-light': 'Light', 'streets': 'Streets', 'satellite': 'Satellite', 'satellite-labels': 'Satellite + labels',
  'outdoors': 'Outdoors', 'light': 'Light streets', 'dark': 'Dark streets',
};
/** Background: 'dark' | 'light' | 'streets' | 'satellite' | … */
export async function setBackground(page: Page, v: GeoViewer, value: string) {
  if (v === 'pointcloud') {
    const pop = await openPop(page, await firstVisible(page.locator('#tab-pointcloud [data-pcv-display]')));
    const btn = pop.locator('#pcv-bg');
    if (!(await btn.innerText()).toLowerCase().includes(value)) await btn.click();
    await closePop(page);
    return;
  }
  if (v === 'stl' || v === 'ifc') {
    const trigger = tab(page, v).locator(v === 'stl' ? '[data-stl-options]' : '[data-ifc-options]');
    const pop = await openPop(page, await firstVisible(trigger));
    await pop.locator(v === 'stl' ? `.xv-dd-item[data-value="${value}"]` : `[data-bg="${value}"]`).click();
    await closePop(page);
    return;
  }
  await openMapMenu(page, v);
  await page.getByRole('menuitemradio', { name: BG_LABELS[value], exact: true }).click();
}
export async function openMapMenu(page: Page, v: GeoViewer) {
  return openPop(page, await firstVisible(tab(page, v).locator('[data-gv-bg], [data-gv-bg-mobile]')));
}
export function crsPicker(page: Page): Locator { return page.getByRole('dialog', { name: 'Coordinate system' }); }
export async function chooseCrs(page: Page, code: string) {
  const dlg = crsPicker(page);
  await dlg.getByRole('searchbox').or(dlg.locator('input[type="search"], input[type="text"]')).first().fill(code);
  await page.waitForTimeout(150);
  await page.keyboard.press('Enter');
  await expect(dlg).toBeHidden();
}
export function crsButton(page: Page, v: GeoViewer): Locator { return tab(page, v).locator('.gv-crs'); }
export async function setMapOpacity(page: Page, v: GeoViewer, value: number) {
  const slider = (await openMapMenu(page, v)).getByRole('slider', { name: 'Map opacity' });
  await slider.evaluate((el: HTMLInputElement, val) => { el.value = String(val); el.dispatchEvent(new Event('input', { bubbles: true })); }, value);
  await closePop(page);
}
export function layerToggle(page: Page, v: GeoViewer, name: string): Locator { return tab(page, v).locator(`input[data-layer="${name}"]`); }
export function layerRows(page: Page, v: GeoViewer): Locator { return tab(page, v).locator('.dxfv-layer-row'); }
export function selectionPanel(page: Page, v: GeoViewer): Locator {
  if (v === 'ifc') return page.locator('#ifcv-props');
  return tab(page, v).locator('.dxfv-info');
}
export function measurementRows(page: Page, v: GeoViewer): Locator {
  if (v === 'pointcloud') return page.locator('#pcv-measures .pcv-row');
  if (v === 'ifc') return page.locator('#ifcv-measures .ifcv-measure-row');
  return tab(page, v).locator('.dxfv-measure-row');
}
/** Open the panel that lists measurements / the selection (phones: bottom sheet). */
export async function showDetails(page: Page, v: GeoViewer) {
  if (isPhone(page)) {
    const btn = tab(page, v).locator('[data-open-panel="inspector"]');
    if ((await btn.getAttribute('aria-expanded')) !== 'true') await btn.click();
    return;
  }
  const t = tab(page, v).locator('[data-toggle-panel="inspector"]');
  if ((await t.getAttribute('aria-pressed')) !== 'true') await t.click();
}
/** Calibrate the drawing with measurement #index (1-based): "this one is really <real> <unit>". */
export async function calibrateWith(page: Page, v: GeoViewer, index: number, real: string, unit: string) {
  await showDetails(page, v);
  await measurementRows(page, v).nth(index - 1).getByRole('button', { name: /Set scale/ }).click();
  const dlg = page.getByRole('dialog', { name: 'Calibrate scale' });
  await expect(dlg).toBeVisible();
  await expect(dlg).toContainText(`#${index}`);
  await dlg.locator('[data-len]').fill(real);
  await dlg.locator('[data-unit]').fill(unit);
  await dlg.getByRole('button', { name: 'Apply' }).click();
  await expect(dlg).toBeHidden();
}
export function calibrationBanner(page: Page, v: GeoViewer): Locator { return tab(page, v).locator('.dxfv-calib-banner'); }
export async function resetCalibration(page: Page, v: GeoViewer) { await calibrationBanner(page, v).getByRole('button', { name: 'Reset' }).click(); }
export async function closeFile(page: Page, v: GeoViewer) {
  await tab(page, v).locator('.gv-file').click();
  await page.getByRole('menuitem', { name: 'Close file' }).click();
}
export function dropzone(page: Page, v: GeoViewer): Locator {
  const sel = { dxf: '.dxfv-drop', shape: '.dxfv-drop', pointcloud: '#pcv-drop', ifc: '#ifcv-drop', stl: '#stlv-drop' }[v];
  return tab(page, v).locator(sel);
}
/** Every frame control of the loaded viewer (used for reachability checks on phones). */
export function toolbarControls(page: Page, v: GeoViewer): Locator {
  return tab(page, v).locator('.gv-bar button, .gv-bar select, .gv-bar input, .gv-bottombar button');
}

// ───────────────────────────── point cloud ─────────────────────────────
export function pcStatus(page: Page): Locator { return page.locator('#pcv-status'); }
export function pcButton(page: Page, name: 'box' | 'boxVisibility' | 'top' | 'fit' | 'measure' | 'station' | 'cloud' | 'panel' | 'close'): Locator {
  const sel = { box: '#pcv-box-toggle', boxVisibility: '#pcv-box-visibility', top: '#pcv-top-view', fit: '#pcv-fit', measure: '#pcv-tool-measure', station: '#pcv-view-station', cloud: '#pcv-view-cloud', panel: '[data-toggle-panel="inspector"]', close: '.gv-file' }[name];
  return page.locator(`#tab-pointcloud ${sel}`);
}
export async function pcColorMode(page: Page, mode: 'source' | 'height' | 'solid') {
  const pop = await openPop(page, await firstVisible(page.locator('#tab-pointcloud [data-pcv-display]')));
  await pop.locator('#pcv-color-mode').selectOption(mode);
  await closePop(page);
}
export async function pcPointSize(page: Page, value: number) {
  await page.locator('#pcv-point-size').evaluate((el: HTMLInputElement, val) => { el.value = String(val); el.dispatchEvent(new Event('input', { bubbles: true })); }, value);
}
export async function pcSetMeasure(page: Page, on: boolean) {
  const btn = pcButton(page, 'measure');
  if (((await btn.getAttribute('aria-pressed')) === 'true') !== on) await btn.click();
  await expect(btn).toHaveAttribute('aria-pressed', on ? 'true' : 'false');
}
export async function pcShowMeasurements(page: Page) { await showDetails(page, 'pointcloud'); }

// ───────────────────────────── IFC / STL ─────────────────────────────
export function modelStatus(page: Page, v: 'ifc' | 'stl'): Locator { return page.locator(v === 'ifc' ? '#ifcv-status' : '#stlv-status'); }
export function ifcModelInfo(page: Page): Locator { return page.locator('#ifcv-model-info'); }
export async function ifcSection(page: Page, axis: 'off' | 'x' | 'y' | 'z', position?: number) {
  const pop = await openPop(page, await firstVisible(page.locator('#tab-ifc [data-ifc-section]')));
  await pop.locator(`.xv-dd-item[data-value="${axis}"]`).click();
  if (position != null) {
    await pop.locator('#ifcv-section-pos').evaluate((el: HTMLInputElement, val) => { el.value = String(val); el.dispatchEvent(new Event('input', { bubbles: true })); }, position);
  }
  await closePop(page);
}
export async function stlView(page: Page, preset: 'fit' | 'iso' | 'front' | 'top') {
  if (preset === 'fit') { await fit(page, 'stl'); return; }
  await page.locator(`#tab-stl .gv-tools [data-action="${preset}"]`).click();
}
export async function stlMeshColor(page: Page, hex: string) {
  await page.locator('#stlv-color').evaluate((el: HTMLInputElement, val) => { el.value = val; el.dispatchEvent(new Event('input', { bubbles: true })); }, hex);
}
