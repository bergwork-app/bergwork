import { test, expect } from '@playwright/test';
import { PDFName, PDFDocument, degrees } from 'pdf-lib';
import { writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { openPdfTools, uploadPdf, switchTab, clickAndDownload, parsePdf, extractPdfText, validatePdfWithExternalReaders } from './util';

test.use({ actionTimeout: 20000 });

for (const rotation of [90, 270]) test(`authored field text stays upright on a ${rotation}-degree page in an external reader`, async ({ page }, testInfo) => {
  const source = await PDFDocument.create();
  source.addPage([400, 250]).setRotation(degrees(rotation));
  const input = testInfo.outputPath(`rotated-${rotation}.pdf`);
  writeFileSync(input, await source.save());
  await openPdfTools(page, 'forms');
  await uploadPdf(page, input);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  await switchTab(page, 'forms');
  const drawer = page.locator('.oo-pdf-drawer');
  await drawer.getByRole('radio', { name: 'Design fields' }).check();
  const designer = drawer.getByLabel('Form designer', { exact: true });
  await designer.getByLabel('Field name', { exact: true }).fill('upright');
  await designer.getByRole('button', { name: 'Add form field', exact: true }).click();
  await expect(designer.getByRole('status')).toContainText('Field added', { timeout: 30000 });
  await drawer.getByRole('radio', { name: 'Fill in' }).check();
  await drawer.locator('[data-field-name="upright"]').fill('UPRIGHT');
  const output = await clickAndDownload(page, () => page.click('#forms-save'), `upright-${rotation}`);
  expect(validatePdfWithExternalReaders(output.path).length).toBeGreaterThan(0);
  const bbox = execFileSync('pdftotext', ['-bbox', output.path, '-'], { encoding: 'utf8' });
  const word = bbox.match(/<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">UPRIGHT<\/word>/);
  expect(word, 'Full field value must be visible to Poppler').not.toBeNull();
  expect(Number(word![3]) - Number(word![1])).toBeGreaterThan(3 * (Number(word![4]) - Number(word![2])));
});

test('form authoring is native, undoable, recoverable and editable after export', async ({ page }) => {
  test.setTimeout(120_000);
  await openPdfTools(page, 'forms');
  await uploadPdf(page, 'text-basic.pdf');
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  await switchTab(page, 'forms');
  const drawer = page.locator('.oo-pdf-drawer');
  await drawer.getByRole('radio', { name: 'Design fields' }).check();
  const designer = drawer.getByLabel('Form designer', { exact: true });
  await designer.getByLabel('Field name', { exact: true }).fill('customer_name');
  await designer.getByLabel('Accessible label').fill('Customer name');
  await designer.getByRole('button', { name: 'Add form field', exact: true }).click();
  await expect(designer.getByRole('status')).toContainText('Field added', { timeout: 30000 });
  await expect(page.locator('.oo-pdf-form-layer [data-field-name="customer_name"]')).toHaveCount(1);
  await drawer.getByRole('radio', { name: 'Fill in' }).check();
  await expect(drawer.locator('[data-field-name="customer_name"]')).toBeVisible();
  await drawer.locator('[data-field-name="customer_name"]').fill('Ada Lovelace');
  let output = await clickAndDownload(page, () => page.click('#forms-save'), 'designer-created');
  let pdf = await parsePdf(output.bytes);
  expect(pdf.getForm().getTextField('customer_name').getText()).toBe('Ada Lovelace');
  expect(await extractPdfText(output.bytes)).toContain('Hello World');
  expect(validatePdfWithExternalReaders(output.path).length).toBeGreaterThan(0);
  await drawer.getByRole('radio', { name: 'Design fields' }).check();
  await designer.getByLabel('Design field').selectOption({ label: 'customer_name · Page 1' });
  await designer.getByLabel('Field name', { exact: true }).fill('client_name');
  await designer.getByLabel('Required field').check();
  await designer.getByRole('button', { name: 'Apply field changes' }).click();
  await expect(designer.getByRole('status')).toContainText('updated');
  await designer.getByRole('button', { name: 'Delete field', exact: true }).click();
  await expect(designer.getByRole('status')).toContainText('deleted');
  await drawer.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await switchTab(page, 'forms');
  await drawer.getByRole('radio', { name: 'Fill in' }).check();
  await expect(drawer.locator('[data-field-name="client_name"]')).toHaveValue('Ada Lovelace');
  await page.waitForTimeout(1000);
  await page.reload();
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30000 });
  await switchTab(page, 'forms');
  await expect(drawer.locator('[data-field-name="client_name"]')).toHaveValue('Ada Lovelace');
  output = await clickAndDownload(page, () => page.click('#forms-save'), 'designer-recovered');
  pdf = await parsePdf(output.bytes);
  expect(pdf.getForm().getTextField('client_name').isRequired()).toBe(true);
  expect(pdf.getForm().getTextField('client_name').getText()).toBe('Ada Lovelace');
  expect(pdf.getForm().getFieldMaybe('customer_name')).toBeUndefined();
  for (const p of pdf.getPages()) for (const ref of p.node.Annots()?.asArray() || []) expect(pdf.context.lookup(ref)).toBeTruthy();
  await uploadPdf(page, output.path);
  await switchTab(page, 'forms');
  await drawer.getByRole('radio', { name: 'Design fields' }).check();
  await designer.getByLabel('Design field').selectOption({ label: 'client_name · Page 1' });
  await expect(designer.getByLabel('Required field')).toBeChecked();
});

