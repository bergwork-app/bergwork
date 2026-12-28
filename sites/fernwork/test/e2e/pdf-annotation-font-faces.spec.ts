import { expect, test, type Locator, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { chooseFont, clickAndDownload, openPdfTools, openPropertySection, uploadFontThroughPicker, uploadPdf, selectAllObjects, selectPdfTool, openLayers, layerMenuItem } from './util';
import { decodePng } from '../helpers/drag-composition-pixels';
const FONT_DIR = join(process.cwd(), 'tools/vendor/pdf-runtime/standard_fonts');
const REGULAR = join(FONT_DIR, 'LiberationSans-Regular.ttf');
const BOLD = join(FONT_DIR, 'LiberationSans-Bold.ttf');
const ITALIC = join(FONT_DIR, 'LiberationSans-Italic.ttf');
const BOLD_ITALIC = join(FONT_DIR, 'LiberationSans-BoldItalic.ttf');
const TEXT = 'CREATED FACE TARGET';
const SIGNATURE = 'SIGNED FACE TARGET';
const hash = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));

async function waitRevision(page: Page, before: number) {
  await expect.poll(() => page.evaluate(() => ({
    revision: Number((window as any).__fernworkPdfSession?.revision || 0),
    error: (window as any).__fernworkLastLivePdfError || '',
  })), { timeout: 30_000 }).toEqual({ revision: before + 1, error: '' });
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
  expect(await page.evaluate(() => (window as any).__fernworkLastLivePdfError || '')).toBe('');
}

async function selectedLayer(page: Page, text: string) {
  await selectAllObjects(page);
  const exactObject = page.locator(`.oo-pdf-object[aria-label$="${text}"]`).first();
  await expect(exactObject).toBeVisible({ timeout: 30_000 });
  await exactObject.click();
  await openLayers(page, 'Properties');
  const layer = page.locator('.oo-pdf-layer-item.is-active').first();
  await expect(layer).toContainText(text);
  if (!await layer.locator('.oo-pdf-layer-details').isVisible()) await layer.locator('.oo-pdf-layer-row').click();
  return layer;
}

function inspectFace(pdfPath: string, text: string) {
  return JSON.parse(execFileSync(process.execPath, [
    'test/helpers/inspect-target-font-provenance.mjs', pdfPath, text,
  ], { encoding: 'utf8' }));
}

function exactFace(pdfPath: string, text: string, expectedHash: string) {
  const result = inspectFace(pdfPath, text);
  expect(result.matches).toHaveLength(1);
  const match = result.matches[0];
  expect(match.children.map((child: any) => child.text).join('').replace(/\s+/gu, ''))
    .toBe(text.replace(/\s+/gu, ''));
  expect(match.fontHashes).toEqual([expectedHash]);
  for (const child of match.children.filter((item: any) => item.text.trim())) {
    expect(child.fontHash).toBe(expectedHash);
    expect(child.fontSize).toBeCloseTo(18, 4);
  }
  return match;
}

async function exportPdf(page: Page, prefix: string) {
  // With --repeat-each the copies of one test shared a file name and overwrote each other's PDFs mid-read ("PDFium could
  // not open"), so the name carries the repeat and retry (as in pdf-edit-exact-font-undo).
  const info = test.info();
  return clickAndDownload(page, () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
    `${prefix}-r${info.repeatEachIndex}-t${info.retry}`);
}

async function innerObjectPixels(page: Page, object: Locator) {
  const box = await object.boundingBox();
  if (!box) throw new Error('The created text object has no visible bounds.');
  // Eight resize handles are intentionally painted over a selected frame.
  // Compare its glyph interior, outside every handle's hit/paint footprint.
  return page.screenshot({ clip: {
    x: box.x + 10,
    y: box.y + 10,
    width: Math.max(1, box.width - 20),
    height: Math.max(1, box.height - 20),
  } });
}

