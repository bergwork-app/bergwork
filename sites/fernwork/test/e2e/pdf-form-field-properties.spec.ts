import { test, expect, type Page, type TestInfo } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { PDFDict, PDFDocument, PDFName, PDFNumber, PDFArray, StandardFonts, rgb } from 'pdf-lib';
import { openPdfTools, uploadPdf, switchTab, clickAndDownload, parsePdf, addPdfTab } from './util';

// formular3, Rückmeldung 2026-12-10: Eigenschaften von Formularfeldern fehlten ganz, z. B. die Schriftfarbe.
// The form designer sets a field's look and options as PDF-XChange's field properties do; PDFium draws the new
// appearance, Undo/Redo, Save and reopening keep it, and other readers (MuPDF, poppler) show the same.

test.use({ actionTimeout: 20_000 });

// A plain field (black on white, thin black border) on a 420 × 360 pt page; the field spans x 60–300, y 200–230 (PDF).
async function plainFormPdf() {
  const pdf = await PDFDocument.create();
  const helvetica = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([420, 360]);
  page.drawText('Plain form', { x: 30, y: 320, size: 14, font: helvetica });
  const form = pdf.getForm();
  const field = form.createTextField('plain');
  field.addToPage(page, { x: 60, y: 200, width: 240, height: 30, textColor: rgb(0, 0, 0), backgroundColor: rgb(1, 1, 1),
    borderColor: rgb(0, 0, 0), borderWidth: 1, font: helvetica });
  field.setFontSize(12);
  field.setText('Hello value');
  form.updateFieldAppearances(helvetica);
  return pdf.save();
}

type Colours = { total: number; red: number; yellow: number; blue: number; lightBlue: number; ink: number };

