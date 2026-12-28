import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { stablePdfContainer } from '../helpers/stable-pdf-container.mjs';
import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFRef } from 'pdf-lib';
import { createIdentityHFreeTextFixture } from '../helpers/create-identity-h-freetext-fixture.mjs';
import { openLayers, openPdfTools, openPropertySection, uploadPdf, selectAllObjects } from './util';

const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const popplerText = (path: string) => execFileSync('pdftotext', ['-enc', 'UTF-8', path, '-'], { encoding: 'utf8' });
const lookup = (document: PDFDocument, value: unknown) => value instanceof PDFRef ? document.context.lookup(value) : value;

async function inspectIdentityFreeText(bytes: Uint8Array) {
  const document = await PDFDocument.load(bytes, { updateMetadata: false });
  const annots = lookup(document, document.getPage(0).node.get(PDFName.of('Annots'))) as PDFArray;
  const annotation = lookup(document, annots.get(0)) as PDFDict;
  const appearance = lookup(document, (lookup(document, annotation.get(PDFName.of('AP'))) as PDFDict)
    .get(PDFName.of('N'))) as PDFRawStream;
  const visited = new Set<unknown>();
  const fontHashes = new Set<string>();
  const contentStreams: string[] = [];
  const visitForm = (stream: PDFRawStream) => {
    if (visited.has(stream)) return;
    visited.add(stream);
    contentStreams.push(Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1'));
    const resources = lookup(document, stream.dict.get(PDFName.of('Resources'))) as PDFDict | undefined;
    const fonts = resources && lookup(document, resources.get(PDFName.of('Font'))) as PDFDict | undefined;
    for (const [, fontValue] of fonts?.entries() || []) {
      const type0 = lookup(document, fontValue) as PDFDict;
      const descendants = lookup(document, type0?.get(PDFName.of('DescendantFonts'))) as PDFArray | undefined;
      for (let index = 0; index < Number(descendants?.size() || 0); index += 1) {
        const descendant = lookup(document, descendants!.get(index)) as PDFDict;
        const descriptor = lookup(document, descendant?.get(PDFName.of('FontDescriptor'))) as PDFDict;
        const fontFile = lookup(document, descriptor?.get(PDFName.of('FontFile2'))) as PDFRawStream;
        if (fontFile instanceof PDFRawStream) fontHashes.add(sha256(decodePDFRawStream(fontFile).decode()));
      }
    }
    const xObjects = resources && lookup(document, resources.get(PDFName.of('XObject'))) as PDFDict | undefined;
    for (const [, childValue] of xObjects?.entries() || []) {
      const child = lookup(document, childValue);
      if (child instanceof PDFRawStream) visitForm(child);
    }
  };
  visitForm(appearance);
  return {
    text: (annotation.get(PDFName.of('Contents')) as any)?.decodeText?.() || '',
    appearance: contentStreams.join('\n'),
    fontHashes: [...fontHashes],
  };
}

async function save(page: Page, name: string) {
  const pending = page.waitForEvent('download', { timeout: 30_000 });
  await page.getByRole('button', { name: 'Save PDF', exact: true }).click();
  await (await pending).saveAs(name);
  return new Uint8Array(readFileSync(name));
}

async function selectFreeText(page: Page) {
  await selectAllObjects(page);
  const target = page.locator('.oo-pdf-object.type-text').first();
  await expect(target).toBeVisible({ timeout: 30_000 });
  await target.click();
  return target;
}

async function edit(page: Page, target: ReturnType<Page['locator']>, text: string) {
  const before = await revision(page);
  await target.dblclick();
  const editor = target.locator('textarea');
  await expect(editor).toBeVisible();
  await editor.fill(text);
  await editor.press('Control+Enter');
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(before + 1);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
}

function expectNativeAppearance(
  actual: Awaited<ReturnType<typeof inspectIdentityFreeText>>,
  fontProgramSha256: string,
) {
  expect(actual.fontHashes).toContain(fontProgramSha256);
  expect(actual.appearance).toMatch(/4(?:\.0+)?\s+4(?:\.0+)?\s+232(?:\.0+)?\s+52(?:\.0+)?\s+re\s+S/u);
}

async function expectHealthy(page: Page) {
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);
  await expect(page.getByText(/editing is paused/i)).toHaveCount(0);
}

