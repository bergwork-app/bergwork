import { test, expect } from '@playwright/test';
import { clickAndDownload, resetAppState } from './util';

// A file's own format decides the source (owner walkthrough 2026-10-22): a .docx opened
// while "From: Markdown" is selected switches to Word instead of dumping ZIP bytes into the text box; and an open
// preview follows the input instead of vanishing on every keystroke.

test.beforeEach(async ({ page }) => {
  await resetAppState(page);
});

test('opening a .docx from the Markdown source switches to Word and never fills the text box', async ({ page }) => {
  await page.goto('/tools/converters#documents');
  await page.fill('#doc-in', '# Quarterly notes\n\nAll **local**.');
  await page.selectOption('#doc-to', 'docx');
  const docx = await clickAndDownload(page, () => page.getByRole('button', { name: 'Convert & download' }).click(), 'docs-input');

  await page.reload();
  await expect(page.locator('#doc-from')).toHaveValue('md');
  await page.locator('#doc-open-text').setInputFiles({
    name: 'notes.docx',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    buffer: docx.bytes,
  });
  await expect(page.locator('#doc-from')).toHaveValue('docx');
  await expect(page.locator('#doc-file-name')).toHaveText('notes.docx');
  await expect(page.locator('#doc-in')).toBeHidden();
  expect(await page.locator('#doc-in').inputValue()).not.toContain('PK');
  await page.selectOption('#doc-to', 'html');
  await page.getByRole('button', { name: 'Preview' }).click();
  await expect(page.locator('#doc-preview-box')).toContainText('Quarterly notes');

  // And back: a Markdown file opened while Word is selected becomes text input again.
  await page.locator('#doc-dropzone input[type="file"]').setInputFiles({ name: 'readme.md', mimeType: 'text/markdown', buffer: Buffer.from('# Readme\n') });
  await expect(page.locator('#doc-from')).toHaveValue('md');
  await expect(page.locator('#doc-in')).toHaveValue('# Readme\n');
});

test('an open preview stays and follows typing and the target format', async ({ page }) => {
  await page.goto('/tools/converters#documents');
  await page.fill('#doc-in', '# Title\n\nFirst line.');
  await page.getByRole('button', { name: 'Preview' }).click();
  const preview = page.locator('#doc-preview-box');
  await expect(preview).toContainText('First line.');
  await page.evaluate(() => {
    const w = window as typeof window & { __hidden?: number };
    w.__hidden = 0;
    const box = document.querySelector('#doc-preview-box')!;
    const tick = () => { if (box.classList.contains('hidden')) w.__hidden! += 1; requestAnimationFrame(tick); };
    tick();
  });
  await page.locator('#doc-in').focus();
  await page.keyboard.press('End');
  await page.keyboard.type(' Second sentence.', { delay: 25 });
  await expect(preview).toContainText('First line. Second sentence.');
  await page.selectOption('#doc-to', 'md');
  await expect(preview.locator('pre')).toContainText('# Title');
  expect(await page.evaluate(() => (window as typeof window & { __hidden?: number }).__hidden), 'frames without the preview').toBe(0);
});

test('tables: a file in another format than "From" is read as what it is', async ({ page }) => {
  await page.goto('/tools/converters#table-convert');
  await page.selectOption('#tc-from', 'xlsx');
  await page.locator('#tc-drop input[type="file"]').setInputFiles({ name: 'people.csv', mimeType: 'text/csv', buffer: Buffer.from('name,age\nAda,36\n') });
  await expect(page.locator('#tc-from')).toHaveValue('csv');
  await page.selectOption('#tc-to', 'json');
  const result = await clickAndDownload(page, () => page.locator('#tc-convert').click(), 'file-source-table');
  expect(JSON.parse(result.bytes.toString('utf8'))).toEqual([{ name: 'Ada', age: '36' }]);
});

test('data: a binary file is refused instead of shown as garbage', async ({ page }) => {
  await page.goto('/tools/converters#data');
  await expect(page.locator('#dc-out')).toHaveValue(/name: Acme/);
  await page.locator('#dc-open').setInputFiles({ name: 'book.xlsx', mimeType: 'application/octet-stream', buffer: Buffer.from([0x50, 0x4b, 3, 4, 0, 0, 8, 0, 0, 0]) });
  await expect(page.locator('#dc-error')).toContainText('not a text data file');
  await expect(page.locator('#dc-out')).toHaveValue('');
});