test.afterEach(async ({ page }, info) => {
  const evidence = await page.evaluate(() => ({
    commands: (window as any).__faceCommandEvidence || [],
    previewFailures: (window as any).__annotationPreviewFailures || [],
    lastError: (window as any).__fernworkLastLivePdfError || null,
    session: (window as any).__fernworkPdfSession || null,
  })).catch(() => null);
  const path = info.outputPath('font-face-session-evidence.json');
  writeFileSync(path, JSON.stringify(evidence, (key, value) =>
    /bytes|dataUrl|sourceBytes|thumbnail/i.test(key) ? undefined : value, 2));
  await info.attach('font-face-session-evidence', { path, contentType: 'application/json' });
});

test('created Text uses only real uploaded bold/italic faces through history and cold reopen', async ({ page }, info) => {
  test.setTimeout(210_000);
  await page.addInitScript(() => {
    const original = Worker.prototype.postMessage;
    const observed = new WeakSet<Worker>();
    const previewRequests = new Map<string, any>();
    Worker.prototype.postMessage = function(message: any, ...args: any[]) {
      if (!observed.has(this)) {
        observed.add(this);
        this.addEventListener('message', event => {
          const response = event.data;
          if (previewRequests.has(response?.requestId)) {
            const request = previewRequests.get(response.requestId);
            previewRequests.delete(response.requestId);
            if (response.ok === false) {
              const target = window as any;
              target.__annotationPreviewFailures = [...(target.__annotationPreviewFailures || []),
                { request, error: response.error }].slice(-10);
            }
          }
        });
      }
      if (message?.type === 'renderAnnotationPreview') previewRequests.set(message.requestId, message);
      if (message?.type === 'applyTransaction') {
        const target = window as any;
        target.__faceCommandEvidence = [...(target.__faceCommandEvidence || []),
          JSON.parse(JSON.stringify(message, (key, value) =>
            /bytes|dataUrl|sourceBytes|thumbnail/i.test(key) ? undefined : value))].slice(-12);
      }
      return (original as any).call(this, message, ...args);
    };
  });
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  const fixture = info.outputPath('annotation-font-faces-source.pdf');
  const document = await PDFDocument.create();
  const sheet = document.addPage([612, 792]);
  sheet.drawText('FONT CATALOG SEED', {
    x: 72, y: 690, size: 18, font: await document.embedFont(StandardFonts.Helvetica),
  });
  writeFileSync(fixture, await document.save({ useObjectStreams: false }));
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);

  // Register only the real Regular face first through the existing source-text
  // workflow. The later negative checks must not infer missing variants.
  await selectAllObjects(page);
  await page.locator('.oo-pdf-textbox[data-source-text*="FONT CATALOG SEED"]').click();
  await openLayers(page, 'Properties');
  let seedLayer = page.locator('.oo-pdf-layer-item.is-active').first();
  if (!await seedLayer.locator('.oo-pdf-layer-details').isVisible()) await seedLayer.locator('.oo-pdf-layer-row').click();
  await uploadFontThroughPicker(seedLayer, REGULAR);
  let before = await revision(page);

  // Create a Text object with the exact uploaded Regular program.
  await selectPdfTool(page, 'Text');
  const textOptions = page.getByLabel('Text options');
  const regularOption = await textOptions.getByLabel('Font', { exact: true }).locator('option')
    .filter({ hasText: /Liberation Sans|LiberationSans/u }).getAttribute('value');
  expect(regularOption).toMatch(/^uploaded-font:/u);
  await textOptions.getByLabel('Font', { exact: true }).selectOption(regularOption!);
  const surface = page.locator('.oo-pdf-page-surface').first();
  before = await revision(page);
  await surface.click({ position: { x: 165, y: 185 } });
  const textEditor = page.locator('.oo-pdf-object.type-text textarea').last();
  await textEditor.fill(TEXT);
  const regularPreviewFamily = `FernworkPreview_${hash(REGULAR)}`;
  await expect.poll(() => textEditor.evaluate((node) => getComputedStyle(node).fontFamily))
    .toContain(regularPreviewFamily);
  expect(await textEditor.evaluate((node, targetText) => {
    const style = getComputedStyle(node);
    return window.document.fonts.check(`${style.fontSize} ${style.fontFamily}`, targetText);
  }, TEXT)).toBe(true);
  await textEditor.blur();
  await waitRevision(page, before);
  const regularCreated = await exportPdf(page, 'annotation-real-face-regular-created');
  exactFace(regularCreated.path, TEXT, hash(REGULAR));
  const insertedTextBinding = await page.evaluate(() => {
    const effects = ((window as any).__fernworkPdfSession?.transactionLog || [])
      .flatMap((transaction: any) => transaction.effects || []);
    const effect = [...effects].reverse().find((item: any) => item.action === 'insert' && item.typeName === 'form');
    return effect ? {
      stableId: effect.stableId,
      afterStableId: effect.afterBinding?.stableId || '',
      typeName: effect.afterBinding?.descriptor?.typeName || '',
      nativeTypeName: effect.afterBinding?.descriptor?.nativeTypeName || '',
      textFrame: effect.afterBinding?.descriptor?.textFrame === true,
      error: effect.afterBindingError || null,
    } : null;
  });
  expect(insertedTextBinding).toMatchObject({
    afterStableId: insertedTextBinding?.stableId,
    typeName: 'text', nativeTypeName: 'form', textFrame: true, error: null,
  });

  // Typed signatures use a genuine standard face and native annotation AP.
  // Uploaded page-content fonts must not be offered as unsupported AP faces.
  await selectPdfTool(page, 'Visual signature');
  await page.getByLabel('Visual signature options').getByLabel('Text').fill(SIGNATURE);
  before = await revision(page);
  await surface.click({ position: { x: 320, y: 310 } });
  await waitRevision(page, before);
  const signatureEditor = page.locator('.oo-pdf-object.type-signature textarea');
  await expect(signatureEditor).toHaveCount(0); // the name was typed in the bar

  // These objects are real page content after commit. Their annotation-shaped
  // UI identity must retain handles without painting a second DOM glyph copy.
  const textObject = page.locator(`.oo-pdf-object[aria-label$="${TEXT}"]`).first();
  const signatureObject = page.locator(`.oo-pdf-object[aria-label$="${SIGNATURE}"]`).first();
  const bindingDiagnostic = await page.evaluate(async (targetText) => ({
      session: (window as any).__fernworkPdfSession,
      object: (() => {
        const node = [...window.document.querySelectorAll('.oo-pdf-object')]
          .find(item => item.getAttribute('aria-label')?.endsWith(targetText));
        return node ? {
          annotationId: node.getAttribute('data-annotation-id'),
          selectionKey: node.getAttribute('data-selection-key'),
          textOverlayCount: node.querySelectorAll('.oo-pdf-ann-text').length,
        } : null;
      })(),
      workspace: await new Promise((resolve, reject) => {
        const request = indexedDB.open('oo-pdf-workbench');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction('workspaces', 'readonly');
          const read = tx.objectStore('workspaces').getAll();
          read.onsuccess = () => resolve(read.result);
          read.onerror = () => reject(read.error);
          tx.oncomplete = () => db.close();
        };
      }),
    }), TEXT);
  const bindingPath = info.outputPath('created-text-native-binding.json');
  writeFileSync(bindingPath, JSON.stringify(bindingDiagnostic, (key, value) =>
    /bytes|dataUrl|sourceBytes|thumbnail/i.test(key) ? undefined : value, 2));
  await info.attach('created-text-native-binding', { contentType: 'application/json', path: bindingPath });
  await expect(textObject.locator('.oo-pdf-ann-text')).toHaveCount(0);
  await expect(signatureObject.locator('.oo-pdf-ann-signature')).toHaveCount(0);
  await expect(signatureObject.locator('canvas.oo-pdf-image-preview')).toBeVisible();
  await expect(page.locator(`.oo-pdf-textbox[data-source-text="${TEXT}"]`)).toHaveCount(0);
  await selectPdfTool(page, 'Pan');
  const textAtRest = await innerObjectPixels(page, textObject);
  const signatureAtRest = await innerObjectPixels(page, signatureObject);
  const signatureInk = () => signatureObject.locator('canvas.oo-pdf-image-preview').evaluate((canvas: HTMLCanvasElement) => {
    const pixels = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
    let dark = 0;
    for (let offset = 0; offset < pixels.length; offset += 4) {
      if (pixels[offset + 3] > 32 && pixels[offset] < 160 && pixels[offset + 1] < 160 && pixels[offset + 2] < 160) dark++;
    }
    return dark;
  });
  expect(await signatureInk(), 'The initial unrelated Signature preview must contain actual visible ink').toBeGreaterThan(50);
  await selectAllObjects(page);
  await textObject.click();
  // The overlap-cycle hint has an intentional drop shadow over this crop.
  // Let the normal transient hint dismiss before comparing text rendering.
  await expect(page.locator('.oo-pdf-hit-cycle-hint')).toHaveCount(0);
  const textSelected = await innerObjectPixels(page, textObject);
  const restPath = info.outputPath('text-glyphs-at-rest.png');
  const selectedPath = info.outputPath('text-glyphs-selected.png');
  writeFileSync(restPath, textAtRest);
  writeFileSync(selectedPath, textSelected);
  await info.attach('text-glyphs-at-rest', { contentType: 'image/png', path: restPath });
  await info.attach('text-glyphs-selected', { contentType: 'image/png', path: selectedPath });
  const glyphChange = glyphPixelChange(textAtRest, textSelected);
  await info.attach('text-glyphs-change', { contentType: 'application/json', body: JSON.stringify(glyphChange) });
  expect(glyphChange.ink, 'The compared crop must contain the created glyphs').toBeGreaterThan(100);
  expect(glyphChange.changed, `Selected glyph pixels must match rest: ${JSON.stringify(glyphChange)}`).toBe(0);
  // The Layers tab lists every object of the page (Properties only the selection).
  const layersPanel = await openLayers(page, 'Layers');
  await expect(layersPanel.locator('.oo-pdf-layer-item').filter({ hasText: TEXT })).toHaveCount(1);
  await expect(layersPanel.locator('.oo-pdf-layer-item').filter({ hasText: SIGNATURE })).toHaveCount(1);
  const orderBefore = await layersPanel.locator('.oo-pdf-layer-row').allTextContents();
  await openLayers(page, 'Properties');
  let ownershipLayer = page.locator('.oo-pdf-layer-item.is-active').first();
  await expect(ownershipLayer).toContainText(TEXT);
  await expect(ownershipLayer.locator('.oo-pdf-layer-details')).toBeVisible();
  // A uniquely matched native object can be duplicated.
  await expect(await layerMenuItem(ownershipLayer, 'Duplicate')).toBeEnabled();
  before = await revision(page);
  // Forward or Backward, whichever this object's place in the stack allows.
  const orderButton = page.getByRole('menu', { name: 'Layer actions' }).getByRole('menuitem', { name: /^(Bring forward|Send backward)$/ })
    .and(page.locator(':not(:disabled)')).first();
  await expect(orderButton).toBeEnabled();
  await orderButton.click();
  await waitRevision(page, before);
  await openLayers(page, 'Layers');
  expect(await layersPanel.locator('.oo-pdf-layer-row').allTextContents()).not.toEqual(orderBefore);
  before = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await waitRevision(page, before);
  expect(await layersPanel.locator('.oo-pdf-layer-row').allTextContents()).toEqual(orderBefore);
  await textObject.dblclick();
  await expect(page.locator('.oo-pdf-object.type-text textarea')).toHaveValue(TEXT);
  before = await revision(page);
  await page.locator('.oo-pdf-object.type-text textarea').fill(`${TEXT} AGAIN`);
  await page.locator('.oo-pdf-object.type-text textarea').press('Control+Enter');
  await waitRevision(page, before);
  await expect(page.locator('.oo-pdf-object.type-text textarea')).toHaveCount(0);
  const firstReedit = await exportPdf(page, 'annotation-real-face-first-reedit');
  exactFace(firstReedit.path, `${TEXT} AGAIN`, hash(REGULAR));
  await page.locator(`.oo-pdf-object[aria-label$="${TEXT} AGAIN"]`).dblclick();
  before = await revision(page);
  await page.locator('.oo-pdf-object.type-text textarea').fill(TEXT);
  await page.locator('.oo-pdf-object.type-text textarea').press('Control+Enter');
  await waitRevision(page, before);
  await expect(page.locator('.oo-pdf-object.type-text textarea')).toHaveCount(0);
  const secondReedit = await exportPdf(page, 'annotation-real-face-second-reedit');
  const beforeResize = exactFace(secondReedit.path, TEXT, hash(REGULAR));

  // An actual corner drag changes the frame, never the glyph scale. Verify
  // persisted glyph matrices as well as the displayed frame dimensions.
  const frameBefore = await textObject.boundingBox();
  const corner = await textObject.locator('.oo-pdf-resize.se').boundingBox();
  if (!frameBefore || !corner) throw new Error('Created text resize handle is not available.');
  before = await revision(page);
  await page.mouse.move(corner.x + corner.width / 2, corner.y + corner.height / 2);
  await page.mouse.down();
  await page.mouse.move(corner.x + corner.width / 2 + 80, corner.y + corner.height / 2 + 40, { steps: 8 });
  await page.mouse.up();
  await waitRevision(page, before);
  const frameAfter = await textObject.boundingBox();
  expect(frameAfter!.width).toBeCloseTo(frameBefore.width + 80, 0);
  expect(frameAfter!.height).toBeCloseTo(frameBefore.height + 40, 0);
  const resized = exactFace((await exportPdf(page, 'annotation-real-face-frame-resized')).path, TEXT, hash(REGULAR));
  const glyphScales = (frame: any) => [...new Set(frame.children
    .map((child: any) => JSON.stringify(child.matrix.slice(0, 4))))].sort();
  expect(glyphScales(resized)).toEqual(glyphScales(beforeResize));
  before = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await waitRevision(page, before);
  expect((await textObject.boundingBox())!.width).toBeCloseTo(frameBefore.width, 0);
  expect((await textObject.boundingBox())!.height).toBeCloseTo(frameBefore.height, 0);

  let textLayer = await selectedLayer(page, TEXT);
  await expect(textLayer.getByLabel('Bold', { exact: true })).toBeDisabled();
  await expect(textLayer.getByLabel('Italic', { exact: true })).toBeDisabled();
  await expect(textLayer.getByRole('button', { name: 'Bold', exact: true }))
    .toHaveAttribute('title', /matching regular or bold font face/u);
  const negativeRevision = await revision(page);
  await textLayer.getByRole('button', { name: 'Bold', exact: true }).click({ force: true });
  await textLayer.getByRole('button', { name: 'Italic', exact: true }).click({ force: true });
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);
  expect(await revision(page)).toBe(negativeRevision);

  const signatureLayer = await selectedLayer(page, SIGNATURE);
  await signatureLayer.getByRole('combobox', { name: 'Font', exact: true }).click();
  await expect(page.getByRole('listbox', { name: 'Font' })
    .locator('[role="option"][data-value^="uploaded-font:"]')).toHaveCount(0);
  await page.keyboard.press('Escape');

  // Upload each independently parsed face on the seed object; neither created
  // annotation target is selected or changed by those catalogue additions.
  await selectAllObjects(page);
  await page.locator('.oo-pdf-textbox[data-source-text*="FONT CATALOG SEED"]').click();
  seedLayer = page.locator('.oo-pdf-layer-item.is-active').first();
  for (const path of [BOLD, ITALIC, BOLD_ITALIC]) {
    await uploadFontThroughPicker(seedLayer, path);
    // The rich editor's select lists families, not uploaded-font:<hash> values.
    // Wait for the exact registered program; assert the ordinary object selector
    // separately after returning to that object's properties.
    await expect.poll(() => page.evaluate(expectedFamily =>
      [...window.document.fonts].some(face => face.family.includes(expectedFamily) && face.status === 'loaded'),
    `FernworkPreview_${hash(path)}`), { timeout: 30_000 }).toBe(true);
    expect(await page.evaluate(() => (window as any).__fernworkLastLivePdfError || '')).toBe('');
  }

  // Bold then Italic must resolve Regular -> Bold -> BoldItalic by real hashes.
  textLayer = await selectedLayer(page, TEXT);
  await textLayer.getByRole('combobox', { name: 'Font', exact: true }).click();
  const picker = page.getByRole('listbox', { name: 'Font' });
  await expect(picker.getByRole('group', { name: 'This PDF' })
    .getByRole('option', { name: 'Liberation Sans', exact: true })).toBeAttached();
  await page.keyboard.press('Escape');
  await expect(textLayer.getByLabel('Bold', { exact: true })).toBeEnabled();
  before = await revision(page);
  await textLayer.getByLabel('Bold', { exact: true }).click();
  await waitRevision(page, before);
  textLayer = await selectedLayer(page, TEXT);
  before = await revision(page);
  await textLayer.getByLabel('Italic', { exact: true }).click();
  await waitRevision(page, before);

  const styled = await exportPdf(page, 'annotation-real-faces-styled');
  exactFace(styled.path, TEXT, hash(BOLD_ITALIC));

  // The final Text Italic gesture has a real Bold inverse and exact Redo.
  before = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await waitRevision(page, before);
  const undone = await exportPdf(page, 'annotation-real-faces-undone');
  exactFace(undone.path, TEXT, hash(BOLD));
  before = await revision(page);
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await waitRevision(page, before);
  const redone = await exportPdf(page, 'annotation-real-faces-redone');
  exactFace(redone.path, TEXT, hash(BOLD_ITALIC));

  // Whole-object color and a return to a standard face must really change the
  // persisted glyphs. Undo must restore the exact embedded BoldItalic program.
  textLayer = await selectedLayer(page, TEXT);
  if (await textLayer.getByRole('button', { name: 'Font', exact: true }).count()) await openPropertySection(textLayer, 'Font');
  else await openPropertySection(textLayer, 'Appearance');
  before = await revision(page);
  const color = await textLayer.getByLabel('Color', { exact: true }).count()
    ? textLayer.getByLabel('Color', { exact: true })
    : textLayer.getByLabel('Rich text color', { exact: true });
  await color.fill('#1457d9');
  await waitRevision(page, before);
  const colored = exactFace((await exportPdf(page, 'annotation-real-faces-color')).path, TEXT, hash(BOLD_ITALIC));
  expect(colored.children.filter((child: any) => child.text.trim())
    .every((child: any) => JSON.stringify(child.color) === JSON.stringify([20, 87, 217, 255]))).toBe(true);
  before = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await waitRevision(page, before);
  textLayer = await selectedLayer(page, TEXT);
  await chooseFont(textLayer, 'Times');
  const standard = inspectFace((await exportPdf(page, 'annotation-real-faces-to-times')).path, TEXT);
  await info.attach('font-conversion-command-evidence', { contentType: 'application/json', body:
    Buffer.from(JSON.stringify(await page.evaluate(() => (window as any).__faceCommandEvidence), null, 2)) });
  expect(standard.matches).toHaveLength(1);
  expect(standard.matches[0].children.filter((child: any) => child.text.trim())
    .every((child: any) => child.baseFont === 'Times-Roman' && Math.abs(child.fontSize - 18) < 0.0001)).toBe(true);
  for (const [label, expectedFont] of [['Bold', 'Times-Bold'], ['Italic', 'Times-BoldItalic']] as const) {
    textLayer = await selectedLayer(page, TEXT);
    before = await revision(page);
    await textLayer.getByLabel(label, { exact: true }).click();
    await waitRevision(page, before);
    const styledStandard = inspectFace((await exportPdf(page, `annotation-real-faces-${expectedFont}`)).path, TEXT);
    expect(styledStandard.matches).toHaveLength(1);
    expect(styledStandard.matches[0].children.filter((child: any) => child.text.trim())
      .every((child: any) => child.baseFont === expectedFont && Math.abs(child.fontSize - 18) < 0.0001)).toBe(true);
  }
  for (let index = 0; index < 2; index += 1) {
    before = await revision(page);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await waitRevision(page, before);
  }
  before = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await waitRevision(page, before);
  exactFace((await exportPdf(page, 'annotation-real-faces-times-inverse')).path, TEXT, hash(BOLD_ITALIC));
  expect(await page.evaluate(() => (window as any).__annotationPreviewFailures || []),
    'Unrelated annotation previews must not issue stale-epoch requests').toEqual([]);
  await expect(signatureObject.locator('canvas.oo-pdf-image-preview')).toBeVisible();
  expect(await signatureInk(), 'Editing Text must not erase the unrelated Signature preview').toBeGreaterThan(50);
  expect(await innerObjectPixels(page, signatureObject)).toEqual(signatureAtRest);
  await surface.screenshot({ path: info.outputPath('created-text-real-face.png') });

  const browser = page.context().browser();
  if (!browser) throw new Error('A fresh browser context is required for the cold font-face proof.');
  const freshContext = await browser.newContext({ baseURL: new URL(page.url()).origin });
  try {
    const fresh = await freshContext.newPage();
    await fresh.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
    await openPdfTools(fresh, 'document');
    await uploadPdf(fresh, redone.path);
    const cold = await exportPdf(fresh, 'annotation-real-faces-cold');
    exactFace(cold.path, TEXT, hash(BOLD_ITALIC));
  } finally {
    await freshContext.close();
  }
});

