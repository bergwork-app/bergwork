import { test, expect, Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { openLayers, openPdfTools, uploadPdf, selectAllObjects } from './util';

const TEXT = 'BASE14 CHARACTER TEST';
const revision = (page: Page) => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0);

async function nextRevision(page: Page, before: number) {
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(before + 1);
  await expect(page.locator('.oo-rich-text-inspector[aria-busy="true"]')).toHaveCount(0);
  await expect(page.getByText('Editing is paused because the recovery state could not be updated.', { exact: false })).toHaveCount(0);
}

async function save(page: Page, path: string) {
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: /^Save PDF$/ }).click();
  await (await download).saveAs(path);
  execFileSync('qpdf', ['--check', path]);
  return path;
}

function raster(path: string, prefix: string) {
  execFileSync('pdftocairo', ['-f', '1', '-l', '1', '-png', '-singlefile', '-r', '144', path, prefix]);
  return createHash('sha256').update(readFileSync(`${prefix}.png`)).digest('hex');
}

async function selectOriginal(page: Page) {
  await selectAllObjects(page);
  const target = page.locator(`.oo-pdf-textbox[data-source-text="${TEXT}"]`);
  await expect(target).toHaveCount(1, { timeout: 30_000 });
  await target.click();
  await openLayers(page, 'Properties');
  const row = page.locator('.oo-pdf-layer-item.is-active');
  if (!await row.locator('.oo-pdf-layer-details').isVisible()) await row.locator('.oo-pdf-layer-row').click();
  await expect(row.getByRole('textbox', { name: 'Rich text', exact: true })).toHaveValue(TEXT);
  await expect(row.getByRole('button', { name: /Import embedded .*font for reuse/i })).toHaveCount(0);
  await expect(row.getByLabel('Upload font file')).toHaveCount(1);
  const picker = row.getByRole('combobox', { name: 'Font', exact: true });
  await picker.click();
  await expect(page.getByRole('listbox', { name: 'Font' }).getByRole('button', { name: 'Upload font file…', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  const reflow = row.getByRole('checkbox', { name: 'Wrap text in a box' });
  if (await reflow.isChecked()) await expect(reflow).toBeDisabled();
  else await expect(reflow).toBeEnabled();
  return row;
}

async function selectRange(page: Page, start: number, end: number) {
  const editor = page.getByRole('textbox', { name: 'Rich text', exact: true });
  await editor.evaluate((element, range) => {
    const textarea = element as HTMLTextAreaElement;
    textarea.focus();
    textarea.setSelectionRange(range.start, range.end);
    textarea.dispatchEvent(new Event('select', { bubbles: true }));
  }, { start, end });
  return editor;
}

function inspect(path: string) {
  const summary = JSON.parse(execFileSync(process.execPath, [
    'test/helpers/inspect-base14-rich-text.mjs', path, TEXT,
  ], { encoding: 'utf8' }));
  const native = JSON.parse(execFileSync(process.execPath, [
    'test/helpers/inspect-target-font-provenance.mjs', path, TEXT,
  ], { encoding: 'utf8' }));
  expect(native.matches).toHaveLength(1);
  return { ...summary, bounds: native.matches[0].bounds,
    glyphs: summary.glyphs };
}

function inspectOriginalText(path: string) {
  const native = JSON.parse(execFileSync(process.execPath, [
    'test/helpers/inspect-target-font-provenance.mjs', path, TEXT,
  ], { encoding: 'utf8' }));
  expect(native.matches).toHaveLength(0);
  const matches = native.topLevelTexts.filter((item: any) => item.text === TEXT);
  expect(matches).toHaveLength(1);
  return matches[0];
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
});

test.afterEach(async ({ page }, info) => {
  if (info.status === info.expectedStatus || page.isClosed()) return;
  const diagnostic = await page.evaluate(() => ({
    finalizationError: (window as any).__fernworkLastLivePdfUiTransitionError,
    recovery: (window as any).__fernworkPdfRecovery,
    session: (window as any).__fernworkPdfSession,
  }));
  await info.attach('native-commit-diagnostic', {
    body: JSON.stringify(diagnostic, null, 2), contentType: 'application/json',
  });
});

test('verified original Base14 text supports exact range formatting, history and a second fresh edit', async ({ page }, info) => {
  test.setTimeout(180_000);
  const source = info.outputPath('source.pdf');
  const document = await PDFDocument.create();
  const sheet = document.addPage([612, 792]);
  const sourceFont = await document.embedFont(StandardFonts.Helvetica);
  sheet.drawText(TEXT, {
    x: 72, y: 640, size: 18,
    font: sourceFont,
    color: rgb(0, 0, 0),
  });
  writeFileSync(source, await document.save({ useObjectStreams: false }));
  const sourceRaster = raster(source, info.outputPath('source'));
  const expectedPrefixOrigins = Array.from({ length: 7 }, (_, index) => [
    72 + sourceFont.widthOfTextAtSize(TEXT.slice(0, index), 18), 640,
  ]);

  await openPdfTools(page, 'document');
  await uploadPdf(page, source);
  await selectOriginal(page);
  await selectRange(page, 7, 16); // CHARACTER only.
  await expect(page.getByRole('button', { name: 'Bold', exact: true })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Italic', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Bold', exact: true }).click();
  await page.getByRole('button', { name: 'Italic', exact: true }).click();
  await page.getByLabel('Rich text size', { exact: true }).fill('26');
  await page.getByLabel('Rich text size', { exact: true }).press('Enter');
  await page.getByLabel('Rich text color', { exact: true }).fill('#c02030');
  const before = await revision(page);
  await page.getByRole('textbox', { name: 'Rich text', exact: true }).press('Control+Enter');
  await nextRevision(page, before);
  const styled = await save(page, info.outputPath('styled.pdf'));
  const styledInspection = inspect(styled);
  const styledRaster = raster(styled, info.outputPath('styled'));
  expect(styledInspection.text).toBe(TEXT);
  expect(styledInspection.runs).toEqual([
    expect.objectContaining({ text: 'BASE14 ', baseFont: 'Helvetica', fontSize: 18, color: '#000000ff' }),
    expect.objectContaining({ text: 'CHARACTER', baseFont: 'Helvetica-BoldOblique', fontSize: 26, color: '#c02030ff' }),
    expect.objectContaining({ text: ' TEST', baseFont: 'Helvetica', fontSize: 18, color: '#000000ff' }),
  ]);
  expect(styledInspection.glyphs.map((glyph: any) => glyph.text).join('')).toBe(TEXT);
  expect(styledInspection.bounds.right).toBeGreaterThan(styledInspection.bounds.left);
  expect(styledInspection.bounds.top).toBeGreaterThan(styledInspection.bounds.bottom);
  expect(styledInspection.glyphs.slice(0, 7)).toHaveLength(7);
  for (const [index, glyph] of styledInspection.glyphs.slice(0, 7).entries()) {
    expect(glyph.baseFont).toBe('Helvetica');
    expect(glyph.fontSize).toBeCloseTo(18, 4);
    expect(glyph.origin[0]).toBeCloseTo(expectedPrefixOrigins[index][0], 3);
    expect(glyph.origin[1]).toBeCloseTo(expectedPrefixOrigins[index][1], 3);
  }

  let current = await revision(page);
  await page.getByRole('textbox', { name: 'Rich text', exact: true }).focus();
  await page.getByRole('textbox', { name: 'Rich text', exact: true }).press('Control+z');
  await nextRevision(page, current);
  const undonePath = await save(page, info.outputPath('undone.pdf'));
  const undone = inspectOriginalText(undonePath);
  expect(undone).toEqual(expect.objectContaining({
    text: TEXT, baseFont: 'Helvetica', color: [0, 0, 0, 255],
  }));
  expect(undone.fontSize).toBeCloseTo(18, 4);
  expect(undone.origin[0]).toBeCloseTo(72, 3);
  expect(undone.origin[1]).toBeCloseTo(640, 3);
  expect(raster(undonePath, info.outputPath('undone'))).toBe(sourceRaster);
  current = await revision(page);
  await page.getByRole('textbox', { name: 'Rich text', exact: true }).press('Control+Shift+z');
  await nextRevision(page, current);
  const redone = await save(page, info.outputPath('redone.pdf'));
  expect(inspect(redone).runs).toEqual(styledInspection.runs);
  expect(raster(redone, info.outputPath('redone'))).toBe(styledRaster);

  const context = await page.context().browser()!.newContext({
    baseURL: new URL(page.url()).origin, acceptDownloads: true,
  });
  try {
    const fresh = await context.newPage();
    await fresh.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
    await openPdfTools(fresh, 'document');
    await uploadPdf(fresh, redone);
    await selectOriginal(fresh);
    const freshBaseline = await save(fresh, info.outputPath('fresh-baseline.pdf'));
    expect(raster(freshBaseline, info.outputPath('fresh-baseline'))).toBe(styledRaster);
    await selectRange(fresh, 17, 21); // TEST only.
    await fresh.getByLabel('Rich text color', { exact: true }).fill('#2050c0');
    current = await revision(fresh);
    await fresh.getByRole('textbox', { name: 'Rich text', exact: true }).press('Control+Enter');
    await nextRevision(fresh, current);
    const second = inspect(await save(fresh, info.outputPath('fresh-second-edit.pdf')));
    expect(second.text).toBe(TEXT);
    // The untouched runs keep face, size, colour and place. Their origin is compared to 1/1000 pt: rewriting the line
    // moves the baseline by float noise (639.9999957 -> 639.9999962 pt), which no one sees.
    const place = (run: any) => ({ ...run, origin: run.origin.map((value: number) => Math.round(value * 1000) / 1000) });
    expect(second.runs.map(place)).toEqual([
      place(styledInspection.runs[0]), place(styledInspection.runs[1]),
      expect.objectContaining({ text: ' ', baseFont: 'Helvetica', fontSize: 18, color: '#000000ff' }),
      expect.objectContaining({ text: 'TEST', baseFont: 'Helvetica', fontSize: 18, color: '#2050c0ff' }),
    ]);
  } finally {
    await context.close();
  }
});
