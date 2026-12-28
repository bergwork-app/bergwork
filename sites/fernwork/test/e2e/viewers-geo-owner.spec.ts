// Owner bugs for the geo/3D viewers (Fernwork One, 2026-10-14):
//   4  selecting TEXT / MTEXT / INSERT (blocks) / HATCH shows a clean highlight (own strokes/glyphs recoloured + thin
//      frame), never a filled blob
//   7  with several measurements the user clearly chooses which one calibrates the drawing (desktop + phone)
//   8  point cloud clip box and Top lock reachable and working on phones as well
//   G1 stage canvases are not rebuilt every frame while a panel slides
import { test, expect, type Page } from '@playwright/test';
import { E0, N0, fixture, stageStats, vectorWorldMapper } from './geo-helpers';
import * as ui from './geo-ui';

const HL_LIGHT: [number, number, number, number] = [217, 119, 6, 50]; // selection colour on a light background

async function openPlan(page: Page) {
  await ui.gotoViewer(page, 'dxf');
  await ui.openFile(page, 'dxf', fixture('plan.dxf'));
  await ui.waitLoaded(page, 'dxf');
}
/** Highlight pixels inside a world-space rectangle of the DXF stage. */
async function highlightIn(page: Page, m: Awaited<ReturnType<typeof vectorWorldMapper>>, x0: number, y0: number, x1: number, y1: number) {
  await m.sync();
  const box = (await ui.stage(page, 'dxf').boundingBox())!;
  const a = m.toScreen(x0, y1), b = m.toScreen(x1, y0);
  const region = { x: a.x - box.x, y: a.y - box.y, w: b.x - a.x, h: b.y - a.y };
  const s = await stageStats(page, ui.stage(page, 'dxf'), { css: ui.stageCss('dxf'), region, colors: { hl: HL_LIGHT, blue: [80, 80, 255, 60] } });
  return { ...s, area: region.w * region.h };
}

test.describe('Owner bug 4: clean selection of complex DXF objects', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('TEXT and MTEXT are drawn, pickable and highlighted glyph by glyph with a thin frame', async ({ page }) => {
    await openPlan(page);
    const m = await vectorWorldMapper(page, ui.stage(page, 'dxf'), ui.readout(page, 'dxf'));
    const before = await highlightIn(page, m, E0 + 3, N0 + 12.5, E0 + 13, N0 + 17.5);
    expect(before.ink).toBeGreaterThan(80); // "Room A" is drawn
    expect(before.counts.hl).toBe(0);

    await ui.setTool(page, 'dxf', 'pick');
    await m.sync();
    const p = m.toScreen(E0 + 5.5, N0 + 15);
    await page.mouse.click(p.x, p.y);
    const sel = ui.selectionPanel(page, 'dxf');
    await expect(sel).toContainText('TEXT');
    await expect(sel).toContainText('Room A');
    const after = await highlightIn(page, m, E0 + 3, N0 + 12.5, E0 + 13, N0 + 17.5);
    expect(after.counts.hl).toBeGreaterThan(60);            // the glyphs and the frame turn the selection colour …
    expect(after.counts.hl).toBeLessThan(after.area * 0.35); // … but the box is not filled

    const q = m.toScreen(E0 + 26, N0 + 19);
    await page.mouse.click(q.x, q.y);
    await expect(sel).toContainText('MTEXT');
    await expect(sel).toContainText('Kitchen');
    const mt = await highlightIn(page, m, E0 + 23, N0 + 12, E0 + 39, N0 + 21);
    expect(mt.counts.hl).toBeGreaterThan(60);
    expect(mt.counts.hl).toBeLessThan(mt.area * 0.35);
  });

  test('a block reference selects as one INSERT; a hatch keeps its fill and gets an outline', async ({ page }) => {
    await openPlan(page);
    const m = await vectorWorldMapper(page, ui.stage(page, 'dxf'), ui.readout(page, 'dxf'));
    await ui.setTool(page, 'dxf', 'pick');
    await m.sync();
    const t = m.toScreen(E0 + 52, N0 + 8); // on the crown circle of the lower tree
    await page.mouse.click(t.x, t.y);
    const sel = ui.selectionPanel(page, 'dxf');
    await expect(sel).toContainText('INSERT');
    await expect(sel).toContainText('TREE');
    await expect(sel).toContainText('Entities');
    await expect(sel).toContainText('3');
    const lower = await highlightIn(page, m, E0 + 47.5, N0 + 5.5, E0 + 52.5, N0 + 10.5);
    const upper = await highlightIn(page, m, E0 + 47.5, N0 + 15.5, E0 + 52.5, N0 + 20.5);
    expect(lower.counts.hl).toBeGreaterThan(40);
    expect(lower.counts.hl).toBeLessThan(lower.area * 0.4);
    expect(upper.counts.hl).toBe(0);

    const h = m.toScreen(E0 + 7, N0 + 5); // inside the solid hatch
    const hatchBefore = await highlightIn(page, m, E0 + 4, N0 + 3.5, E0 + 10, N0 + 6.5);
    await page.mouse.click(h.x, h.y);
    await expect(sel).toContainText('HATCH');
    const inside = await highlightIn(page, m, E0 + 4, N0 + 3.5, E0 + 10, N0 + 6.5);
    expect(inside.counts.hl).toBe(0);                                   // no highlight blob over the fill
    expect(inside.counts.blue).toBeGreaterThan(hatchBefore.counts.blue * 0.9);
    const outline = await highlightIn(page, m, E0 + 1, N0 + 1, E0 + 13, N0 + 9);
    expect(outline.counts.hl).toBeGreaterThan(80);                      // its boundary is highlighted
  });
});

