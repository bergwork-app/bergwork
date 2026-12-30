import { expect, Locator, Page, test } from '@playwright/test';
import {
  decodePDFRawStream,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFString,
  StandardFonts,
} from 'pdf-lib';
import { writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { clickAndDownload, openPdfTools, uploadPdf, clickZoom, openLayers, openPropertySection, selectAllObjects, clickDocTab, rotatePage } from './util';

const ORIGINAL_TEXT = 'ALIASED FREETEXT ORIGINAL';
const DECORATIVE_PATH = '0 0 1 RG 2 w 4 4 m 236 56 l S';

async function createAliasedFreeTextFixture(path: string, transformed = false) {
  const document = await PDFDocument.create();
  const page = document.addPage([612, 792]);
  page.node.set(PDFName.of('CropBox'), document.context.obj([36, 24, 576, 756]));
  const font = await document.embedFont(StandardFonts.TimesRomanBoldItalic);
  const appearance = document.context.flateStream(
    `q BT /FCustom 18 Tf 0.15 0.25 0.65 rg 8 30 Td (${ORIGINAL_TEXT}) Tj ET ${DECORATIVE_PATH} Q`,
    {
      Type: 'XObject',
      Subtype: 'Form',
      FormType: 1,
      BBox: transformed ? [10, 20, 250, 80] : [0, 0, 240, 60],
      ...(transformed ? { Matrix: [0.8, 0.15, -0.1, 0.9, 12, 6] } : {}),
      Resources: { Font: { FCustom: font.ref } },
    },
  );
  const annotation = document.context.obj({
    Type: 'Annot',
    Subtype: 'FreeText',
    Rect: [72, 600, 312, 660],
    Contents: PDFHexString.fromText(ORIGINAL_TEXT),
    DA: PDFString.of('/FCustom 18 Tf 0.15 0.25 0.65 rg'),
    AP: { N: document.context.register(appearance) },
    F: 4,
  });
  const defaultAppearance = annotation.get(PDFName.of('DA'));
  expect(defaultAppearance).toBeInstanceOf(PDFString);
  expect((defaultAppearance as PDFString).decodeText()).toBe('/FCustom 18 Tf 0.15 0.25 0.65 rg');
  page.node.set(PDFName.of('Annots'), document.context.obj([
    document.context.register(annotation),
  ]));
  writeFileSync(path, await document.save({ useObjectStreams: false }));
}

async function freeTextAppearance(bytes: Uint8Array | Buffer) {
  const document = await PDFDocument.load(bytes, { updateMetadata: false });
  const annotations = document.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray);
  const annotation = annotations.lookup(0, PDFDict);
  const appearanceDictionary = annotation.lookup(PDFName.of('AP'), PDFDict);
  const appearance = document.context.lookup(appearanceDictionary.get(PDFName.of('N')));
  if (!(appearance instanceof PDFRawStream)) throw new Error('FreeText normal appearance is not a raw stream.');
  const resources = appearance.dict.lookup(PDFName.of('Resources'), PDFDict);
  const fonts = resources.lookup(PDFName.of('Font'), PDFDict);
  const alias = fonts.lookupMaybe(PDFName.of('FCustom'), PDFDict);
  const contents = annotation.get(PDFName.of('Contents'));
  const decoded = Buffer.from(decodePDFRawStream(appearance).decode()).toString('latin1');
  const fontSize = Number(decoded.match(/\/FCustom\s+([\d.]+)\s+Tf/)?.[1]);
  const numbers = (dictionary: PDFDict, key: string) => {
    const value = dictionary.lookup(PDFName.of(key), PDFArray);
    return Array.from({ length: value.size() }, (_, index) => value.lookup(index, PDFNumber).asNumber());
  };
  const rect = numbers(annotation, 'Rect');
  const bbox = numbers(appearance.dict, 'BBox');
  const rectWidth = Math.abs(rect[2] - rect[0]);
  const rectHeight = Math.abs(rect[3] - rect[1]);
  const bboxWidth = Math.abs(bbox[2] - bbox[0]);
  const bboxHeight = Math.abs(bbox[3] - bbox[1]);
  const opacityValue = annotation.get(PDFName.of('CA'));
  return {
    annotationText: contents instanceof PDFString || contents instanceof PDFHexString
      ? contents.decodeText()
      : '',
    appearanceContent: decoded.replace(/\s+/g, ' ').trim(),
    baseFont: String(alias?.get(PDFName.of('BaseFont')) || ''),
    hasAliasedFont: fonts.has(PDFName.of('FCustom')),
    hasDecorativePath: decoded.includes(DECORATIVE_PATH),
    fontSize,
    rect,
    bbox,
    opacity: opacityValue instanceof PDFNumber ? opacityValue.asNumber() : 1,
    effectiveFontSize: {
      x: fontSize * rectWidth / bboxWidth,
      y: fontSize * rectHeight / bboxHeight,
    },
  };
}

