import { expect, test, type Locator, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { openDetails, openLayers, openPdfTools, selectAllObjects, selectPdfTool, uploadFontThroughPicker, uploadPdf, MISSING_PRIVATE_PDF, privatePdf, privateText } from './util';

const EXISTING_TEXT = 'PREFIX DECORATED SUFFIX';
const CREATED_TEXT = 'CREATED UNDERLINE AND STRIKE';
const TYPE3_BOOKLET = privatePdf('type3-booklet');
const LIBERATION_SANS = resolve('tools/vendor/pdf-runtime/standard_fonts/LiberationSans-Regular.ttf');
const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));

async function committed(page: Page, before: number) {
  await expect.poll(() => revision(page), { timeout: 45_000 }).toBe(before + 1);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);
  const status = await page.locator('.oo-pdf-viewport').getAttribute('data-pdf-session-status');
  if (status !== 'open') {
    const diagnostic = await page.evaluate(() => {
      const plain = (value: any, depth = 0): any => !value || depth > 3 ? value
        : Object.fromEntries(Object.getOwnPropertyNames(value).map(key => {
          try { return [key, typeof value[key] === 'object' ? plain(value[key], depth + 1) : value[key]]; }
          catch { return [key, '[unreadable]']; }
        }));
      return {
        status: (window as any).__fernworkPdfSession?.status,
        error: plain((window as any).__fernworkLastLivePdfError),
        transition: plain((window as any).__fernworkLastLivePdfUiTransitionError),
        recovery: plain((window as any).__fernworkPdfRecovery),
        transaction: plain((window as any).__fernworkLastLivePdfTransaction),
      };
    });
    throw new Error(`PDF session became ${status}: ${JSON.stringify(diagnostic)}`);
  }
}

async function fixture(path: string) {
  const document = await PDFDocument.create();
  const sheet = document.addPage([612, 792]);
  const font = await document.embedFont(StandardFonts.Helvetica);
  sheet.drawText(EXISTING_TEXT, { x: 72, y: 640, size: 20, font, color: rgb(0.1, 0.2, 0.3) });
  writeFileSync(path, await document.save({ useObjectStreams: false }));
}

async function exportPdf(page: Page, path: string) {
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save PDF', exact: true }).click();
  await (await pending).saveAs(path);
  execFileSync('qpdf', ['--check', path]);
  execFileSync('pdfinfo', [path]);
  execFileSync('pdftotext', [path, '-']);
  return path;
}

function inspect(path: string, text: string) {
  const report = JSON.parse(execFileSync(process.execPath,
    ['test/helpers/inspect-target-font-provenance.mjs', path, text], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }));
  expect(report.matches).toHaveLength(1);
  return report.matches[0];
}

function rasterHash(path: string, prefix: string) {
  execFileSync('mutool', ['draw', '-q', '-r', '144', '-o', `${prefix}.png`, path, '1']);
  return createHash('sha256').update(readFileSync(`${prefix}.png`)).digest('hex');
}

function pdfText(path: string) {
  return execFileSync('pdftotext', [path, '-'], { encoding: 'utf8' });
}

async function inspectorFor(page: Page, target: Locator, text: string) {
  await target.scrollIntoViewIfNeeded();
  if (await target.getAttribute('aria-pressed') !== 'true') await target.click();
  await openLayers(page, 'Properties');
  const row = page.locator('.oo-pdf-layer-item.is-active').first();
  if (!await row.locator('.oo-pdf-layer-details').isVisible()) await row.locator('.oo-pdf-layer-row').click();
  await expect(row.getByRole('textbox', { name: 'Rich text', exact: true })).toHaveValue(text);
  return row;
}

async function selectRange(page: Page, start: number, end: number) {
  const editor = page.getByRole('textbox', { name: 'Rich text', exact: true });
  await editor.focus();
  await editor.press('Control+Home');
  for (let index = 0; index < start; index += 1) await editor.press('ArrowRight');
  for (let index = start; index < end; index += 1) await editor.press('Shift+ArrowRight');
  await expect(editor).toHaveJSProperty('selectionStart', start);
  await expect(editor).toHaveJSProperty('selectionEnd', end);
  return editor;
}