// Selecting the frame must not change its glyphs. Chromium may round an anti-aliased edge
// pixel by a level once the object is selected (cloud 2026-11-27: 2 of 1100 crop pixels,
// each by 1 of 255, same in every run). A moved glyph, another face or a tint over the
// frame changes many pixels by far more than GLYPH_LEVEL_TOLERANCE, so those stay red.
const GLYPH_LEVEL_TOLERANCE = 4;
function glyphPixelChange(rest: Buffer, selected: Buffer) {
  const before = decodePng(new Uint8Array(rest));
  const after = decodePng(new Uint8Array(selected));
  expect(after.width).toBe(before.width);
  expect(after.height).toBe(before.height);
  let ink = 0, differing = 0, changed = 0, maxLevel = 0;
  for (let index = 0; index < before.rgba.length; index += 4) {
    if (before.rgba[index] < 128 && before.rgba[index + 1] < 128 && before.rgba[index + 2] < 128) ink += 1;
    let level = 0;
    for (let channel = 0; channel < 4; channel += 1) {
      level = Math.max(level, Math.abs(before.rgba[index + channel] - after.rgba[index + channel]));
    }
    if (level > 0) differing += 1;
    if (level > GLYPH_LEVEL_TOLERANCE) changed += 1;
    maxLevel = Math.max(maxLevel, level);
  }
  return { pixels: before.width * before.height, ink, differing, changed, maxLevel };
}
