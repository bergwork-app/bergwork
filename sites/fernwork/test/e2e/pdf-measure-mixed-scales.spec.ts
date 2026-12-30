import { test, expect, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import * as PDFLib from 'pdf-lib';
import { gotoEditor, openPdf, shippedDefaults, waitIdle } from './support/editor';
import { measureCount, scaleButton, scalePopover, setScale } from './support/measure-ui';
import { clickAndDownload, openPagesPanel, openToolbarPopover, selectPdfTool } from './util';
import { readMeasureData } from '../../../../packages/pdf-editor/src/pdf-editor/engine/measure-annotations.js';

test.use({ viewport: { width: 1000, height: 760 }, storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!) as any) });
test.beforeEach(({ page }) => page.addInitScript(() =>
  Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined })));

const tool = async (page: Page, name: string) => (await openToolbarPopover(page, 'Markup')).getByRole('button', { name, exact: true }).click();
const mm = 72 / 25.4;
const sheet = async (page: Page) => (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
async function point(page: Page, x: number, y: number) {
  const box = await sheet(page);
  return { x: box.x + box.width * x / 800, y: box.y + box.height * y / 500 };
}
async function draw(page: Page, points: number[][]) {
  await page.keyboard.down('Alt');
  for (const [x, y] of points) {
    const p = await point(page, x, y);
    await page.mouse.move(p.x, p.y, { steps: 3 });
    await page.mouse.click(p.x, p.y);
  }
  await page.keyboard.up('Alt');
  await page.keyboard.press('Enter');
  await waitIdle(page);
}
async function save(page: Page, file: string) {
  await waitIdle(page);
  const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'plan');
  writeFileSync(file, bytes);
  return (await readMeasureData(PDFLib, new Uint8Array(bytes))).pages.map((p: any) =>
    p.items.map((item: any) => [item.kind, Math.round(item.scale.ratio), Math.round(item.value * 10) / 10]));
}

test('overview 6 + 4 m and detail 16 m² keep separate scales through edits, reload and page copy', async ({ page }, info) => {
  test.setTimeout(150_000);
  const pdf = await PDFLib.PDFDocument.create();
  const plan = pdf.addPage([800, 500]);
  plan.drawText('Overview 1:100', { x: 65, y: 380 });
  plan.drawText('Detail 1:50', { x: 485, y: 380 });
  const input = info.outputPath('overview.pdf');
  writeFileSync(input, await pdf.save());
  await gotoEditor(page);
  await openPdf(page, input);
  await tool(page, 'Dimension chain');
  await setScale(page, '100');
  await page.keyboard.press('Escape');
  await draw(page, [[65, 350], [65 + 60 * mm, 350], [65 + 100 * mm, 350]]);
  await expect(measureCount(page)).toContainText('1 measurement');
  await tool(page, 'Area');
  await setScale(page, '50');
  const keep = scalePopover(page).getByRole('button', { name: 'New measurements only' });
  await page.screenshot({ path: info.outputPath('choice.png') });
  await expect(keep).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(scaleButton(page)).toContainText('1 : 50');
  await page.keyboard.press('Escape');
  const end = 485 + 80 * mm, bottom = 150 + 80 * mm;
  await draw(page, [[485, 150], [end, 150], [end, bottom], [485, bottom]]);
  await expect(measureCount(page)).toContainText('2 measurements');
  const mixed = [['chain', 100, 10], ['area', 50, 16]];
  const file = info.outputPath('mixed.pdf');
  expect(await save(page, file)).toEqual([mixed]);
  execFileSync('pdftoppm', ['-r', '90', '-singlefile', '-png', file, info.outputPath('poppler')]);
  await page.screenshot({ path: info.outputPath('mixed.png') });
  await page.reload();
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
  await waitIdle(page);
  expect(await save(page, info.outputPath('restored.pdf'))).toEqual([mixed]);
  await openPdf(page, file);
  await selectPdfTool(page, 'Select');
  await expect(page.locator('.oo-pdf-measure-item')).toHaveCount(2);
  const grab = await point(page, 95, 350);
  await page.mouse.click(grab.x, grab.y);
  await page.getByRole('button', { name: 'Measurement style' }).click();
  const panel = page.getByRole('dialog', { name: 'Measurement style' });
  const field = panel.getByRole('textbox', { name: 'Scale 1 :' });
  await expect(field).toHaveValue('100');
  await page.screenshot({ path: info.outputPath('individual.png') });
  await field.fill('200');
  await field.press('Enter');
  await expect(page.locator('.oo-pdf-measure-chip strong')).toContainText(/20[.,]00 m/u);
  await page.keyboard.press('Escape');
  expect(await save(page, info.outputPath('edited.pdf'))).toEqual([[['chain', 200, 20], mixed[1]]]);
  await page.keyboard.press('Control+z');
  expect(await save(page, info.outputPath('undo.pdf'))).toEqual([mixed]);
  await openPagesPanel(page);
  await page.getByRole('button', { name: 'Duplicate', exact: true }).click();
  await expect(page.locator('.oo-pdf-thumb')).toHaveCount(2);
  expect(await save(page, info.outputPath('copy.pdf'))).toEqual([mixed, mixed]);
});

