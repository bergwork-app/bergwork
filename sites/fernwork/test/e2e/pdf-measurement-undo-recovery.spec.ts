import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import * as PDFLib from 'pdf-lib';
import { decodePng } from '../helpers/drag-composition-pixels';
import { gotoEditor, openPdf, shippedDefaults, waitIdle, zoomTo } from './support/editor';
import { scaleShown, setScale } from './support/measure-ui';
import { clickAndDownload, openToolbarPopover, selectPdfTool, switchDocument } from './util';
import { readMeasureData } from '../../../../packages/pdf-editor/src/pdf-editor/engine/measure-annotations.js';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!) as any), viewport: { width: 1000, height: 760 } });

// Only for the rescue test. Keep the saved workspace intact but make the very last Undo impossible.
async function journal(page: Page, breakUndo = false) {
  return page.evaluate(async change => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('oo-pdf-engine-journal', 2);
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    try {
      const tx = db.transaction('sessions', change ? 'readwrite' : 'readonly');
      const store = tx.objectStore('sessions');
      const rows = await new Promise<any[]>((resolve, reject) => {
        const request = store.getAll();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const row = rows.find(row => row.entries?.length);
      if (change) {
        const command = row.entries.at(-1).commands.at(-1);
        command.targetId = 'lost-annotation';
        command.payload.annotationObjectNumber = 999999;
        command.payload.reattach[0].objectNumber = 999999;
        store.put(row);
        await new Promise<void>((resolve, reject) => {
          tx.oncomplete = () => resolve();
          tx.onabort = () => reject(tx.error);
        });
      }
      return { revision: row.checkpointRevision, ids: row.entries.map((entry: any) => entry.transactionId) };
    } finally { db.close(); }
  }, breakUndo);
}

async function measure(bytes: Uint8Array) {
  const { items } = (await readMeasureData(PDFLib, new Uint8Array(bytes))).pages[0];
  expect(items).toHaveLength(1);
  return { kind: items[0].kind, points: items[0].points, offset: items[0].dimension.offset };
}

for (const missing of [false, true]) {
  test(missing ? 'a missing annotation still leaves a copy and a way to continue'
    : 'a new dimension chain keeps its middle point after Delete, Undo and reload', async ({ page }, info) => {
    test.setTimeout(120_000);
    await page.addInitScript(() => Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined }));
    page.on('dialog', dialog => dialog.accept());
    const plan = await PDFLib.PDFDocument.create();
    const sheet = plan.addPage([842, 595]);
    sheet.drawRectangle({ x: 71, y: 213, width: 283, height: 225, borderWidth: 1 });
    const file = info.outputPath('plan.pdf');
    writeFileSync(file, await plan.save({ useObjectStreams: false }));
    await gotoEditor(page);
    await openPdf(page, file);
    await zoomTo(page, 1);
    await (await openToolbarPopover(page, 'Markup')).getByRole('button', { name: 'Dimension chain', exact: true }).click();
    await setScale(page, '1:100');
    await scaleShown(page, '1 : 100');
    const box = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
    const x = (n: number) => box.x + n * box.width / 842;
    const y = (n: number) => box.y + n * box.height / 595;
    const drag = async (a: number, b: number, c: number, d: number) => {
      await page.mouse.move(x(a), y(b));
      await page.mouse.down();
      await page.mouse.move(x(c), y(d), { steps: 10 });
      await page.mouse.up();
      await waitIdle(page);
    };
    const key = async (name: string) => { await page.keyboard.press(name); await waitIdle(page); };
    const save = async (name: string) => measure((await clickAndDownload(page,
      () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), name)).bytes);

    await page.mouse.click(x(71), y(382));
    await page.mouse.dblclick(x(354), y(382));
    await waitIdle(page);
    await selectPdfTool(page, 'Select');
    await drag(106, 382, 145, 416);
    // A new point comes from the plus beside the line; the line itself would move.
    const plus = (await page.locator('.oo-pdf-measure-handle.is-add').boundingBox())!;
    await drag((plus.x + plus.width / 2 - box.x) * 842 / box.width, (plus.y + plus.height / 2 - box.y) * 595 / box.height, 241, 383);
    await page.mouse.click(x(241), y(382));
    await key('Delete');
    await key('Control+z');
    const before = await save('before');
    expect(before.kind).toBe('chain');
    expect(before.points).toHaveLength(3);
    expect(Math.abs(before.offset)).toBeCloseTo(34, 0);
    const original = await journal(page, missing);
    await page.reload();
    const viewport = page.locator('.oo-pdf-viewport');
    if (missing) {
      const choice = page.getByRole('alert', { name: 'Some changes could not be restored' });
      await expect(choice).toContainText('Undid a change to a dimension chain', { timeout: 20_000 });
      const copy = await clickAndDownload(page, () => choice.getByRole('button', { name: 'Save a copy' }).click(), 'copy');
      const earlier = await measure(copy.bytes);
      expect(earlier.kind).toBe('distance');
      expect(await journal(page)).toEqual(original);
      await choice.getByRole('button', { name: 'Discard 1 change and continue' }).click();
      await expect(viewport).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 20_000 });
      await expect(page.getByRole('button', { name: 'Edit PDF', exact: true })).toBeEnabled();
      expect(await save('kept')).toEqual(earlier);
      await key('Control+z');
      expect(await save('undone')).toEqual(before);
      return;
    }
    await expect(viewport).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 20_000 });
    expect(await save('after')).toEqual(before);
    await key('Control+Shift+z');
    expect((await save('redo')).kind).toBe('distance');
    await key('Control+z');
    expect(await save('again')).toEqual(before);
    await selectPdfTool(page, 'Select');
    await page.mouse.click(x(106), y(416));
    await page.mouse.click(x(241), y(382));
    await key('Delete');
    expect((await save('more')).kind).toBe('distance');

    // Switching tabs saves a checkpoint while the chain is detached. Its Undo still needs that chain.
    const other = await PDFLib.PDFDocument.create();
    other.addPage([300, 300]);
    const path = info.outputPath('other.pdf');
    writeFileSync(path, await other.save());
    await openPdf(page, path);
    await expect.poll(async () => (await journal(page)).revision).toBeGreaterThan(0);
    await switchDocument(page, 'plan.pdf');
    await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled({ timeout: 20_000 });
    await key('Control+z');
    expect(await save('after-tab-switch')).toEqual(before);
  });
}