async function countColours(page: Page, png: Buffer): Promise<Colours> {
  return page.evaluate(async base64 => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${base64}`)).blob());
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext('2d')!;
    context.drawImage(bitmap, 0, 0);
    const data = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
    const counts = { total: 0, red: 0, yellow: 0, blue: 0, lightBlue: 0, ink: 0 };
    for (let index = 0; index < data.length; index += 4) {
      const [r, g, b] = [data[index], data[index + 1], data[index + 2]];
      counts.total += 1;
      if (r > 160 && g < 90 && b < 90) counts.red += 1;
      if (r > 220 && g > 220 && b < 90) counts.yellow += 1;
      if (b > 150 && r < 80 && g < 80) counts.blue += 1;
      if (r > 170 && r < 225 && g > 210 && b > 240) counts.lightBlue += 1;
      if (r + g + b < 250) counts.ink += 1;
    }
    return counts;
  }, png.toString('base64'));
}

// The field's rectangle in the window, from the page surface (100 % = 1 px per pt; the field may have no box of its own).
async function windowField(page: Page, rect = { x: 60, y: 200, w: 240, h: 30 }, pageHeight = 360) {
  const surface = (await page.locator('.oo-pdf-sheet .oo-pdf-page-surface').first().boundingBox())!;
  const zoom = surface.width / 420;
  return { x: surface.x + rect.x * zoom - 2, y: surface.y + (pageHeight - rect.y - rect.h) * zoom - 2,
    width: rect.w * zoom + 4, height: rect.h * zoom + 4 };
}

async function settled(page: Page) {
  let last = '';
  let stableSince = Date.now();
  await expect.poll(async () => {
    const state = await page.evaluate(() => {
      const surface = document.querySelector('.oo-pdf-sheet .oo-pdf-page-surface') as HTMLElement | null;
      const revision = Number((window as any).__fernworkPdfSession?.revision ?? -1);
      return { shown: surface?.dataset.shownRevision ?? null, revision };
    });
    const key = JSON.stringify(state);
    if (key !== last) { last = key; stableSince = Date.now(); }
    return state.shown !== null && Number(state.shown) >= state.revision && Date.now() - stableSince > 800;
  }, { timeout: 30_000, intervals: [100] }).toBe(true);
}

async function setZoom100(page: Page) {
  if ((await page.locator('.oo-pdf-zoom-level').first().textContent())?.trim() === '100%') return;
  await page.locator('.oo-pdf-zoom-level').first().click();
  await page.getByRole('button', { name: 'Set zoom to 100%', exact: true }).click();
  await page.keyboard.press('Escape').catch(() => {});
  await expect(page.locator('.oo-pdf-zoom-level').first()).toHaveText('100%');
}

async function openDesigner(page: Page) {
  await switchTab(page, 'forms');
  const drawer = page.locator('.oo-pdf-drawer');
  await drawer.getByRole('radio', { name: 'Design fields' }).check();
  return { drawer, designer: drawer.getByLabel('Form designer', { exact: true }) };
}

// The Forms panel lies left of the page at this width: the page stays in view; focus leaves the panel.
async function closeDrawer(page: Page) {
  await page.mouse.click(1200, 700);
}

// The saved file as MuPDF and poppler draw it, at 72 dpi (1 px per pt), cropped to the field.
function foreignRenders(testInfo: TestInfo, path: string, name: string) {
  const shots: Record<string, Buffer> = {};
  const mupdf = testInfo.outputPath(`${name}-mupdf.png`);
  if (spawnSync('mutool', ['draw', '-r', '72', '-o', mupdf, path, '1']).status === 0 && existsSync(mupdf)) shots.mupdf = readFileSync(mupdf);
  const poppler = testInfo.outputPath(`${name}-poppler`);
  if (spawnSync('pdftoppm', ['-r', '72', '-png', '-singlefile', path, poppler]).status === 0 && existsSync(`${poppler}.png`)) {
    shots.poppler = readFileSync(`${poppler}.png`);
  }
  return shots;
}

async function cropColours(page: Page, png: Buffer, box: { x: number; y: number; width: number; height: number }) {
  const cropped = await page.evaluate(async ([base64, crop]) => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${base64}`)).blob());
    const canvas = new OffscreenCanvas(crop.width, crop.height);
    canvas.getContext('2d')!.drawImage(bitmap, -crop.x, -crop.y);
    const blob = await canvas.convertToBlob({ type: 'image/png' });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
  }, [png.toString('base64'), box] as const);
  return countColours(page, Buffer.from(cropped, 'base64'));
}

