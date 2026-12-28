import { test, expect, Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fixturePath, openPdfTools, uploadPdf } from './util';

// The PDF Tools page inside the Fernwork One shell. Owner decision: the editor
// itself is untouched; the shell adds ⌘K commands that press the editor's own
// controls, shortcut rows, and the kit landing pages hand a PDF to the editor.

const drawer = (page: Page) => page.locator('.oo-pdf-drawer');

async function runCommand(page: Page, query: string, id: string) {
  await page.keyboard.press('ControlOrMeta+k');
  const bar = page.getByRole('dialog', { name: 'Search tools' });
  await bar.locator('input.fw-cmd__input').fill(query);
  const option = bar.locator(`[data-command-id="${id}"]`);
  await expect(option).toBeVisible();
  await option.click();
  // The bar closes with a short animation; the next ⌘K must not meet the old one.
  await expect(page.locator('dialog.fw-cmd')).toHaveCount(0);
}

test('⌘K opens the editor\'s document tools and Find', async ({ page }) => {
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'bookmarked.pdf');
  await expect(drawer(page)).not.toHaveClass(/is-open/);
  await runCommand(page, 'ocr', 'pdf-panel-ocr');
  await expect(drawer(page)).toHaveClass(/is-open/);
  await expect(page.locator('.oo-pdf-drawer-title')).toHaveText('OCR');
  await runCommand(page, 'compress', 'pdf-panel-optimize');
  await expect(page.locator('.oo-pdf-drawer-title')).toHaveText('Optimize');
  await runCommand(page, 'pages', 'pdf-panel-pages');
  await expect(page.locator('.oo-pdf-drawer-title')).toHaveText('Pages');
  await runCommand(page, 'find', 'pdf-find');
  const search = page.getByRole('searchbox', { name: 'Find in PDF' });
  await expect(search).toBeVisible();
  // Focus lands in the search once the command bar has gone: typing searches right away.
  await expect(search).toBeFocused();
  await page.keyboard.type('Chapter');
  await expect(search).toHaveValue('Chapter');
});

test('a shell dialog keeps the editor\'s shortcuts away from the document', async ({ page }) => {
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'bookmarked.pdf');
  const toolbar = page.locator('.oo-pdf-topbar, .oo-pdf-toolbar');
  const redo = toolbar.getByRole('button', { name: 'Redo', exact: true });
  const insert = page.locator('.oo-pdf-tool-group-add > .oo-pdf-chrome-button[aria-haspopup]');
  await expect(page.locator('.oo-pdf-tool-group-select > .oo-pdf-chrome-button').first()).toBeEnabled({ timeout: 30_000 });
  // One undoable step: rotate the page.
  await page.locator('.oo-pdf-topbar, .oo-pdf-toolbar').getByRole('button', { name: 'Rotate page right', exact: true }).click();
  await expect(toolbar.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();
  await expect(redo).toBeDisabled();

  await page.locator('#fw-more').click();
  await page.getByRole('menuitem', { name: /Keyboard shortcuts/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
  await expect(sheet).toBeVisible();
  let chooser = false;
  page.on('filechooser', () => { chooser = true; });
  await page.keyboard.press('ControlOrMeta+z');
  await page.keyboard.press('r');
  await page.keyboard.press('ControlOrMeta+o');
  await page.waitForTimeout(400);
  await expect(sheet).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  // Nothing behind the dialog reacted: no undo, no Rect tool, no file picker.
  await expect(redo).toBeDisabled();
  await expect(insert).not.toHaveClass(/is-active/);
  expect(chooser).toBe(false);
  // And the editor shortcuts work again once it is closed.
  await page.keyboard.press('ControlOrMeta+z');
  await expect(redo).toBeEnabled();
});

test('the shortcuts sheet lists the editor\'s shortcuts', async ({ page }) => {
  await openPdfTools(page, 'document');
  await page.locator('#fw-more').click();
  await page.getByRole('menuitem', { name: /Keyboard shortcuts/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
  for (const label of ['Open PDF', 'Save PDF', 'Find in PDF', 'Highlight', 'Duplicate selection']) {
    await expect(sheet.getByText(label, { exact: true })).toBeVisible();
  }
});

test('the SEO landing page hands the PDF to PDF Tools', async ({ page }) => {
  await page.goto('/tools/pdf-compress');
  const drop = page.locator('#pdf-landing-drop');
  await expect(page.getByRole('heading', { level: 1, name: 'Compress PDF Files' })).toBeVisible();
  await expect(drop.getByRole('link', { name: 'Open tool' })).toHaveAttribute('href', './pdf-tools#optimize');
  await drop.locator('input[type="file"]').setInputFiles(fixturePath('bookmarked.pdf'));
  await page.waitForURL(/\/tools\/pdf-tools(\.html)?#optimize$/);
  await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(1, { timeout: 30_000 });
  await expect(page.locator('.oo-pdf-drawer')).toHaveClass(/is-open/);
  await expect(page.locator('.oo-pdf-drawer-tool.is-active')).toContainText('Optimize');
});

test('dropping a PDF on a landing page hands it to PDF Tools', async ({ page }) => {
  await page.goto('/tools/pdf-ocr');
  const drop = page.locator('#pdf-landing-drop');
  await expect(drop).toBeVisible();
  const bytes = readFileSync(fixturePath('bookmarked.pdf')).toString('base64');
  const dataTransfer = await page.evaluateHandle((b64) => {
    const data = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(new File([data], 'bookmarked.pdf', { type: 'application/pdf' }));
    return transfer;
  }, bytes);
  // The area must accept the drag (otherwise the browser never delivers the drop).
  const accepted = await drop.evaluate((node, transfer) => {
    const event = new DragEvent('dragover', { dataTransfer: transfer as DataTransfer, bubbles: true, cancelable: true });
    node.dispatchEvent(event);
    return event.defaultPrevented;
  }, dataTransfer);
  expect(accepted).toBe(true);
  await drop.dispatchEvent('drop', { dataTransfer });
  await page.waitForURL(/\/tools\/pdf-tools(\.html)?#ocr$/);
  await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(1, { timeout: 30_000 });
  await expect(page.locator('.oo-pdf-drawer')).toHaveClass(/is-open/);
  await expect(page.locator('.oo-pdf-drawer-tool.is-active')).toContainText('OCR');
});

test('every PDF landing page keeps its URL and links to PDF Tools', async ({ page }) => {
  const targets: Record<string, string> = {
    'pdf-merge': '#merge', 'pdf-split': '#document', 'pdf-compress': '#optimize', 'pdf-sign': '#sign',
    'pdf-ocr': '#ocr', 'pdf-redact': '#redact', 'pdf-edit': '#document', 'pdf-to-jpg': '#to-jpg', 'pdf-to-png': '#to-png',
  };
  for (const [name, hash] of Object.entries(targets)) {
    await page.goto(`/tools/${name}`);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', `https://fernwork.net/tools/${name}`);
    await expect(page.locator('#pdf-landing-drop')).toHaveAttribute('data-target', `./pdf-tools${hash}`);
    // Merge hands over several files; "Open tool" without files opens the Pages panel.
    await expect(page.getByRole('link', { name: 'Open tool' })).toHaveAttribute('href', `./pdf-tools${hash === '#merge' ? '#document' : hash}`);
    // No trust/marketing lines (REVIEW-1).
    await expect(page.locator('main')).not.toContainText(/locally instead of being uploaded|Private browser tool/);
  }
});
