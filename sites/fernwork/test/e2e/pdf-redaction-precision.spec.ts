import { test, expect, Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { PDFDocument, PDFName, PDFString, StandardFonts } from 'pdf-lib';
import { clickAndDownload, openPdfTools, uploadPdf, selectPdfTool } from './util';

// PDFium's redaction removes every glyph whose box touches a redaction mark.
// A mark that overshoots by a few points therefore used to delete the
// descenders of the line above and the ascenders of the line below. Marks now
// snap to the covered lines, the removal is previewed, and search-and-redact
// marks every occurrence.

const PAGE_HEIGHT = 800;
const LINES = [
  { text: 'performing jumpy quays through gaps', baseline: 700 },
  { text: 'Klaus Mustermann holds ID 4711 today', baseline: 688 },
  { text: 'library fields with tall letters kept', baseline: 676 },
  { text: 'Second paragraph names Mustermann again.', baseline: 640 },
];

async function writeFixture(path: string) {
  const pdf = await PDFDocument.create();
  pdf.setTitle('Akte Mustermann');
  pdf.setSubject('Internal');
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([500, PAGE_HEIGHT]);
  // Solid 12 pt leading: descenders of one line nearly meet the next line's
  // capitals, as in typical typeset body text.
  for (const line of LINES) page.drawText(line.text, { x: 60, y: line.baseline, size: 12, font });
  const note = pdf.context.register(pdf.context.obj({
    Type: 'Annot', Subtype: 'Text', Rect: [440, 740, 460, 760], F: 4,
    Contents: PDFString.of('Ask Mustermann about the file'),
  }));
  page.node.set(PDFName.of('Annots'), pdf.context.obj([note]));
  const xmp = '<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
    '<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title><rdf:Alt><rdf:li xml:lang="x-default">Akte Mustermann</rdf:li></rdf:Alt></dc:title></rdf:Description>' +
    '</rdf:RDF></x:xmpmeta><?xpacket end="w"?>';
  pdf.catalog.set(PDFName.of('Metadata'), pdf.context.register(pdf.context.stream(xmp, { Type: 'Metadata', Subtype: 'XML' })));
  writeFileSync(path, await pdf.save());
}

async function openFixture(page: Page, path: string) {
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
}

async function pagePoint(page: Page, x: number, y: number) {
  const canvas = page.locator('.oo-pdf-sheet[data-page-index="0"] .oo-pdf-page-canvas');
  const box = (await canvas.boundingBox())!;
  const scale = box.width / 500;
  return { x: box.x + x * scale, y: box.y + (PAGE_HEIGHT - y) * scale };
}

function pageText(path: string) {
  return execFileSync('pdftotext', ['-layout', path, '-'], { encoding: 'utf8' });
}

/** `keep`: the document has properties, so Save asks about them (pdf-redact-attachments.spec.ts); here they stay. */
async function exportPdf(page: Page, name: string, { keep = false } = {}) {
  const save = () => page.getByRole('button', { name: 'Save PDF', exact: true }).click();
  if (!keep) return clickAndDownload(page, save, name);
  await save();
  return clickAndDownload(page, () => page.getByRole('button', { name: 'Keep them and save' }).click(), name);
}

test.describe('Redaction precision', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } sessionStorage.clear(); localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {}
    });
  });

  test('an overshooting mark removes only the covered line and previews what goes', async ({ page }, testInfo) => {
    test.setTimeout(150_000);
    const source = testInfo.outputPath('redaction-lines.pdf');
    await writeFixture(source);
    await openFixture(page, source);
    await selectPdfTool(page, 'Redact');
    // Cover "Klaus Mustermann ..." and overshoot 2.5 pt into the "j", "p",
    // "q", "y", "g" descenders above and the "l", "b", "f", "d", "t", "k"
    // ascenders below.
    const start = await pagePoint(page, 56, 688 + 8.7 + 2.5);
    const end = await pagePoint(page, 340, 688 - 2.6 - 2.5);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move((start.x + end.x) / 2, (start.y + end.y) / 2, { steps: 6 });
    await page.mouse.move(end.x, end.y, { steps: 6 });
    await page.mouse.up();
    await expect(page.locator('.oo-pdf-object.type-redact')).toHaveCount(1, { timeout: 30_000 });
    await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });

    const output = await exportPdf(page, 'redaction-snapped', { keep: true });
    const text = pageText(output.path);
    expect(text).not.toContain('Mustermann holds');
    expect(text).not.toContain('4711');
    // Neighbouring lines survive completely.
    expect(text).toContain(LINES[0].text);
    expect(text).toContain(LINES[2].text);
    expect(text).toContain(LINES[3].text);
    // No hidden text object is left behind in the redacted area.
    const raw = execFileSync('mutool', ['draw', '-F', 'stext', '-o', '-', output.path, '1'], { encoding: 'utf8' });
    expect(raw).not.toContain('Klaus');

    // The preview names exactly what the export removed.
    await selectPdfTool(page, 'Redact');
    await expect(page.getByRole('checkbox', { name: 'Snap to text lines' })).toBeChecked();
    const label = page.locator('.oo-pdf-redaction-count');
    const expectedGlyphs = LINES[1].text.replace(/\s/gu, '').length;
    await expect(label).toHaveText(`Redacted on export · ${expectedGlyphs} characters`, { timeout: 30_000 });
    await expect(label).toHaveAttribute('title', LINES[1].text.replace(/\s/gu, ''));
    await expect(page.locator('.oo-pdf-redaction-glyph')).toHaveCount(expectedGlyphs);
  });

  test('find and redact marks every match, reports other occurrences and removes them on request', async ({ page }, testInfo) => {
    test.setTimeout(150_000);
    const source = testInfo.outputPath('redaction-search.pdf');
    await writeFixture(source);
    await openFixture(page, source);
    await selectPdfTool(page, 'Redact');
    await page.getByRole('button', { name: 'Find and redact', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Find and redact' });
    await dialog.getByRole('searchbox').fill('mustermann');
    await dialog.getByRole('checkbox', { name: 'Whole words only' }).check();
    await dialog.getByRole('button', { name: 'Find matches' }).click();
    await expect(dialog.getByRole('status')).toContainText('2 matches on 1 page');
    await expect(dialog.getByRole('list', { name: 'Matches' }).getByRole('listitem')).toHaveCount(2);
    const elsewhere = dialog.locator('[data-redact-elsewhere]');
    await expect(elsewhere).toContainText('document properties (title)');
    await expect(elsewhere).toContainText('1 comment');
    await expect(elsewhere).toContainText('the file information');
    await dialog.getByRole('checkbox', { name: /Also remove it from bookmarks/u }).check();
    await dialog.getByRole('button', { name: 'Mark 2 for redaction' }).click();
    await expect(dialog.locator('.oo-pdf-operation-notice')).toContainText('2 matches marked', { timeout: 30_000 });
    await expect(dialog.locator('.oo-pdf-operation-notice')).toContainText('document properties (title)');
    // Not silently kept: the copy in the file information (XMP) is named with the way to remove it.
    await expect(dialog.locator('.oo-pdf-operation-notice')).toContainText('It is also in the file information. Saving asks whether to leave that out.');
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(page.locator('.oo-pdf-redaction-count')).toHaveCount(2);
    await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });

    const output = await exportPdf(page, 'redaction-search', { keep: true });
    const text = pageText(output.path);
    expect(text).not.toMatch(/Mustermann/iu);
    expect(text).toContain('Klaus');
    expect(text).toContain('holds ID 4711 today');
    expect(text).toContain(LINES[0].text);
    expect(text).toContain(LINES[2].text);
    expect(text).toContain('Second paragraph names');
    const info = execFileSync('pdfinfo', [output.path], { encoding: 'utf8' });
    expect(info).toMatch(/Title:\s+Akte/u);
    expect(info).not.toMatch(/Mustermann/u);
    const exported = await PDFDocument.load(readFileSync(output.path), { updateMetadata: false });
    const contents = exported.getPages()[0].node.Annots()?.asArray()
      .map(ref => String((exported.context.lookup(ref) as any).get(PDFName.of('Contents'))?.decodeText?.() || '')) || [];
    expect(contents.join(' ')).not.toMatch(/Mustermann/iu);
  });

  test('an annotation under a mark is previewed and removed on export', async ({ page }, testInfo) => {
    // Found by the berg:work corpus suite (F3): a comment, FreeText or typed
    // signature under a mark kept its text in /Contents and its appearance.
    test.setTimeout(150_000);
    const source = testInfo.outputPath('redaction-annotation.pdf');
    await writeFixture(source);
    await openFixture(page, source);
    await selectPdfTool(page, 'Redact');
    const start = await pagePoint(page, 430, 770);
    const end = await pagePoint(page, 470, 730);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move((start.x + end.x) / 2, (start.y + end.y) / 2, { steps: 6 });
    await page.mouse.move(end.x, end.y, { steps: 6 });
    await page.mouse.up();
    await expect(page.locator('.oo-pdf-object.type-redact')).toHaveCount(1, { timeout: 30_000 });
    await expect(page.locator('.oo-pdf-redaction-count')).toHaveText('Redacted on export · 1 annotation',
      { timeout: 30_000 });
    await expect(page.locator('.oo-pdf-redaction-annotation')).toHaveCount(1);
    await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });

    const output = await exportPdf(page, 'redaction-annotation', { keep: true });
    const exported = await PDFDocument.load(readFileSync(output.path), { updateMetadata: false });
    const subtypes = exported.getPages()[0].node.Annots()?.asArray()
      .map(ref => String((exported.context.lookup(ref) as any).get(PDFName.of('Subtype')))) || [];
    expect(subtypes).not.toContain('/Text');
    const raw = execFileSync('qpdf', ['--qdf', '--preserve-unreferenced', '--object-streams=disable', output.path, '-'], { encoding: 'latin1' });
    expect(raw).not.toContain('Ask Mustermann');
    // The page text itself is untouched.
    for (const line of LINES) expect(pageText(output.path)).toContain(line.text);
  });

  test('a form field under a mark is previewed and removed with its value on export', async ({ page }, testInfo) => {
    // A filled field under a mark used to keep its value in /V and in its appearance stream.
    test.setTimeout(150_000);
    const source = testInfo.outputPath('redaction-field.pdf');
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const sheet = pdf.addPage([500, PAGE_HEIGHT]);
    sheet.drawText('Account holder', { x: 60, y: 700, size: 12, font });
    const form = pdf.getForm();
    const secret = form.createTextField('holder');
    secret.setText('Klaus Mustermann');
    secret.addToPage(sheet, { x: 60, y: 660, width: 200, height: 24 });
    const kept = form.createTextField('city');
    kept.setText('Stuttgart');
    kept.addToPage(sheet, { x: 60, y: 560, width: 200, height: 24 });
    writeFileSync(source, await pdf.save());
    await openFixture(page, source);
    await selectPdfTool(page, 'Redact');
    const start = await pagePoint(page, 50, 692);
    const end = await pagePoint(page, 280, 652);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move((start.x + end.x) / 2, (start.y + end.y) / 2, { steps: 6 });
    await page.mouse.move(end.x, end.y, { steps: 6 });
    await page.mouse.up();
    await expect(page.locator('.oo-pdf-object.type-redact')).toHaveCount(1, { timeout: 30_000 });
    await expect(page.locator('.oo-pdf-redaction-count')).toHaveText(/1 form field$/u, { timeout: 30_000 });
    await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });

    const output = await exportPdf(page, 'redaction-field');
    const exported = await PDFDocument.load(readFileSync(output.path), { updateMetadata: false });
    expect(exported.getForm().getFields().map(field => field.getName())).toEqual(['city']);
    expect(exported.getForm().getTextField('city').getText()).toBe('Stuttgart');
    // Field values may be written as UTF-16 hex strings; look for both spellings.
    const raw = execFileSync('qpdf', ['--qdf', '--preserve-unreferenced', '--object-streams=disable', output.path, '-'], { encoding: 'latin1' }).toLowerCase();
    const utf16 = (text: string) => [...text].map(char => char.charCodeAt(0).toString(16).padStart(4, '0')).join('');
    for (const spelling of ['mustermann', utf16('Mustermann')]) expect(raw).not.toContain(spelling);
    expect(raw.includes('stuttgart') || raw.includes(utf16('Stuttgart'))).toBe(true);
  });
});