test.describe('Owner bug 7: choosing the measurement that calibrates the drawing', () => {
  async function twoMeasurements(page: Page, tap = false) {
    const m = await vectorWorldMapper(page, ui.stage(page, 'dxf'), ui.readout(page, 'dxf'));
    await ui.setTool(page, 'dxf', 'measure');
    for (const [x, y] of [[0, -5], [40, -5], [20, 0], [20, 25]]) {
      await m.sync();
      const p = m.toScreen(E0 + x, N0 + y);
      if (tap) await page.touchscreen.tap(p.x + 3, p.y + 2); else await page.mouse.click(p.x + 3, p.y + 2);
      await page.waitForTimeout(120);
    }
  }

  test('desktop: every row has its own "Set scale…" and the dialog shows and switches the chosen one', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openPlan(page);
    await twoMeasurements(page);
    const rows = ui.measurementRows(page, 'dxf');
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0).getByRole('button', { name: 'Set scale from measurement #1' })).toBeVisible();
    await expect(rows.nth(1).getByRole('button', { name: 'Set scale from measurement #2' })).toBeVisible();

    await rows.nth(1).getByRole('button', { name: /Set scale/ }).click();
    const dlg = page.getByRole('dialog', { name: 'Calibrate scale' });
    await expect(dlg).toContainText('#2');
    await expect(dlg.locator('[data-raw]')).toHaveText('25.000');
    await dlg.getByLabel('Measurement').selectOption('0'); // change your mind inside the dialog
    await expect(dlg).toContainText('#1');
    await expect(dlg.locator('[data-raw]')).toHaveText('40.000');
    await dlg.locator('[data-len]').fill('20');
    await dlg.locator('[data-unit]').fill('m');
    await dlg.getByRole('button', { name: 'Apply' }).click();
    await expect(rows.nth(0)).toContainText('Scale reference');
    await expect(rows.nth(1)).not.toContainText('Scale reference');
    await expect(rows.nth(1)).toContainText('12.500 m');
    await expect(ui.calibrationBanner(page, 'dxf')).toContainText('#1');
  });

  test('phone: measuring by tap, the Details sheet lists both rows with large Set scale buttons', async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const page = await ctx.newPage();
    await openPlan(page);
    await twoMeasurements(page, true);
    await ui.showDetails(page, 'dxf');
    const rows = ui.measurementRows(page, 'dxf');
    await expect(rows).toHaveCount(2);
    for (let i = 0; i < 2; i++) {
      const b = rows.nth(i).getByRole('button', { name: `Set scale from measurement #${i + 1}` });
      await expect(b).toBeInViewport();
      expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    await ui.calibrateWith(page, 'dxf', 2, '50', 'm');
    await expect(rows.nth(1)).toContainText('Scale reference');
    await expect(rows.nth(0)).toContainText('80.000 m');
    // The sheet is non-modal: the drawing stays usable above it.
    const sheet = page.locator('#tab-dxf .gv-insp');
    const stage = (await ui.stage(page, 'dxf').boundingBox())!;
    expect((await sheet.boundingBox())!.y).toBeGreaterThan(stage.y + 150);
    await ctx.close();
  });
});

test.describe('Owner bug 8 on phones: Top lock and clip box from the bottom bar', () => {
  test('Top and Box in the bottom bar drive the real controls', async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const page = await ctx.newPage();
    await ui.gotoViewer(page, 'pointcloud');
    await ui.openFile(page, 'pointcloud', fixture('cloud.xyz'));
    await ui.waitLoaded(page, 'pointcloud');
    const bar = page.locator('#tab-pointcloud .gv-bottombar');
    const top = bar.getByRole('button', { name: 'Top' });
    const box = bar.getByRole('button', { name: 'Box' });
    await expect(top).toBeVisible();
    expect((await top.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await top.tap();
    await expect(top).toHaveAttribute('aria-pressed', 'true');
    await expect(ui.pcButton(page, 'top')).toHaveAttribute('aria-pressed', 'true');
    await box.tap();
    await expect(box).toHaveAttribute('aria-pressed', 'true');
    await expect(ui.pcStatus(page)).toContainText('clipped');
    const vis = ui.pcButton(page, 'boxVisibility');
    await expect(vis).toBeVisible();
    await expect(vis).toBeEnabled();
    await box.tap();
    await expect(ui.pcStatus(page)).not.toContainText('clipped');
    await ctx.close();
  });
});

test.describe('G1: stages keep their frame while a panel slides', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  for (const v of ['dxf', 'pointcloud'] as const) {
    test(`${v}: toggling the inspector re-renders the canvas once, not every frame`, async ({ page }) => {
      await ui.gotoViewer(page, v);
      await ui.openFile(page, v, fixture(v === 'dxf' ? 'plan.dxf' : 'cloud.xyz'));
      await ui.waitLoaded(page, v);
      const canvas = ui.stage(page, v);
      const sample = canvas.evaluate((el: HTMLCanvasElement) => new Promise<number[]>((resolve) => {
        const widths: number[] = [];
        const t0 = performance.now();
        const tick = () => {
          if (widths[widths.length - 1] !== el.width) widths.push(el.width);
          if (performance.now() - t0 < 900) requestAnimationFrame(tick); else resolve(widths);
        };
        tick();
      }));
      await page.locator(`#tab-${v} [data-toggle-panel="inspector"]`).click();
      const widths = await sample;
      expect(widths.length).toBeLessThanOrEqual(2); // old size, then the settled new size
      expect(widths[widths.length - 1]).not.toBe(widths[0]);
    });
  }
});
