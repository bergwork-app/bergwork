import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { createAdvanceMeasurer, subsetTrueTypeFont } from '../../../../packages/pdf-editor/src/pdf-editor/ocr/truetype-subset.js';
import { chooseFont, clickAndDownload, openLayers, openPdfTools, openPropertySection, selectAllObjects, uploadFontThroughPicker, uploadPdf } from './util';

test.use({ viewport: { width: 1440, height: 900 } });

const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
const historyDepth = (page: Page) => page.evaluate(
  () => Number((window as any).__fernworkDebugLog?.snapshot?.()?.pdf?.history?.past ?? 0),
);

async function waitForCommit(page: Page, before: number) {
  await expect.poll(() => revision(page), { timeout: 60_000 }).toBeGreaterThan(before);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
}

async function chooseLibraryFont(page: Page, needle: string, value: string) {
  await selectAllObjects(page);
  const object = page.locator(`.oo-pdf-textbox[data-source-text*="${needle}"]`).first();
  await expect(object).toBeAttached({ timeout: 30_000 });
  await object.click();
  await openLayers(page, 'Properties');
  const details = page.locator('.oo-pdf-layer-item.is-active .oo-pdf-layer-details').first();
  await expect(details).toBeVisible();
  await openPropertySection(details, 'Text');
  const richText = details.getByLabel('Rich text', { exact: true });
  await openPropertySection(details, 'Font');
  const select = details.getByRole('combobox', { name: 'Font', exact: true });
  const before = await revision(page);
  if (await richText.count()) {
    await richText.focus();
    await richText.press('Control+a');
  }
  await select.click();
  const picker = page.getByRole('listbox', { name: 'Font' });
  const groupLabels = await picker.getByRole('group').evaluateAll(groups => groups.map(group => group.getAttribute('aria-label')));
  expect(groupLabels).toEqual(expect.arrayContaining(['Standard PDF fonts', 'Fits Office fonts', 'Library']));
  if (groupLabels.includes('This PDF')) expect(groupLabels[0]).toBe('This PDF');
  const selectedFamily = value === 'lib:montserrat' ? 'Montserrat' : 'EB Garamond';
  await picker.getByRole('searchbox', { name: 'Search fonts' }).fill(value === 'lib:montserrat' ? 'mont' : selectedFamily);
  await picker.getByRole('option', { name: selectedFamily, exact: true }).click();
  if (await richText.count()) {
    await expect(select).toHaveAttribute('data-value', selectedFamily, { timeout: 60_000 });
    await richText.press('Control+Enter');
  }
  await waitForCommit(page, before);
  const diagnostic = await page.evaluate(() => ({
    transition: (window as any).__fernworkLastLivePdfUiTransitionError || null,
    session: (window as any).__fernworkPdfSession || null,
  }));
  if (diagnostic.transition) {
    await test.info().attach('font-library-transition-error', {
      contentType: 'application/json',
      body: JSON.stringify(diagnostic, null, 2),
    });
  }
  expect(diagnostic.transition).toBeNull();
}

async function selectRichText(page: Page, text: string) {
  await selectAllObjects(page);
  const object = page.locator(`.oo-pdf-textbox[data-source-text="${text}"], .oo-pdf-textbox[data-current-text="${text}"]`).first();
  await expect(object).toBeVisible({ timeout: 30_000 });
  await object.click();
  await openLayers(page, 'Properties');
  const details = page.locator('.oo-pdf-layer-item.is-active .oo-pdf-layer-details').first();
  await openPropertySection(details, 'Text');
  const editor = details.getByLabel('Rich text', { exact: true });
  await expect(editor).toHaveValue(text);
  return { details, editor };
}

