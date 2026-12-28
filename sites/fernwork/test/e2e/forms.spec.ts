import { test, expect } from '@playwright/test';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFString, StandardFonts } from 'pdf-lib';
import { openPdfTools, uploadPdf, switchTab, clickAndDownload, parsePdf, clearToasts, extractPdfText, validatePdfWithExternalReaders, validatePdfWithQpdfWasm, selectAllObjects, selectPdfTool, closeToolsDrawer, externalPdf, missingExternalPdf } from './util';

// A hybrid form: AcroForm fields plus an XFA packet that repeats the values.
async function hybridXfaFormFixture() {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([420, 300]);
  page.drawText('Your name', { x: 30, y: 240, size: 12, font });
  pdf.getForm().createTextField('topmostSubform[0].Page1[0].name[0]').addToPage(page, { x: 110, y: 232, width: 200, height: 22 });
  const xdp = '<?xml version="1.0"?><xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/"><xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/">'
    + '<xfa:data><topmostSubform><name>Old XFA value</name></topmostSubform></xfa:data></xfa:datasets></xdp:xdp>';
  const acroForm = pdf.catalog.lookup(PDFName.of('AcroForm'), PDFDict);
  acroForm.set(PDFName.of('XFA'), pdf.context.register(pdf.context.flateStream(xdp)));
  const path = join(mkdtempSync(join(tmpdir(), 'fernwork-xfa-')), 'hybrid-xfa.pdf');
  writeFileSync(path, await pdf.save({ updateFieldAppearances: false }));
  return path;
}

// Filled fields plus a push-button image field (3 widgets) and a signature
// field, like the D&D character sheet's "CHARACTER IMAGE".
async function mixedFieldsFixture() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([420, 400]);
  const form = pdf.getForm();
  form.createTextField('Name').addToPage(page, { x: 30, y: 340, width: 200, height: 22 });
  form.createTextField('Age').addToPage(page, { x: 30, y: 300, width: 80, height: 22 });
  const button = form.createButton('CHARACTER IMAGE');
  for (const y of [120, 170, 220]) button.addToPage('', page, { x: 30, y, width: 120, height: 40 });
  const signatureField = pdf.context.obj({
    FT: 'Sig', T: PDFString.of('Signature1'), Type: 'Annot', Subtype: 'Widget', Rect: [250, 40, 390, 90], F: 4, P: page.ref,
  });
  const signatureRef = pdf.context.register(signatureField);
  page.node.addAnnot(signatureRef);
  form.acroForm.addField(signatureRef);
  const path = join(mkdtempSync(join(tmpdir(), 'fernwork-fields-')), 'mixed-fields.pdf');
  writeFileSync(path, await pdf.save());
  return path;
}

function expectNoOrphanWidgets(doc: Awaited<ReturnType<typeof parsePdf>>) {
  const acroForm = doc.context.lookup(doc.catalog.get(PDFName.of('AcroForm')));
  const fields = acroForm instanceof PDFDict
    ? doc.context.lookup(acroForm.get(PDFName.of('Fields')))
    : null;
  expect(fields).toBeInstanceOf(PDFArray);
  expect((fields as PDFArray).size()).toBeGreaterThan(0);
  for (const page of doc.getPages()) {
    const annots = doc.context.lookup(page.node.get(PDFName.of('Annots')));
    if (!(annots instanceof PDFArray)) continue;
    for (let index = 0; index < annots.size(); index += 1) {
      const annotation = doc.context.lookup(annots.get(index));
      expect(annotation).toBeInstanceOf(PDFDict);
      if (String((annotation as PDFDict).get(PDFName.of('Subtype'))) !== '/Widget') continue;
      const parent = doc.context.lookup((annotation as PDFDict).get(PDFName.of('Parent')));
      expect(parent).toBeInstanceOf(PDFDict);
    }
  }
}

function expectNoInteractiveFormReferences(doc: Awaited<ReturnType<typeof parsePdf>>) {
  expect(doc.catalog.get(PDFName.of('AcroForm'))).toBeUndefined();
  for (const page of doc.getPages()) {
    const annots = doc.context.lookup(page.node.get(PDFName.of('Annots')));
    if (!(annots instanceof PDFArray)) continue;
    for (let index = 0; index < annots.size(); index += 1) {
      const annotation = doc.context.lookup(annots.get(index));
      expect(annotation).toBeTruthy();
      expect(String((annotation as PDFDict).get(PDFName.of('Subtype')))).not.toBe('/Widget');
    }
  }
}

