import { test, expect, Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { openPdfTools, openLayers, openPropertySection, uploadPdf, selectAllObjects } from './util';

const revision = (page: Page) => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0);
const compact = (runs: any[]) => runs.map(run => run.text).join('').replace(/\s+/gu, '');
const appearance = (runs: any[]) => runs.map(run => ({
  text: run.text, font: run.font, fontHash: run.fontHash, fontSize: run.fontSize,
  color: run.color, matrix: run.matrix,
}));
function nativeRuns(path: string) {
  const result = JSON.parse(execFileSync(process.execPath,
    ['test/helpers/inspect-target-font-provenance.mjs', path, 'MIXED ALPHA'], { encoding: 'utf8' }));
  expect(result.matches).toHaveLength(1);
  const runs = result.matches[0].children.filter((child: any) => child.text.length);
  expect(compact(runs)).toBe('MIXEDALPHA');
  return runs;
}

test('mixed native rich alpha normalizes absolutely and Undo restores every run after cold reopen', async ({ page }, info) => {
  test.setTimeout(180_000);
  const fixture = info.outputPath('mixed-alpha-source.pdf');
  execFileSync(process.execPath, ['test/helpers/create-rich-mixed-opacity-fixture.mjs', fixture]);
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);
  await selectAllObjects(page);
  const source = page.locator('.oo-pdf-textbox[data-source-text*="MIXED ALPHA"]').first();
  await expect(source).toBeVisible({ timeout: 30_000 });
  await source.click();
  await openLayers(page, 'Properties');
  const layer = page.locator('.oo-pdf-layer-item.is-active').first();
  if (!await layer.locator('.oo-pdf-layer-details').isVisible()) await layer.locator('.oo-pdf-layer-row').click();
  await openPropertySection(layer, 'Font');
  await openPropertySection(layer, 'Appearance');
  // Layer rows no longer summarize opacity ("mixed opacity"); the mixed state
  // is announced by the Opacity control's own label, which starts at the first
  // run's alpha.
  await expect(layer.getByText('Opacity (mixed)', { exact: false })).toBeVisible();
  await expect(layer.getByLabel('Opacity', { exact: true })).toHaveValue('0.4');
  const beforePath = fixture;
  const before = nativeRuns(beforePath);
  expect(before.map((run: any) => run.color[3])).toContain(102);
  expect(before.map((run: any) => run.color[3])).toContain(204);
  const richEditor = page.getByRole('textbox', { name: 'Rich text', exact: true });
  await richEditor.focus();
  await richEditor.press('Control+a');
  const colorRevision = await revision(page);
  await page.getByLabel('Rich text color', { exact: true }).fill('#339955');
  await richEditor.press('Control+Enter');
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(colorRevision + 1);
  const colorDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: /^Save PDF$/ }).click();
  const recoloredPath = info.outputPath('mixed-alpha-recolored.pdf');
  await (await colorDownload).saveAs(recoloredPath);
  const recolored = nativeRuns(recoloredPath);
  expect(recolored).toHaveLength(before.length);
  for (const [index, run] of recolored.entries()) {
    expect(run.color).toEqual([51, 153, 85, before[index].color[3]]);
    expect(run.fontHash).toBe(before[index].fontHash);
    expect(run.fontSize).toBeCloseTo(before[index].fontSize, 4);
    expect(run.matrix).toEqual(before[index].matrix);
  }
  const colorUndoRevision = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(colorUndoRevision + 1);
  const colorUndoDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: /^Save PDF$/ }).click();
  const colorUndonePath = info.outputPath('mixed-alpha-color-undone.pdf');
  await (await colorUndoDownload).saveAs(colorUndonePath);
  expect(appearance(nativeRuns(colorUndonePath))).toEqual(appearance(before));
  const beforeRevision = await revision(page);
  const opacity = layer.getByLabel('Opacity', { exact: true });
  // The mixed slider initially displays the first run's 0.4 value. Filling
  // the identical value emits no native change; use an actual keyboard gesture
  // that returns to 0.4 and must normalize every run in one undoable edit.
  await opacity.focus();
  await opacity.press('ArrowRight');
  await opacity.press('ArrowLeft');
  await opacity.press('Tab');
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(beforeRevision + 1);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: /^Save PDF$/ }).click();
  const normalizedPath = info.outputPath('mixed-alpha-normalized.pdf');
  await (await download).saveAs(normalizedPath);
  const normalized = nativeRuns(normalizedPath);
  expect(normalized).toHaveLength(before.length);
  for (const [index, run] of normalized.entries()) {
    expect(run.color).toEqual([...before[index].color.slice(0, 3), 102]);
    expect(run.fontHash).toBe(before[index].fontHash);
    expect(run.fontSize).toBeCloseTo(before[index].fontSize, 4);
    expect(run.matrix).toEqual(before[index].matrix);
  }
  const normalizedRevision = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(normalizedRevision + 1);
  const undoDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: /^Save PDF$/ }).click();
  const undonePath = info.outputPath('mixed-alpha-undone.pdf');
  await (await undoDownload).saveAs(undonePath);
  expect(appearance(nativeRuns(undonePath))).toEqual(appearance(before));

  const context = await page.context().browser()!.newContext({ baseURL: new URL(page.url()).origin, acceptDownloads: true });
  try {
    const fresh = await context.newPage();
    await fresh.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
    await openPdfTools(fresh, 'document');
    await uploadPdf(fresh, undonePath);
    await selectAllObjects(fresh);
    await fresh.locator('.oo-pdf-textbox[data-source-text*="MIXED ALPHA"]').first().click();
    await openLayers(fresh, 'Properties');
    const coldLayer = fresh.locator('.oo-pdf-layer-item.is-active').first();
    if (!await coldLayer.locator('.oo-pdf-layer-details').isVisible()) await coldLayer.locator('.oo-pdf-layer-row').click();
    await openPropertySection(coldLayer, 'Appearance');
    await expect(coldLayer.getByText('Opacity (mixed)', { exact: false })).toBeVisible();
    await expect(coldLayer.getByLabel('Opacity', { exact: true })).toHaveValue('0.4');
  } finally { await context.close(); }
});
