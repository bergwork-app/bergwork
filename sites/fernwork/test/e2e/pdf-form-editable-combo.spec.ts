import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import {
  decodePDFRawStream, degrees, PDFDocument, PDFHexString, PDFName, PDFRawStream, PDFRef, StandardFonts,
} from 'pdf-lib';
import { clickAndDownload, clickDocTab, openPdfTools, parsePdf, uploadPdf } from './util';
import { deviceOptions } from './support/editor';

const PAGE_W = 420;
const PAGE_H = 380;

const FIELD_RECTS = {
  vor: { x: 40, y: 318, width: 180, height: 24 },
  frei: { x: 40, y: 266, width: 180, height: 24 },
  land: { x: 40, y: 214, width: 180, height: 24 },
  fest: { x: 40, y: 162, width: 180, height: 24 },
  liste: { x: 40, y: 80, width: 180, height: 64 },
  nach: { x: 40, y: 34, width: 180, height: 24 },
} as const;

async function buildEditableComboPdf(
  overrides: { frei?: string; land?: string; vor?: string; nach?: string } = {},
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const sheet = doc.addPage([PAGE_W, PAGE_H]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const form = doc.getForm();

  const vor = form.createTextField('vor');
  vor.setText(overrides.vor ?? 'Davor');
  vor.addToPage(sheet, { ...FIELD_RECTS.vor, font });
  vor.setFontSize(12);

  const frei = form.createDropdown('frei');
  frei.setOptions(['Alpha', 'Beta', 'Gamma', 'Delta']);
  frei.enableEditing();
  frei.select(overrides.frei ?? 'Beta');
  frei.addToPage(sheet, { ...FIELD_RECTS.frei, font });
  frei.setFontSize(12);
  if (!overrides.frei || overrides.frei === 'Beta') {
    frei.acroField.dict.set(PDFName.of('I'), doc.context.obj([1]));
  }

  const land = form.createDropdown('land');
  land.acroField.setOptions([
    { value: PDFHexString.fromText('DE'), display: PDFHexString.fromText('Deutschland') },
    { value: PDFHexString.fromText('AT'), display: PDFHexString.fromText('Oesterreich') },
    { value: PDFHexString.fromText('CH'), display: PDFHexString.fromText('Schweiz') },
  ]);
  land.enableEditing();
  const initialLand = overrides.land ?? 'DE';
  land.acroField.dict.set(PDFName.of('V'), PDFHexString.fromText(initialLand));
  if (initialLand === 'DE') land.acroField.dict.set(PDFName.of('I'), doc.context.obj([0]));
  land.addToPage(sheet, { ...FIELD_RECTS.land, font });
  land.setFontSize(12);
  // Draw the display label on the initial appearance as Acrobat/PDFium do.
  const landDisplay = initialLand === 'DE' ? 'Deutschland' : initialLand;
  land.acroField.dict.set(PDFName.of('V'), PDFHexString.fromText(landDisplay));
  land.updateAppearances(font);
  land.acroField.dict.set(PDFName.of('V'), PDFHexString.fromText(initialLand));
  if (initialLand === 'DE') land.acroField.dict.set(PDFName.of('I'), doc.context.obj([0]));

  const fest = form.createDropdown('fest');
  fest.setOptions(['Eins', 'Zwei', 'Drei']);
  fest.select('Zwei');
  fest.addToPage(sheet, { ...FIELD_RECTS.fest, font });
  fest.setFontSize(12);

  const liste = form.createOptionList('liste');
  liste.setOptions(['Nord', 'Sued', 'Ost', 'West']);
  liste.select('Sued');
  liste.addToPage(sheet, { ...FIELD_RECTS.liste, font });
  liste.setFontSize(12);

  const nach = form.createTextField('nach');
  nach.setText(overrides.nach ?? 'Danach');
  nach.addToPage(sheet, { ...FIELD_RECTS.nach, font });
  nach.setFontSize(12);

  return new Uint8Array(await doc.save({ useObjectStreams: false, updateFieldAppearances: false }));
}

async function openComboForm(
  page: Page,
  info: TestInfo,
  { zoom = 100, phone = false, filename = 'editable-combo.pdf' } = {},
) {
  const bytes = await buildEditableComboPdf();
  const file = info.outputPath(filename);
  writeFileSync(file, bytes);
  if (!phone) await page.setViewportSize({ width: 1360, height: 1080 });
  await openPdfTools(page, 'document');
  await uploadPdf(page, file);
  if (!phone && zoom !== 100) {
    const control = page.locator('.oo-pdf-zoom-level').first();
    await control.click();
    await page.getByRole('button', { name: `Set zoom to ${zoom}%`, exact: true }).click();
    await expect(control).toHaveText(`${zoom}%`);
  }
  await expect(page.locator('.oo-pdf-form-layer [data-field-name="vor"]')).toBeVisible();
  await expect(page.locator('.oo-pdf-form-layer .oo-pdf-form-field.is-drawn')).toHaveCount(4);
  return { file, bytes };
}

const comboInput = (page: Page, name: string) =>
  page.locator(`.oo-pdf-form-layer input[role="combobox"][data-field-name="${name}"]`);
const textInput = (page: Page, name: string) =>
  page.locator(`.oo-pdf-form-layer input[data-field-name="${name}"]`);
const selectField = (page: Page, name: string) =>
  page.locator(`.oo-pdf-form-layer select[data-field-name="${name}"]`);
const comboToggle = (page: Page, name: string) =>
  page.locator(`.oo-pdf-form-layer .oo-pdf-form-field:has([data-field-name="${name}"]) .oo-pdf-form-combo-toggle`);
const comboList = (page: Page) => page.locator('.oo-pdf-form-combo-list[role="listbox"]');

function readChoiceInspection(pdf: PDFDocument, name: string) {
  const field = pdf.getForm().getDropdown(name);
  const v = field.acroField.dict.get(PDFName.of('V')) as { decodeText?: () => string } | undefined;
  const iArr = field.acroField.dict.get(PDFName.of('I'));
  const indices = iArr && 'size' in iArr
    ? Array.from({ length: (iArr as any).size() }, (_, idx) => Number((iArr as any).get(idx).asNumber?.()))
    : undefined;
  const normal = field.acroField.getWidgets()[0]?.getAppearances()?.normal;
  const stream = normal instanceof PDFRef ? pdf.context.lookup(normal) : normal;
  let appearance = '';
  if (stream instanceof PDFRawStream) {
    const raw = Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1');
    appearance = raw.replace(/<([0-9A-Fa-f]+)>/g, (_, hex: string) => Buffer.from(hex, 'hex').toString('latin1'));
  }
  return { value: v?.decodeText?.() ?? '', indices, appearance };
}

async function expectNeighboursUnchanged(pdf: PDFDocument) {
  const form = pdf.getForm();
  expect(form.getTextField('vor').getText(), 'neighbour vor').toBe('Davor');
  expect(form.getDropdown('fest').getSelected(), 'neighbour non-editable combo').toEqual(['Zwei']);
  expect(form.getOptionList('liste').getSelected(), 'neighbour listbox').toEqual(['Sued']);
  expect(form.getTextField('nach').getText(), 'neighbour nach').toBe('Danach');
}

function renderExternalPng(tool: 'mutool' | 'pdftoppm', pdfPath: string, outBase: string): Buffer {
  if (tool === 'mutool') {
    const out = `${outBase}.png`;
    const run = spawnSync('mutool', ['draw', '-r', '144', '-o', out, pdfPath, '1'], { encoding: 'utf8' });
    expect(run.status, `mutool draw failed: ${run.stderr}`).toBe(0);
    expect(existsSync(out), 'mutool output png').toBe(true);
    return readFileSync(out);
  }
  const run = spawnSync('pdftoppm', ['-r', '144', '-png', '-singlefile', pdfPath, outBase], { encoding: 'utf8' });
  expect(run.status, `pdftoppm failed: ${run.stderr}`).toBe(0);
  const out = `${outBase}.png`;
  expect(existsSync(out), 'pdftoppm output png').toBe(true);
  return readFileSync(out);
}

async function changedPixelsInRect(
  page: Page,
  beforePng: Buffer,
  afterPng: Buffer,
  rect: { x: number; y: number; width: number; height: number },
): Promise<number> {
  const scale = 144 / 72;
  const clip = {
    x: Math.round(rect.x * scale),
    y: Math.round((PAGE_H - rect.y - rect.height) * scale),
    w: Math.round(rect.width * scale),
    h: Math.round(rect.height * scale),
  };
  return page.evaluate(async ([a64, b64, box]) => {
    const load = async (data: string) => createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const [a, b] = await Promise.all([load(a64), load(b64)]);
    const read = (bitmap: ImageBitmap) => {
      const canvas = new OffscreenCanvas(box.w, box.h);
      const ctx = canvas.getContext('2d')!;
      ctx.drawImage(bitmap, box.x, box.y, box.w, box.h, 0, 0, box.w, box.h);
      return ctx.getImageData(0, 0, box.w, box.h).data;
    };
    const [pa, pb] = [read(a), read(b)];
    let diff = 0;
    for (let i = 0; i < pa.length; i += 4) {
      if (Math.max(Math.abs(pa[i] - pb[i]), Math.abs(pa[i + 1] - pb[i + 1]), Math.abs(pa[i + 2] - pb[i + 2])) > 24) {
        diff += 1;
      }
    }
    return diff;
  }, [beforePng.toString('base64'), afterPng.toString('base64'), clip] as const);
}

test('editable combo takes typed and pasted free text, saves /V without /I, reopens in Fernwork, MuPDF and Poppler', async ({ page, context }, info) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const { file: origFile } = await openComboForm(page, info, { zoom: 150 });

  // Non-editable combo and list box stay native <select> elements.
  await expect(selectField(page, 'fest')).toHaveValue('Zwei');
  await expect(selectField(page, 'liste')).toHaveValue('Sued');

  // Editable combos expose combobox inputs.
  const frei = comboInput(page, 'frei');
  const land = comboInput(page, 'land');
  await expect(frei).toHaveValue('Beta');
  await expect(land).toHaveValue('Deutschland');

  // Tab from previous field into frei: text is selected, typing replaces it.
  await textInput(page, 'vor').focus();
  await page.keyboard.press('Tab');
  await expect(frei).toBeFocused();
  const tabSel = await frei.evaluate((node: HTMLInputElement) => [node.value, node.selectionStart, node.selectionEnd]);
  expect(tabSel).toEqual(['Beta', 0, 4]);
  await page.keyboard.type('Freitext 42');
  await expect(frei).toHaveValue('Freitext 42');

  // Tab out into land, paste free text, press Enter to accept and blur.
  await page.keyboard.press('Tab');
  await expect(land).toBeFocused();
  await page.evaluate(text => navigator.clipboard.writeText(text), 'Liechtenstein');
  await page.keyboard.press('Control+v');
  await expect(land).toHaveValue('Liechtenstein');
  await page.keyboard.press('Enter');
  await expect(land).not.toBeFocused();

  const { bytes, path: savedPath } = await clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    info.testId,
  );
  const savedPdf = await parsePdf(bytes);
  const freiSaved = readChoiceInspection(savedPdf, 'frei');
  const landSaved = readChoiceInspection(savedPdf, 'land');
  console.log('[editable-combo] saved:', { frei: { v: freiSaved.value, i: freiSaved.indices }, land: { v: landSaved.value, i: landSaved.indices } });
  expect(freiSaved.value, 'frei /V').toBe('Freitext 42');
  expect(freiSaved.indices, 'frei /I cleared for free text').toBeUndefined();
  expect(freiSaved.appearance, 'frei /AP').toContain('Freitext 42');
  expect(landSaved.value, 'land /V').toBe('Liechtenstein');
  expect(landSaved.indices, 'land /I cleared for free text').toBeUndefined();
  expect(landSaved.appearance, 'land /AP').toContain('Liechtenstein');
  await expectNeighboursUnchanged(savedPdf);

  // Verify external readers (MuPDF and Poppler) draw the changed free text and leave neighbours untouched.
  for (const tool of ['mutool', 'pdftoppm'] as const) {
    const beforePng = renderExternalPng(tool, origFile, info.outputPath(`${tool}-before`));
    const afterPng = renderExternalPng(tool, savedPath, info.outputPath(`${tool}-after`));
    const freiDiff = await changedPixelsInRect(page, beforePng, afterPng, FIELD_RECTS.frei);
    const landDiff = await changedPixelsInRect(page, beforePng, afterPng, FIELD_RECTS.land);
    const vorDiff = await changedPixelsInRect(page, beforePng, afterPng, FIELD_RECTS.vor);
    const festDiff = await changedPixelsInRect(page, beforePng, afterPng, FIELD_RECTS.fest);
    const nachDiff = await changedPixelsInRect(page, beforePng, afterPng, FIELD_RECTS.nach);
    console.log(`[editable-combo] ${tool} diffs:`, { freiDiff, landDiff, vorDiff, festDiff, nachDiff });
    expect(freiDiff, `${tool} rendered frei`).toBeGreaterThan(30);
    expect(landDiff, `${tool} rendered land`).toBeGreaterThan(30);
    expect(vorDiff, `${tool} neighbour vor`).toBe(0);
    expect(festDiff, `${tool} neighbour fest`).toBe(0);
    expect(nachDiff, `${tool} neighbour nach`).toBe(0);
  }

  // Reopen in Fernwork: both free text values come back and neighbours stay unchanged.
  await openPdfTools(page, 'document');
  await uploadPdf(page, savedPath);
  await expect(comboInput(page, 'frei')).toHaveValue('Freitext 42');
  await expect(comboInput(page, 'land')).toHaveValue('Liechtenstein');
  await expect(textInput(page, 'vor')).toHaveValue('Davor');
  await expect(selectField(page, 'fest')).toHaveValue('Zwei');
  await expect(selectField(page, 'liste')).toHaveValue('Sued');
  await expect(textInput(page, 'nach')).toHaveValue('Danach');
});

