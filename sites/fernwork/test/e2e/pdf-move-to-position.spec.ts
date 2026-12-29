import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import { openPdfTools, openPagesPanel, uploadPdf } from './util';

async function open(page: Page, info: TestInfo, count = 8) {
  const pdf = await PDFDocument.create();
  for (let i = 0; i < count; ++i) pdf.addPage([300, 400 + i]).drawText(`Section ${i + 1}`);
  const path = info.outputPath('sections.pdf');
  writeFileSync(path, await pdf.save());
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  await openPagesPanel(page);
}
const thumb = (page: Page, index: number) => page.locator(`.oo-pdf-thumb[data-page-index="${index}"]`);
const order = (page: Page) => page.locator('.oo-pdf-sheet').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-page-id')));
const position = (page: Page) => page.getByRole('textbox', { name: 'Move to', exact: true });

test('Move to positions separate pages as one block with one Undo', async ({ page }, info) => {
  await open(page, info);
  const original = await order(page);
  await thumb(page, 1).click();
  await thumb(page, 3).click({ modifiers: ['Control'] });
  await expect(position(page)).toHaveValue('2');
  await position(page).fill('5');
  await position(page).press('Enter');
  await expect.poll(() => order(page)).toEqual([0, 2, 4, 5, 1, 3, 6, 7].map(i => original[i]));
  await expect(position(page)).toHaveValue('5');
  await expect(page.locator('.oo-pdf-thumb.is-selected')).toHaveCount(2);
  await page.keyboard.press('Control+z');
  await expect.poll(() => order(page)).toEqual(original);
});

test('Move to clamps at either end and keeps the selected thumbnail in view', async ({ page }, info) => {
  await open(page, info, 50);
  const first = await thumb(page, 0).getAttribute('data-page-id');
  await expect(position(page)).toHaveAttribute('inputmode', 'numeric');
  for (const [value, index] of [['999', 49], ['0', 0]] as const) {
    await position(page).fill(value);
    await page.getByRole('button', { name: 'Move to position' }).click();
    await expect(thumb(page, index)).toHaveAttribute('data-page-id', first!);
    await expect(thumb(page, index)).toHaveClass(/is-active/);
    await expect(thumb(page, index)).toBeInViewport();
  }
});