async function revision(page: Page) {
  return page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
}

async function appearanceTree(bytes: Uint8Array | Buffer) {
  const document = await PDFDocument.load(bytes, { updateMetadata: false });
  const annotation = document.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray).lookup(0, PDFDict);
  const root = document.context.lookup(annotation.lookup(PDFName.of('AP'), PDFDict).get(PDFName.of('N')));
  if (!(root instanceof PDFRawStream)) throw new Error('Normal annotation appearance is not a Form stream.');
  const originals: Array<{ content: string; font: string; bbox: number[] }> = [];
  const numbers = (dictionary: PDFDict, key: string, fallback: number[] = []) => {
    const array = dictionary.lookupMaybe(PDFName.of(key), PDFArray);
    return array ? Array.from({ length: array.size() }, (_, index) => array.lookup(index, PDFNumber).asNumber()) : fallback;
  };
  const visit = (stream: PDFRawStream, ancestors: Set<PDFRawStream>) => {
    expect(ancestors.has(stream)).toBe(false);
    expect(ancestors.size).toBeLessThan(12);
    const content = Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1');
    const resources = stream.dict.lookupMaybe(PDFName.of('Resources'), PDFDict);
    if (content.includes(DECORATIVE_PATH)) {
      const font = resources?.lookup(PDFName.of('Font'), PDFDict).lookup(PDFName.of('FCustom'), PDFDict);
      originals.push({ content, font: String(font?.get(PDFName.of('BaseFont'))), bbox: numbers(stream.dict, 'BBox') });
    }
    const children = resources?.lookupMaybe(PDFName.of('XObject'), PDFDict);
    for (const [, value] of children?.entries() || []) {
      const child = document.context.lookup(value);
      if (child instanceof PDFRawStream && String(child.dict.get(PDFName.of('Subtype'))) === '/Form') {
        visit(child, new Set([...ancestors, stream]));
      }
    }
  };
  visit(root, new Set());
  const contents = annotation.get(PDFName.of('Contents'));
  return {
    originals,
    text: contents instanceof PDFHexString || contents instanceof PDFString ? contents.decodeText() : '',
    rect: numbers(annotation, 'Rect'), bbox: numbers(root.dict, 'BBox'),
    matrix: numbers(root.dict, 'Matrix', [1, 0, 0, 1, 0, 0]),
    opacity: annotation.lookupMaybe(PDFName.of('CA'), PDFNumber)?.asNumber() ?? 1,
  };
}

function exportedInk(path: string) {
  const ppm = execFileSync('pdftoppm', ['-f', '1', '-l', '1', '-r', '72', '-singlefile', path], { maxBuffer: 16 * 1024 * 1024 });
  const header = ppm.subarray(0, 100).toString('latin1').match(/^P6\s+(\d+)\s+(\d+)\s+255\n/u);
  if (!header) throw new Error('Independent renderer returned an unexpected PPM header.');
  const pixels = ppm.subarray(header[0].length);
  expect(pixels.length).toBe(Number(header[1]) * Number(header[2]) * 3);
  return pixels.reduce((ink, channel) => ink + 255 - channel, 0);
}