test('mouse opens the option list and picks an entry; arrow keys and Enter store export value and /I', async ({ page }, info) => {
  await openComboForm(page, info, { zoom: 125 });

  // Open list by clicking the toggle button and pick Delta.
  await comboToggle(page, 'frei').click();
  const list = comboList(page);
  await expect(list).toBeVisible();
  await expect(list.locator('[role="option"]')).toHaveCount(4);
  await list.getByRole('option', { name: 'Delta', exact: true }).click();
  await expect(list).toBeHidden();
  await expect(comboInput(page, 'frei')).toHaveValue('Delta');

  // Tab to land (Deutschland / DE), press ArrowDown to highlight Oesterreich, Enter to accept.
  await page.keyboard.press('Tab');
  await expect(comboInput(page, 'land')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(comboList(page)).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(comboList(page)).toBeHidden();
  await expect(comboInput(page, 'land')).toHaveValue('Oesterreich');
  await expect(comboInput(page, 'land')).not.toBeFocused();

  const { bytes, path: savedPath } = await clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    info.testId,
  );
  const savedPdf = await parsePdf(bytes);
  const freiSaved = readChoiceInspection(savedPdf, 'frei');
  const landSaved = readChoiceInspection(savedPdf, 'land');
  expect(freiSaved.value, 'frei /V').toBe('Delta');
  expect(freiSaved.indices, 'frei /I').toEqual([3]);
  expect(landSaved.value, 'land /V export value').toBe('AT');
  expect(landSaved.indices, 'land /I').toEqual([1]);
  expect(landSaved.appearance, 'land /AP display text').toContain('Oesterreich');
  await expectNeighboursUnchanged(savedPdf);

  // Reopen in Fernwork: display labels match saved choices.
  await openPdfTools(page, 'document');
  await uploadPdf(page, savedPath);
  await expect(comboInput(page, 'frei')).toHaveValue('Delta');
  await expect(comboInput(page, 'land')).toHaveValue('Oesterreich');
});

