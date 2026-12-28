import { test, expect } from '@playwright/test';
import { openPdfTools, uploadPdf, switchTab, clickAndDownload } from './util';

test.describe('Editable bookmarks', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => { try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } sessionStorage.clear(); } catch {} });
  });

  test('creates, renames, reorders, nests, deletes, undoes and exports bookmarks', async ({ page, context }) => {
    await openPdfTools(page, 'outline');
    await uploadPdf(page, 'bookmarked.pdf');
    await switchTab(page, 'outline');
    const list = page.locator('.oo-pdf-outline-list');
    await expect(list).toContainText('Section A', { timeout: 15_000 });
    await expect(page.locator('.oo-pdf-viewport'))
      .toHaveAttribute('data-pdf-session-status', 'open');

    await page.locator('#bookmark-title').fill('Appendix');
    await page.locator('#bookmark-add').click();
    await expect(list).toContainText('Appendix');
    await page.getByRole('button', { name: 'Appendix' }).click();
    await page.locator('#bookmark-title').fill('Appendix renamed');
    await page.getByRole('button', { name: 'Rename' }).click();
    await page.getByRole('button', { name: 'Indent bookmark' }).click();
    await page.getByRole('button', { name: 'Move bookmark up' }).click();
    await expect(list).toContainText('Appendix renamed');

    await page.getByRole('button', { name: 'Chapter 1' }).click();
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(list).not.toContainText('Chapter 1');
    await page.keyboard.press('Control+z');
    await expect(list).toContainText('Chapter 1');

    const exported = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'bookmarks-edited',
    );
    const reopened = await context.newPage();
    await reopened.addInitScript(() => { try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } sessionStorage.clear(); } catch {} });
    await openPdfTools(reopened, 'outline');
    await uploadPdf(reopened, exported.path);
    await switchTab(reopened, 'outline');
    const reopenedList = reopened.locator('.oo-pdf-outline-list');
    await expect(reopenedList).toContainText('Chapter 1', { timeout: 15_000 });
    await expect(reopenedList).toContainText('Appendix renamed');
    const appendix = reopened.getByRole('button', { name: /Appendix renamed/ });
    await expect(appendix).toBeVisible();
    expect(Number.parseInt(await appendix.evaluate(element => getComputedStyle(element).paddingLeft), 10)).toBeGreaterThan(10);
  });

  test('a chosen bookmark is renamed by typing: its title is marked by the first click, the caret stands where the second puts it', async ({ page }) => {
    await openPdfTools(page, 'outline');
    await uploadPdf(page, 'bookmarked.pdf');
    await switchTab(page, 'outline');
    const list = page.locator('.oo-pdf-outline-list'), title = page.locator('#bookmark-title');
    await page.getByRole('button', { name: 'Chapter 1' }).click();
    await expect(title).toHaveValue('Chapter 1');
    const marked = () => title.evaluate((node: HTMLInputElement) => node.value.slice(node.selectionStart ?? 0, node.selectionEnd ?? 0));
    await title.click({ position: { x: 40, y: 12 } });
    expect(await marked()).toBe('Chapter 1');
    await page.keyboard.type('Introduction', { delay: 20 });
    await expect(title).toHaveValue('Introduction');
    await page.getByRole('button', { name: 'Rename' }).click();
    await expect(list).toContainText('Introduction');
    await expect(list).not.toContainText('Chapter 1');
    // A second click puts the caret into the title, as in any field.
    await title.click({ position: { x: 40, y: 12 } });
    await title.click({ position: { x: 40, y: 12 } });
    expect(await marked()).toBe('');
    // A name being written for a new bookmark is left alone.
    await page.locator('#bookmark-add').click();
    await title.fill('My own name');
    await list.getByRole('button').first().focus();
    await title.click({ position: { x: 40, y: 12 } });
    expect(await marked()).toBe('');
  });

  test('removes bookmarks whose page is deleted and keeps destinations through reorder', async ({ page }) => {
    await openPdfTools(page, 'outline');
    await uploadPdf(page, 'bookmarked.pdf');
    await switchTab(page, 'outline');
    await page.getByRole('button', { name: 'Chapter 2' }).click();
    await expect(page.locator('span.oo-pdf-page-pill')).toContainText('2');
    await switchTab(page, 'document');
    await page.getByRole('button', { name: 'Move up', exact: true }).click();
    await expect(page.locator('span.oo-pdf-page-pill')).toContainText('1');
    await switchTab(page, 'outline');
    await page.getByRole('button', { name: 'Chapter 2' }).click();
    await expect(page.locator('span.oo-pdf-page-pill')).toContainText('1');
    await switchTab(page, 'document');
    await page.getByRole('button', { name: 'Delete page' }).click();
    await expect(page.locator('span.oo-pdf-page-pill')).toContainText('/ 2');
    await switchTab(page, 'outline');
    await expect(page.locator('.oo-pdf-outline-list')).not.toContainText('Chapter 2');
    await expect(page.locator('.oo-pdf-outline-list')).toContainText('Chapter 1');
  });

  test('preserves existing hierarchy when another document property is exported', async ({ page, context }) => {
    await openPdfTools(page, 'metadata');
    await uploadPdf(page, 'bookmarked.pdf');
    await switchTab(page, 'metadata');
    await page.getByLabel('Title').fill('Bookmarked copy');
    const exported = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'bookmarks-preserved',
    );
    const reopened = await context.newPage();
    await reopened.addInitScript(() => { try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } sessionStorage.clear(); } catch {} });
    await openPdfTools(reopened, 'outline');
    await uploadPdf(reopened, exported.path);
    await switchTab(reopened, 'outline');
    const list = reopened.locator('.oo-pdf-outline-list');
    await expect(list).toContainText('Chapter 1', { timeout: 15_000 });
    await expect(list).toContainText('Chapter 2');
    const child = reopened.getByRole('button', { name: /Section A/ });
    expect(Number.parseInt(await child.evaluate(element => getComputedStyle(element).paddingLeft), 10)).toBeGreaterThan(10);
  });
});

test('batch export retains bookmark-only edits in an inactive document', async ({ page }) => {
  const { default: JSZip } = await import('jszip');
  const { PDFDocument, PDFDict, PDFName } = await import('pdf-lib');
  await openPdfTools(page, 'outline');
  await uploadPdf(page, 'text-basic.pdf');
  await switchTab(page, 'outline');
  await page.locator('#bookmark-title').fill('Inactive document bookmark');
  await page.locator('#bookmark-add').click();
  await uploadPdf(page, 'form-simple.pdf');
  await switchTab(page, 'batch');
  await page.locator('#batch-op').selectOption('vector');
  const exported = await clickAndDownload(page, () => page.locator('#batch-run').click(), 'bookmarks-inactive');
  const zip = await JSZip.loadAsync(exported.bytes);
  const entry = Object.values(zip.files).find(file => file.name.includes('text-basic') && file.name.endsWith('.pdf'));
  expect(entry).toBeTruthy();
  const pdf = await PDFDocument.load(await entry!.async('uint8array'));
  const titles = pdf.context.enumerateIndirectObjects().flatMap(([, object]) => {
    if (!(object instanceof PDFDict)) return [];
    const title = object.get(PDFName.of('Title'));
    return title && 'decodeText' in title ? [(title as { decodeText(): string }).decodeText()] : [];
  });
  expect(titles).toContain('Inactive document bookmark');
});
