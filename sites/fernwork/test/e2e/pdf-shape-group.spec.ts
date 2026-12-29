import { expect, test, type Page } from '@playwright/test';
import { PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import { writeFileSync } from 'node:fs';
import { gotoEditor, openPdf, planFixture, recordToasts, shippedDefaults, waitIdle } from './support/editor';
import { clickAndDownload, selectPdfTool } from './util';

// Rückmeldung 2026-12-22: shapes should behave like in PowerPoint. Ctrl+G keeps drawn shapes together: a click takes the group,
// a drag moves it at once, a second click takes the one shape; copies are a group of their own; the file keeps it.
test.beforeEach(({ page }) => page.addInitScript(() =>
  Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined })));
test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!) as any) });

const at = async (page: Page, fx: number, fy: number) => {
  const box = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
  return { x: box.x + box.width * fx, y: box.y + box.height * fy };
};
async function draw(page: Page, tool: string, from: [number, number], to: [number, number]) {
  await selectPdfTool(page, tool);
  const [a, b] = [await at(page, ...from), await at(page, ...to)];
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 6 });
  await page.mouse.up();
  await waitIdle(page);
}
const box = async (page: Page, type: string, index = 0) => (await page.locator(`.oo-pdf-object.type-${type}`).nth(index).boundingBox())!;
const picked = (page: Page) => page.locator('.oo-pdf-object.is-selected');
async function groups(page: Page, name: string) {
  const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), name);
  const annots = (await PDFDocument.load(bytes, { updateMetadata: false })).getPages()[0].node.Annots()!;
  return { bytes, ids: Array.from({ length: annots.size() }, (_, index) => (annots.lookup(index, PDFDict).lookup(PDFName.of('FWGroup')) as any)?.decodeText?.() || '') };
}

test('drawn shapes group, move together, open up on a second click, copy, save and ungroup', { tag: '@critical' }, async ({ page }, info) => {
  const recorder = await recordToasts(page);
  await gotoEditor(page);
  await openPdf(page, await planFixture());
  await draw(page, 'Rect', [0.52, 0.12], [0.62, 0.17]);
  await draw(page, 'Ellipse', [0.68, 0.12], [0.8, 0.17]);
  await selectPdfTool(page, 'Select');
  await page.keyboard.press('Escape');
  let rect = await box(page, 'rect'), ellipse = await box(page, 'ellipse');
  const edge = (r: { x: number; y: number; width: number }) => [r.x + r.width / 2, r.y + 1] as const;
  await page.mouse.click(...edge(rect));
  await page.keyboard.down('Shift');
  await page.mouse.click(...edge(ellipse));
  await page.keyboard.up('Shift');
  await expect(picked(page)).toHaveCount(2);
  const button = page.locator('.oo-pdf-multi-group');
  await expect(button).toHaveText(/^Group$/u);
  await expect(button).toBeEnabled();
  await page.keyboard.press('Control+g');
  await waitIdle(page);
  await expect(button).toHaveText(/^Ungroup$/u);
  await page.screenshot({ path: info.outputPath('gruppiert.png') });

  // Nothing selected: one press on the ellipse drags both.
  await page.keyboard.press('Escape');
  await expect(picked(page)).toHaveCount(0);
  await page.mouse.move(...edge(ellipse));
  await page.mouse.down();
  await page.mouse.move(edge(ellipse)[0] + 5, edge(ellipse)[1] + 90, { steps: 8 });
  await page.mouse.up();
  await waitIdle(page);
  const moved = { rect: await box(page, 'rect'), ellipse: await box(page, 'ellipse') };
  expect(moved.rect.y - rect.y).toBeGreaterThan(70);
  expect(Math.abs((moved.rect.y - rect.y) - (moved.ellipse.y - ellipse.y))).toBeLessThan(1);
  [rect, ellipse] = [moved.rect, moved.ellipse];

  // A click keeps the group, the next one takes the shape under the pointer.
  await page.keyboard.press('Escape');
  await page.mouse.click(...edge(rect));
  await expect(picked(page)).toHaveCount(2);
  await page.waitForTimeout(500);
  await page.mouse.click(...edge(rect));
  await expect(picked(page)).toHaveCount(1);
  await page.keyboard.press('Escape');

  // A copy is a group of its own.
  await page.mouse.click(...edge(rect));
  await page.keyboard.press('Control+d');
  await waitIdle(page);
  await expect(page.locator('.oo-pdf-object.type-rect')).toHaveCount(2);
  const { bytes, ids } = await groups(page, 'gruppen');
  expect(ids).toHaveLength(4);
  expect(ids[0]).toBeTruthy();
  expect([ids[1], ids[3]]).toEqual([ids[0], ids[2]]);
  expect(ids[2]).not.toBe(ids[0]);
  expect(recorder.toasts.filter(toast => toast.type === 'error')).toEqual([]);

  const file = info.outputPath('gruppen-wieder.pdf');
  writeFileSync(file, bytes);
  await gotoEditor(page);
  await openPdf(page, file);
  await selectPdfTool(page, 'Select');
  await page.mouse.click(...edge(await box(page, 'rect', 1)));
  await expect(picked(page)).toHaveCount(2);
  await page.keyboard.press('Control+Shift+g');
  await waitIdle(page);
  await expect(button).toHaveText(/^Group$/u);
  await page.keyboard.press('Control+z');
  await waitIdle(page);
  await page.keyboard.press('Control+Shift+z');
  await waitIdle(page);
  expect((await groups(page, 'gruppen-geloest')).ids.filter(Boolean)).toHaveLength(2);
});