for (const wait of [0, 1000]) {
  test(`Escape discards typed free text and option picks in editable combo (${wait} ms)`, async ({ page }, info) => {
    await openComboForm(page, info, { zoom: 100 });
    const frei = comboInput(page, 'frei');
    await textInput(page, 'vor').focus();
    await page.keyboard.press('Tab');
    await expect(frei).toBeFocused();
    await page.keyboard.type('Verwerfen');
    if (wait) await page.waitForTimeout(wait);
    await page.keyboard.press('Escape');
    await expect(frei).not.toBeFocused();
    await expect(frei).toHaveValue('Beta');

    // Picking from the list and pressing Escape before leaving also restores Beta.
    await comboToggle(page, 'frei').click();
    await comboList(page).getByRole('option', { name: 'Delta', exact: true }).click();
    await expect(frei).toHaveValue('Delta');
    await page.keyboard.press('Escape');
    await expect(frei).not.toBeFocused();
    await expect(frei).toHaveValue('Beta');

    const { bytes } = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
      info.testId,
    );
    const savedPdf = await parsePdf(bytes);
    expect(readChoiceInspection(savedPdf, 'frei').value).toBe('Beta');
    await expectNeighboursUnchanged(savedPdf);
  });
}

test('confirmed leave right after Escape after the 350 ms timer does not revive discarded free text', async ({ page }, info) => {
  await openComboForm(page, info, { zoom: 100 });
  await page.waitForTimeout(1500);
  await textInput(page, 'vor').focus();
  await page.keyboard.press('Tab');
  const frei = comboInput(page, 'frei');
  await expect(frei).toBeFocused();
  await page.keyboard.type('Geisterwert');
  await page.waitForTimeout(1000);
  await page.keyboard.press('Escape');
  await expect(frei).toHaveValue('Beta');

  page.on('dialog', dialog => void dialog.accept());
  await page.reload();
  await expect(comboInput(page, 'frei')).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(500);
  await expect(comboInput(page, 'frei')).toHaveValue('Beta');
});

