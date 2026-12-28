import { test, expect } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { PDFName } from 'pdf-lib';
import { clickAndDownload, extractPdfText, fixturePath, openPdfTools, parsePdf, switchTab, uploadPdf, validatePdfWithExternalReaders, validatePdfWithQpdfWasm, selectAllObjects, saveWorkspaceFromSettings } from './util';

function sameBytes(a: Uint8Array | Buffer, b: Uint8Array | Buffer) {
  return Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;
}

test.describe('True edit project format', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } } catch {}
      try { sessionStorage.clear(); } catch {}
    });
  });

  test('exports an unchanged PDF byte-for-byte from the original source', async ({ page }) => {
    const source = readFileSync(fixturePath('text-basic.pdf'));

    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');

    const { bytes } = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'true-edit-original',
    );

    expect(sameBytes(bytes, source)).toBe(true);
  });

  test('saves a project with original PDF bytes and an editable scene index', async ({ page }) => {
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');
    await selectAllObjects(page);
    await expect.poll(
      () => page.locator('.oo-pdf-textbox').count(),
      { timeout: 30_000 },
    ).toBeGreaterThan(0);

    const { bytes } = await clickAndDownload(
      page,
      () => saveWorkspaceFromSettings(page),
      'true-edit-project',
    );
    const project = JSON.parse(bytes.toString('utf8'));
    const doc = project.docs?.[0];
    const firstPageId = doc?.pages?.[0]?.id;

    expect(project.format).toBe('fernwork-pdf-project');
    expect(project.version).toBe(3);
    expect(project.docs?.[0]?.projectVersion).toBe(3);
    expect(doc?.nativeState?.format).toBe('fernwork-pdf-native-state');
    expect(doc?.nativeState?.checkpoint?.bytesBase64.length).toBeGreaterThan(100);
    expect(doc?.sources?.[0]?.bytesBase64.length).toBeGreaterThan(100);
    expect(doc?.scene?.model).toBe('original-pdf-plus-patches');
    expect(doc?.scene?.objectModelAuthority).toBe('progressive-pdfjs-visual-hints-with-pdfium-object-index');
    expect(doc?.scene?.pages?.[firstPageId]?.textRuns.length).toBeGreaterThan(0);
    expect(doc?.scene?.pages?.[firstPageId]?.fonts.length).toBeGreaterThan(0);
    expect(doc?.scene?.pdfiumObjectIndex?.status).toBe('available');
    const pdfiumPage = doc?.scene?.pdfiumObjectIndex?.pages?.[firstPageId];
    expect(pdfiumPage?.objectCount).toBeGreaterThan(0);
    expect(pdfiumPage?.objects?.some((object: any) => object.typeName === 'text')).toBe(true);
    expect(pdfiumPage?.objects?.every((object: any) => object.bbox && object.editPolicy)).toBe(true);
  });

  // Review U1d4 (Leitstand): a project of another version is not opened, with a notice that says older or newer; the
  // file is only read. project-v2-30fd4963.bwpdf was saved by 30fd4963 (before U1d4, version 2) in the cloud.
  test('a project from an older or a newer version is not opened and the file stays as it was', async ({ page }, testInfo) => {
    const older = fixturePath('projects/project-v2-30fd4963.bwpdf');
    const v2 = JSON.parse(readFileSync(older, 'utf8'));
    expect(v2.version, 'the file of 30fd4963').toBe(2);
    const newer = testInfo.outputPath('project-v4.bwpdf');
    writeFileSync(newer, JSON.stringify({ ...v2, version: 4, docs: v2.docs.map((doc: any) => ({ ...doc, projectVersion: 4 })) }));
    const hash = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
    const cases = [
      { path: older, notice: 'This PDF project comes from an older version of the PDF editor and cannot be opened here. ' +
        'The file was not changed. Open the PDF itself again to keep working on it.' },
      { path: newer, notice: 'This PDF project comes from a newer version of the PDF editor and cannot be opened here. ' +
        'The file was not changed. Open it with that version.' },
    ];
    await openPdfTools(page, 'document');
    for (const { path, notice } of cases) {
      const before = hash(path);
      const input = page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first();
      await input.waitFor({ state: 'attached' });
      await input.setInputFiles(path);
      await expect(page.getByText(notice), notice).toBeVisible({ timeout: 30_000 });
      await expect(page.locator('.oo-pdf-doc-tab'), 'nothing opened').toHaveCount(0);
      expect(hash(path), 'the project file is unchanged').toBe(before);
    }
    expect(hash(older)).toBe('77f04032aa3f023cc09a3a27d8a9d7e85062419a2c6478c6c8ee06e446e89aa3');
  });

  test('imports a project and re-exports the unchanged PDF byte-for-byte', async ({ page }) => {
    const source = readFileSync(fixturePath('text-basic.pdf'));

    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');
    const projectDownload = await clickAndDownload(
      page,
      () => saveWorkspaceFromSettings(page),
      'true-edit-project-import',
    );

    const before = await page.locator('.oo-pdf-doc-tab').count();
    await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(projectDownload.path);
    await expect
      .poll(
        async () => page.locator('.oo-pdf-doc-tab').count(),
        { timeout: 30_000 },
      )
      .toBeGreaterThanOrEqual(before + 1);

    const exported = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'true-edit-project-roundtrip',
    );

    expect(sameBytes(exported.bytes, source)).toBe(true);
  });

  test('metadata edits leave the original-byte fast path and export real PDF metadata', async ({ page }) => {
    const source = readFileSync(fixturePath('text-basic.pdf'));

    await openPdfTools(page, 'metadata');
    await uploadPdf(page, 'text-basic.pdf');
    await switchTab(page, 'metadata');

    await page.getByLabel('Title').fill('True Edit Metadata');
    const author = page.getByLabel('Author');
    await expect(author).toBeEnabled();
    await author.fill('Fernwork Test');
    await expect(page.getByLabel('Title')).toHaveValue('True Edit Metadata');
    await expect(author).toHaveValue('Fernwork Test');

    const { bytes } = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'true-edit-metadata',
    );
    const pdf = await parsePdf(bytes);

    expect(sameBytes(bytes, source)).toBe(false);
    expect(pdf.getTitle()).toBe('True Edit Metadata');
    expect(pdf.getAuthor()).toBe('Fernwork Test');
  });

  test('strip metadata removes Info dates and XMP instead of writing empty values', async ({ page }) => {
    await openPdfTools(page, 'metadata');
    await uploadPdf(page, 'text-basic.pdf');
    await switchTab(page, 'metadata');
    await page.getByRole('button', { name: 'Strip metadata' }).click();

    const { bytes, path } = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'true-edit-strip-metadata',
    );
    const pdf = await parsePdf(bytes);
    expect(pdf.context.trailerInfo.Info).toBeUndefined();
    expect(pdf.catalog.get(PDFName.of('Metadata'))).toBeUndefined();
    expect((await validatePdfWithQpdfWasm(bytes)).pageCount).toBe(2);
    expect(validatePdfWithExternalReaders(path).length).toBeGreaterThan(0);
  });

  test('source text replacement removes the original text stream instead of covering it', async ({ page }) => {
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');

    await selectAllObjects(page);
    await expect.poll(
      () => page.locator('.oo-pdf-textbox').count(),
      { timeout: 30_000 },
    ).toBeGreaterThan(0);

    await page.locator('.oo-pdf-textbox').first().dblclick();
    const editor = page.locator('.oo-pdf-textbox textarea').first();
    await editor.fill('Fernwork true edit');
    await editor.press('Control+Enter');

    const { bytes } = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'true-edit-text-replacement',
    );
    const text = await extractPdfText(bytes);

    expect(text).toContain('Fernwork true edit');
    expect(text).not.toContain('Hello World');
  });

  test('text edits, metadata, duplicate and delete export through one current-state path', async ({ page }) => {
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');

    await selectAllObjects(page);
    await expect.poll(
      () => page.locator('.oo-pdf-textbox').count(),
      { timeout: 30_000 },
    ).toBeGreaterThan(0);
    await page.locator('.oo-pdf-textbox').first().dblclick();
    const editor = page.locator('.oo-pdf-textbox textarea').first();
    await editor.fill('COMBINED CURRENT STATE');
    await editor.press('Control+Enter');

    await switchTab(page, 'organize');
    await page.getByRole('button', { name: /^Duplicate$/ }).click();
    await expect(page.locator('.oo-pdf-sheet')).toHaveCount(3);
    await page.getByRole('button', { name: 'Delete page' }).click();
    await expect(page.locator('.oo-pdf-sheet')).toHaveCount(2);
    await switchTab(page, 'metadata');
    await page.getByLabel('Title').fill('COMBINED EXPORT');

    const { bytes, path } = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'true-edit-combined-state',
    );
    const pdf = await parsePdf(bytes);
    const text = await extractPdfText(bytes);
    expect(pdf.getPageCount()).toBe(2);
    expect(pdf.getTitle()).toBe('COMBINED EXPORT');
    expect(text).toContain('COMBINED CURRENT STATE');
    expect(text).not.toContain('Hello World');
    expect((await validatePdfWithQpdfWasm(bytes)).pageCount).toBe(2);
    expect(validatePdfWithExternalReaders(path).length).toBeGreaterThan(0);
  });
});