test('verified Identity-H FreeText edits text only across export, history and fresh reopen', async ({ page }, info) => {
  test.setTimeout(180_000);
  const fixture = await createIdentityHFreeTextFixture({ text: 'ABÄé' });
  const source = info.outputPath('identity-h-freetext.pdf');
  writeFileSync(source, fixture.bytes);
  await openPdfTools(page, 'document');
  await uploadPdf(page, source);
  let target = await selectFreeText(page);

  await edit(page, target, 'BABA');
  const editedPath = info.outputPath('identity-h-edited.pdf');
  const editedBytes = await save(page, editedPath);
  const edited = await inspectIdentityFreeText(editedBytes);
  expect(edited.text).toBe('BABA');
  expectNativeAppearance(edited, fixture.fontProgramSha256);
  expect(popplerText(editedPath)).toContain('BABA');

  let before = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(() => revision(page)).toBe(before + 1);
  const undone = await inspectIdentityFreeText(await save(page, info.outputPath('identity-h-undone.pdf')));
  expect(undone.text).toBe('ABÄé');
  expectNativeAppearance(undone, fixture.fontProgramSha256);
  await expectHealthy(page);
  before = await revision(page);
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect.poll(() => revision(page)).toBe(before + 1);
  const redonePath = info.outputPath('identity-h-redone.pdf');
  const redone = await inspectIdentityFreeText(await save(page, redonePath));
  expect(redone.text).toBe('BABA');
  expectNativeAppearance(redone, fixture.fontProgramSha256);
  await expectHealthy(page);

  const freshContext = await page.context().browser()!.newContext({
    baseURL: test.info().project.use.baseURL, acceptDownloads: true,
  });
  try {
    const fresh = await freshContext.newPage();
    await openPdfTools(fresh, 'document');
    await uploadPdf(fresh, redonePath);
    target = await selectFreeText(fresh);
    await edit(fresh, target, 'ABBA');
    const freshEditedPath = info.outputPath('identity-h-fresh-edited.pdf');
    const freshEdited = await inspectIdentityFreeText(await save(fresh, freshEditedPath));
    expect(freshEdited.text).toBe('ABBA');
    expectNativeAppearance(freshEdited, fixture.fontProgramSha256);
    expect(popplerText(freshEditedPath)).toContain('ABBA');

    const inspector = await openLayers(fresh, 'Properties');
    const row = inspector.locator('.oo-pdf-layer-item.is-active');
    if (!await row.locator('.oo-pdf-layer-details').isVisible()) await row.locator('.oo-pdf-layer-row').click();
    await openPropertySection(row, 'Appearance');
    await expect(row.getByText(/verified embedded font permits text-only edits/i)).toBeVisible();
    await openPropertySection(row, 'Position & size');
    await expect(row.getByLabel('Width', { exact: true })).toBeDisabled();
    await expect(row.getByLabel('Size', { exact: true })).toHaveCount(0);
    await expect(row.getByLabel('Color', { exact: true })).toHaveCount(0);

    const stableBytes = await save(fresh, info.outputPath('identity-h-before-rejected.pdf'));
    const stableRevision = await revision(fresh);
    await target.dblclick();
    const editor = target.locator('textarea');
    await editor.fill('ABZ');
    await editor.press('Control+Enter');
    await expect.poll(() => revision(fresh), { timeout: 10_000 }).toBe(stableRevision);
    const kept = fresh.getByRole('alert', { name: 'Text not applied' });
    await expect(kept).toContainText(/cannot represent “Z”/);
    await kept.getByRole('button', { name: 'Discard' }).click();
    const rejectedBytes = await save(fresh, info.outputPath('identity-h-rejected.pdf'));
    // Re-saving may regenerate only the PDF instance ID. Keep every object,
    // stream, permanent document ID and xref byte in the rejection proof.
    expect(sha256(stablePdfContainer(rejectedBytes))).toBe(sha256(stablePdfContainer(stableBytes)));
  } finally {
    await freshContext.close();
  }
});
