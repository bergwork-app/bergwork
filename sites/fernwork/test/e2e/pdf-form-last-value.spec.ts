import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, PDFName } from 'pdf-lib';
import { clickAndDownload, openPdfTools, parsePdf, uploadPdf } from './util';

async function fixture(info: TestInfo) {
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([460, 420]);
  const form = pdf.getForm();
  const text = form.createTextField('text');
  text.setText('A');
  text.addToPage(sheet, { x: 30, y: 370, width: 140, height: 24 });
  form.createCheckBox('check').addToPage(sheet, { x: 30, y: 325, width: 20, height: 20 });
  const radio = form.createRadioGroup('radio');
  for (const [i, option] of ['A', 'B', 'C'].entries()) {
    radio.addOptionToPage(option, sheet, { x: 120 + 40 * i, y: 325, width: 18, height: 18 });
  }
  radio.select('A');
  const combo = form.createDropdown('combo');
  combo.addOptions(['A', 'B', 'C']);
  combo.select('A');
  combo.addToPage(sheet, { x: 30, y: 275, width: 140, height: 24 });
  for (const name of ['list', 'multi']) {
    const field = form.createOptionList(name);
    if (name === 'multi') field.enableMultiselect();
    field.addOptions(['A', 'B', 'C']);
    field.select('A');
    field.addToPage(sheet, { x: name === 'list' ? 30 : 220, y: 155, width: 140, height: 92 });
    field.setFontSize(12);
  }
  // Existing calculated values and the calculation order must survive. No script is executed.
  const total = form.createTextField('total');
  total.setText('123');
  total.enableReadOnly();
  total.addToPage(sheet, { x: 30, y: 98, width: 140, height: 24 });
  const manual = form.createTextField('manual');
  manual.setText('1');
  manual.addToPage(sheet, { x: 220, y: 98, width: 140, height: 24 });
  form.acroForm.dict.set(PDFName.of('CO'), pdf.context.obj([manual.ref, total.ref]));
  const file = info.outputPath('fields.pdf');
  writeFileSync(file, await pdf.save());
  return file;
}

async function openAndChange(page: Page, info: TestInfo, back: boolean, finishFirst = false) {
  await page.addInitScript(() => { (window as any).__fernworkPdfDebug = true; });
  await openPdfTools(page, 'document');
  await uploadPdf(page, await fixture(info));
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await page.evaluate(() => {
    const w = window as any, { kernel } = w.__fernworkPdfDebugRuntime;
    const apply = kernel.execute.bind(kernel);
    kernel.execute = async (request: any, ...rest: any[]) => {
      if (request.commands[0]?.type === 'form.set-value' && !w.releaseFirst) {
        await new Promise(resolve => { w.releaseFirst = resolve; });
      }
      return apply(request, ...rest);
    };
  });
  const field = (name: string) => page.locator('.oo-pdf-form-layer [data-field-name="' + name + '"]');
  const change = async (choice: number) => {
    const value = ['A', 'B', 'C'][choice];
    await field('text').fill(value);
    await field('text').press('Tab');
    await field('check').click();
    await field('radio').nth(choice).click();
    await field('combo').selectOption(value);
    await field('list').selectOption(value);
    await field('multi').selectOption(choice === 2 ? ['B', 'C'] : [value]);
    await field('manual').fill(String(choice + 1));
    await field('manual').press('Tab');
  };
  await change(1);
  await page.waitForFunction(() => !!(window as any).releaseFirst, undefined, { timeout: 5000 });
  if (finishFirst) {
    await page.evaluate(() => (window as any).releaseFirst());
    await page.waitForFunction(() => !(window as any).__fernworkPdfDebugRuntime.pendingCommits.size);
    await page.evaluate(() => { delete (window as any).releaseFirst; });
  }
  await change(back ? 0 : 2);
}

async function check(bytes: Buffer, back: boolean) {
  const form = (await parsePdf(bytes)).getForm();
  const expected = back ? 'A' : 'C';
  expect.soft(form.getTextField('text').getText(), 'text').toBe(expected);
  expect.soft(form.getCheckBox('check').isChecked(), 'check').toBe(false);
  expect.soft(form.getRadioGroup('radio').getSelected(), 'radio').toBe(expected);
  expect.soft(form.getDropdown('combo').getSelected(), 'combo').toEqual([expected]);
  expect.soft(form.getOptionList('list').getSelected(), 'list').toEqual([expected]);
  expect.soft(form.getOptionList('multi').getSelected(), 'multi').toEqual(back ? ['A'] : ['B', 'C']);
  expect.soft(form.getTextField('manual').getText(), 'manual').toBe(back ? '1' : '3');
  expect.soft(form.getTextField('total').getText(), 'calculated total').toBe('123');
  expect.soft(form.acroForm.dict.has(PDFName.of('CO'))).toBe(true);
}

for (const back of [true, false]) {
  test('saving while fields are being written keeps ' + (back ? 'the return to the original values' : 'the second choices'), async ({ page }, info) => {
    await openAndChange(page, info, back);
    const saved = await clickAndDownload(page, async () => {
      await page.keyboard.press('Control+s');
      await page.evaluate(() => (window as any).releaseFirst());
    }, info.testId);
    writeFileSync(info.outputPath('saved.pdf'), saved.bytes);
    await check(saved.bytes, back);
  });

  test('reload during a form write keeps ' + (back ? 'the return to the original values' : 'the second choices'), async ({ page }, info) => {
    await openAndChange(page, info, back, true);
    await page.waitForFunction(() => !!(window as any).releaseFirst, undefined, { timeout: 5000 });
    page.on('dialog', dialog => dialog.accept());
    await page.reload();
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
    await expect(page.locator('.oo-pdf-form-layer [data-field-name="text"]')).toHaveValue(back ? 'A' : 'C');
    const saved = await clickAndDownload(page, () => page.keyboard.press('Control+s'), info.testId);
    await check(saved.bytes, back);
  });
}
