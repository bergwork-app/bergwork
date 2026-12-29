import { expect, test, type Page } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { gateNextCommit } from './support/everyday';
import { shippedDefaults } from './support/editor';
import { clickDocTab, fixturePath, openPdfTools, selectAllObjects, uploadPdf } from './util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)) });

const line = (page: Page, text: string) => page.locator(`.oo-pdf-textbox[data-current-text="${text}"]`);
const ready = (page: Page) => expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');

async function leaveFieldOpen(page: Page, text: string, file = 'text-basic.pdf', original = 'Hello World') {
  await openPdfTools(page, 'document');
  await uploadPdf(page, file);
  await ready(page);
  await selectAllObjects(page);
  await line(page, original).dblclick();
  const field = page.locator('.oo-pdf-textbox textarea');
  await field.press('ControlOrMeta+a');
  await page.keyboard.type(text);
  await expect(field).toHaveValue(text);
}

async function openAnother(page: Page, via: string) {
  const file = { name: 'second.pdf', mimeType: 'application/pdf', buffer: readFileSync(fixturePath('bookmarked.pdf')) };
  const chooser = via === 'Ctrl+O' ? page.waitForEvent('filechooser', { timeout: 10_000 }) : null;
  await expect(page.locator('.oo-pdf-textbox textarea')).toBeFocused();
  if (chooser) {
    await page.keyboard.press('ControlOrMeta+o');
    await (await chooser).setFiles(file);
  } else if (via === 'file manager') {
    await page.evaluate(({ bytes, name }) => {
      const file = new File([new Uint8Array(bytes)], name, { type: 'application/pdf' });
      document.dispatchEvent(new CustomEvent('oo-open-file-pdf', { detail: { file } }));
    }, { bytes: [...file.buffer], name: file.name });
  } else {
    const dataTransfer = await page.evaluateHandle(({ bytes, name }) => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([new Uint8Array(bytes)], name, { type: 'application/pdf' }));
      return transfer;
    }, { bytes: [...file.buffer], name: file.name });
    await page.locator('.oo-pdf-shell').dispatchEvent('drop', { dataTransfer });
  }
}

for (const via of ['drop', 'Ctrl+O', 'file manager']) test(`${via} keeps the edit still in the open field and its Undo`, { tag: '@critical' }, async ({ page }) => {
  await leaveFieldOpen(page, 'New text');
  await openAnother(page, via);
  const tabs = page.locator('.oo-pdf-doc-tab');
  await expect(tabs).toHaveCount(2);
  await expect(page.locator('.oo-pdf-doc-tab.is-active')).toContainText('second.pdf');
  await ready(page);
  await expect(page.locator('.oo-pdf-viewport')).toHaveClass(/\btool-pan\b/);
  await clickDocTab(tabs.first());
  await expect(tabs.first()).toHaveClass(/is-active/u);
  await ready(page);
  await selectAllObjects(page);
  await expect(line(page, 'New text')).toBeVisible();
  await expect(tabs.first().getByLabel('Unsaved changes')).toBeAttached();
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(line(page, 'Hello World')).toBeVisible();
  await expect(line(page, 'New text')).toHaveCount(0);
});

test('a drop leaves a missing letter and its font question in the first document', async ({ page }, info) => {
  const subset = info.outputPath('subset.pdf');
  writeFileSync(subset, Buffer.from(readFileSync(fixturePath('pdf-edit-subset-font.pdf.base64'), 'utf8'), 'base64'));
  await leaveFieldOpen(page, 'Quarterly report ᚠ', subset, 'Quarterly report');
  await openAnother(page, 'drop');
  await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(2);
  const question = page.getByRole('alert', { name: 'Font choice required' });
  await expect(page.locator('.oo-pdf-doc-tab.is-active')).toContainText('second.pdf');
  await ready(page);
  await expect(question).toHaveCount(0);
  const first = page.locator('.oo-pdf-doc-tab').first();
  await expect(first.getByLabel('Unsaved changes')).toBeAttached();
  await clickDocTab(first);
  await ready(page);
  await expect(page.locator('.oo-pdf-doc-tab.is-active')).toContainText('subset.pdf');
  await expect(question).toBeVisible();
  await selectAllObjects(page);
  await line(page, 'Quarterly report').dblclick();
  await expect(page.locator('.oo-pdf-textbox textarea')).toHaveValue('Quarterly report ᚠ');
});

test('a letter without any matching font stays with its document across a drop', async ({ page }) => {
  await leaveFieldOpen(page, 'Hello World ᚠ');
  await openAnother(page, 'drop');
  await expect(page.locator('.oo-pdf-doc-tab.is-active')).toContainText('second.pdf');
  await ready(page);
  const kept = page.getByRole('alert', { name: 'Text not applied' });
  await expect(kept).toHaveCount(0);
  const first = page.locator('.oo-pdf-doc-tab').first();
  await expect(first.getByLabel('Unsaved changes')).toBeAttached();
  await clickDocTab(first);
  await ready(page);
  await expect(kept).toContainText('Hello World ᚠ');
  await selectAllObjects(page);
  await line(page, 'Hello World').dblclick();
  await expect(page.locator('.oo-pdf-textbox textarea')).toHaveValue('Hello World ᚠ');
});

test('a stuck edit leaves both files available and never switches late', async ({ page }) => {
  await leaveFieldOpen(page, 'Slow edit');
  const gate = await gateNextCommit(page);
  await openAnother(page, 'drop');
  await expect(page.getByText(/Still applying the last change/)).toBeVisible();
  await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(2);
  expect(await gate.open()).toBe(1);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();
  await expect(line(page, 'Slow edit')).toBeVisible();
  await expect(page.locator('.oo-pdf-doc-tab.is-active')).toContainText('text-basic.pdf');
});