// Combine the two failures from the plan walk. Pull well away from the little grip, which disappears
// as soon as the point is added. Undoing its deletion must bring back exactly the point the mouse left.
test('a point pulled off the line on a large plan survives Undo, a tab switch, reload and export', async ({ page }, info) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.addInitScript(() => Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined }));
  page.on('dialog', dialog => dialog.accept());
  const file = info.outputPath('large.pdf');
  const plan = await PDFLib.PDFDocument.create();
  const sheet = plan.addPage([3370, 2384]);
  for (let x = 70; x < 3250; x += 160) for (let y = 60; y < 2270; y += 160) {
    sheet.drawRectangle({ x, y, width: 85, height: 65, borderWidth: 1 });
  }
  writeFileSync(file, await plan.save({ useObjectStreams: false }));
  const other = await PDFLib.PDFDocument.create();
  other.addPage([300, 300]);
  const path = info.outputPath('second.pdf');
  writeFileSync(path, await other.save());
  const fit = async () => {
    await page.locator('.oo-pdf-zoom-level').first().click();
    await page.getByRole('button', { name: 'Fit page', exact: true }).click();
    await page.keyboard.press('Escape');
    await waitIdle(page);
    const surface = page.locator('.oo-pdf-page-surface').first();
    await expect(page.locator('[data-zoom-interaction="active"]')).toHaveCount(0, { timeout: 15_000 });
    await expect(surface).toBeInViewport({ ratio: 0.95 });
    await expect(surface.locator('canvas.oo-pdf-page-canvas').first()).toHaveAttribute('data-render-scale', /\d/, { timeout: 15_000 });
    return (await surface.boundingBox())!;
  };
  await gotoEditor(page);
  await openPdf(page, file);
  const box = await fit();
  await (await openToolbarPopover(page, 'Markup')).getByRole('button', { name: 'Dimension chain', exact: true }).click();
  await setScale(page, '1:500');
  await scaleShown(page, '1 : 500');
  await expect(page.locator('.oo-pdf-measure-capture')).toBeVisible();
  const y = box.y + box.height * 0.4;
  await page.keyboard.down('Alt');
  // Keep a real field focused, as when the Scale popover has not unmounted yet.
  const field = page.locator('.oo-pdf-page-pill input').first();
  await field.focus();
  await expect(field).toBeFocused();
  await page.mouse.click(box.x + box.width * 0.2, y);
  await expect(field).not.toBeFocused();
  await page.mouse.click(box.x + box.width * 0.8, y);
  await page.keyboard.up('Alt');
  await page.keyboard.press('Enter');
  await expect(page.locator('.oo-pdf-measure-item.is-dimension')).toHaveCount(1, { timeout: 20_000 });
  await waitIdle(page);
  await selectPdfTool(page, 'Select');
  await expect(page.locator('.oo-pdf-measure-hit')).toHaveCount(1);
  await page.mouse.click(box.x + box.width * 0.25, y);
  const grip = page.locator('.oo-pdf-measure-handle.is-add').first();
  await expect(grip).toBeVisible();
  const start = (await grip.boundingBox())!;
  const end = { x: start.x + start.width / 2 - 51, y: start.y + start.height / 2 + 186 };
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.down();
  await page.keyboard.down('Alt');
  await page.mouse.move(end.x, end.y, { steps: 20 });
  await page.mouse.up();
  await page.keyboard.up('Alt');
  await waitIdle(page);
  const handles = page.locator('.oo-pdf-measure-handle:not(.is-add)');
  await expect(handles).toHaveCount(3);
  const point = (await handles.nth(1).boundingBox())!;
  expect(Math.abs(point.x + point.width / 2 - end.x)).toBeLessThan(2);
  expect(Math.abs(point.y + point.height / 2 - end.y)).toBeLessThan(2);
  await page.mouse.click(end.x, end.y);
  await page.keyboard.press('Delete');
  await waitIdle(page);
  await expect(handles).toHaveCount(2);
  await page.keyboard.press('Control+z');
  await waitIdle(page);
  await openPdf(page, path);
  await switchDocument(page, 'large.pdf');
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 20_000 });
  await waitIdle(page);
  await page.reload();
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });

  const picture = async (name: string) => {
    await selectPdfTool(page, 'Select');
    const area = await fit();
    await page.mouse.move(5, 400);
    // Compare the restored and reopened PDFium pictures, never the temporary overview from opening the file.
    await expect(page.locator('.oo-pdf-measure-hit')).toHaveCount(1, { timeout: 20_000 });
    await expect(page.locator('.oo-pdf-page-canvas').first()).toHaveAttribute('data-render-engine', 'pdfium-session');
    await expect(page.locator('[data-measure-live], [data-annotation-lift], [data-interaction-draft]')).toHaveCount(0);
    const clip = { x: Math.round(area.x + area.width * 0.1), y: Math.round(area.y + area.height * 0.3),
      width: Math.round(area.width * 0.8), height: Math.round(area.height * 0.46) };
    // Chromium can still composite a strip of the old zoom in the first frame. Settle each view independently.
    let previous: Buffer | undefined;
    await expect.poll(async () => {
      const current = await page.screenshot({ clip });
      const stable = previous?.equals(current);
      previous = current;
      return stable;
    }, { timeout: 10_000 }).toBe(true);
    writeFileSync(info.outputPath(name + '.png'), previous!);
    return decodePng(previous!);
  };
  const screen = await picture('restored');
  const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'saved');
  const item = await measure(bytes);
  expect(item.kind).toBe('chain');
  expect(item.points).toHaveLength(3);
  const size = (await PDFLib.PDFDocument.load(bytes)).getPage(0).getSize();
  expect(Math.abs(box.x + item.points[1].x / size.width * box.width - end.x)).toBeLessThan(2);
  expect(Math.abs(box.y + (1 - item.points[1].y / size.height) * box.height - end.y)).toBeLessThan(2);
  const saved = info.outputPath('reopened.pdf');
  writeFileSync(saved, bytes);
  await openPdf(page, saved);
  const reopened = await picture('reopened');
  expect([reopened.width, reopened.height]).toEqual([screen.width, screen.height]);
  let different = 0;
  for (let i = 0; i < screen.rgba.length; i += 4) {
    if ([0, 1, 2].some(c => Math.abs(screen.rgba[i + c] - reopened.rgba[i + c]) > 90)) different++;
  }
  expect(different, 'pixels in the restored plan that differ from the reopened file').toBeLessThan(40);
});
