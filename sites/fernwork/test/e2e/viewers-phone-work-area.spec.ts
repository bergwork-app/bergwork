// Regression round 2026-10-16 (viewers): on phones the viewer stage stays usable — sheets cover at most half of it,
// a pick keeps the picked entity in view, full screen does not strand an invisible popover, status lines and file
// names fit, and controls do not sit on top of small work areas.
import { test, expect, type Page, type Locator } from '@playwright/test';
import { fixture } from './geo-helpers';
import * as ui from './geo-ui';

const phone = { viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 };
test.use(phone);

const rect = async (l: Locator) => (await l.boundingBox())!;
async function open(page: Page, v: ui.GeoViewer, name: string) {
  await ui.gotoViewer(page, v);
  await ui.openFile(page, v, fixture(name));
  await ui.waitLoaded(page, v);
}
async function openSvg(page: Page) {
  await page.addInitScript(() => { try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); localStorage.setItem('oo-theme', 'light'); } catch { /* ignore */ } });
  await page.goto('/tools/viewers.html#svg');
  await page.locator('#svgv-drop input[type="file"]').setInputFiles({
    name: 'shapes.svg', mimeType: 'image/svg+xml',
    buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300"><rect width="400" height="300" fill="#15803d"/></svg>'),
  });
  await expect(page.locator('#svgv-shell')).toBeVisible();
}
/** Centre (CSS px, relative to the canvas) of the pixels of the plan's blue hatch on the 2D canvas. */
async function hatchCentre(page: Page) {
  return page.locator('#tab-dxf canvas.dxfv-canvas').evaluate((c: HTMLCanvasElement) => {
    const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    let sx = 0, sy = 0, n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i + 2] > 200 && d[i] < 140 && d[i + 1] < 140) { const p = i / 4; sx += p % c.width; sy += Math.floor(p / c.width); n++; }
    const k = c.width / c.clientWidth;
    return n ? { x: sx / n / k, y: sy / n / k } : null;
  });
}

test.describe('phone sheets leave the stage usable', () => {
  test('Layers and Details sheets cover at most half of the DXF stage', async ({ page }) => {
    await open(page, 'dxf', 'plan.dxf');
    const stage = await rect(page.locator('#tab-dxf .gv-stage'));
    for (const kind of ['list', 'inspector']) {
      await page.locator(`#tab-dxf [data-open-panel="${kind}"]`).tap();
      const sheet = page.locator(`#tab-dxf .gv-panel[data-panel="${kind}"]`);
      await expect(sheet).toHaveClass(/is-sheet/);
      const s = await rect(sheet);
      expect(s.height, `${kind} sheet height`).toBeLessThanOrEqual(stage.height * 0.5 + 1);
      expect(s.y, `${kind} sheet top`).toBeGreaterThanOrEqual(stage.y + stage.height * 0.5 - 1);
    }
  });

  test('a pick keeps the picked entity above the Details sheet it opens', async ({ page }) => {
    await open(page, 'dxf', 'plan.dxf');
    const canvas = await rect(ui.stage(page, 'dxf'));
    // Zoom in around the hatch so it sits in the lower half of the stage, where the sheet will open.
    await ui.setTool(page, 'dxf', 'pick');
    let h = (await hatchCentre(page))!;
    for (let i = 0; i < 6 && h.y < canvas.height * 0.62; i++) {
      await page.mouse.move(canvas.x + h.x, canvas.y + canvas.height * 0.15);
      await page.mouse.wheel(0, -120);
      await page.waitForTimeout(80);
      h = (await hatchCentre(page))!;
    }
    expect(h.y).toBeGreaterThan(canvas.height * 0.55);
    await page.touchscreen.tap(canvas.x + h.x, canvas.y + h.y);
    const sheet = page.locator('#tab-dxf .gv-insp');
    await expect(sheet).toHaveClass(/is-sheet/);
    await expect(ui.selectionPanel(page, 'dxf')).toContainText('HATCH');
    await expect.poll(async () => {
      const now = await hatchCentre(page);
      const top = (await rect(sheet)).y - canvas.y;
      return now ? top - now.y : -1;
    }).toBeGreaterThan(12);
  });

  test('the SVG source sheet: the image fits into the part of the stage above it', async ({ page }) => {
    await openSvg(page);
    await page.locator('#tab-svg [data-open-panel="inspector"]').tap();
    const sheet = page.locator('#tab-svg .gv-insp');
    await expect(sheet).toHaveClass(/is-sheet/);
    const stage = await rect(page.locator('#tab-svg .gv-stage'));
    const s = await rect(sheet);
    expect(s.height).toBeLessThanOrEqual(stage.height * 0.5 + 1);
    await expect.poll(async () => (await rect(page.locator('#svgv-canvas-wrap svg'))).y + (await rect(page.locator('#svgv-canvas-wrap svg'))).height).toBeLessThanOrEqual(s.y + 1);
    await expect(page.locator('#svgv-source-edit')).toBeVisible();
  });
});

test('point cloud full screen on a phone closes the Display popover and offers "Exit full screen"', async ({ page }) => {
  await open(page, 'pointcloud', 'cloud.xyz');
  const display = page.locator('#tab-pointcloud .gv-bottombar [data-pcv-display]');
  await display.tap();
  await page.locator('.fw-popover').getByRole('button', { name: 'Full screen' }).tap();
  await expect.poll(() => page.evaluate(() => document.fullscreenElement?.id || '')).toBe('pcv-shell');
  // Nothing may stay open behind the full-screen frame (it would be invisible and eat the next tap).
  await expect(page.locator('.fw-popover:not(.is-closing)')).toHaveCount(0);
  await expect(display).toHaveAttribute('aria-expanded', 'false');
  await display.tap();
  const exit = page.locator('.fw-popover').getByRole('button', { name: 'Exit full screen' });
  await expect(exit).toBeVisible();
  await exit.tap();
  await expect.poll(() => page.evaluate(() => document.fullscreenElement?.id || '')).toBe('');
});

