// Click test 2026-12-26: Ctrl+Z right after choosing a comment's status took the last letter of "Your name" back, or did nothing: the focus
// stays in the list, which has no text of its own. Outside of a text field Undo and Redo are the document's.
import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import { shippedDefaults } from './support/editor';
import { openEveryday, settle } from './support/everyday';
import { selectDrawerTool, selectPdfTool } from './util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)) });
test.setTimeout(120_000);

async function comment(page: Page, path: string) {
  const pdf = await PDFDocument.create();
  pdf.addPage([595, 842]);
  writeFileSync(path, await pdf.save({ useObjectStreams: false }));
  await openEveryday(page, path);
  const sheet = (await page.locator('.oo-pdf-sheet').first().boundingBox())!;
  await selectPdfTool(page, 'Comment');
  await page.mouse.click(sheet.x + sheet.width * 0.6, sheet.y + sheet.height * 0.3);
  await expect(page.locator('.oo-pdf-comment-popover textarea').first()).toBeFocused({ timeout: 10_000 });
  await page.keyboard.type('Check the amount');
  await page.mouse.click(sheet.x + sheet.width * 0.8, sheet.y + sheet.height * 0.6);
  await settle(page);
  await selectDrawerTool(page, 'Comments');
  return page.locator('.oo-pdf-comment-list');
}

test('Ctrl+Z and Ctrl+Y after choosing a comment status are the document\'s, in a text field they stay the field\'s', async ({ page }, info) => {
  const list = await comment(page, info.outputPath('sheet.pdf'));
  const name = list.getByRole('textbox', { name: 'Your name' }), status = list.getByRole('combobox', { name: 'Review status' });
  await name.click();
  await page.keyboard.type('Office A');
  await status.focus();
  await status.selectOption('Accepted');
  await expect(status).toHaveValue('Accepted', { timeout: 20_000 });
  await settle(page);
  await expect(status).toBeFocused();
  await page.keyboard.press('Control+z');
  await expect(status).toHaveValue('None', { timeout: 20_000 });
  await expect(name).toHaveValue('Office A');
  await settle(page);
  await status.focus();
  await page.keyboard.press('Control+y');
  await expect(status).toHaveValue('Accepted', { timeout: 20_000 });
  await expect(name).toHaveValue('Office A');
  // In the field itself the browser takes the typing back, the document stays.
  await settle(page);
  await name.click();
  await page.keyboard.press('End');
  await page.keyboard.type('B');
  await page.keyboard.press('Control+z');
  await expect(name).not.toHaveValue('Office AB');
  await expect(status).toHaveValue('Accepted');
});

test('the buttons of the comment list look like the editor\'s', async ({ page }, info) => {
  const list = await comment(page, info.outputPath('sheet.pdf'));
  await list.getByRole('button', { name: 'Reply', exact: true }).click();
  for (const name of ['Send', 'Cancel', 'Export XFDF', 'Import XFDF']) await expect(list.getByRole('button', { name, exact: true })).toHaveClass(/oo-ui-button/);
});