test('saving with the caret still in the editable combo writes the typed free text', async ({ page }, info) => {
  await openComboForm(page, info, { zoom: 100 });
  const frei = comboInput(page, 'frei');
  await frei.click();
  await expect(frei).toBeFocused();
  await page.keyboard.press('Control+a');
  await page.keyboard.type('Sofort gespeichert');
  await expect(frei).toBeFocused();

  const { bytes } = await clickAndDownload(
    page,
    () => page.keyboard.press('Control+s'),
    info.testId,
  );
  const savedPdf = await parsePdf(bytes);
  const freiSaved = readChoiceInspection(savedPdf, 'frei');
  expect(freiSaved.value, 'frei /V').toBe('Sofort gespeichert');
  expect(freiSaved.indices, 'frei /I').toBeUndefined();
  expect(freiSaved.appearance, 'frei /AP').toContain('Sofort gespeichert');
  await expectNeighboursUnchanged(savedPdf);
});

test('leaving the page right after typing in an editable combo asks first and staying keeps the value', async ({ page }, info) => {
  await openComboForm(page, info, { zoom: 100 });
  await textInput(page, 'vor').focus();
  await page.keyboard.press('Tab');
  const frei = comboInput(page, 'frei');
  await expect(frei).toBeFocused();

  const asked = new Promise<string>(resolve => page.once('dialog', dialog => {
    resolve(dialog.type());
    void dialog.dismiss();
  }));
  await page.keyboard.type('Bleibt da');
  await page.close({ runBeforeUnload: true });
  const question = await Promise.race([asked, new Promise<string>(resolve => setTimeout(() => resolve('none'), 5_000))]);
  expect(question).toBe('beforeunload');
  expect(page.isClosed()).toBe(false);
  await expect(frei).toHaveValue('Bleibt da');

  const { bytes } = await clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    info.testId,
  );
  const savedPdf = await parsePdf(bytes);
  expect(readChoiceInspection(savedPdf, 'frei').value).toBe('Bleibt da');
  expect(readChoiceInspection(savedPdf, 'frei').indices).toBeUndefined();
  await expectNeighboursUnchanged(savedPdf);
});

test('opening a second document right after typing in an editable combo keeps the draft in the first document', async ({ page }, info) => {
  await openComboForm(page, info, { zoom: 100 });
  await textInput(page, 'vor').focus();
  await page.keyboard.press('Tab');
  const frei = comboInput(page, 'frei');
  await expect(frei).toBeFocused();
  await page.keyboard.type('Erstes Doc');

  const secondFile = info.outputPath('second-combo.pdf');
  writeFileSync(secondFile, await buildEditableComboPdf({ frei: 'Gamma' }));
  await uploadPdf(page, secondFile);
  await expect(comboInput(page, 'frei')).toHaveValue('Gamma');

  await clickDocTab(page.locator('.oo-pdf-doc-tab').first());
  await expect(comboInput(page, 'frei')).toHaveValue('Erstes Doc');
  const { bytes } = await clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    info.testId,
  );
  const savedPdf = await parsePdf(bytes);
  expect(readChoiceInspection(savedPdf, 'frei').value).toBe('Erstes Doc');
  expect(readChoiceInspection(savedPdf, 'frei').indices).toBeUndefined();
  await expectNeighboursUnchanged(savedPdf);
});