test.describe('desktop', () => {
  test.use({ viewport: { width: 1440, height: 900 }, hasTouch: false, isMobile: false, deviceScaleFactor: 1 });
  test('point cloud full screen: the Display popover and the Export menu take input', async ({ page }) => {
    await open(page, 'pointcloud', 'cloud.xyz');
    await page.locator('#pcv-fullscreen').click();
    await expect.poll(() => page.evaluate(() => document.fullscreenElement?.id || '')).toBe('pcv-shell');
    await page.locator('#tab-pointcloud .gv-bar [data-pcv-display]').click();
    const mode = page.locator('.fw-popover #pcv-color-mode');
    await expect(mode).toBeVisible();
    // A popover outside the full-screen element paints but never receives the pointer.
    const b = await rect(mode);
    expect(await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest('.fw-popover'), [b.x + b.width / 2, b.y + b.height / 2])).toBe(true);
    await mode.selectOption('height');
    await expect(mode).toHaveValue('height');
    await page.keyboard.press('Escape');
    await page.locator('#tab-pointcloud .gv-bar [data-export]').click();
    const item = page.getByRole('menuitem', { name: /View as PNG/ });
    await expect(item).toBeVisible();
    const r = await rect(item);
    expect(await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest('.fw-menu'), [r.x + r.width / 2, r.y + r.height / 2])).toBe(true);
  });
});

test('IFC keeps its live status line on phones', async ({ page }) => {
  await open(page, 'ifc', 'walls.ifc');
  const status = page.locator('#ifcv-status');
  await expect(status).toBeVisible();
  await expect(status).toContainText(/elements/);
});

test('file names fit the phone frame bar when there is room', async ({ page }) => {
  await open(page, 'shape', 'parcels.zip');
  const name = page.locator('#tab-shape .gv-bar .gv-file__name');
  await expect(name).toHaveText('parcels.zip');
  expect(await name.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
});

test('Markdown split on a phone: no zoom HUD over the preview half; the Preview view keeps it', async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch { /* ignore */ } });
  await page.goto('/tools/viewers.html#markdown');
  await page.locator('#mdv-drop input[type="file"]').setInputFiles({ name: 'notes.md', mimeType: 'text/markdown', buffer: Buffer.from('# Notes\n\n' + 'Some text. '.repeat(60)) });
  const hud = page.locator('.mdv-pane--preview .gv-zoom');
  await expect(page.locator('#mdv-preview')).toContainText('Notes');
  // An opened file starts in Preview on phones (the whole stage for the rendered text, no keyboard).
  await expect(page.locator('#mdv-shell')).toHaveAttribute('data-view', 'preview');
  await expect(page.locator('#mdv-editor')).not.toBeFocused();
  await page.locator('[data-seg="mdv-view"] [data-value="split"]').tap();
  await expect(hud).toBeHidden();
  await page.locator('[data-seg="mdv-view"] [data-value="preview"]').tap();
  await expect(hud).toBeVisible();
  // Switching back to Split by touch must not pop up the keyboard (no focus jump into the source textarea).
  await page.locator('[data-seg="mdv-view"] [data-value="split"]').tap();
  await expect(page.locator('#mdv-editor')).not.toBeFocused();
});

test.describe('touch sizes', () => {
  test('frame-bar tools are 44 px targets and the bar stays one row at 320 px', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await open(page, 'dxf', 'plan.dxf');
    const bar = page.locator('#tab-dxf .gv-bar');
    const barBox = await rect(bar);
    const targets = bar.locator('button:visible');
    const n = await targets.count();
    expect(n).toBeGreaterThan(3);
    for (let i = 0; i < n; i++) {
      const r = await rect(targets.nth(i));
      expect(Math.min(r.width, r.height), `dxf bar target ${i}`).toBeGreaterThanOrEqual(44);
      expect(r.x + r.width, `dxf bar target ${i} inside the bar`).toBeLessThanOrEqual(barBox.x + barBox.width + 0.5);
    }
    await page.goto('/tools/viewers.html#table');
    const office = page.locator('#tab-table .dv-officebar');
    await expect(office.locator('.gv-file')).toBeVisible();
    const tops = await office.locator('button:visible').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)));
    expect(new Set(tops).size, 'one row').toBe(1);
    const sizes = await office.locator('button:visible').evaluateAll((els) => els.map((e) => Math.min(e.getBoundingClientRect().width, e.getBoundingClientRect().height)));
    for (const s of sizes) expect(s).toBeGreaterThanOrEqual(44);
  });

  test('form fields of the sheet editor, SVG source and Canvas sources are 16 px on touch screens (no iOS zoom)', async ({ page }) => {
    const small = (sel: string) => page.locator(sel).evaluateAll((els) => els
      .filter((e) => !['checkbox', 'radio', 'range', 'color', 'file', 'hidden'].includes((e as HTMLInputElement).type))
      .map((e) => `${e.id || e.className} ${getComputedStyle(e).fontSize}`)
      .filter((t) => parseFloat(t.split(' ').pop()!) < 16));
    await page.goto('/tools/viewers.html#table');
    await expect(page.locator('#sheet-formula')).toBeAttached();
    expect(await small('#tab-table :is(input, select, textarea)')).toEqual([]);
    await openSvg(page);
    expect(await small('#tab-svg textarea')).toEqual([]);
    await page.goto('/tools/canvas.html#mermaid');
    await expect(page.locator('#mermaid-source')).toBeAttached();
    expect(await small('#mermaid-source')).toEqual([]);
  });
});