function expectDecorationGeometry(frame: any, { rotated = false, lines = 1,
  color = [26, 51, 77, 255], compareBaseline = true } = {}) {
  expect(frame.decorations).toHaveLength(lines * 2);
  const underlines = frame.decorations.filter((item: any) => item.kind === 'underline');
  const strikes = frame.decorations.filter((item: any) => item.kind === 'strike');
  expect(underlines).toHaveLength(lines);
  expect(strikes).toHaveLength(lines);
  const underline = underlines[0];
  const strike = strikes[0];
  expect(underline).toBeTruthy();
  expect(strike).toBeTruthy();
  for (const decoration of frame.decorations) {
    expect(decoration.color).toEqual(color);
    const [first, second, , fourth] = decoration.quad;
    const along = Math.hypot(second[0] - first[0], second[1] - first[1]);
    const thick = Math.hypot(fourth[0] - first[0], fourth[1] - first[1]);
    expect(along).toBeGreaterThan(thick * 10);
    if (rotated) expect(Math.abs(second[1] - first[1])).toBeGreaterThan(Math.abs(second[0] - first[0]) * 10);
    else expect(Math.abs(second[0] - first[0])).toBeGreaterThan(Math.abs(second[1] - first[1]) * 10);
  }
  if (!rotated && compareBaseline) {
    const firstDecoratedGlyph = frame.children[7];
    const centerY = (quad: number[][]) => quad.reduce((sum, point) => sum + point[1], 0) / quad.length;
    expect(centerY(underline.quad)).toBeLessThan(firstDecoratedGlyph.origin[1]);
    expect(centerY(strike.quad)).toBeGreaterThan(firstDecoratedGlyph.origin[1]);
  }
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
});

test('created text exports underline and strikethrough as native page paths', async ({ page }, info) => {
  test.setTimeout(150_000);
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'text-basic.pdf');
  await selectPdfTool(page, 'Text');
  const sheet = (await page.locator('.oo-pdf-sheet').first().boundingBox())!;
  let before = await revision(page);
  await page.mouse.click(sheet.x + 150, sheet.y + 390);
  const editor = page.locator('.oo-pdf-object.type-text textarea').first();
  await expect(editor).toBeVisible();
  await editor.fill(CREATED_TEXT);
  await editor.press('Escape');
  await committed(page, before);

  const created = page.locator('.oo-pdf-object.type-text').last();
  await inspectorFor(page, created, CREATED_TEXT);
  const richEditor = await selectRange(page, 0, CREATED_TEXT.length);
  await page.getByRole('button', { name: 'Underline', exact: true }).click();
  await page.getByRole('button', { name: 'Strikethrough', exact: true }).click();
  before = await revision(page);
  await richEditor.press('Control+Enter');
  await committed(page, before);
  const decorated = await exportPdf(page, info.outputPath('created-decorated.pdf'));
  const frame = inspect(decorated, CREATED_TEXT);
  expectDecorationGeometry(frame, { lines: 1, color: [17, 17, 17, 255], compareBaseline: false });
  expect(rasterHash(decorated, info.outputPath('created-decorated')))
    .not.toBe(rasterHash(resolve('test/fixtures/text-basic.pdf'), info.outputPath('created-source')));
});

test('embedded-font rich text exports decoration paths from the complex writer', async ({ page }, info) => {
  test.setTimeout(150_000);
  const source = info.outputPath('complex-source.pdf');
  await fixture(source);
  await openPdfTools(page, 'document');
  await uploadPdf(page, source);
  await selectAllObjects(page);
  const target = page.locator(`.oo-pdf-textbox[data-source-text="${EXISTING_TEXT}"]`);
  const legacy = await inspectorFor(page, target, EXISTING_TEXT);
  await uploadFontThroughPicker(legacy, LIBERATION_SANS);
  let before = await revision(page);
  const opacity = page.getByLabel('Opacity', { exact: true });
  before = await revision(page);
  await opacity.focus();
  await opacity.press('Home');
  for (let step = 0; step < 5; step += 1) await opacity.press('PageUp');
  await expect(opacity).toHaveValue('0.5');
  await opacity.press('Tab');
  await committed(page, before);
  const richEditor = await selectRange(page, 7, 16);
  await page.getByRole('button', { name: 'Underline', exact: true }).click();
  await page.getByRole('button', { name: 'Strikethrough', exact: true }).click();
  before = await revision(page);
  await richEditor.press('Control+Enter');
  await committed(page, before);
  expectDecorationGeometry(inspect(await exportPdf(page,
    info.outputPath('complex-decorated.pdf')), EXISTING_TEXT), { color: [26, 51, 77, 128] });
});