test.describe('Forms tab', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => { try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } sessionStorage.clear(); } catch {} });
  });

  test('T1-6 detects AcroForm fields and fills them', async ({ page }) => {
    await openPdfTools(page, 'forms');
    await uploadPdf(page, 'form-simple.pdf');
    await switchTab(page, 'forms');
    await clearToasts(page);

    // Fields are listed without a "detect" step and carry their field name.
    await expect(page.locator('#forms-field-list [data-field-name="name"]')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('#forms-field-list [data-field-name="email"]')).toBeVisible();
    await expect(page.locator('#forms-field-list [data-field-name="subscribe"]')).toBeVisible();

    const textInputs = page.locator('#forms-field-list input:not([type="checkbox"])');
    await textInputs.nth(0).fill('Alice Tester');
    await textInputs.nth(1).fill('alice@example.com');
    await page.locator('#forms-field-list input[type="checkbox"]').check();

    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
    const { bytes, path } = await clickAndDownload(page, () => page.click('#forms-save'), 'forms-fill');
    const doc = await parsePdf(bytes);
    const form = doc.getForm();
    const names = form.getFields().map(field => field.getName());
    expect(names).toEqual(expect.arrayContaining(['name', 'email', 'subscribe']));
    expect(form.getTextField('name').getText()).toBe('Alice Tester');
    expect(form.getTextField('email').getText()).toBe('alice@example.com');
    expect(form.getCheckBox('subscribe').isChecked()).toBe(true);
    expectNoOrphanWidgets(doc);
    expect((await validatePdfWithQpdfWasm(bytes)).pageCount).toBe(1);
    expect(validatePdfWithExternalReaders(path).length).toBeGreaterThan(0);
  });

  test('T1-6 flatten on save removes interactive form', async ({ page }) => {
    await openPdfTools(page, 'forms');
    await uploadPdf(page, 'form-simple.pdf');
    await switchTab(page, 'forms');
    await clearToasts(page);

    await expect(page.locator('#forms-field-list [data-field-name="name"]')).toBeVisible({ timeout: 15_000 });
    await page.locator('#forms-field-list input:not([type="checkbox"])').first().fill('Flat Tester');
    await page.check('#forms-flatten');

    await expect(page.locator('.oo-pdf-viewport'))
      .toHaveAttribute('data-pdf-session-status', 'open');
    const { bytes, path } = await clickAndDownload(page, () => page.click('#forms-save'), 'forms-flat');
    const doc = await parsePdf(bytes);
    expectNoInteractiveFormReferences(doc);
    expect(doc.getForm().getFields()).toHaveLength(0);
    expect(await extractPdfText(bytes)).toContain('Flat Tester');
    expect((await validatePdfWithQpdfWasm(bytes)).pageCount).toBe(1);
    expect(validatePdfWithExternalReaders(path).length).toBeGreaterThan(0);
  });

  test('form save preserves duplicated pages and current metadata', async ({ page }) => {
    await openPdfTools(page, 'forms');
    await uploadPdf(page, 'form-simple.pdf');
    await switchTab(page, 'forms');
    await expect(page.locator('#forms-field-list [data-field-name="name"]')).toBeVisible({ timeout: 15_000 });
    await page.locator('#forms-field-list input:not([type="checkbox"])').first().fill('Current State');

    await switchTab(page, 'organize');
    await page.getByRole('button', { name: /^Duplicate$/ }).click();
    await expect(page.locator('.oo-pdf-sheet')).toHaveCount(2);
    await switchTab(page, 'metadata');
    await page.getByLabel('Title').fill('FORM CURRENT DOCUMENT');
    await switchTab(page, 'forms');

    const { bytes, path } = await clickAndDownload(page, () => page.click('#forms-save'), 'forms-current-state');
    const doc = await parsePdf(bytes);
    expect(doc.getPageCount()).toBe(2);
    expect(doc.getTitle()).toBe('FORM CURRENT DOCUMENT');
    const names = doc.getForm().getFields().map(field => field.getName());
    expect(names).toHaveLength(6);
    expect(new Set(names).size).toBe(6);
    expect(names).toContain('name');
    expectNoOrphanWidgets(doc);
    expect((await validatePdfWithQpdfWasm(bytes)).pageCount).toBe(2);
    expect(validatePdfWithExternalReaders(path).length).toBeGreaterThan(0);
  });

  test('T2-4 forms drawer handles a PDF without AcroForm fields', async ({ page }) => {
    await openPdfTools(page, 'forms');
    await uploadPdf(page, 'text-basic.pdf');
    await switchTab(page, 'forms');
    await clearToasts(page);

    await expect(page.locator('.oo-pdf-drawer-panel')).toContainText('no fillable form fields', { timeout: 15_000 });
    await expect(page.locator('#forms-field-list input, #forms-field-list select')).toHaveCount(0);
    await expect(page.locator('#forms-save')).toBeDisabled();
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
      'data-pdf-session-status',
      'open',
    );
  });
  test('a field is filled by clicking it on the page; the value is undoable, survives a reload and is in the normal export', async ({ page }) => {
    test.setTimeout(120_000);
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'form-simple.pdf');
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });

    const nameField = page.locator('.oo-pdf-form-layer input[data-field-name="name"]');
    const subscribe = page.locator('.oo-pdf-form-layer [role="checkbox"][data-field-name="subscribe"]');
    const undo = page.getByRole('button', { name: 'Undo', exact: true });
    const unsaved = page.locator('.oo-pdf-doc-tab.is-active .oo-pdf-unsaved');
    await expect(nameField).toBeVisible({ timeout: 15_000 });
    await expect(unsaved).toHaveCount(0);

    // Reading (Pan) is the default tool: a plain click types into the field.
    await nameField.click();
    await page.keyboard.type('Jörg Weiß');
    await page.keyboard.press('Tab');
    await page.keyboard.type('joerg@example.com');
    await subscribe.click();
    await expect(subscribe).toHaveAttribute('aria-checked', 'true');
    await expect(unsaved).toHaveCount(1);
    await expect(undo).toBeEnabled();

    // The Forms panel shows the same values.
    await switchTab(page, 'forms');
    await expect(page.locator('#forms-field-list [data-field-name="name"]')).toHaveValue('Jörg Weiß', { timeout: 15_000 });
    await expect(page.locator('#forms-field-list [data-field-name="subscribe"]')).toBeChecked();

    // Undo takes back the last change only.
    await closeToolsDrawer(page);
    await undo.click();
    await expect(subscribe).toHaveAttribute('aria-checked', 'false');
    await expect(nameField).toHaveValue('Jörg Weiß');
    await page.getByRole('button', { name: 'Redo', exact: true }).click();
    await expect(subscribe).toHaveAttribute('aria-checked', 'true');

    // The recovery copy is written 350 ms after the last change (a real browser
    // asks before leaving earlier than that; Playwright dismisses the prompt).
    await page.waitForTimeout(900);
    await page.reload();
    await expect(page.locator('.oo-pdf-form-layer input[data-field-name="name"]')).toHaveValue('Jörg Weiß', { timeout: 30_000 });
    await expect(page.locator('.oo-pdf-form-layer [role="checkbox"][data-field-name="subscribe"]')).toHaveAttribute('aria-checked', 'true');

    const { bytes, path } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'forms-on-page');
    const doc = await parsePdf(bytes);
    const form = doc.getForm();
    expect(form.getTextField('name').getText()).toBe('Jörg Weiß');
    expect(form.getTextField('email').getText()).toBe('joerg@example.com');
    expect(form.getCheckBox('subscribe').isChecked()).toBe(true);
    // The value is drawn, not only stored: the widget has an appearance stream.
    expect(form.getTextField('name').acroField.getWidgets()[0].getNormalAppearance()).toBeTruthy();
    expectNoOrphanWidgets(doc);
    expect((await validatePdfWithQpdfWasm(bytes)).pageCount).toBe(1);
    expect(validatePdfWithExternalReaders(path).length).toBeGreaterThan(0);
  });

  test('fields keep their values but take no clicks while a drawing tool is active', async ({ page }) => {
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'form-simple.pdf');
    const nameField = page.locator('.oo-pdf-form-layer input[data-field-name="name"]');
    await expect(nameField).toBeVisible({ timeout: 15_000 });
    await nameField.click();
    await page.keyboard.type('Stays visible');
    await page.keyboard.press('Enter');
    await selectPdfTool(page, 'Rect');
    await expect(nameField).toHaveValue('Stays visible');
    await expect(nameField).toHaveCSS('pointer-events', 'none');
    await selectAllObjects(page);
    await expect(nameField).toHaveCSS('pointer-events', 'auto');
  });

  test('a hybrid XFA form says, persistently, that export keeps only the AcroForm layer', async ({ page }) => {
    test.setTimeout(120_000);
    const warnings: string[] = [];
    page.on('console', message => { if (['warning', 'error'].includes(message.type())) warnings.push(message.text()); });
    await openPdfTools(page, 'forms');
    await uploadPdf(page, await hybridXfaFormFixture());
    await switchTab(page, 'forms');
    const note = page.getByRole('note', { name: 'XFA form data' });
    await expect(note).toContainText('the exported PDF will not contain the XFA layer', { timeout: 15_000 });
    const field = page.locator('#forms-field-list [data-field-name="topmostSubform[0].Page1[0].name[0]"]');
    await field.fill('Ada Lovelace');
    await field.press('Tab');
    await page.waitForTimeout(6_000);
    await expect(note).toBeVisible();

    const { bytes, path } = await clickAndDownload(page, () => page.getByRole('button', { name: /^Save PDF$/ }).click(), 'forms-xfa');
    const doc = await parsePdf(bytes);
    const acroForm = doc.catalog.lookup(PDFName.of('AcroForm'), PDFDict);
    expect(acroForm.get(PDFName.of('XFA'))).toBeUndefined();
    expect(doc.getForm().getTextField('topmostSubform[0].Page1[0].name[0]').getText()).toBe('Ada Lovelace');
    expect(validatePdfWithExternalReaders(path).length).toBeGreaterThan(0);
    const report = await page.evaluate(() => (window as any).__fernworkLastPdfExportReport);
    expect(report.summary.xfaRemoved).toBe(true);
    expect(report.warnings.join(' ')).toContain('does not contain the XFA layer');
    expect(warnings.filter(text => /XFA/i.test(text))).toEqual([]);

    await note.getByRole('button', { name: 'Dismiss' }).click();
    await expect(note).toBeHidden();
  });

  test('non-fillable fields are listed as such so the field count matches the PDF', async ({ page }) => {
    await openPdfTools(page, 'forms');
    await uploadPdf(page, await mixedFieldsFixture());
    await switchTab(page, 'forms');
    const panel = page.locator('.oo-pdf-drawer-panel');
    await expect(panel).toContainText('4 fields, 2 fillable', { timeout: 15_000 });
    await expect(page.locator('#forms-field-list input[data-field-name]')).toHaveCount(2);
    const button = page.locator('#forms-field-list [data-non-fillable-field-name="CHARACTER IMAGE"]');
    await expect(button).toHaveCount(1);
    await expect(button).toContainText('Button \u2013 not fillable here');
    await expect(page.locator('#forms-field-list [data-non-fillable-field-name="Signature1"]'))
      .toContainText('Signature field');
    await expect(button.locator('input, select, textarea')).toHaveCount(0);
  });

  test('IRS 1040 hybrid form shows the XFA note and exports compactly', async ({ page }) => {
    const irs = externalPdf('FERNWORK_IRS_F1040_PDF', 'external-irs-f1040-2025.pdf');
    test.skip(!existsSync(irs), missingExternalPdf(irs));
    test.setTimeout(120_000);
    await openPdfTools(page, 'forms');
    await uploadPdf(page, irs);
    await switchTab(page, 'forms');
    await expect(page.getByRole('note', { name: 'XFA form data' })).toBeVisible({ timeout: 30_000 });
    const firstField = page.locator('#forms-field-list [data-field-name]:not([type=checkbox])').first();
    const fieldName = await firstField.getAttribute('data-field-name');
    await firstField.fill('Ada Lovelace QA');
    await firstField.press('Tab');
    // The value has reached the document once the on-page field shows it.
    await expect(page.locator(`.oo-pdf-form-layer [data-field-name="${fieldName}"]`)).toHaveValue('Ada Lovelace QA');
    const { bytes, path } = await clickAndDownload(page, () => page.getByRole('button', { name: /^Save PDF$/ }).click(), 'forms-irs');
    // The source carries an Adobe usage-rights signature that the rewrite
    // breaks anyway; it must not keep the export from being repacked.
    expect(bytes.byteLength).toBeLessThanOrEqual(readFileSync(irs).byteLength * 1.2);
    expect(bytes.toString('latin1')).toMatch(/\/Type\s*\/ObjStm/);
    const doc = await parsePdf(bytes);
    expect(doc.catalog.lookup(PDFName.of('AcroForm'), PDFDict).get(PDFName.of('XFA'))).toBeUndefined();
    expect(validatePdfWithExternalReaders(path).length).toBeGreaterThan(0);
  });

  test('D&D character sheet lists its image button', async ({ page }) => {
    const sheet = externalPdf('FERNWORK_DOD_CHARACTER_PDF', 'external-pdf-lib-dod-character.pdf');
    test.skip(!existsSync(sheet), missingExternalPdf(sheet));
    await openPdfTools(page, 'forms');
    await uploadPdf(page, sheet);
    await switchTab(page, 'forms');
    await expect(page.locator('.oo-pdf-drawer-panel')).toContainText('14 fields, 13 fillable', { timeout: 30_000 });
    await expect(page.locator('#forms-field-list [data-non-fillable-field-name="CHARACTER IMAGE"]'))
      .toContainText('not fillable here');
  });
});
