import { expect, test, type Page } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRawStream, PDFString } from 'pdf-lib';
import { clickAndDownload, openPdfTools, uploadPdf, openLayers, selectAllObjects, selectPdfTool, layerAction } from './util';

const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));

test.afterEach(async ({ page }, info) => {
  const evidence = await page.evaluate(() => (window as any).__freeTextFailureEvidence || []).catch(() => []);
  if (evidence.length) {
    await info.attach('freetext-worker-failure-evidence', {
      body: Buffer.from(JSON.stringify(evidence, null, 2)),
      contentType: 'application/json',
    });
  }
});

async function waitCommit(page: Page, before: number) {
  await expect.poll(() => page.evaluate(() => ({
    revision: Number((window as any).__fernworkPdfSession?.revision || 0),
    error: (window as any).__fernworkLastLivePdfError || '',
  })), { timeout: 30_000 }).toEqual({ revision: before + 1, error: '' });
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
}

async function appearanceFonts(path: string) {
  const pdf = await PDFDocument.load(readFileSync(path));
  const annots = pdf.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray);
  return Array.from({ length: annots.size() }, (_, index) => annots.lookup(index, PDFDict)).map(annotation => {
    const contents = annotation.lookup(PDFName.of('Contents'));
    const appearance = annotation.lookup(PDFName.of('AP'), PDFDict).lookup(PDFName.of('N'));
    expect(appearance).toBeInstanceOf(PDFRawStream);
    const fonts = (appearance as PDFRawStream).dict.lookup(PDFName.of('Resources'), PDFDict)
      .lookup(PDFName.of('Font'), PDFDict);
    const operators = Buffer.from(decodePDFRawStream(appearance as PDFRawStream).decode()).toString('latin1');
    const paintedFontNames = [...operators.matchAll(/\/([^\s/]+)\s+[+-]?(?:\d+(?:\.\d*)?|\.\d+)\s+Tf\b/gu)]
      .map(match => match[1]);
    expect(paintedFontNames.length).toBeGreaterThan(0);
    return {
      text: contents instanceof PDFString || contents instanceof PDFHexString ? contents.decodeText() : '',
      paintedBaseFonts: [...new Set(paintedFontNames.map(name =>
        fonts.lookup(PDFName.of(name), PDFDict).get(PDFName.of('BaseFont'))?.toString() || ''))],
      paintedFontSizes: [...new Set([...operators.matchAll(/\/[^\s/]+\s+([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s+Tf\b/gu)]
        .map(match => Number(match[1])))],
    };
  });
}

test('legacy Signature choices preview and export their honest native PDF faces', async ({ page, browser }, info) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => {
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
    (window as any).__freeTextFailureEvidence = [];
    const NativeWorker = window.Worker;
    (window as any).Worker = class DiagnosticWorker extends NativeWorker {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        this.addEventListener('message', event => {
          const response = event.data;
          if (response?.ok === false && response?.error?.details?.freeTextAppearanceDiagnostic) {
            (window as any).__freeTextFailureEvidence.push({
              requestId: response.requestId || null,
              transactionId: response.transactionId || null,
              revision: response.revision ?? null,
              error: response.error,
            });
          }
        });
      }
    };
  });
  const fixture = info.outputPath('signature-native-face-source.pdf');
  const document = await PDFDocument.create();
  document.addPage([420, 300]);
  writeFileSync(fixture, await document.save({ useObjectStreams: false }));
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);
  const surface = page.locator('.oo-pdf-page-surface').first();

  for (const [text, option, position] of [
    ['TIMES AP FACE', 'script', { x: 100, y: 100 }],
    ['HELVETICA BOLD AP FACE', 'impact', { x: 100, y: 190 }],
  ] as const) {
    await selectPdfTool(page, 'Visual signature');
    const options = page.getByLabel('Visual signature options');
    await options.getByLabel('Text').fill(text);
    await options.getByLabel('Font', { exact: true }).selectOption(option);
    await expect(options.getByLabel('Font', { exact: true })).toHaveValue(option);
    const before = await revision(page);
    await surface.click({ position });
    await waitCommit(page, before);
    const object = page.locator(`.oo-pdf-object[aria-label$="${text}"]`);
    await expect(object.locator('textarea')).toHaveCount(0); // the name was typed in the bar
    await expect(object.locator('.oo-pdf-ann-signature')).toHaveCount(0);
    await expect(object.locator('canvas.oo-pdf-image-preview')).toBeVisible({ timeout: 30_000 });
  }

  const exported = await clickAndDownload(page,
    () => page.getByRole('button', { name: /^Save PDF$/ }).click(), 'signature-native-faces');
  const faces = await appearanceFonts(exported.path);
  expect(faces.find(item => item.text === 'TIMES AP FACE')?.paintedBaseFonts).toEqual(['/Times-Italic']);
  expect(faces.find(item => item.text === 'HELVETICA BOLD AP FACE')?.paintedBaseFonts).toEqual(['/Helvetica-Bold']);

  await selectAllObjects(page);
  await page.locator('.oo-pdf-object[aria-label$="TIMES AP FACE"]').click();
  await openLayers(page);
  const layer = page.locator('.oo-pdf-layer-item.is-active');
  if (!await layer.locator('.oo-pdf-layer-details').isVisible()) await layer.locator('.oo-pdf-layer-row').click();
  await expect(layer.getByLabel('Italic', { exact: true })).toBeChecked();
  await expect(layer.getByLabel('Bold', { exact: true })).not.toBeChecked();
  let before = await revision(page);
  await layer.getByLabel('Bold', { exact: true }).check();
  await waitCommit(page, before);
  await expect(layer.getByRole('combobox', { name: 'Font', exact: true })).toHaveAttribute('data-value', 'timesBoldItalic');
  await expect(layer.getByRole('note').filter({ hasText: 'Text extends beyond this frame' })).toBeVisible();
  before = await revision(page);
  await layer.getByLabel('Italic', { exact: true }).uncheck();
  await waitCommit(page, before);
  await expect(layer.getByRole('combobox', { name: 'Font', exact: true })).toHaveAttribute('data-value', 'timesBold');
  const toggled = await clickAndDownload(page,
    () => page.getByRole('button', { name: /^Save PDF$/ }).click(), 'signature-native-faces-toggle');
  expect((await appearanceFonts(toggled.path)).find(item => item.text === 'TIMES AP FACE')?.paintedBaseFonts)
    .toEqual(['/Times-Bold']);
  before = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await waitCommit(page, before);
  const undone = await clickAndDownload(page,
    () => page.getByRole('button', { name: /^Save PDF$/ }).click(), 'signature-native-faces-undo');
  expect((await appearanceFonts(undone.path)).find(item => item.text === 'TIMES AP FACE')?.paintedBaseFonts)
    .toEqual(['/Times-BoldItalic']);
  before = await revision(page);
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await waitCommit(page, before);
  const redone = await clickAndDownload(page,
    () => page.getByRole('button', { name: /^Save PDF$/ }).click(), 'signature-native-faces-redo');
  const redoneFaces = await appearanceFonts(redone.path);
  expect(redoneFaces.find(item => item.text === 'TIMES AP FACE')?.paintedBaseFonts).toEqual(['/Times-Bold']);
  expect(redoneFaces.find(item => item.text === 'HELVETICA BOLD AP FACE')?.paintedBaseFonts).toEqual(['/Helvetica-Bold']);
  // The overflow warning has an actual remedy: enlarge the frame, without
  // changing the 34pt font. Undo/Redo must restore the warning truthfully.
  const signature = page.locator('.oo-pdf-object[aria-label$="TIMES AP FACE"]');
  await expect(signature.locator('.oo-pdf-resize.se')).toBeVisible({ timeout: 10_000 });
  const corner = await signature.locator('.oo-pdf-resize.se').boundingBox();
  if (!corner) throw new Error('Signature frame resize handle is unavailable.');
  before = await revision(page);
  await page.mouse.move(corner.x + corner.width / 2, corner.y + corner.height / 2);
  await page.mouse.down();
  await page.mouse.move(corner.x + corner.width / 2, corner.y + corner.height / 2 + 50, { steps: 8 });
  await page.mouse.up();
  await waitCommit(page, before);
  await expect(layer.getByRole('note').filter({ hasText: 'Text extends beyond this frame' })).toHaveCount(0);
  const enlarged = await clickAndDownload(page,
    () => page.getByRole('button', { name: /^Save PDF$/ }).click(), 'signature-native-faces-enlarged');
  expect(await appearanceFonts(enlarged.path)).toEqual(redoneFaces);
  expect(redoneFaces.find(item => item.text === 'TIMES AP FACE')?.paintedFontSizes).toEqual([34]);
  before = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await waitCommit(page, before);
  await expect(layer.getByRole('note').filter({ hasText: 'Text extends beyond this frame' })).toBeVisible();
  before = await revision(page);
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await waitCommit(page, before);
  await expect(layer.getByRole('note').filter({ hasText: 'Text extends beyond this frame' })).toHaveCount(0);
  await surface.screenshot({ path: info.outputPath('signature-real-faces-warm.png') });

  // Restoring our own deleted Signature must retain same-session editability,
  // without granting that capability to arbitrary cold-imported appearances.
  before = await revision(page);
  await layerAction(layer, 'Delete');
  await waitCommit(page, before);
  await expect(signature).toHaveCount(0);
  before = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await waitCommit(page, before);
  await expect(signature).toBeVisible();
  await signature.click();
  if (!await layer.locator('.oo-pdf-layer-details').isVisible()) await layer.locator('.oo-pdf-layer-row').click();
  before = await revision(page);
  await layer.getByLabel('Italic', { exact: true }).check();
  await waitCommit(page, before);
  const restoredStyled = await clickAndDownload(page,
    () => page.getByRole('button', { name: /^Save PDF$/ }).click(), 'signature-restored-real-face');
  expect((await appearanceFonts(restoredStyled.path)).find(item => item.text === 'TIMES AP FACE')?.paintedBaseFonts)
    .toEqual(['/Times-BoldItalic']);
  before = await revision(page);
  await layer.getByLabel('Italic', { exact: true }).uncheck();
  await waitCommit(page, before);
  const restoredFinal = await clickAndDownload(page,
    () => page.getByRole('button', { name: /^Save PDF$/ }).click(), 'signature-restored-final');
  expect(await appearanceFonts(restoredFinal.path)).toEqual(redoneFaces);

  const freshContext = await browser.newContext({ baseURL: new URL(page.url()).origin });
  try {
    const freshPage = await freshContext.newPage();
    await freshPage.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
    await openPdfTools(freshPage, 'document');
    await uploadPdf(freshPage, restoredFinal.path);
    await expect(freshPage.locator('.oo-pdf-object canvas.oo-pdf-image-preview')).toHaveCount(2);
    await freshPage.locator('.oo-pdf-page-surface').first()
      .screenshot({ path: info.outputPath('signature-real-faces-cold.png') });
    const cold = await clickAndDownload(freshPage,
      () => freshPage.getByRole('button', { name: /^Save PDF$/ }).click(), 'signature-native-faces-cold');
    expect(await appearanceFonts(cold.path)).toEqual(redoneFaces);
  } finally {
    await freshContext.close();
  }
});