test('checkbox, choice and radio authoring remains live and fillable through a page duplicate', async ({ page }) => {
  test.setTimeout(120_000);
  await openPdfTools(page, 'forms');
  await uploadPdf(page, 'form-simple.pdf');
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  await switchTab(page, 'forms');
  const drawer = page.locator('.oo-pdf-drawer');
  await drawer.getByRole('radio', { name: 'Design fields' }).check();
  const designer = drawer.getByLabel('Form designer', { exact: true });
  for (const [kind, name] of [['checkbox', 'approval'], ['dropdown', 'delivery'], ['radio', 'contact']]) {
    await designer.getByRole('combobox', { name: 'Field type', exact: true }).selectOption(kind);
    await designer.getByLabel('Field name', { exact: true }).fill(name);
    await designer.getByRole('button', { name: 'Add form field', exact: true }).click();
    await expect(designer.getByRole('status')).toContainText('Field added', { timeout: 30000 });
  }
  await drawer.getByRole('radio', { name: 'Fill in' }).check();
  await drawer.locator('[data-field-name="approval"]').check();
  await drawer.locator('[data-field-name="delivery"]').selectOption('Yes');
  await drawer.locator('[data-field-name="contact"]').selectOption('No');
  const choice = page.locator('.oo-pdf-form-layer select[data-field-name="delivery"]');
  await expect(choice).toHaveValue('Yes');
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await expect.poll(() => choice.evaluate(element => {
      const style = getComputedStyle(element);
      return element.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom) >= parseFloat(style.fontSize);
    })).toBe(true);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  const { bytes, path } = await clickAndDownload(page, () => page.click('#forms-save'), 'designer-types');
  const pdf = await parsePdf(bytes);
  expect(pdf.getForm().getCheckBox('approval').isChecked()).toBe(true);
  expect(pdf.getForm().getDropdown('delivery').getSelected()).toEqual(['Yes']);
  expect(pdf.getForm().getRadioGroup('contact').getSelected()).toBe('No');
  expect(pdf.getForm().getRadioGroup('contact').acroField.getWidgets()).toHaveLength(2);
  expect(validatePdfWithExternalReaders(path).length).toBeGreaterThan(0);
  await switchTab(page, 'organize');
  await page.getByRole('button', { name: /^Duplicate$/ }).click();
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(2);
  await switchTab(page, 'forms');
  await expect(drawer.locator('[data-field-name="delivery"]')).toHaveValue('Yes');
  const duplicate = await clickAndDownload(page, () => page.click('#forms-save'), 'designer-duplicate');
  const duplicatedPdf = await parsePdf(duplicate.bytes);
  expect(duplicatedPdf.getPageCount()).toBe(2);
  const duplicatedApprovals = duplicatedPdf.getForm().getFields()
    .filter(field => field.getName().startsWith('approval'));
  expect(duplicatedApprovals).toHaveLength(2);
  expect(new Set(duplicatedApprovals.map(field => field.getName())).size).toBe(2);
  const duplicateApprovalName = duplicatedApprovals.map(field => field.getName())
    .find(name => name !== 'approval')!;
  expect(validatePdfWithExternalReaders(duplicate.path).length).toBeGreaterThan(0);
  await drawer.getByRole('radio', { name: 'Design fields' }).check();
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  await designer.getByLabel('Design field').selectOption({ label: 'approval · Page 1' });
  await designer.getByLabel('Field name', { exact: true }).fill('first_page_approval');
  await designer.getByRole('button', { name: 'Apply field changes', exact: true }).click();
  await expect(designer.getByRole('status')).toContainText('updated');
  await drawer.getByRole('radio', { name: 'Fill in' }).check();
  await drawer.getByRole('checkbox', { name: /^Approval / }).check();
  const designedCopy = await clickAndDownload(page, () => page.click('#forms-save'), 'designer-topology-live');
  const copy = await parsePdf(designedCopy.bytes);
  expect(copy.getForm().getCheckBox('first_page_approval').isChecked()).toBe(true);
  expect(copy.getForm().getCheckBox(duplicateApprovalName).isChecked()).toBe(true);
  expect(String(copy.getForm().getCheckBox(duplicateApprovalName).acroField.getWidgets()[0].dict.get(PDFName.of('P'))))
    .toBe(String(copy.getPages()[1].ref));
});