async function liveAppearanceInk(page: Page) {
  return page.locator('.oo-pdf-object.type-text canvas.oo-pdf-image-preview').first().evaluate((canvas: HTMLCanvasElement) => {
    const pixels = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
    let ink = 0;
    for (let index = 0; index < pixels.length; index += 4) ink += (765 - pixels[index] - pixels[index + 1] - pixels[index + 2]) * pixels[index + 3] / 255;
    return ink;
  });
}

async function openFixture(page: Page, fixture: string) {
  await page.goto('/');
  await page.evaluate(async () => {
    localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); }
    sessionStorage.clear();
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
    await Promise.all(['oo-pdf-workbench', 'oo-pdf-engine-journal'].map(name => new Promise<void>(done => {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = () => done();
      request.onerror = () => done();
      request.onblocked = () => done();
    })));
  });
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await selectAllObjects(page);
  if ((await page.locator('.oo-pdf-drawer').getAttribute('class'))?.includes('is-open')) {
    await page.locator('.oo-pdf-drawer').getByRole('button', { name: 'Close', exact: true }).click();
  }
}

async function exportPdf(page: Page, name: string) {
  return clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), name);
}

async function selectedFreeText(page: Page) {
  const target = page.locator('.oo-pdf-object.type-text').first();
  await expect(target).toBeVisible({ timeout: 30_000 });
  await target.click();
  return target;
}

async function drag(page: Page, target: Locator, dx: number, dy: number) {
  const box = await target.boundingBox();
  expect(box).toBeTruthy();
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
  await page.mouse.down();
  await page.mouse.move(box!.x + box!.width / 2 + dx, box!.y + box!.height / 2 + dy, { steps: 8 });
  await page.mouse.up();
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
}

function expectAppearanceProvenance(actual: Awaited<ReturnType<typeof freeTextAppearance>>, baseline: Awaited<ReturnType<typeof freeTextAppearance>>) {
  expect(actual.hasAliasedFont).toBe(true);
  expect(baseline.baseFont).toBe('/Times-BoldItalic');
  expect(actual.baseFont).toBe(baseline.baseFont);
  expect(actual.hasDecorativePath).toBe(true);
  expect(actual.fontSize).toBe(18);
  expect(actual.effectiveFontSize.x).toBeCloseTo(18, 5);
  expect(actual.effectiveFontSize.y).toBeCloseTo(18, 5);
  expect(actual.appearanceContent).toContain(DECORATIVE_PATH);
}

async function expectPreservedOrRejected(
  page: Page,
  beforeRevision: number,
  baseline: Awaited<ReturnType<typeof freeTextAppearance>>,
  expectedText: string,
  name: string,
  expectedOpacityChange = false,
) {
  await page.waitForTimeout(300);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
  const afterRevision = await revision(page);
  const exported = await exportPdf(page, name);
  const actual = await freeTextAppearance(exported.bytes);
  if (afterRevision === beforeRevision) {
    const explanation = await page.evaluate(() => String((window as any).__fernworkLastLivePdfError || ''));
    expect(explanation).toMatch(/appearance|FreeText|unsupported|preserv/i);
    expect(actual).toEqual(baseline);
  } else {
    expect(actual.annotationText).toBe(expectedText);
    expectAppearanceProvenance(actual, baseline);
    if (expectedOpacityChange) expect(actual.opacity).not.toBe(baseline.opacity);
  }
}

