// A text box opened again after Undo or Redo shows the text it has then, not the one typed last; leaving it untouched changes nothing
// (interne Notiz text-box-opens-with-undone-text).
import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import { shippedDefaults, waitIdle } from './support/editor';
import { installTransactionRejector } from './transaction-rejector';
import { clickAndDownload, extractPdfText, openPdfTools, selectPdfTool, uploadPdf } from './util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), viewport: { width: 1440, height: 900 } });
test.beforeEach(({ page }) => page.addInitScript(() => Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined })));

const field = (page: Page) => page.evaluate(() => {
  const node = document.activeElement as HTMLTextAreaElement | null;
  return node?.tagName === 'TEXTAREA' ? node.value : null;
});
async function box(page: Page, file: string) {
  const doc = await PDFDocument.create();
  doc.addPage([612, 700]);
  writeFileSync(file, await doc.save());
  await openPdfTools(page, 'edit');
  await uploadPdf(page, file);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await waitIdle(page, 30_000);
  const sheet = (await page.locator('.oo-pdf-sheet').first().boundingBox())!;
  const at = { x: sheet.x + 150, y: sheet.y + 250 };
  const beside = () => page.mouse.click(sheet.x + 420, sheet.y + 520);
  const leave = async () => { await beside(); await expect.poll(() => field(page)).toBeNull(); await waitIdle(page, 30_000); };
  const open = async () => { await page.mouse.dblclick(at.x + 12, at.y); await expect.poll(() => field(page), { timeout: 10_000 }).not.toBeNull(); };
  await selectPdfTool(page, 'Text');
  await page.mouse.click(at.x, at.y);
  await expect.poll(() => field(page), { timeout: 10_000 }).not.toBeNull();
  await page.keyboard.type('First second');
  await leave();
  await selectPdfTool(page, 'Select');
  const step = async (key: string) => { await page.keyboard.press(key); await waitIdle(page, 30_000); await page.waitForTimeout(700); };
  // Read back without spaces: the letters of a text box are written one by one.
  const saved = async (name: string) => (await extractPdfText((await clickAndDownload(page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), name)).bytes)).replace(/\s+/gu, '');
  return { open, beside, leave, step, saved };
}

test('words added and taken back with Ctrl+Z do not come back when the box is opened again; with Redo they do', async ({ page }, info) => {
  const { open, leave, step, saved } = await box(page, info.outputPath('added.pdf'));
  await open();
  await page.keyboard.press('Control+End');
  await page.keyboard.type(' third');
  await leave();
  await step('Control+z');
  await open();
  expect(await field(page)).toBe('First second');
  await leave();
  await step('Control+y');
  await open();
  expect(await field(page)).toBe('First second third');
  await leave();
  await step('Control+z');
  await open();
  await page.keyboard.press('Control+End');
  await page.keyboard.type(' new');
  await leave();
  expect(await saved('added')).toBe('Firstsecondnew');
});

for (const by of ['Ctrl+Z', 'the Undo button'] as const) test(`words deleted and brought back with ${by} stay when the box is opened and left again`, async ({ page }, info) => {
  const { open, leave, step, saved } = await box(page, info.outputPath('deleted.pdf'));
  await open();
  await page.keyboard.press('Control+End');
  for (let index = 0; index < ' second'.length; index += 1) await page.keyboard.press('Backspace');
  await leave();
  if (by === 'Ctrl+Z') await step('Control+z');
  else { await page.getByRole('button', { name: 'Undo', exact: true }).click(); await waitIdle(page, 30_000); await page.waitForTimeout(700); }
  await open();
  expect(await field(page)).toBe('First second');
  await leave();
  expect(await saved('deleted')).toBe('Firstsecond');
});

test('a box opened again right after typing still has what was typed', async ({ page }, info) => {
  const { open, saved, leave } = await box(page, info.outputPath('fast.pdf'));
  await open();
  await page.keyboard.press('Control+End');
  await page.keyboard.type(' third');
  await page.keyboard.press('Control+Enter');
  await open();
  expect(await field(page)).toBe('First second third');
  await page.keyboard.press('Control+End');
  await page.keyboard.type('!');
  await leave();
  expect(await saved('fast')).toBe('Firstsecondthird!');
});

test('Ctrl+Z at once after leaving the box: it opens with what Undo left', async ({ page }, info) => {
  const { open, leave, saved, beside } = await box(page, info.outputPath('at-once.pdf'));
  await open();
  await page.keyboard.press('Control+End');
  await page.keyboard.type(' third');
  await beside();
  await page.keyboard.press('Control+z');
  await open();
  await expect.poll(() => field(page)).toBe('First second');
  await waitIdle(page, 30_000);
  expect(await field(page)).toBe('First second');
  await leave();
  expect(await saved('at-once')).toBe('Firstsecond');
});

