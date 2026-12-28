import { expect, test, type Locator, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { chooseInspectorOption, openDetails, openPdfTools, openPropertySection, uploadPdf, openLayers, selectAllObjects, selectPdfTool } from './util';

const CREATED_TEXT = 'Unabhaengige Pruefung: dieser Text ist bewusst lang und wird in mehrere Zeilen umbrochen.';
const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));

async function committed(page: Page, before: number) {
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(before + 1);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
}

async function openInspector(page: Page, target: Locator) {
  await target.click();
  await openLayers(page, 'Properties');
  const row = page.locator('.oo-pdf-layer-item.is-active').first();
  await expect(row).toBeVisible();
  if (!await row.locator('.oo-pdf-layer-details').isVisible()) await row.locator('.oo-pdf-layer-row').click();
  if (await row.getByRole('button', { name: 'Text', exact: true }).count()) await openPropertySection(row, 'Text');
  else await openPropertySection(row, 'Content');
  if (await row.getByRole('button', { name: 'Font', exact: true }).count()) await openPropertySection(row, 'Font');
  else await openPropertySection(row, 'Appearance');
  const geometry = row.locator('.oo-pdf-geometry-section');
  await openDetails(geometry);
  return { row, geometry };
}

async function numberValue(scope: Locator, label: string) {
  return Number(await scope.getByRole('group', { name: 'Position and size' })
    .getByLabel(label, { exact: true }).inputValue());
}

async function exportPdf(page: Page, path: string) {
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save PDF', exact: true }).click();
  await (await pending).saveAs(path);
}

function expectExportedFontSize(path: string, text: string, fontSize: number) {
  const report = JSON.parse(execFileSync(process.execPath,
    ['test/helpers/inspect-target-font-provenance.mjs', path, text], { encoding: 'utf8' }));
  expect(report.matches).toHaveLength(1);
  expect(String(report.matches[0].text).replace(/\s+/gu, '')).toBe(text.replace(/\s+/gu, ''));
  const glyphs = report.matches[0].children.filter((child: any) => String(child.text).trim());
  expect(glyphs.length).toBeGreaterThan(0);
  for (const glyph of glyphs) expect(glyph.fontSize).toBeCloseTo(fontSize, 4);
}

async function freshPage(page: Page, path: string) {
  const context = await page.context().browser()!.newContext({
    baseURL: test.info().project.use.baseURL, acceptDownloads: true,
  });
  const fresh = await context.newPage();
  await fresh.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(fresh, 'document');
  await uploadPdf(fresh, path);
  await selectAllObjects(fresh);
  return { context, fresh };
}

test('created text can fit its logical height without font scaling and persists through history and reopen', async ({ page }, info) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'text-basic.pdf');

  await selectPdfTool(page, 'Text');
  const sheet = await page.locator('.oo-pdf-sheet').first().boundingBox();
  expect(sheet).not.toBeNull();
  let before = await revision(page);
  await page.mouse.click(sheet!.x + 120, sheet!.y + 400);
  const editor = page.locator('.oo-pdf-object.type-text textarea').first();
  await expect(editor).toBeVisible();
  await editor.fill(CREATED_TEXT);
  await page.mouse.click(sheet!.x + 400, sheet!.y + 650);
  await committed(page, before);

  const created = page.locator('.oo-pdf-object.type-text').last();
  let inspector = await openInspector(page, created);
  // A clicked text box grows with its text; a set width wraps it.
  before = await revision(page);
  const widthField = inspector.geometry.getByLabel('Width', { exact: true });
  await widthField.fill('140');
  await widthField.press('Enter');
  await committed(page, before);
  // PDF-D1: made narrower the box grows with its lines; a height set lower afterwards stays, and the button offers the fit.
  const grownHeight = await numberValue(inspector.geometry, 'Height');
  await expect(inspector.row.getByRole('button', { name: 'Fit height to text', exact: true })).toHaveCount(0);
  before = await revision(page);
  const heightField = inspector.geometry.getByLabel('Height', { exact: true });
  await heightField.fill('26');
  await heightField.press('Enter');
  await committed(page, before);
  const initialHeight = await numberValue(inspector.geometry, 'Height');
  expect(grownHeight).toBeGreaterThan(initialHeight * 2);
  await expect(inspector.row.getByLabel('Rich text size', { exact: true })).toHaveValue('18');
  const fit = inspector.row.getByRole('button', { name: 'Fit height to text', exact: true });
  await expect(fit).toBeVisible();
  before = await revision(page);
  await fit.click();
  await committed(page, before);
  const fittedHeight = await numberValue(inspector.geometry, 'Height');
  expect(fittedHeight).toBeGreaterThan(initialHeight * 2);
  await expect(inspector.row.getByLabel('Rich text size', { exact: true })).toHaveValue('18');
  await expect(fit).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('created-after-fit.png') });

  before = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await committed(page, before);
  inspector = await openInspector(page, page.locator('.oo-pdf-object.type-text').last());
  expect(await numberValue(inspector.geometry, 'Height')).toBeCloseTo(initialHeight, 3);
  await expect(inspector.row.getByRole('button', { name: 'Fit height to text', exact: true })).toBeVisible();

  before = await revision(page);
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await committed(page, before);
  inspector = await openInspector(page, page.locator('.oo-pdf-object.type-text').last());
  expect(await numberValue(inspector.geometry, 'Height')).toBeCloseTo(fittedHeight, 3);
  await expect(inspector.row.getByLabel('Rich text size', { exact: true })).toHaveValue('18');

  const exported = info.outputPath('created-fit.pdf');
  await exportPdf(page, exported);
  expectExportedFontSize(exported, CREATED_TEXT, 18);
  const { context, fresh } = await freshPage(page, exported);
  try {
    const cold = fresh.locator(`.oo-pdf-textbox[data-source-text="${CREATED_TEXT}"]`);
    const coldInspector = await openInspector(fresh, cold);
    expect(await numberValue(coldInspector.geometry, 'Height')).toBeCloseTo(fittedHeight, 3);
    await expect(fresh.locator('.oo-pdf-inspector')
      .getByRole('button', { name: 'Fit height to text', exact: true })).toHaveCount(0);
    const coldExported = info.outputPath('created-fit-cold-reexport.pdf');
    await exportPdf(fresh, coldExported);
    expectExportedFontSize(coldExported, CREATED_TEXT, 18);
  } finally {
    await context.close();
  }
});