test('a pasted measurement retains its own scale and the count includes both copies', async ({ page }, info) => {
  await page.addInitScript(() => localStorage.setItem('oo-theme', 'dark'));
  const pdf = await PDFLib.PDFDocument.create();
  pdf.addPage([800, 500]);
  // Since 592e29a the editor owns its language. Use the same switch as the host application.
  await page.route(/\/tools\/js\/pdf-tools-shell\.js/u, async route => {
    const response = await route.fetch();
    const source = await response.text();
    await route.fulfill({ response, body: source.replace('return controller;', 'window.setPdfLocale = controller.setLocale; return controller;') });
  });
  const input = info.outputPath('copy-line.pdf');
  writeFileSync(input, await pdf.save());
  await gotoEditor(page);
  await openPdf(page, input);
  await tool(page, 'Distance');
  await setScale(page, '100');
  await page.keyboard.press('Escape');
  await draw(page, [[120, 310], [120 + 100 * mm, 310]]);
  await expect(measureCount(page)).toContainText('1 measurement');
  await setScale(page, '50', 'new');
  await page.keyboard.press('Escape');
  await selectPdfTool(page, 'Select');
  const grab = await point(page, 150, 310);
  await page.mouse.click(grab.x, grab.y);
  await expect(page.locator('.oo-pdf-measure-chip strong')).toContainText(/10[.,]00 m/u);
  await page.keyboard.press('Control+c');
  await page.keyboard.press('Control+v');
  await expect(page.locator('.oo-pdf-measure-item')).toHaveCount(2);
  const old = ['distance', 100, 10];
  expect(await save(page, info.outputPath('pasted.pdf'))).toEqual([[old, old]]);
  await tool(page, 'Distance');
  await page.setViewportSize({ width: 390, height: 800 });
  await setScale(page, '25');
  await expect(scalePopover(page).getByRole('button', { name: 'Also update the 2 existing measurements' })).toBeVisible();
  await page.evaluate(() => (window as any).setPdfLocale('de'));
  const all = page.getByRole('dialog', { name: 'Maßstab', exact: true }).getByRole('button', { name: 'Auch die 2 vorhandenen umrechnen' });
  await expect(all).toBeVisible();
  await page.screenshot({ path: info.outputPath('mobile.png') });
  await all.click();
  await expect(scaleButton(page)).toContainText('1 : 25');
  await page.keyboard.press('Escape');
  await page.evaluate(() => (window as any).setPdfLocale('en'));
  await page.setViewportSize({ width: 1000, height: 760 });
  const corrected = ['distance', 25, 2.5];
  expect(await save(page, info.outputPath('all.pdf'))).toEqual([[corrected, corrected]]);
  await page.keyboard.press('Control+z');
  expect(await save(page, info.outputPath('undone.pdf'))).toEqual([[old, old]]);
});

test('adding or removing a chain point keeps the measurement scale when the page scale differs', async ({ page }, info) => {
  const pdf = await PDFLib.PDFDocument.create();
  pdf.addPage([800, 500]);
  const input = info.outputPath('line.pdf');
  writeFileSync(input, await pdf.save());
  await gotoEditor(page);
  await openPdf(page, input);
  await tool(page, 'Distance');
  await setScale(page, '100');
  await page.keyboard.press('Escape');
  await draw(page, [[120, 310], [120 + 100 * mm, 310]]);
  await expect(measureCount(page)).toContainText('1 measurement');
  await setScale(page, '50', 'new');
  await page.keyboard.press('Escape');
  await selectPdfTool(page, 'Select');
  const grab = await point(page, 150, 310);
  await page.mouse.click(grab.x, grab.y);
  const handles = page.locator('.oo-pdf-measure-handle:not(.is-add)');
  await expect(handles).toHaveCount(2);
  const add = (await page.locator('.oo-pdf-measure-handle.is-add').boundingBox())!;
  const x = add.x + add.width / 2, y = add.y + add.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 25, y, { steps: 6 });
  await page.mouse.up();
  await expect(handles).toHaveCount(3);
  await waitIdle(page);
  await page.screenshot({ path: info.outputPath('converted.png') });
  expect(await save(page, info.outputPath('converted.pdf'))).toEqual([[['chain', 100, 10]]]);
  // Saving puts the selection down.
  await page.mouse.click(grab.x, grab.y);
  await expect(handles).toHaveCount(3);
  const middle = (await handles.nth(1).boundingBox())!;
  await page.mouse.click(middle.x + middle.width / 2, middle.y + middle.height / 2);
  await page.keyboard.press('Delete');
  await expect(handles).toHaveCount(2);
  expect(await save(page, info.outputPath('back.pdf'))).toEqual([[['distance', 100, 10]]]);
});