async function expectUiRejectedWithoutMutation(
  page: Page,
  beforeRevision: number,
  baseline: Awaited<ReturnType<typeof freeTextAppearance>>,
  name: string,
) {
  const note = page.getByText(/custom appearance.*text and size editing (?:are|remain) unavailable/i);
  const inspector = await openLayers(page, 'Properties');
  await openPropertySection(inspector.locator('.oo-pdf-layer-item.is-active'), 'Appearance');
  await expect(note).toBeVisible();
  expect(await revision(page)).toBe(beforeRevision);
  expect(await freeTextAppearance((await exportPdf(page, name)).bytes)).toEqual(baseline);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
}

test.describe('imported FreeText appearance provenance', () => {
  test.beforeEach(async ({ page }, testInfo) => {
    await page.addInitScript(() => {
      const originalPostMessage = Worker.prototype.postMessage;
      (window as any).__annotationCommandTrace = [];
      (window as any).__layerRenderTrace = [];
      Worker.prototype.postMessage = function tracedPostMessage(message: any, options?: any) {
        if (message?.type === 'render') {
          (window as any).__layerRenderTrace.push(JSON.parse(JSON.stringify({
            hiddenNativeStableIds: message.payload?.hiddenNativeStableIds || [],
            hiddenAnnotationObjectNumbers: message.payload?.hiddenAnnotationObjectNumbers || [],
          })));
        }
        if (message?.type === 'applyTransaction') {
          try {
            (window as any).__annotationCommandTrace.push(JSON.parse(JSON.stringify({
              type: message.type,
              revision: message.revision,
              transactionId: message.transactionId,
              commands: (message.payload?.commands || []).map((command: any) => ({
                type: command.type,
                targetId: command.targetId,
                payload: {
                  pageIndex: command.payload?.pageIndex,
                  annotationIndex: command.payload?.annotationIndex,
                  annotationObjectNumber: command.payload?.annotationObjectNumber,
                  subtypeName: command.payload?.subtypeName,
                  bounds: command.payload?.bounds,
                  translationDelta: command.payload?.translationDelta,
                  rotation: command.payload?.rotation,
                },
              })),
            })));
          } catch { /* diagnostic only */ }
        }
        return originalPostMessage.call(this, message, options);
      };
    });
    const fixture = testInfo.outputPath('aliased-freetext.pdf');
    await createAliasedFreeTextFixture(fixture);
    await openFixture(page, fixture);
  });

  test('pure move retains the exact aliased font resources and appearance program', async ({ page }) => {
    const baselineExport = await exportPdf(page, 'freetext-move-baseline');
    const baseline = await freeTextAppearance(baselineExport.bytes);
    const target = await selectedFreeText(page);
    const before = await revision(page);
    await drag(page, target, 36, 24);
    expect(await revision(page)).toBe(before + 1);
    const moved = await freeTextAppearance((await exportPdf(page, 'freetext-moved')).bytes);
    expect(moved.rect[0] - baseline.rect[0]).toBeCloseTo(36, 3);
    expect(moved.rect[1] - baseline.rect[1]).toBeCloseTo(-24, 3);
    expect(moved.rect[2] - baseline.rect[2]).toBeCloseTo(36, 3);
    expect(moved.rect[3] - baseline.rect[3]).toBeCloseTo(-24, 3);
    expect(moved.annotationText).toBe(ORIGINAL_TEXT);
    expect(moved.appearanceContent).toBe(baseline.appearanceContent);
    expectAppearanceProvenance(moved, baseline);
  });

  test('native custom appearance preview follows crop, page rotation, zoom and drag', async ({ page }, testInfo) => {
    const target = await selectedFreeText(page);
    const canvas = target.locator('canvas.oo-pdf-image-preview');
    await expect(canvas).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => canvas.evaluate((node: HTMLCanvasElement) => {
      const pixels = node.getContext('2d')?.getImageData(0, 0, node.width, node.height).data || [];
      let blue = 0;
      for (let index = 0; index < pixels.length; index += 4) {
        if (pixels[index + 2] > pixels[index] * 1.4 && pixels[index + 3] > 0) blue += 1;
      }
      return blue;
    })).toBeGreaterThan(100);
    expect((await target.textContent())?.trim(), 'native AP canvas must be the sole visual, not duplicate HTML text').toBe('');
    await page.screenshot({ path: testInfo.outputPath('native-ap-crop-page0.png') });

    const beforeRotate = await revision(page);
    await rotatePage(page, 'right');
    await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(beforeRotate + 1);
    const rotatedCanvas = target.locator('canvas.oo-pdf-image-preview');
    await expect.poll(() => rotatedCanvas.evaluate((node: HTMLCanvasElement) => node.width / node.height), { timeout: 30_000 }).toBeLessThan(0.5);
    await expect.poll(async () => {
      const box = await target.boundingBox();
      return box ? box.width / box.height : 99;
    }).toBeLessThan(0.5);
    await page.screenshot({ path: testInfo.outputPath('native-ap-crop-page90.png') });

    await clickZoom(page, 'in');
    await expect(target.locator('canvas.oo-pdf-image-preview')).toBeVisible({ timeout: 30_000 });
    const beforeMovePdf = await freeTextAppearance((await exportPdf(page, 'freetext-page90-before-move')).bytes);
    const beforeMoveRevision = await revision(page);
    await drag(page, target, 24, 16);
    await page.waitForTimeout(300);
    const commandTrace = await page.evaluate(() => (window as any).__annotationCommandTrace || []);
    await testInfo.attach('annotation-command-trace', {
      body: JSON.stringify(commandTrace, null, 2),
      contentType: 'application/json',
    });
    await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(beforeMoveRevision + 1);
    const moveCommand = commandTrace.at(-1)?.commands?.at(-1);
    expect(moveCommand?.type).toBe('annotation.set');
    expect(moveCommand?.payload?.rotation).toBeUndefined();
    const afterMovePdf = await freeTextAppearance((await exportPdf(page, 'freetext-page90-after-move')).bytes);
    expect(afterMovePdf.appearanceContent).toBe(beforeMovePdf.appearanceContent);
    expect(afterMovePdf.baseFont).toBe('/Times-BoldItalic');
    expect(afterMovePdf.rect[2] - afterMovePdf.rect[0]).toBeCloseTo(beforeMovePdf.rect[2] - beforeMovePdf.rect[0], 4);
    expect(afterMovePdf.rect[3] - afterMovePdf.rect[1]).toBeCloseTo(beforeMovePdf.rect[3] - beforeMovePdf.rect[1], 4);
    expect(afterMovePdf.rect[2] - beforeMovePdf.rect[2]).toBeCloseTo(afterMovePdf.rect[0] - beforeMovePdf.rect[0], 4);
    expect(afterMovePdf.rect[3] - beforeMovePdf.rect[3]).toBeCloseTo(afterMovePdf.rect[1] - beforeMovePdf.rect[1], 4);
    expect(Math.hypot(afterMovePdf.rect[0] - beforeMovePdf.rect[0], afterMovePdf.rect[1] - beforeMovePdf.rect[1])).toBeGreaterThan(10);
    await page.screenshot({ path: testInfo.outputPath('native-ap-crop-page90-zoom-drag.png') });

    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(beforeMoveRevision + 2);
    const afterUndoPdf = await freeTextAppearance((await exportPdf(page, 'freetext-page90-after-undo')).bytes);
    expect(afterUndoPdf).toEqual(beforeMovePdf);
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  });

  test('text edit preserves custom appearance provenance or rejects before mutation', async ({ page }) => {
    const baseline = await freeTextAppearance((await exportPdf(page, 'freetext-text-baseline')).bytes);
    const target = await selectedFreeText(page);
    const before = await revision(page);
    await target.dblclick();
    const editor = page.locator('.oo-pdf-object.type-text textarea').first();
    if (!await editor.isVisible()) {
      await expectUiRejectedWithoutMutation(page, before, baseline, 'freetext-text-rejected');
      return;
    }
    await editor.fill('ALIASED FREETEXT EDITED');
    await editor.press('Control+Enter');
    await expectPreservedOrRejected(page, before, baseline, 'ALIASED FREETEXT EDITED', 'freetext-text-edited');
  });

  test('resize preserves custom appearance provenance or rejects before mutation', async ({ page }) => {
    const baseline = await freeTextAppearance((await exportPdf(page, 'freetext-resize-baseline')).bytes);
    const target = await selectedFreeText(page);
    const before = await revision(page);
    const handle = target.locator('.oo-pdf-resize.se');
    if (!await handle.isVisible()) {
      await expectUiRejectedWithoutMutation(page, before, baseline, 'freetext-resize-rejected');
      return;
    }
    await drag(page, handle, 30, 18);
    await expectPreservedOrRejected(page, before, baseline, ORIGINAL_TEXT, 'freetext-resized');
  });

  for (const transformed of [false, true]) test(`custom appearance opacity has a positive zero/full/undo/reopen lifecycle (${transformed ? 'transformed BBox' : 'identity'})`, async ({ page }, testInfo) => {
    test.setTimeout(150_000);
    if (transformed) {
      const fixture = testInfo.outputPath('transformed-freetext.pdf');
      await createAliasedFreeTextFixture(fixture, true);
      await openFixture(page, fixture);
    }
    const target = await selectedFreeText(page);
    const beforeMove = await revision(page);
    await drag(page, target, 24, 16);
    await expect.poll(() => revision(page)).toBe(beforeMove + 1);
    const baselinePdf = await exportPdf(page, 'freetext-opacity-native-baseline');
    const baseline = await appearanceTree(baselinePdf.bytes);
    expect(baseline.originals).toHaveLength(1);
    expect(baseline.originals[0].font).toBe('/Times-BoldItalic');
    const baselineInk = exportedInk(baselinePdf.path);
    expect(baselineInk).toBeGreaterThan(1000);
    await expect.poll(() => liveAppearanceInk(page)).toBeGreaterThan(1000);
    const baselineLiveInk = await liveAppearanceInk(page);
    const showOpacity = async () => {
      // Selection now paints on the canvas before its Properties projection.
      // Use the shared settled-panel barrier so a click cannot race the
      // deferred automatic open and toggle the inspector closed again.
      const inspector = await openLayers(page, 'Properties');
      const row = inspector.locator('.oo-pdf-layer-item[data-layer-key^="ann:"]').first();
      if (!await row.locator('.oo-pdf-layer-details').isVisible()) await row.locator('.oo-pdf-layer-row').click();
      await openPropertySection(row, 'Appearance');
      const opacity = row.getByRole('slider', { name: 'Opacity', exact: true });
      await expect(opacity).toBeEnabled();
      return opacity;
    };
    const verifyExport = async (label: string, expectedOpacity: number) => {
      const exported = await exportPdf(page, label);
      const actual = await appearanceTree(exported.bytes);
      expect(actual.originals).toEqual(baseline.originals);
      expect(actual.text).toBe(ORIGINAL_TEXT);
      actual.rect.forEach((value, index) => expect(value).toBeCloseTo(baseline.rect[index], 4));
      actual.bbox.forEach((value, index) => expect(value).toBeCloseTo(baseline.bbox[index], 5));
      actual.matrix.forEach((value, index) => expect(value).toBeCloseTo(baseline.matrix[index], 5));
      expect(actual.opacity).toBeCloseTo(expectedOpacity, 2);
      const ink = exportedInk(exported.path);
      if (expectedOpacity === 0) expect(ink).toBe(0);
      else expect(ink / baselineInk).toBeCloseTo(expectedOpacity, 1);
      await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
      return exported;
    };
    for (const [key, value] of [['Home', 0], ['End', 1]] as const) {
      const opacity = await showOpacity();
      const before = await revision(page);
      await opacity.press(key);
      await opacity.blur();
      await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(before + 1);
      await verifyExport(`freetext-opacity-${value}`, value);
      if (value === 0) await expect.poll(() => liveAppearanceInk(page)).toBe(0);
      else await expect.poll(async () => Math.abs((await liveAppearanceInk(page)) / baselineLiveInk - 1)).toBeLessThan(0.02);
    }
    let before = await revision(page);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect.poll(() => revision(page)).toBe(before + 1);
    await verifyExport('freetext-opacity-undo-zero', 0);
    before = await revision(page);
    await page.getByRole('button', { name: 'Redo', exact: true }).click();
    await expect.poll(() => revision(page)).toBe(before + 1);
    const redone = await verifyExport('freetext-opacity-redo-full', 1);
    const halfSlider = await showOpacity();
    const sliderBox = await halfSlider.boundingBox();
    expect(sliderBox).toBeTruthy();
    before = await revision(page);
    await halfSlider.click({ position: { x: sliderBox!.width / 2, y: sliderBox!.height / 2 } });
    await halfSlider.blur();
    await expect.poll(() => revision(page)).toBe(before + 1);
    await expect.poll(async () => Math.abs((await liveAppearanceInk(page)) / baselineLiveInk - 0.5)).toBeLessThan(0.03);
    const half = await verifyExport('freetext-opacity-half-pointer', 0.5);
    await uploadPdf(page, half.path);
    await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
    await selectAllObjects(page);
    await selectedFreeText(page);
    const opacity = await showOpacity();
    expect(Number(await opacity.inputValue())).toBeCloseTo(0.5, 2);
    before = await revision(page);
    await opacity.press('Home');
    await opacity.blur();
    await expect.poll(() => revision(page)).toBe(before + 1);
    await verifyExport('freetext-opacity-reopened-zero', 0);
    const restore = await showOpacity();
    before = await revision(page);
    await restore.press('End');
    await restore.blur();
    await expect.poll(() => revision(page)).toBe(before + 1);
    const final = await verifyExport('freetext-opacity-reopened-full', 1);
    execFileSync('pdftocairo', ['-f', '1', '-l', '1', '-png', '-singlefile', '-r', '144', final.path, testInfo.outputPath('opacity-final')]);
    await page.screenshot({ path: testInfo.outputPath('opacity-reopened-full-ui.png') });
  });

  test('imported annotation hide uses only its annotation identity and leaves export unchanged', async ({ page }) => {
    const baseline = await exportPdf(page, 'freetext-hide-baseline');
    const target = page.locator('.oo-pdf-object.type-text').first();
    await expect(target).toBeVisible();
    await target.click();
    await openLayers(page);
    const inspector = page.getByRole('complementary', { name: 'Layers and properties' });
    const item = inspector.locator('.oo-pdf-layer-item[data-layer-key^="ann:"]').first();
    const row = item.locator('.oo-pdf-layer-row');
    if (await row.getAttribute('aria-expanded') !== 'true') await row.click();
    await item.getByRole('button', { name: 'Hide layer in editor' }).click();
    await expect(target).toBeHidden();
    await expect.poll(() => page.evaluate(() => (window as any).__layerRenderTrace.some((entry: any) =>
      entry.hiddenAnnotationObjectNumbers.length === 1 && entry.hiddenNativeStableIds.length === 0))).toBe(true);
    const hidden = await exportPdf(page, 'freetext-hide-view-only');
    expect(hidden.bytes.equals(baseline.bytes)).toBe(true);
    // Hiding drops the selection, which closes the self-opened Properties;
    // the hidden annotation is reached again through the Layers list.
    await openLayers(page, 'Layers');
    if (await row.getAttribute('aria-expanded') !== 'true') await row.click();
    await item.getByRole('button', { name: 'Show layer in editor' }).click();
    await expect(target).toBeVisible();
  });
});