test('the group frame encloses the turned edges of its members', async ({ page }) => {
  await gotoEditor(page);
  await openPdf(page, await planFixture());
  await draw(page, 'Rect', [0.35, 0.21], [0.48, 0.26]);
  await draw(page, 'Rect', [0.55, 0.21], [0.68, 0.26]);
  await selectPdfTool(page, 'Select');
  await page.keyboard.press('Escape');
  for (const index of [0, 1]) {
    const rect = await box(page, 'rect', index);
    await page.mouse.click(rect.x + rect.width / 2, rect.y + 1);
    if (!index) await page.keyboard.down('Shift');
  }
  await page.keyboard.up('Shift');
  await expect(picked(page)).toHaveCount(2);
  await page.keyboard.press('Control+g');
  const group = page.locator('.oo-pdf-multi-selection');
  const before = (await group.boundingBox())!;
  const cx = before.x + before.width / 2, cy = before.y + before.height / 2;
  const dx = before.width / 2 + 12, dy = -before.height / 2 - 12;
  await page.mouse.move(cx + dx, cy + dy);
  await page.mouse.down();
  await page.mouse.move(cx + (dx - dy) / Math.SQRT2, cy + (dx + dy) / Math.SQRT2, { steps: 8 });
  await page.mouse.up();
  await waitIdle(page);
  const turned = (await group.boundingBox())!;
  expect(turned.height).toBeGreaterThan(before.height * 2);
  for (const index of [0, 1]) {
    const rect = await box(page, 'rect', index);
    expect(rect.y).toBeGreaterThanOrEqual(turned.y - 1);
    expect(rect.y + rect.height).toBeLessThanOrEqual(turned.y + turned.height + 1);
  }
  // One pointer event, then a pause. The handles sit slightly outside the actual group box.
  const corner = (await group.locator('.oo-pdf-resize.se').boundingBox())!;
  const x = corner.x + corner.width / 2, y = corner.y + corner.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 65, y + 65);
  const preview = (await group.boundingBox())!;
  expect(preview.width).toBeGreaterThan(turned.width + 40);
  await expect(page.locator('.oo-pdf-gesture-readout')).toHaveText(
    `${Math.round(preview.width)} × ${Math.round(preview.height)} pt`);
  await page.mouse.up();
  await expect(page.locator('.oo-pdf-gesture-readout')).toHaveCount(0);
});