test('promoted native text fits at fixed font size while retaining Clip through export and reopen', async ({ page }, info) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'text-basic.pdf');
  await selectAllObjects(page);
  let inspector = await openInspector(page, page.locator('.oo-pdf-textbox[data-source-text="Hello World"]'));
  const initialHeight = await numberValue(inspector.geometry, 'Height');
  const width = inspector.geometry.getByRole('group', { name: 'Position and size' })
    .getByLabel('Width', { exact: true });
  let before = await revision(page);
  await width.fill('42');
  await width.press('Enter');
  await committed(page, before);
  // PDF-D1: narrower it grew with its lines. A height set lower stays, the text runs out of it.
  const height = inspector.geometry.getByRole('group', { name: 'Position and size' }).getByLabel('Height', { exact: true });
  expect(await numberValue(inspector.geometry, 'Height')).toBeGreaterThan(initialHeight * 1.5);
  before = await revision(page);
  await height.fill(String(initialHeight));
  await height.press('Enter');
  await committed(page, before);
  expect(await numberValue(inspector.geometry, 'Height')).toBeCloseTo(initialHeight, 1);
  await expect(inspector.row.getByLabel('Size', { exact: true })).toHaveValue('24');

  const overflow = inspector.row.getByRole('combobox', { name: 'Overflow', exact: true });
  before = await revision(page);
  await chooseInspectorOption(inspector.row, 'Overflow', 'Clip frame (keep text)');
  await committed(page, before);
  const fit = inspector.row.getByRole('button', { name: 'Fit height to text', exact: true });
  await expect(fit).toBeVisible();
  before = await revision(page);
  await fit.click();
  await committed(page, before);
  const fittedHeight = await numberValue(inspector.geometry, 'Height');
  expect(fittedHeight).toBeGreaterThan(initialHeight);
  await expect(inspector.row.getByLabel('Size', { exact: true })).toHaveValue('24');
  await expect(overflow).toHaveAttribute('data-value', 'clip');
  await page.screenshot({ path: info.outputPath('native-after-fit.png') });

  before = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await committed(page, before);
  inspector = await openInspector(page, page.locator('.oo-pdf-textbox[data-source-text="Hello World"]'));
  expect(await numberValue(inspector.geometry, 'Height')).toBeCloseTo(initialHeight, 3);
  await expect(inspector.row.getByRole('combobox', { name: 'Overflow', exact: true })).toHaveAttribute('data-value', 'clip');
  await expect(inspector.row.getByRole('button', { name: 'Fit height to text', exact: true })).toBeVisible();

  before = await revision(page);
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await committed(page, before);
  inspector = await openInspector(page, page.locator('.oo-pdf-textbox[data-source-text="Hello World"]'));
  expect(await numberValue(inspector.geometry, 'Height')).toBeCloseTo(fittedHeight, 3);
  await expect(inspector.row.getByLabel('Size', { exact: true })).toHaveValue('24');
  await expect(inspector.row.getByRole('combobox', { name: 'Overflow', exact: true })).toHaveAttribute('data-value', 'clip');

  const exported = info.outputPath('native-fit.pdf');
  await exportPdf(page, exported);
  expectExportedFontSize(exported, 'Hello World', 24);
  const { context, fresh } = await freshPage(page, exported);
  try {
    const coldInspector = await openInspector(fresh,
      fresh.locator('.oo-pdf-textbox[data-source-text="Hello World"]'));
    expect(await numberValue(coldInspector.geometry, 'Height')).toBeCloseTo(fittedHeight, 3);
    await expect(coldInspector.row.getByLabel('Size', { exact: true })).toHaveValue('24');
    await expect(coldInspector.row.getByRole('combobox', { name: 'Overflow', exact: true })).toHaveAttribute('data-value', 'clip');
    await expect(coldInspector.row.getByRole('button', { name: 'Fit height to text', exact: true })).toHaveCount(0);
  } finally {
    await context.close();
  }
});