test('edited existing text keeps decorations through history, 90 degree rotation and cold reopen', async ({ page, browser }, info) => {
  test.setTimeout(210_000);
  const source = info.outputPath('existing-source.pdf');
  await fixture(source);
  await openPdfTools(page, 'document');
  await uploadPdf(page, source);
  await selectAllObjects(page);
  const target = page.locator(`.oo-pdf-textbox[data-source-text="${EXISTING_TEXT}"]`);
  await inspectorFor(page, target, EXISTING_TEXT);
  const richEditor = await selectRange(page, 7, 16);
  await richEditor.press('Control+u');
  await page.getByRole('button', { name: 'Strikethrough', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Underline', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: 'Strikethrough', exact: true })).toHaveAttribute('aria-pressed', 'true');
  let before = await revision(page);
  await richEditor.press('Control+Enter');
  await committed(page, before);
  const decorated = await exportPdf(page, info.outputPath('existing-decorated.pdf'));
  expectDecorationGeometry(inspect(decorated, EXISTING_TEXT));
  const decoratedRaster = rasterHash(decorated, info.outputPath('existing-decorated'));

  before = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await committed(page, before);
  const undone = await exportPdf(page, info.outputPath('existing-undone.pdf'));
  const undoneReport = JSON.parse(execFileSync(process.execPath,
    ['test/helpers/inspect-target-font-provenance.mjs', undone, EXISTING_TEXT], { encoding: 'utf8' }));
  expect(undoneReport.matches).toHaveLength(0);
  expect(rasterHash(undone, info.outputPath('existing-undone'))).not.toBe(decoratedRaster);

  before = await revision(page);
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await committed(page, before);
  await inspectorFor(page, page.locator(`.oo-pdf-textbox[data-source-text="${EXISTING_TEXT}"], .oo-pdf-textbox[data-current-text="${EXISTING_TEXT}"]`).first(), EXISTING_TEXT);
  const section = page.locator('.oo-pdf-geometry-section');
  await openDetails(section);
  const geometry = section.getByRole('group', { name: 'Position and size' });
  before = await revision(page);
  await geometry.getByLabel('Angle (°)', { exact: true }).fill('90');
  await geometry.getByLabel('Angle (°)', { exact: true }).press('Enter');
  await committed(page, before);
  const rotated = await exportPdf(page, info.outputPath('existing-rotated.pdf'));
  expectDecorationGeometry(inspect(rotated, EXISTING_TEXT), { rotated: true });

  const fresh = await browser.newPage();
  try {
    await fresh.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
    await openPdfTools(fresh, 'document');
    await uploadPdf(fresh, rotated);
    await selectAllObjects(fresh);
    await inspectorFor(fresh, fresh.locator(`.oo-pdf-textbox[data-source-text="${EXISTING_TEXT}"]`), EXISTING_TEXT);
    await selectRange(fresh, 7, 16);
    await expect(fresh.getByRole('button', { name: 'Underline', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(fresh.getByRole('button', { name: 'Strikethrough', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await selectRange(fresh, 0, 6);
    await expect(fresh.getByRole('button', { name: 'Underline', exact: true })).toHaveAttribute('aria-pressed', 'false');
    await expect(fresh.getByRole('button', { name: 'Strikethrough', exact: true })).toHaveAttribute('aria-pressed', 'false');
  } finally { await fresh.close(); }
});

test('Type 3 booklet Type 3 text substitutes its editable face for underline in one undo step', async ({ page }, info) => {
  test.skip(!existsSync(TYPE3_BOOKLET), MISSING_PRIVATE_PDF);
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openPdfTools(page, 'document');
  await uploadPdf(page, TYPE3_BOOKLET);
  await selectAllObjects(page);
  const target = page.locator(`.oo-pdf-textbox[data-source-text="${privateText('type3-booklet', 'heading')}"]`).first();
  await expect(target).toBeVisible({ timeout: 60_000 });
  await target.click();
  const inspector = await openLayers(page, 'Properties');
  const underline = inspector.getByRole('checkbox', { name: 'Underline', exact: true });
  const strike = inspector.getByRole('checkbox', { name: 'Strikethrough', exact: true });
  await expect(underline).toBeVisible();
  await expect(strike).toBeVisible();
  await expect(underline).toBeEnabled();
  await expect(strike).toBeEnabled();

  const baseline = await exportPdf(page, info.outputPath('type3-booklet-baseline.pdf'));
  const baselineText = pdfText(baseline);
  const baselineRaster = rasterHash(baseline, info.outputPath('type3-booklet-baseline'));
  const before = await revision(page);
  await underline.click();
  await committed(page, before);
  await expect(page.getByText(/edited text uses the full .*same family/i)).toBeVisible();

  const decorated = await exportPdf(page, info.outputPath('type3-booklet-underlined.pdf'));
  expect(pdfText(decorated)).toBe(baselineText);
  const frame = inspect(decorated, privateText('type3-booklet', 'heading'));
  const underlines = frame.decorations.filter((item: any) => item.kind === 'underline');
  expect(underlines.length).toBeGreaterThan(0);
  expect(frame.decorations.filter((item: any) => item.kind === 'strike')).toHaveLength(0);
  const underlineCenterY = underlines[0].quad.reduce((sum: number, point: number[]) => sum + point[1], 0) / 4;
  expect(underlineCenterY).toBeLessThan(frame.children[0].origin[1]);

  const decoratedRevision = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await committed(page, decoratedRevision);
  const undone = await exportPdf(page, info.outputPath('type3-booklet-undone.pdf'));
  expect(pdfText(undone)).toBe(baselineText);
  expect(rasterHash(undone, info.outputPath('type3-booklet-undone'))).toBe(baselineRaster);
});