test('Montserrat Bold and EB Garamond Italic embed and preserve German text', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const fixture = testInfo.outputPath('font-library-source.pdf');
  const document = await PDFDocument.create();
  const sheet = document.addPage([612, 792]);
  const bold = await document.embedFont(StandardFonts.HelveticaBold);
  const italic = await document.embedFont(StandardFonts.TimesRomanItalic);
  sheet.drawText('Montserrat Bold: Ä Ö Ü ä ö ü ß €', { x: 60, y: 650, size: 20, font: bold });
  sheet.drawText('EB Garamond Italic: „Grüße“ für Öl €', { x: 60, y: 600, size: 20, font: italic });
  writeFileSync(fixture, await document.save({ useObjectStreams: false }));

  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.status || ''),
    { timeout: 30_000 }).toBe('open');

  await chooseLibraryFont(page, 'Montserrat Bold', 'lib:montserrat');
  await chooseLibraryFont(page, 'EB Garamond Italic', 'lib:eb-garamond');

  const exported = await clickAndDownload(page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'font-library-selection');
  const fonts = execFileSync('pdffonts', [exported.path], { encoding: 'utf8' });
  expect(fonts).toMatch(/Montserrat-Bold/u);
  expect(fonts).toMatch(/EBGaramond-Italic/u);
  const text = execFileSync('pdftotext', [exported.path, '-'], { encoding: 'utf8' });
  expect(text).toContain('Montserrat Bold: Ä Ö Ü ä ö ü ß €');
  expect(text).toContain('EB Garamond Italic: „Grüße“ für Öl €');
  expect(execFileSync('qpdf', ['--check', exported.path], { encoding: 'utf8' })).toMatch(/No syntax or stream encoding errors found/u);
});

test('Base14 rich text chooses Montserrat, uses its bold face, and undoes both changes to Helvetica', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const text = 'BASE14 MONTSERRAT HISTORY';
  const fixture = testInfo.outputPath('base14-montserrat-source.pdf');
  const document = await PDFDocument.create();
  const sheet = document.addPage([612, 792]);
  sheet.drawText(text, { x: 60, y: 650, size: 20, font: await document.embedFont(StandardFonts.Helvetica) });
  writeFileSync(fixture, await document.save({ useObjectStreams: false }));

  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.status || ''),
    { timeout: 30_000 }).toBe('open');

  let { details, editor } = await selectRichText(page, text);
  await openPropertySection(details, 'Font');
  const font = details.getByRole('combobox', { name: 'Font', exact: true });
  const initialDepth = await historyDepth(page);
  await editor.focus();
  await editor.press('Control+a');
  let before = await revision(page);
  await font.click();
  const picker = page.getByRole('listbox', { name: 'Font' });
  await picker.getByRole('searchbox', { name: 'Search fonts' }).fill('mont');
  await picker.getByRole('option', { name: 'Montserrat', exact: true }).click();
  await expect(font).toHaveAttribute('data-value', 'Montserrat', { timeout: 60_000 });
  await expect(details.getByRole('button', { name: 'Bold', exact: true })).toBeEnabled();
  await editor.press('Control+Enter');
  await waitForCommit(page, before);
  await expect.poll(() => historyDepth(page)).toBe(initialDepth + 1);

  ({ details, editor } = await selectRichText(page, text));
  await editor.focus();
  await editor.press('Control+a');
  before = await revision(page);
  await details.getByRole('button', { name: 'Bold', exact: true }).click();
  await editor.press('Control+Enter');
  await waitForCommit(page, before);
  await expect.poll(() => historyDepth(page)).toBe(initialDepth + 2);

  const boldExport = await clickAndDownload(page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'base14-montserrat-bold');
  expect(execFileSync('pdffonts', [boldExport.path], { encoding: 'utf8' })).toMatch(/Montserrat-Bold/u);
  expect(execFileSync('pdftotext', [boldExport.path, '-'], { encoding: 'utf8' })).toContain(text);

  for (const expectedDepth of [initialDepth + 1, initialDepth]) {
    before = await revision(page);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await waitForCommit(page, before);
    await expect.poll(() => historyDepth(page)).toBe(expectedDepth);
  }
  ({ details } = await selectRichText(page, text));
  await openPropertySection(details, 'Font');
  await expect(details.getByRole('combobox', { name: 'Font', exact: true })).toHaveAttribute('data-value', 'Helvetica');
  const restored = await clickAndDownload(page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'base14-montserrat-restored');
  expect(execFileSync('pdffonts', [restored.path], { encoding: 'utf8' })).toMatch(/Helvetica/u);
  expect(execFileSync('pdftotext', [restored.path, '-'], { encoding: 'utf8' })).toContain(text);
});

test('font picker upload action registers and applies an uploaded face for export', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const text = 'PICKER UPLOAD FONT';
  const fixture = testInfo.outputPath('picker-upload-source.pdf');
  const document = await PDFDocument.create();
  document.addPage([420, 300]).drawText(text, {
    x: 60, y: 210, size: 20, font: await document.embedFont(StandardFonts.Helvetica),
  });
  writeFileSync(fixture, await document.save({ useObjectStreams: false }));
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);
  const { details } = await selectRichText(page, text);
  const uploaded = join(process.cwd(), 'tools/vendor/pdf-runtime/standard_fonts/LiberationSans-Regular.ttf');
  await uploadFontThroughPicker(details, uploaded);
  await expect(details.getByRole('combobox', { name: 'Font', exact: true }))
    .toHaveAttribute('data-value', 'Liberation Sans');
  const exported = await clickAndDownload(page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'picker-upload-font');
  expect(execFileSync('pdffonts', [exported.path], { encoding: 'utf8' })).toMatch(/LiberationSans/u);
  expect(execFileSync('pdftotext', [exported.path, '-'], { encoding: 'utf8' })).toContain(text);
});