test('a text the document refused is in the box again when it is opened, and leaving it writes it', async ({ page }, info) => {
  await installTransactionRejector(page);
  const { open, leave, saved } = await box(page, info.outputPath('refused.pdf'));
  const notice = page.getByRole('alert', { name: 'Text not applied' });
  await open();
  await page.keyboard.press('Control+End');
  await page.keyboard.type(' third');
  await page.evaluate(() => { (window as any).__pdfTransactionFault.remaining += 1; });
  await leave();
  await expect(notice).toContainText('First second third');
  await open();
  expect(await field(page)).toBe('First second third');
  await leave();
  await expect(notice).toHaveCount(0);
  expect(await saved('refused')).toBe('Firstsecondthird');
});

test('another document in between: the box still opens with what Undo left', async ({ page }, info) => {
  const { open, leave, step, saved } = await box(page, info.outputPath('first.pdf'));
  await open();
  await page.keyboard.press('Control+End');
  for (let index = 0; index < ' second'.length; index += 1) await page.keyboard.press('Backspace');
  await leave();
  await step('Control+z');
  const other = await PDFDocument.create();
  other.addPage([612, 700]);
  writeFileSync(info.outputPath('other.pdf'), await other.save());
  await uploadPdf(page, info.outputPath('other.pdf'));
  await expect(page.locator('.oo-pdf-doc-menu-button')).toContainText('other.pdf');
  await waitIdle(page, 30_000);
  await page.locator('.oo-pdf-doc-menu-button').click();
  await page.locator('.oo-pdf-doc-menu-list').getByRole('button', { name: /^first\.pdf/ }).first().click();
  await expect(page.locator('.oo-pdf-doc-menu-button')).toContainText('first.pdf');
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await waitIdle(page, 30_000);
  await selectPdfTool(page, 'Select');
  await open();
  expect(await field(page)).toBe('First second');
  await leave();
  expect(await saved('first')).toBe('Firstsecond');
});

for (const kind of ['a shape', 'a comment', 'a form field'] as const) test(`${kind}: words brought back with Ctrl+Z stay when it is opened and left again`, async ({ page }, info) => {
  const doc = await PDFDocument.create(), sheetOf = doc.addPage([612, 700]);
  if (kind === 'a form field') {
    const text = doc.getForm().createTextField('name');
    text.addToPage(sheetOf, { x: 100, y: 430, width: 260, height: 26 });
  }
  const file = info.outputPath('other-fields.pdf');
  writeFileSync(file, await doc.save());
  await openPdfTools(page, kind === 'a form field' ? 'document' : 'edit');
  await uploadPdf(page, file);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await waitIdle(page, 30_000);
  const sheet = (await page.locator('.oo-pdf-sheet').first().boundingBox())!;
  const at = { x: sheet.x + 180, y: sheet.y + 250 }, away = { x: sheet.x + 480, y: sheet.y + 560 };
  const text = () => page.evaluate(() => { const node = document.activeElement as HTMLInputElement | null; return node && ['TEXTAREA', 'INPUT'].includes(node.tagName) ? node.value : null; });
  const settled = async () => { await waitIdle(page, 30_000); await page.waitForTimeout(900); };
  const leave = async () => { await page.mouse.click(away.x, away.y); await settled(); };
  const open = async () => {
    if (kind === 'a shape') await page.mouse.dblclick(at.x, at.y);
    else if (kind === 'a comment') { await page.locator('.oo-pdf-object.type-comment').first().click(); await page.locator('.oo-pdf-comment-popover textarea').first().click(); }
    else await page.locator('.oo-pdf-form-field input').first().click();
    await expect.poll(text, { timeout: 10_000 }).not.toBeNull();
  };
  if (kind === 'a shape') {
    await selectPdfTool(page, 'Rect');
    await page.mouse.move(at.x - 90, at.y - 40);
    await page.mouse.down();
    await page.mouse.move(at.x + 110, at.y + 40, { steps: 6 });
    await page.mouse.up();
    await settled();
    await selectPdfTool(page, 'Select');
    await open();
  } else if (kind === 'a comment') {
    await selectPdfTool(page, 'Comment');
    await page.mouse.click(at.x, at.y);
    await expect(page.locator('.oo-pdf-comment-popover textarea').first()).toBeFocused({ timeout: 10_000 });
  } else await open();
  await page.keyboard.type('First second');
  await leave();
  if (kind === 'a comment') await selectPdfTool(page, 'Select');
  await open();
  await page.keyboard.press('Control+End');
  for (let index = 0; index < ' second'.length; index += 1) await page.keyboard.press('Backspace');
  await leave();
  await page.keyboard.press('Control+z');
  await settled();
  await open();
  expect(await text()).toBe('First second');
  await leave();
  await open();
  expect(await text(), 'left untouched').toBe('First second');
});
