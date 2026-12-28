import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { openDetails, openPdfTools, uploadPdf, validatePdfWithExternalReaders, openLayers, selectAllObjects } from './util';

const TEXT = 'LEGACY STANDARD\nSECOND LINE';
const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
async function settled(page: Page, before: number) {
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(before + 1);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);
}
async function open(page: Page, path: string) {
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document'); await uploadPdf(page, path);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  await selectAllObjects(page);
  const frame = page.locator('.oo-pdf-textbox[data-source-text*="LEGACY STANDARD"]');
  await expect(frame).toHaveCount(1); await frame.click();
  await openLayers(page);
  const row = page.locator('.oo-pdf-layer-item.is-active');
  if (!await row.locator('.oo-pdf-layer-details').isVisible()) await row.locator('.oo-pdf-layer-row').click();
  return frame;
}
async function exported(page: Page, path: string) {
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save PDF', exact: true }).click(); await (await download).saveAs(path);
  validatePdfWithExternalReaders(path);
  const report = JSON.parse(execFileSync(process.execPath, ['test/helpers/inspect-target-font-provenance.mjs', path, TEXT], { encoding: 'utf8' }));
  expect(report.matches).toHaveLength(1);
  const frame = report.matches[0];
  const children = frame.children.filter((child: any) => String(child.text).trim());
  expect(children.length).toBeGreaterThan(0);
  for (const child of children) { expect(child.baseFont).toBe('Helvetica'); expect(child.matrix.every(Number.isFinite)).toBe(true); }
  const prefix = path.replace(/\.pdf$/u, '');
  execFileSync('pdftocairo', ['-f', '1', '-l', '1', '-png', '-singlefile', '-r', '144', path, prefix]);
  return { children, raster: createHash('sha256').update(readFileSync(`${prefix}.png`)).digest('hex') };
}
const sizes = (value: Awaited<ReturnType<typeof exported>>) => [...new Set(value.children.map((child: any) => Number(child.fontSize).toFixed(4)))];
const lines = (value: Awaited<ReturnType<typeof exported>>) => new Set(value.children.map((child: any) => Number(child.origin[1]).toFixed(3))).size;

test('legacy standard AutoFit freezes its actual font on numeric resize and through history/cold reopen', async ({ page }, info) => {
  test.setTimeout(150_000);
  const source = info.outputPath('legacy-standard.pdf');
  execFileSync(process.execPath, ['test/helpers/create-legacy-autofit-standard-fixture.mjs', source]);
  await open(page, source);
  const baseline = await exported(page, info.outputPath('baseline.pdf'));
  expect(await revision(page)).toBe(0);
  expect(sizes(baseline)).toHaveLength(1); expect(Number(sizes(baseline)[0])).toBeLessThan(24);
  const overflow = page.getByRole('combobox', { name: 'Overflow', exact: true });
  await expect(overflow).toHaveAttribute('data-value', 'shrink');
  await overflow.click();
  await expect(page.getByRole('listbox', { name: 'Overflow' }).locator('[role="option"][data-value="shrink"]')).toBeDisabled();
  await page.keyboard.press('Escape');
  const geometry = page.locator('.oo-pdf-layer-details .oo-pdf-geometry-section');
  await openDetails(geometry);
  const width = geometry.getByRole('group', { name: 'Position and size' }).getByLabel('Width', { exact: true });
  let before = await revision(page); await width.fill('35'); await width.press('Enter'); await settled(page, before);
  await expect(overflow).toHaveAttribute('data-value', 'visible');
  const narrow = await exported(page, info.outputPath('narrow.pdf'));
  expect(sizes(narrow)).toEqual(sizes(baseline)); expect(lines(narrow)).toBeGreaterThan(lines(baseline));
  before = await revision(page); await page.getByRole('button', { name: 'Undo', exact: true }).click(); await settled(page, before);
  await expect(overflow).toHaveAttribute('data-value', 'shrink');
  const undo = await exported(page, info.outputPath('undo.pdf'));
  expect(undo.children).toEqual(baseline.children); expect(undo.raster).toBe(baseline.raster);
  before = await revision(page); await page.getByRole('button', { name: 'Redo', exact: true }).click(); await settled(page, before);
  const redo = await exported(page, info.outputPath('redo.pdf'));
  expect(redo.children).toEqual(narrow.children); expect(redo.raster).toBe(narrow.raster);
  const context = await page.context().browser()!.newContext({ baseURL: new URL(page.url()).origin, acceptDownloads: true });
  try {
    const cold = await context.newPage(); await open(cold, info.outputPath('redo.pdf'));
    await expect(cold.getByRole('combobox', { name: 'Overflow', exact: true })).toHaveAttribute('data-value', 'visible');
    const reopened = await exported(cold, info.outputPath('cold.pdf'));
    expect(reopened.children).toEqual(narrow.children); expect(reopened.raster).toBe(narrow.raster);
  } finally { await context.close(); }
});