async function namedSubsetFixture(path: string) {
  const document = await PDFDocument.create();
  const sheet = document.addPage([520, 320]);
  const context = document.context;
  const makeFont = (name: string, sourcePath: string, sourceText: string, italic = false) => {
    const full = new Uint8Array(readFileSync(sourcePath));
    const program = subsetTrueTypeFont(full, [...sourceText].map(char => char.codePointAt(0)!)).bytes;
    const measure = createAdvanceMeasurer(program);
    const fontFile = context.flateStream(program, { Length1: program.byteLength });
    const descriptor = context.obj({
      Type: 'FontDescriptor', FontName: name, Flags: italic ? 96 : 32,
      FontBBox: [-700, -400, 2100, 1200], ItalicAngle: italic ? -12 : 0,
      Ascent: 1000, Descent: -400, CapHeight: 700, StemV: 80,
      FontFile2: context.register(fontFile),
    });
    return context.register(context.obj({
      Type: 'Font', Subtype: 'TrueType', BaseFont: name, Encoding: 'WinAnsiEncoding',
      FirstChar: 32, LastChar: 126,
      Widths: Array.from({ length: 95 }, (_, index) => Math.round(measure(String.fromCharCode(32 + index)) * 1000)),
      FontDescriptor: context.register(descriptor),
    }));
  };
  const georgia = 'Georgia body';
  const garamond = 'Garamond body';
  const f1 = makeFont('AAAAAA+Georgia', join(process.cwd(), 'tools/vendor/pdf-tools/fallback-fonts/latin/Gelasio-Regular.ttf'), georgia);
  const f2 = makeFont('BBBBBB+Garamond-Italic', join(process.cwd(), 'tools/vendor/pdf-tools/fallback-fonts/latin/EBGaramond-Italic.ttf'), garamond, true);
  sheet.node.set(PDFName.of('Resources'), context.obj({ Font: { F1: f1, F2: f2 } }));
  sheet.node.set(PDFName.of('Contents'), context.register(context.flateStream(
    `BT /F1 22 Tf 60 220 Td (${georgia}) Tj ET BT /F2 22 Tf 60 160 Td (${garamond}) Tj ET`,
  )));
  writeFileSync(path, await document.save({ useObjectStreams: false }));
}

async function appendMissingGlyph(page: Page, source: string) {
  await selectAllObjects(page);
  const object = page.locator(`.oo-pdf-textbox[data-source-text*="${source}"]`).first();
  await expect(object).toBeAttached({ timeout: 30_000 });
  await object.dblclick();
  const editor = object.locator('textarea');
  await expect(editor).toBeVisible();
  const before = await revision(page);
  await editor.press('End');
  await editor.type(' ä');
  await editor.press('Control+Enter');
  await waitForCommit(page, before);
}

test('subset Georgia and Garamond edits disclose fit and visual substitution tiers', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const fixture = testInfo.outputPath('georgia-garamond-subsets.pdf');
  await namedSubsetFixture(fixture);
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.status || ''),
    { timeout: 30_000 }).toBe('open');

  await appendMissingGlyph(page, 'Georgia body');
  await expect(page.getByText(/uses Gelasio for Georgia \(same widths\)/u)).toBeVisible();
  await appendMissingGlyph(page, 'Garamond body');
  await expect(page.getByText(/uses EB Garamond for Garamond; line widths may differ/u)).toBeVisible();

  const exported = await clickAndDownload(page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'font-tier-substitution');
  const fonts = execFileSync('pdffonts', [exported.path], { encoding: 'utf8' });
  expect(fonts).toMatch(/Gelasio-Regular/u);
  expect(fonts).toMatch(/EBGaramond-Italic/u);
  const text = execFileSync('pdftotext', [exported.path, '-'], { encoding: 'utf8' });
  expect(text).toContain('Georgia body ä');
  expect(text).toContain('Garamond body ä');
  execFileSync('qpdf', ['--check', exported.path]);
});
