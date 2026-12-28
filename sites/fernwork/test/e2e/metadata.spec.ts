import { test, expect } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { PDFDocument, PDFName, StandardFonts, decodePDFRawStream } from 'pdf-lib';
import {
  openPdfTools,
  uploadPdf,
  switchTab,
  clickAndDownload,
  parsePdf,
  clearToasts,
  extractPdfText,
} from './util';

async function createMultipleCreatorXmpFixture(path: string) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([360, 240]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  page.drawText('XMP metadata fixture', { x: 36, y: 180, size: 18, font });
  const xmp = new TextEncoder().encode(`<?xpacket begin="\uFEFF"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
  <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
    <rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/">
      <dc:creator><rdf:Seq><rdf:li>Ada Lovelace</rdf:li><rdf:li>Grace Hopper</rdf:li></rdf:Seq></dc:creator>
    </rdf:Description>
  </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`);
  const stream = pdf.context.stream(xmp, {
    Type: PDFName.of('Metadata'),
    Subtype: PDFName.of('XML'),
  });
  pdf.catalog.set(PDFName.of('Metadata'), pdf.context.register(stream));
  await writeFile(path, await pdf.save({ useObjectStreams: false, updateFieldAppearances: false }));
}

test.describe('Metadata tab', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => { try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } sessionStorage.clear(); } catch {} });
  });

  test('reads existing metadata from the uploaded PDF', async ({ page }) => {
    await openPdfTools(page, 'metadata');
    await uploadPdf(page, 'text-basic.pdf');
    await switchTab(page, 'metadata');
    await clearToasts(page);

    await expect(page.getByLabel('Title')).toHaveValue('Basic text fixture');
    await expect(page.getByLabel('Author')).toHaveValue('Fernwork tests');
  });

  test('saves new metadata into the output PDF', async ({ page }) => {
    await openPdfTools(page, 'metadata');
    await uploadPdf(page, 'text-basic.pdf');
    await switchTab(page, 'metadata');
    await clearToasts(page);

    await page.getByLabel('Title').fill('My New Title');
    await page.getByLabel('Author').fill('Unit Test Bot');
    const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: /^Save PDF$/ }).click(), 'meta-save');
    const doc = await parsePdf(bytes);
    expect(doc.getTitle()).toBe('My New Title');
    expect(doc.getAuthor()).toBe('Unit Test Bot');
  });

  test('strip metadata clears title/author', async ({ page }) => {
    await openPdfTools(page, 'metadata');
    await uploadPdf(page, 'text-basic.pdf');
    await switchTab(page, 'metadata');
    await clearToasts(page);

    await page.getByRole('button', { name: 'Strip metadata' }).click();
    const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: /^Save PDF$/ }).click(), 'meta-strip');
    const doc = await parsePdf(bytes);
    expect(doc.getTitle() ?? '').toBe('');
    expect(doc.getAuthor() ?? '').toBe('');
  });

  test('normalizes multiple XMP creators and preserves them through watermark export', async ({ page }, testInfo) => {
    const fixture = testInfo.outputPath('multiple-xmp-creators.pdf');
    await createMultipleCreatorXmpFixture(fixture);
    await openPdfTools(page, 'metadata');
    await uploadPdf(page, fixture);
    await switchTab(page, 'metadata');

    await expect(page.getByLabel('Author')).toHaveValue('Ada Lovelace, Grace Hopper');
    await switchTab(page, 'watermark');
    await page.locator('.oo-pdf-drawer-panel input[placeholder="Draft"]').fill('XMP-WM');
    await page.getByRole('button', { name: 'Add watermark' }).click();
    const { bytes } = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'metadata-xmp-watermark',
    );

    const exported = await parsePdf(bytes);
    // This fixture's creators live only in XMP, not in /Info/Author. An
    // unrelated watermark must preserve that packet rather than rewrite the
    // metadata representation merely to satisfy a PDF-lib Info-only getter.
    const original = await PDFDocument.load(await readFile(fixture), { updateMetadata: false });
    const xmpBytes = (doc: PDFDocument) => decodePDFRawStream(doc.catalog.lookup(PDFName.of('Metadata')) as any).decode();
    expect(xmpBytes(exported)).toEqual(xmpBytes(original));
    expect(exported.getAuthor()).toBe(original.getAuthor());
    expect(await extractPdfText(bytes)).toContain('XMP-WM');
    const reopened = testInfo.outputPath('watermarked-xmp-reopen.pdf');
    await writeFile(reopened, bytes);
    await uploadPdf(page, reopened);
    await switchTab(page, 'metadata');
    await expect(page.getByLabel('Author')).toHaveValue('Ada Lovelace, Grace Hopper');
  });
});