test.describe('editable combo on a phone', () => {
  test.use(deviceOptions('phone'));

  test('tap, type free text, navigate via form accessory bar, open list and pick an option at 390 CSS-px DPR 3', async ({ page }, info) => {
    test.setTimeout(150_000);
    await openComboForm(page, info, { phone: true });
    const notice = page.getByRole('dialog', { name: 'Storage notice' });
    if (await notice.isVisible()) await notice.getByRole('button', { name: 'OK' }).tap();
    expect(page.viewportSize()!.width).toBe(390);
    expect(await page.evaluate(() => devicePixelRatio)).toBe(3);

    const frei = comboInput(page, 'frei');
    await frei.scrollIntoViewIfNeeded();
    await frei.tap();
    await expect(frei).toBeFocused();
    await page.keyboard.press('Control+a');
    await page.keyboard.type('Mobilfrei');
    await expect(frei).toHaveValue('Mobilfrei');

    // Step to the next editable combo via the phone accessory bar.
    await page.getByRole('button', { name: 'Next field' }).tap();
    const land = comboInput(page, 'land');
    await expect(land).toBeFocused();

    // Open the option list via tap and verify it stays inside the viewport above the accessory bar.
    await comboToggle(page, 'land').tap();
    const list = comboList(page);
    await expect(list).toBeVisible();
    const geometry = await page.evaluate(() => {
      const l = document.querySelector('.oo-pdf-form-combo-list[role="listbox"]')?.getBoundingClientRect();
      const bar = document.querySelector('.oo-pdf-form-accessory')?.getBoundingClientRect();
      return {
        list: l ? { left: l.left, right: l.right, top: l.top, bottom: l.bottom } : null,
        barTop: bar ? bar.top : window.innerHeight,
        vw: window.innerWidth,
      };
    });
    expect(geometry.list).not.toBeNull();
    expect(geometry.list!.left).toBeGreaterThanOrEqual(0);
    expect(geometry.list!.right).toBeLessThanOrEqual(geometry.vw + 1);
    expect(geometry.list!.bottom).toBeLessThanOrEqual(geometry.barTop + 1);

    await list.getByRole('option', { name: 'Oesterreich', exact: true }).tap();
    await expect(list).toBeHidden();
    await expect(land).toHaveValue('Oesterreich');

    await page.getByRole('button', { name: 'Done filling in' }).tap();
    await expect(land).not.toBeFocused();

    const { bytes } = await clickAndDownload(
      page,
      () => page.keyboard.press('Control+s'),
      info.testId,
    );
    const savedPdf = await parsePdf(bytes);
    const freiSaved = readChoiceInspection(savedPdf, 'frei');
    const landSaved = readChoiceInspection(savedPdf, 'land');
    expect(freiSaved.value, 'phone frei /V').toBe('Mobilfrei');
    expect(freiSaved.indices, 'phone frei /I').toBeUndefined();
    expect(landSaved.value, 'phone land /V').toBe('AT');
    expect(landSaved.indices, 'phone land /I').toEqual([1]);
    await expectNeighboursUnchanged(savedPdf);
  });

  test('rotated 90° page on a phone (390 CSS-px DPR 3): input follows field direction, list stays visible above bar', async ({ page }, info) => {
    test.setTimeout(150_000);
    const bytes = await buildRotatedComboPdf([{ name: 'quer', pageRotation: 90, mkRotation: 0 }]);
    const file = info.outputPath('rotated-90-phone.pdf');
    writeFileSync(file, bytes);
    await openPdfTools(page, 'document');
    await uploadPdf(page, file);
    const notice = page.getByRole('dialog', { name: 'Storage notice' });
    if (await notice.isVisible()) await notice.getByRole('button', { name: 'OK' }).tap();
    expect(page.viewportSize()!.width).toBe(390);
    expect(await page.evaluate(() => devicePixelRatio)).toBe(3);

    const field = comboInput(page, 'quer');
    const wrapper = page.locator('.oo-pdf-form-layer .oo-pdf-form-field:has([data-field-name="quer"])');
    await expect(wrapper).toHaveClass(/is-drawn/);
    await wrapper.scrollIntoViewIfNeeded();
    await field.tap();
    await expect(field).toBeFocused();

    const geom = await measureRotatedFieldGeometry(page, 'quer', 90);
    console.log('[rotated-combo-phone] 90deg geom:', geom);
    expect(geom.overflowPx, 'phone 90deg input fits full value without horizontal clipping').toBeLessThanOrEqual(2);
    expect(geom.longCoverage, 'phone 90deg input spans long field axis').toBeGreaterThanOrEqual(0.75);
    expect(geom.insideWrapper, 'phone 90deg input stays inside field box').toBe(true);

    await page.keyboard.press('Control+a');
    await page.keyboard.type('Mobil90');
    await expect(field).toHaveValue('Mobil90');
    expect(await field.evaluate((node: HTMLInputElement) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(2);

    await comboToggle(page, 'quer').tap();
    const list = comboList(page);
    await expect(list).toBeVisible();
    const listGeom = await page.evaluate(() => {
      const l = document.querySelector('.oo-pdf-form-combo-list[role="listbox"]')?.getBoundingClientRect();
      const bar = document.querySelector('.oo-pdf-form-accessory')?.getBoundingClientRect();
      const opt = document.querySelector('.oo-pdf-form-combo-option')?.getBoundingClientRect();
      return {
        list: l ? { left: l.left, right: l.right, top: l.top, bottom: l.bottom } : null,
        optHorizontal: opt ? opt.width > opt.height : false,
        barTop: bar ? bar.top : window.innerHeight,
        vw: window.innerWidth,
      };
    });
    expect(listGeom.list).not.toBeNull();
    expect(listGeom.optHorizontal, 'phone 90deg popup options are horizontal and readable').toBe(true);
    expect(listGeom.list!.left).toBeGreaterThanOrEqual(0);
    expect(listGeom.list!.right).toBeLessThanOrEqual(listGeom.vw + 1);
    expect(listGeom.list!.bottom).toBeLessThanOrEqual(listGeom.barTop + 1);

    await list.getByRole('option', { name: 'Gamma', exact: true }).tap();
    await expect(list).toBeHidden();
    await expect(field).toHaveValue('Gamma');
    await page.getByRole('button', { name: 'Done filling in' }).tap();
    await expect(field).not.toBeFocused();

    const { bytes: savedBytes } = await clickAndDownload(
      page,
      () => page.keyboard.press('Control+s'),
      info.testId,
    );
    const savedPdf = await parsePdf(savedBytes);
    expect(readChoiceInspection(savedPdf, 'quer').value).toBe('Gamma');
    expect(readChoiceInspection(savedPdf, 'quer').indices).toEqual([2]);
  });
});

type RotatedComboCase = {
  name: string;
  pageRotation: 0 | 90 | 180 | 270;
  mkRotation: 0 | 90 | 180 | 270;
};

async function buildRotatedComboPdf(cases: RotatedComboCase[]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const form = doc.getForm();
  for (const item of cases) {
    const page = doc.addPage([420, 420]);
    if (item.pageRotation) page.setRotation(degrees(item.pageRotation));
    const swappedMk = item.mkRotation === 90 || item.mkRotation === 270;
    const rect = swappedMk
      ? { x: 180, y: 100, width: 28, height: 220 }
      : { x: 100, y: 196, width: 220, height: 28 };
    const dd = form.createDropdown(item.name);
    dd.setOptions(['Alpha', 'Beta', 'Gamma', 'Delta']);
    dd.enableEditing();
    dd.select('Beta');
    dd.addToPage(page, { ...rect, font });
    dd.setFontSize(14);
    dd.updateAppearances(font);
    dd.acroField.dict.set(PDFName.of('I'), doc.context.obj([1]));
    if (item.mkRotation) {
      const widget = dd.acroField.getWidgets()[0];
      const mk = widget.dict.lookup(PDFName.of('MK'));
      if (mk && 'set' in mk) (mk as any).set(PDFName.of('R'), doc.context.obj(item.mkRotation));
      // Let PDFium draw the initial appearance honoring /MK /R as Acrobat does.
      widget.dict.delete(PDFName.of('AP'));
    }
  }
  return new Uint8Array(await doc.save({ useObjectStreams: false, updateFieldAppearances: false }));
}

async function measureRotatedFieldGeometry(page: Page, name: string, visualRotation: number) {
  return page.evaluate(([fieldName, rot]) => {
    const input = document.querySelector<HTMLInputElement>(`.oo-pdf-form-layer input[role="combobox"][data-field-name="${fieldName}"]`)!;
    const wrapper = input.closest('.oo-pdf-form-field')!;
    const ir = input.getBoundingClientRect();
    const wr = wrapper.getBoundingClientRect();
    const vertical = rot === 90 || rot === 270;
    const inputLong = vertical ? ir.height : ir.width;
    const wrapperLong = vertical ? wr.height : wr.width;
    const insideWrapper = ir.left >= wr.left - 2 && ir.right <= wr.right + 2 && ir.top >= wr.top - 2 && ir.bottom <= wr.bottom + 2;
    return {
      overflowPx: input.scrollWidth - input.clientWidth,
      longCoverage: wrapperLong > 0 ? inputLong / wrapperLong : 0,
      insideWrapper,
      inputRect: { w: Math.round(ir.width), h: Math.round(ir.height) },
      wrapperRect: { w: Math.round(wr.width), h: Math.round(wr.height) },
    };
  }, [name, visualRotation] as const);
}

// Compare dark text ink in rest vs focused screenshots over the text area (excluding the toggle button at the trailing end).
async function compareTextInkOverlap(page: Page, restPng: Buffer, focusPng: Buffer, visualRotation: number) {
  return page.evaluate(async ([a64, b64, rot]) => {
    const load = async (data: string) => createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const [a, b] = await Promise.all([load(a64), load(b64)]);
    const w = Math.min(a.width, b.width);
    const h = Math.min(a.height, b.height);
    const read = (bm: ImageBitmap) => {
      const c = new OffscreenCanvas(w, h);
      const ctx = c.getContext('2d')!;
      ctx.drawImage(bm, 0, 0);
      return ctx.getImageData(0, 0, w, h).data;
    };
    const [pa, pb] = [read(a), read(b)];
    const shortEdge = Math.min(w, h);
    const trim = Math.round(shortEdge * 1.1) + 4;
    const x0 = rot === 180 ? trim : 0;
    const x1 = rot === 0 ? Math.max(1, w - trim) : w;
    const y0 = rot === 270 ? trim : 0;
    const y1 = rot === 90 ? Math.max(1, h - trim) : h;
    const isInk = (data: Uint8ClampedArray, x: number, y: number) => {
      const idx = (y * w + x) * 4;
      return (data[idx] + data[idx + 1] + data[idx + 2]) / 3 < 175;
    };
    const nearInk = (data: Uint8ClampedArray, x: number, y: number, radius: number) => {
      for (let dy = -radius; dy <= radius; dy += 1) {
        const yy = y + dy;
        if (yy < y0 || yy >= y1) continue;
        for (let dx = -radius; dx <= radius; dx += 1) {
          const xx = x + dx;
          if (xx < x0 || xx >= x1) continue;
          if (isInk(data, xx, yy)) return true;
        }
      }
      return false;
    };
    let restCount = 0;
    let focusCount = 0;
    let restMatched = 0;
    let focusMatched = 0;
    for (let y = y0; y < y1; y += 1) {
      for (let x = x0; x < x1; x += 1) {
        const ra = isInk(pa, x, y);
        const rb = isInk(pb, x, y);
        if (ra) {
          restCount += 1;
          if (nearInk(pb, x, y, 3)) restMatched += 1;
        }
        if (rb) {
          focusCount += 1;
          if (nearInk(pa, x, y, 3)) focusMatched += 1;
        }
      }
    }
    return {
      restCount,
      focusCount,
      restMatchRatio: restCount ? restMatched / restCount : 0,
      focusMatchRatio: focusCount ? focusMatched / focusCount : 0,
    };
  }, [restPng.toString('base64'), focusPng.toString('base64'), visualRotation] as const);
}

const ROTATED_CASES: Array<RotatedComboCase & { visualRotation: 0 | 90 | 180 | 270; label: string }> = [
  { name: 'rot0', pageRotation: 0, mkRotation: 0, visualRotation: 0, label: 'page 0°' },
  { name: 'rot90', pageRotation: 90, mkRotation: 0, visualRotation: 90, label: 'page 90°' },
  { name: 'rot180', pageRotation: 180, mkRotation: 0, visualRotation: 180, label: 'page 180°' },
  { name: 'rot270', pageRotation: 270, mkRotation: 0, visualRotation: 270, label: 'page 270°' },
  { name: 'rot90mk90', pageRotation: 90, mkRotation: 90, visualRotation: 0, label: 'page 90° + /MK /R 90° (upright)' },
  { name: 'rot0mk90', pageRotation: 0, mkRotation: 90, visualRotation: 270, label: 'page 0° + /MK /R 90° (270°)' },
];

for (const item of ROTATED_CASES) {
  test(`rotated editable combo (${item.label}): focus picture matches rest, text fits, click places caret at boundary, list stays readable`, async ({ page }, info) => {
    const bytes = await buildRotatedComboPdf([item]);
    const file = info.outputPath(`${item.name}.pdf`);
    writeFileSync(file, bytes);
    await page.setViewportSize({ width: 1360, height: 1080 });
    await openPdfTools(page, 'document');
    await uploadPdf(page, file);
    const control = page.locator('.oo-pdf-zoom-level').first();
    await control.click();
    await page.getByRole('button', { name: 'Set zoom to 150%', exact: true }).click();
    await expect(control).toHaveText('150%');

    const wrapper = page.locator(`.oo-pdf-form-layer .oo-pdf-form-field:has([data-field-name="${item.name}"])`);
    const field = comboInput(page, item.name);
    await expect(wrapper).toHaveClass(/is-drawn/);
    await expect(field).toHaveValue('Beta');
    await wrapper.scrollIntoViewIfNeeded();
    // Move pointer away so hover ring is not part of the rest picture.
    await page.mouse.move(8, 8);
    const restPng = await wrapper.screenshot({ caret: 'hide', path: info.outputPath(`${item.name}-rest.png`) });

    // Focus and retype the exact same value 'Beta' so the live <input> draws the text (not data-original-picture).
    await field.focus();
    await page.keyboard.press('Control+a');
    await page.keyboard.type('Beta');
    await expect(field).toHaveValue('Beta');

    const geom = await measureRotatedFieldGeometry(page, item.name, item.visualRotation);
    console.log(`[rotated-combo] ${item.label} geom:`, geom);
    expect(geom.overflowPx, `${item.label} text fits without clipping`).toBeLessThanOrEqual(2);
    expect(geom.longCoverage, `${item.label} input spans long edge of field`).toBeGreaterThanOrEqual(0.75);
    expect(geom.insideWrapper, `${item.label} input stays inside field box`).toBe(true);

    const focusPng = await wrapper.screenshot({ caret: 'hide', path: info.outputPath(`${item.name}-focus.png`) });
    const overlap = await compareTextInkOverlap(page, restPng, focusPng, item.visualRotation);
    console.log(`[rotated-combo] ${item.label} ink overlap:`, overlap);
    expect(overlap.restCount, `${item.label} rest ink present`).toBeGreaterThan(20);
    expect(overlap.focusCount, `${item.label} focus ink present`).toBeGreaterThan(20);
    expect(overlap.restMatchRatio, `${item.label} rest text matched by focused input`).toBeGreaterThanOrEqual(0.75);
    expect(overlap.focusMatchRatio, `${item.label} focused input text aligns with rest text`).toBeGreaterThanOrEqual(0.75);

    // Blur first, then click with a real mouse at the character boundary between 'Be' and 'ta' in field direction.
    await page.keyboard.press('Escape');
    await expect(field).not.toBeFocused();
    const clickPoint = await field.evaluate((node: HTMLInputElement, rot: number) => {
      const box = node.closest('.oo-pdf-form-field')!.getBoundingClientRect();
      const style = getComputedStyle(node);
      const canvas = document.createElement('canvas').getContext('2d')!;
      canvas.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const padLeft = Number.parseFloat(style.paddingLeft) || 0;
      const advance = padLeft + canvas.measureText('Be').width;
      if (rot === 90) return { x: box.left + box.width / 2, y: box.top + advance };
      if (rot === 180) return { x: box.right - advance, y: box.top + box.height / 2 };
      if (rot === 270) return { x: box.left + box.width / 2, y: box.bottom - advance };
      return { x: box.left + advance, y: box.top + box.height / 2 };
    }, item.visualRotation);
    await page.mouse.click(clickPoint.x, clickPoint.y);
    await expect(field).toBeFocused();
    const caret = await field.evaluate((node: HTMLInputElement) => [node.selectionStart, node.selectionEnd]);
    console.log(`[rotated-combo] ${item.label} click caret:`, caret);
    expect(caret, `${item.label} click lands between 'Be' and 'ta'`).toEqual([2, 2]);

    await page.keyboard.type('X');
    await expect(field).toHaveValue('BeXta');
    await page.keyboard.press('Enter');
    await expect(field).not.toBeFocused();

    // Open the popup list via the toggle button: it must be horizontal, readable, in viewport and adjacent to the field.
    await comboToggle(page, item.name).click();
    const list = comboList(page);
    await expect(list).toBeVisible();
    const popupCheck = await page.evaluate(fieldName => {
      const wr = document.querySelector(`.oo-pdf-form-layer .oo-pdf-form-field:has([data-field-name="${fieldName}"])`)!.getBoundingClientRect();
      const lr = document.querySelector('.oo-pdf-form-combo-list[role="listbox"]')!.getBoundingClientRect();
      const opt = document.querySelector('.oo-pdf-form-combo-option')!.getBoundingClientRect();
      const gapY = lr.top >= wr.bottom ? lr.top - wr.bottom : wr.top >= lr.bottom ? wr.top - lr.bottom : 0;
      const gapX = lr.left >= wr.right ? lr.left - wr.right : wr.left >= lr.right ? wr.left - lr.right : 0;
      return {
        inViewport: lr.left >= 0 && lr.top >= 0 && lr.right <= window.innerWidth + 1 && lr.bottom <= window.innerHeight + 1,
        horizontalOptions: opt.width > opt.height,
        nearField: gapX <= 12 && gapY <= 12,
      };
    }, item.name);
    expect(popupCheck.inViewport, `${item.label} list in viewport`).toBe(true);
    expect(popupCheck.horizontalOptions, `${item.label} list options horizontal`).toBe(true);
    expect(popupCheck.nearField, `${item.label} list adjacent to field`).toBe(true);

    // Close with Escape (keeps 'BeXta', the focus value when reopening) and verify saved /V without /I.
    await page.keyboard.press('Escape');
    await expect(list).toBeHidden();
    const { bytes: savedBytes } = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
      info.testId,
    );
    const savedPdf = await parsePdf(savedBytes);
    expect(readChoiceInspection(savedPdf, item.name).value, `${item.label} saved /V`).toBe('BeXta');
    expect(readChoiceInspection(savedPdf, item.name).indices, `${item.label} /I cleared`).toBeUndefined();
  });
}

// Leitstand re-check of the editable combo box (2026-12-15): after Escape past the typing timer the unsaved mark stayed on, as
// in text fields (form-unsaved-mark-after-escape). Back on the saved value with nothing else changed, the document is saved.
test('Escape after the timer in an editable combo leaves the document saved', async ({ page }, info) => {
  await openComboForm(page, info, { zoom: 100 });
  const mark = page.locator('.oo-pdf-doc-tab').getByLabel('Unsaved changes');
  await expect(mark).toHaveCount(0);
  const frei = comboInput(page, 'frei');
  await textInput(page, 'vor').focus();
  await page.keyboard.press('Tab');
  await expect(frei).toBeFocused();
  await page.keyboard.type('Verwerfen');
  await page.waitForTimeout(1000);
  await page.keyboard.press('Escape');
  await expect(frei).toHaveValue('Beta');
  await page.waitForTimeout(500);
  await expect(mark, 'back on the saved state').toHaveCount(0);
});

// Leitstand re-check on 8f2b44eb8 (Fund 2, 2 of 2): Ctrl+Z in an editable combo back to its value on focus left the unsaved
// mark on; text, multiline, comb and number fields were saved again (form-unsaved-mark-after-escape).
test('Ctrl+Z in an editable combo back to its value on focus leaves the document saved', async ({ page }, info) => {
  await openComboForm(page, info, { zoom: 100 });
  const mark = page.locator('.oo-pdf-doc-tab').getByLabel('Unsaved changes');
  await expect(mark).toHaveCount(0);
  const frei = comboInput(page, 'frei');
  await textInput(page, 'vor').focus();
  await page.keyboard.press('Tab');
  await expect(frei).toBeFocused();
  await page.keyboard.press('Control+a');
  await page.keyboard.type('Ver');
  await page.waitForTimeout(1200);
  await page.keyboard.type('werfen');
  await page.waitForTimeout(1000);
  await expect(mark).toHaveCount(1);
  // One Ctrl+Z per pause in typing: on a busy machine there are more pauses than the one above, at most one per letter.
  for (let i = 0; i < 9 && await frei.inputValue() !== 'Beta'; i += 1) {
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(350);
  }
  await expect(frei).toHaveValue('Beta');
  await page.waitForTimeout(1000);
  console.log(`[combo-undo-mark] in the field: ${await mark.count()}`);
  await page.keyboard.press('Tab');
  await page.waitForTimeout(500);
  console.log(`[combo-undo-mark] after Tab: ${await mark.count()}`);
  await expect(mark, 'back on the saved state').toHaveCount(0);
});