test.describe('form field properties (formular3)', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => { try { localStorage.clear(); sessionStorage.clear(); localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {} });
    await page.setViewportSize({ width: 1280, height: 900 });
  });

  test('a visible non-printing widget can be set back to printing', async ({ page }, testInfo) => {
    const pdf = await PDFDocument.load(await plainFormPdf());
    pdf.getForm().getTextField('plain').acroField.getWidgets()[0].setFlags(0);
    const fixture = testInfo.outputPath('screen-only.pdf');
    writeFileSync(fixture, await pdf.save());
    await openPdfTools(page, 'document');
    await uploadPdf(page, fixture);
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
    const { designer } = await openDesigner(page);
    await designer.getByLabel('Design field').selectOption({ label: 'plain · Page 1' });
    const visibility = designer.getByLabel('Form field is', { exact: true });
    await visibility.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath('visibility.png') });
    await expect(visibility).toHaveValue('noprint');
    await visibility.selectOption('visible');
    await designer.getByRole('button', { name: 'Apply field changes' }).click();
    await expect(designer.getByRole('status')).toContainText('Field updated');
    const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
      `printable-${testInfo.testId}`);
    expect((await parsePdf(bytes)).getForm().getTextField('plain').acroField.getWidgets()[0].getFlags()).toBe(4);
  });

  test('an existing field gets font, size, colours, border and alignment; Undo, Redo, Save, reopen and other readers keep them', async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    const fixture = testInfo.outputPath('plain-form.pdf');
    writeFileSync(fixture, await plainFormPdf());
    await openPdfTools(page, 'document');
    await uploadPdf(page, fixture);
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
    await setZoom100(page);
    await settled(page);
    const before = await countColours(page, await page.screenshot({ clip: await windowField(page) }));
    expect(before.yellow, 'plain field: no yellow yet').toBe(0);

    const { designer } = await openDesigner(page);
    await designer.getByLabel('Design field').selectOption({ label: 'plain · Page 1' });
    await designer.getByLabel('Font', { exact: true }).selectOption({ label: 'Courier Bold' });
    await designer.getByLabel('Font size', { exact: true }).fill('16');
    await designer.getByLabel('Font size', { exact: true }).press('Tab');
    await designer.getByLabel('Alignment', { exact: true }).selectOption('center');
    await designer.getByLabel('Text colour', { exact: true }).fill('#cc0000');
    await designer.getByLabel('Border colour', { exact: true }).fill('#0000cc');
    await designer.getByLabel('Border width', { exact: true }).fill('2');
    await designer.getByLabel('Border width', { exact: true }).press('Tab');
    await designer.getByLabel('Border style', { exact: true }).selectOption('dashed');
    await designer.getByLabel('Fill colour', { exact: true }).fill('#ffff00');
    await designer.getByRole('button', { name: 'Apply field changes' }).click();
    await expect(designer.getByRole('status')).toContainText('Field updated', { timeout: 30_000 });
    await closeDrawer(page);
    await settled(page);
    await page.screenshot({ path: testInfo.outputPath('window-styled.png'), clip: await windowField(page) });
    const styled = await countColours(page, await page.screenshot({ clip: await windowField(page) }));
    console.log(`[field-properties] window before ${JSON.stringify(before)} styled ${JSON.stringify(styled)}`);
    expect(styled.yellow / styled.total, 'the yellow fill').toBeGreaterThan(0.35);
    expect(styled.red, 'the red text').toBeGreaterThan(40);
    expect(styled.blue, 'the blue border').toBeGreaterThan(40);

    // Undo takes the look back, Redo brings it again.
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await settled(page);
    expect((await countColours(page, await page.screenshot({ clip: await windowField(page) }))).yellow, 'after Undo').toBe(0);
    await page.getByRole('button', { name: 'Redo', exact: true }).click();
    await settled(page);
    expect((await countColours(page, await page.screenshot({ clip: await windowField(page) }))).yellow / styled.total, 'after Redo')
      .toBeGreaterThan(0.35);

    const { path, bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
      `field-properties-${testInfo.testId}-${testInfo.repeatEachIndex}`);
    const saved = await parsePdf(bytes);
    const field = saved.getForm().getTextField('plain');
    const widget = field.acroField.getWidgets()[0];
    const da = String(widget.getDefaultAppearance() || field.acroField.getDefaultAppearance());
    expect(da).toMatch(/\/CoBo 16 Tf/);
    expect(da).toMatch(/0\.8 0 0 rg/);
    expect(field.acroField.dict.lookup(PDFName.of('Q'), PDFNumber).asNumber()).toBe(1);
    const mk = widget.dict.lookup(PDFName.of('MK'), PDFDict);
    expect(mk.lookup(PDFName.of('BG'), PDFArray).asArray().map(value => (value as PDFNumber).asNumber())).toEqual([1, 1, 0]);
    expect(String(widget.dict.lookup(PDFName.of('BS'), PDFDict).get(PDFName.of('S')))).toBe('/D');
    expect(widget.getNormalAppearance(), 'a new appearance stream').toBeTruthy();
    // The saved file in other readers: the same yellow ground and red text.
    const fieldInFile = { x: 58, y: 128, width: 244, height: 34 };
    for (const [reader, png] of Object.entries(foreignRenders(testInfo, path, 'saved'))) {
      const colours = await cropColours(page, png, fieldInFile);
      console.log(`[field-properties] ${reader} ${JSON.stringify(colours)}`);
      expect(colours.yellow / colours.total, `${reader}: yellow fill`).toBeGreaterThan(0.35);
      expect(colours.red, `${reader}: red text`).toBeGreaterThan(40);
    }

    // Reopened, the field shows the same.
    await addPdfTab(page, path);
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
    await setZoom100(page);
    await settled(page);
    const reopened = await countColours(page, await page.screenshot({ clip: await windowField(page) }));
    expect(reopened.yellow / reopened.total, 'reopened: yellow fill').toBeGreaterThan(0.35);
    expect(reopened.red, 'reopened: red text').toBeGreaterThan(40);
  });

  test('a new field gets its colours, and options: maximum length, comb, read only, visibility', async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    const fixture = testInfo.outputPath('plain-form.pdf');
    writeFileSync(fixture, await plainFormPdf());
    await openPdfTools(page, 'document');
    await uploadPdf(page, fixture);
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
    await setZoom100(page);
    const { drawer, designer } = await openDesigner(page);
    // A new field lands at x 72, 96 from the top, 180 × 28 (the designer's default): PDF y 360 - 96 - 28 = 236.
    await designer.getByLabel('Field name', { exact: true }).fill('code');
    await designer.getByLabel('Text colour', { exact: true }).fill('#cc0000');
    await designer.getByLabel('Fill colour', { exact: true }).fill('#cce6ff');
    await designer.getByLabel('Maximum length', { exact: true }).fill('6');
    await designer.getByLabel('Maximum length', { exact: true }).press('Tab');
    await designer.getByLabel('Comb of characters', { exact: true }).check();
    await designer.getByRole('button', { name: 'Add form field', exact: true }).click();
    await expect(designer.getByRole('status')).toContainText('Field added', { timeout: 30_000 });
    await drawer.getByRole('radio', { name: 'Fill in' }).check();
    await drawer.locator('[data-field-name="code"]').fill('AB12CD');
    await drawer.locator('[data-field-name="code"]').press('Tab');
    await closeDrawer(page);
    await expect(page.locator('.oo-pdf-form-layer .oo-pdf-form-field.is-drawn input[data-field-name="code"]')).toHaveCount(1, { timeout: 30_000 });
    await settled(page);
    const box = await windowField(page, { x: 72, y: 236, w: 180, h: 28 });
    await page.screenshot({ path: testInfo.outputPath('window-new.png'), clip: box });
    const drawn = await countColours(page, await page.screenshot({ clip: box }));
    console.log(`[field-properties] new field ${JSON.stringify(drawn)}`);
    expect(drawn.lightBlue / drawn.total, 'the light blue fill').toBeGreaterThan(0.3);
    expect(drawn.red, 'the red value').toBeGreaterThan(30);

    // Options: read only and hidden.
    const designer2 = (await openDesigner(page)).designer;
    await designer2.getByLabel('Design field').selectOption({ label: 'code · Page 1' });
    await designer2.getByLabel('Read only', { exact: true }).check();
    await designer2.getByLabel('Form field is', { exact: true }).selectOption('noprint');
    await designer2.getByRole('button', { name: 'Apply field changes' }).click();
    await expect(designer2.getByRole('status')).toContainText('Field updated', { timeout: 30_000 });
    await closeDrawer(page);
    await expect(page.locator('.oo-pdf-form-layer [data-field-name="code"]')).toHaveCount(0);
    const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
      `field-options-${testInfo.testId}-${testInfo.repeatEachIndex}`);
    const saved = await parsePdf(bytes);
    const field = saved.getForm().getTextField('code');
    expect(field.getMaxLength()).toBe(6);
    expect(field.isCombed()).toBe(true);
    expect(field.isReadOnly()).toBe(true);
    expect(field.acroField.getWidgets()[0].dict.lookup(PDFName.of('F'), PDFNumber).asNumber()).toBe(0);
    expect(field.getText()).toBe('AB12CD');
  });
});
