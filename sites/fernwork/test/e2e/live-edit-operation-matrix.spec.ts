import { test, expect, Page, Locator } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  beginText,
  degrees,
  endText,
  PDFDocument,
  PDFDict,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFArray,
  decodePDFRawStream,
  rgb,
  setCharacterSpacing,
  setCharacterSqueeze,
  setFontAndSize,
  setTextMatrix,
  setTextRise,
  setWordSpacing,
  showText,
  StandardFonts,
} from 'pdf-lib';
import { ARTIFACTS, chooseInspectorOption, clickAndDownload, extractPdfText, openDetails, openPdfTools, openPropertySection, uploadFontThroughPicker, uploadPdf, validatePdfWithExternalReaders, validatePdfWithQpdfWasm, openLayers, selectAllObjects, selectPdfTool, selectableTypeState, setSelectableType, clickDocTab, scrollClearOfFloatingToolbar, saveWorkspaceFromSettings } from './util';

const OUT_DIR = join(ARTIFACTS, 'live-edit-operation-matrix');

const fontReport = (path: string) => execFileSync('pdffonts', [path], { encoding: 'utf8' });

function targetFontProvenance(path: string, text: string) {
  return JSON.parse(execFileSync(
    process.execPath,
    ['test/helpers/inspect-target-font-provenance.mjs', path, text],
    { encoding: 'utf8' },
  )) as { matches: Array<{ text: string; fontHashes: string[]; fontSourceHashes: string[]; children: Array<{
    text: string; baseFont: string; fontSize: number; color: number[];
  }> }>; topLevelTexts: Array<{
    text: string; fontHash: string; baseFont: string; fontSize: number; color: number[];
  }> };
}

function base14RichProvenance(path: string, text: string) {
  return JSON.parse(execFileSync(
    process.execPath,
    ['test/helpers/inspect-base14-rich-text.mjs', path, text],
    { encoding: 'utf8' },
  ));
}

function nativeCharacters(path: string, text: string) {
  return JSON.parse(execFileSync(process.execPath,
    ['test/helpers/inspect-native-text-characters.mjs', path, text], { encoding: 'utf8' })) as {
      text: string; characters: Array<{ value: string; matrix: number[]; origin: number[]; fontSize: number }>;
    };
}

/** A tool's opacity in its options bar: the bar shows percent (PDF-F18), typed and committed with Enter. */
async function setBarOpacity(page: Page, tool: string, opacity: number) {
  const field = page.locator(`[aria-label="${tool} options"]`).getByLabel('Opacity', { exact: true });
  await field.fill(String(Math.round(opacity * 100)));
  await field.press('Enter');
}

async function selectAllRichText(details: Locator) {
  const editor = details.getByRole('textbox', { name: 'Rich text', exact: true });
  // The inspector keeps the editor disabled until the previous native commit
  // has settled; keys sent to a disabled textarea select nothing, so the next
  // style control would have no range to apply to.
  await expect(editor).toBeEnabled({ timeout: 30_000 });
  await editor.focus(); await editor.press('ControlOrMeta+A');
  await expect(editor).toBeFocused();
  await expect.poll(() => editor.evaluate((node: HTMLTextAreaElement) => (
    node.value.length > 0 && node.selectionStart === 0 && node.selectionEnd === node.value.length
  ))).toBe(true);
}

function rasterForTextState(path: string, outputPrefix: string) {
  execFileSync('pdftocairo', ['-f', '1', '-l', '1', '-png', '-singlefile', '-r', '144', path, outputPrefix]);
  // Keep the PNG as visual evidence but report a compact digest on failure.
  return createHash('sha256').update(readFileSync(`${outputPrefix}.png`)).digest('hex');
}

async function createMixedObjectFixture(path: string, rotation = 0, textY = 690) {
  const document = await PDFDocument.create();
  const page = document.addPage([612, 792]);
  if (rotation) page.setRotation(degrees(rotation));
  page.drawText('MATRIX EDIT TEXT', {
    x: 72,
    y: textY,
    size: 22,
    color: rgb(0.08, 0.08, 0.08),
  });
  page.drawRectangle({
    x: 72,
    y: 520,
    width: 150,
    height: 82,
    color: rgb(0.92, 0.94, 0.98),
    borderColor: rgb(0.1, 0.3, 0.7),
    borderWidth: 3,
  });
  const image = await document.embedPng(
    readFileSync(join(process.cwd(), 'test', 'fixtures', 'images', 'img-blue.png')),
  );
  page.drawImage(image, { x: 300, y: 500, width: 110, height: 86 });
  writeFileSync(path, await document.save({ useObjectStreams: false }));
}

async function createTinyFontFixture(path: string) {
  const document = await PDFDocument.create();
  const page = document.addPage([612, 792]);
  const font = await document.embedFont(StandardFonts.Helvetica);
  page.drawText('TWO POINT SOURCE', { x: 72, y: 700, size: 2, font });
  page.drawText('HALF POINT SOURCE', { x: 72, y: 680, size: 0.5, font });
  writeFileSync(path, await document.save({ useObjectStreams: false }));
}

async function createAffineHitFixture(path: string) {
  const document = await PDFDocument.create();
  const page = document.addPage([612, 792]);
  page.drawText('ROTATED HIT TARGET', {
    x: 80,
    y: 640,
    size: 24,
    color: rgb(0.08, 0.08, 0.08),
    rotate: degrees(33),
  });
  const image = await document.embedPng(
    readFileSync(join(process.cwd(), 'test', 'fixtures', 'images', 'img-blue.png')),
  );
  page.drawImage(image, {
    x: 300,
    y: 500,
    width: 150,
    height: 70,
    rotate: degrees(33),
  });
  writeFileSync(path, await document.save({ useObjectStreams: false }));
}

async function createOffsetMediaBoxFixture(path: string) {
  const document = await PDFDocument.create();
  const page = document.addPage([612, 792]);
  page.setMediaBox(0, 0, 812, 1092);
  page.setCropBox(100, 200, 612, 792);
  page.drawText('OFFSET MEDIA BOX', {
    x: 172,
    y: 890,
    size: 22,
    color: rgb(0.08, 0.08, 0.08),
  });
  writeFileSync(path, await document.save({ useObjectStreams: false }));
}

async function createOversizedScanFixture(path: string) {
  const document = await PDFDocument.create();
  const page = document.addPage([612, 792]);
  const image = await document.embedPng(
    readFileSync(join(process.cwd(), 'test', 'fixtures', 'images', 'img-blue.png')),
  );
  page.drawImage(image, { x: 0, y: 0, width: 612, height: 792 });
  page.setCropBox(100, 100, 412, 592);
  writeFileSync(path, await document.save({ useObjectStreams: false }));
}

async function createSqueezedTextFixture(path: string) {
  const document = await PDFDocument.create();
  const page = document.addPage([612, 792]);
  const font = await document.embedFont(StandardFonts.Helvetica);
  const fontKey = page.node.newFontDictionary(font.name, font.ref);
  page.pushOperators(
    beginText(),
    setFontAndSize(fontKey, 22),
    setCharacterSqueeze(73),
    setTextMatrix(1, 0, 0, 1, 72, 690),
    showText(font.encodeText('SQUEEZED EDIT')),
    endText(),
  );
  writeFileSync(path, await document.save({ useObjectStreams: false }));
}

async function createFormOpacityFixture(path: string) {
  const source = await PDFDocument.create();
  const sourcePage = source.addPage([180, 120]);
  sourcePage.drawRectangle({
    x: 0,
    y: 0,
    width: 180,
    height: 120,
    color: rgb(0.02, 0.22, 0.92),
  });
  sourcePage.drawText('FORM ALPHA', {
    x: 22,
    y: 50,
    size: 20,
    color: rgb(1, 1, 1),
  });
  const document = await PDFDocument.create();
  const page = document.addPage([612, 792]);
  const embeddedPage = await document.embedPage(sourcePage);
  page.drawPage(embeddedPage, { x: 120, y: 500, width: 270, height: 180 });
  writeFileSync(path, await document.save({ useObjectStreams: false }));
}

async function resetAndOpen(page: Page, path: string) {
  await page.goto('/');
  await page.evaluate(async () => {
    localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); }
    sessionStorage.clear();
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
    await new Promise<void>((resolve) => {
      const request = indexedDB.deleteDatabase('oo-pdf-workbench');
      request.onsuccess = () => resolve();
      request.onerror = () => resolve();
      request.onblocked = () => resolve();
    });
  });
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await selectAllObjects(page);
  await expect(await selectableTypeState(page, 'Paths')).toBe(true);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status',
    'open',
    { timeout: 30_000 },
  );
  await page.evaluate(() => document.querySelectorAll('.toast, .oo-consent-notice').forEach(node => node.remove()));
}

async function createNestedImageFixture(path: string) {
  const source = await PDFDocument.create();
  const sourcePage = source.addPage([200, 140]);
  const image = await source.embedPng(
    readFileSync(join(process.cwd(), 'test', 'fixtures', 'images', 'img-blue.png')),
  );
  sourcePage.drawImage(image, { x: 20, y: 20, width: 140, height: 100 });

  const document = await PDFDocument.create();
  const page = document.addPage([612, 792]);
  const [embeddedPage] = await document.embedPdf(await source.save({ useObjectStreams: false }), [0]);
  // Non-identity Form matrix: this is the coordinate-space case that used to
  // reject the native edit while leaving a moved bitmap copy over the raster.
  page.drawPage(embeddedPage, { x: 180, y: 450, width: 260, height: 182 });
  writeFileSync(path, await document.save({ useObjectStreams: false }));
}

async function createTextStateFixture(path: string, text = 'STATE GAP') {
  const document = await PDFDocument.create();
  const page = document.addPage([612, 792]);
  const font = await document.embedFont(StandardFonts.Helvetica);
  const fontKey = page.node.newFontDictionary(font.name, font.ref);
  page.pushOperators(
    beginText(),
    setFontAndSize(fontKey, 22),
    setCharacterSpacing(4.5),
    setWordSpacing(11),
    setCharacterSqueeze(81),
    setTextRise(7),
    setTextMatrix(1, 0, 0, 1, 72, 690),
    showText(font.encodeText(text)),
    endText(),
  );
  writeFileSync(path, await document.save({ useObjectStreams: false }));
}

async function createFragmentedLogicalTextFixture(path: string) {
  const document = await PDFDocument.create();
  const page = document.addPage([612, 792]);
  const font = await document.embedFont(StandardFonts.TimesRoman);
  const fontKey = page.node.newFontDictionary(font.name, font.ref);
  page.pushOperators(
    beginText(),
    setFontAndSize(fontKey, 18),
    setTextMatrix(1, 0, 0, 1, 72, 690),
    showText(font.encodeText('folgt der ')),
    showText(font.encodeText('letzten ')),
    showText(font.encodeText('Ausgabe von ')),
    showText(font.encodeText('2019.')),
    endText(),
  );
  writeFileSync(path, await document.save({ useObjectStreams: false }));
}

// Places in points hold to 4 digits (0.00005 pt): PDFium computes in 32-bit floats, one step at 137 is 0.000015, and a changed
// line sets each letter by itself (line-fonts-kept), which leaves rounding of that size.
async function createNestedFragmentedLogicalTextFixture(path: string) {
  const source = await PDFDocument.create();
  const sourcePage = source.addPage([400, 100]);
  const font = await source.embedFont(StandardFonts.TimesRoman);
  const fontKey = sourcePage.node.newFontDictionary(font.name, font.ref);
  sourcePage.pushOperators(
    beginText(),
    setFontAndSize(fontKey, 18),
    setTextMatrix(1, 0, 0, 1, 10, 40),
    showText(font.encodeText('folgt der ')),
    showText(font.encodeText('letzten ')),
    showText(font.encodeText('Ausgabe von ')),
    showText(font.encodeText('2019.')),
    endText(),
  );
  await source.flush();
  const document = await PDFDocument.create();
  const page = document.addPage([612, 792]);
  const pageFont = await document.embedFont(StandardFonts.Helvetica);
  page.drawText('Plain page text', { x: 300, y: 740, size: 14, font: pageFont });
  const embedded = await document.embedPage(sourcePage);
  page.drawPage(embedded, { x: 72, y: 600 });
  writeFileSync(path, await document.save({ useObjectStreams: false }));
}

async function exportPdf(page: Page) {
  // Desktop: Export in the top bar. Phones: inside "More document actions".
  const directButton = page.locator('header.oo-pdf-topbar').getByRole('button', { name: 'Save PDF', exact: true });
  if (await directButton.isVisible().catch(() => false)) {
    await directButton.click();
    return;
  }
  await page.getByRole('button', { name: 'More document actions', exact: true }).click();
  await page.getByRole('group', { name: 'More document actions' }).getByRole('button', { name: 'Save PDF', exact: true }).click();
}

/**
 * Scrolls the page area so the band [fromY, toY] (px from the top of the page
 * surface) lies clear of the floating top bar, tool options bar and canvas
 * toolbar, then returns the surface box. Drawing gestures that start or end
 * under those bars would hit the bars instead of the page.
 */
async function scrollSurfaceBandClear(page: Page, surface: Locator, fromY: number, toY: number) {
  await surface.evaluate((node: Element, band) => {
    const viewport = node.closest('.oo-pdf-viewport') as HTMLElement | null;
    const shell = node.closest('.oo-pdf-shell');
    if (!viewport || !shell) return;
    const free = viewport.getBoundingClientRect();
    const upperBars = [...shell.querySelectorAll('.oo-pdf-topbar, .oo-pdf-contextbar')]
      .map(bar => bar.getBoundingClientRect()).filter(rect => rect.height > 0);
    const lowerBars = [...shell.querySelectorAll('.oo-pdf-toolbar.is-floating')]
      .map(bar => bar.getBoundingClientRect()).filter(rect => rect.height > 0);
    const top = Math.max(free.top, ...upperBars.map(rect => rect.bottom)) + 16;
    const bottom = Math.min(free.bottom, ...lowerBars.map(rect => rect.top)) - 16;
    const rect = node.getBoundingClientRect();
    if (rect.top + band.toY > bottom) viewport.scrollTop += rect.top + band.toY - bottom;
    else if (rect.top + band.fromY < top) viewport.scrollTop -= top - (rect.top + band.fromY);
    viewport.dispatchEvent(new Event('scroll', { bubbles: true }));
  }, { fromY, toY });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const box = await surface.boundingBox();
  expect(box).toBeTruthy();
  return box!;
}

async function revision(page: Page) {
  return page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0);
}

async function waitForNextRevision(page: Page, before: number) {
  try {
    await expect.poll(() => revision(page), { timeout: 30_000 }).toBeGreaterThan(before);
  } catch (error) {
    const state = await page.evaluate(() => ({
      session: (window as any).__fernworkPdfSession,
      nativeError: (window as any).__fernworkLastLivePdfError,
      uiTransitionError: (window as any).__fernworkLastLivePdfUiTransitionError,
      recovery: (window as any).__fernworkPdfRecovery,
      nativeFailureDetails: (window as any).__operationMatrixNativeFailureDetails || [],
      nativeRequestDetails: (window as any).__operationMatrixNativeRequestDetails || [],
    }));
    await test.info().attach('native-revision-failure-state', {
      body: JSON.stringify(state, null, 2), contentType: 'application/json',
    });
    throw error;
  }
}

async function dispatchTouchGesture(target: Locator, dx = 0, dy = 0, pointerId = 701, holdMs = 0) {
  const box = await target.boundingBox();
  expect(box).toBeTruthy();
  const x = box!.x + box!.width / 2;
  const y = box!.y + box!.height / 2;
  const event = (type: string, clientX: number, clientY: number) => target.dispatchEvent(type, {
    pointerId,
    pointerType: 'touch',
    isPrimary: true,
    button: 0,
    buttons: type === 'pointerup' ? 0 : 1,
    clientX,
    clientY,
  });
  await event('pointerdown', x, y);
  if (holdMs > 0) await target.page().waitForTimeout(holdMs);
  if (dx || dy) {
    await event('pointermove', x + dx * 0.45, y + dy * 0.45);
    await event('pointermove', x + dx, y + dy);
  }
  await event('pointerup', x + dx, y + dy);
}

async function resizeFromSouthEast(page: Page, object: Locator, dx: number, dy: number) {
  const before = await object.boundingBox();
  expect(before).toBeTruthy();
  const handle = object.locator('.oo-pdf-resize.se');
  await expect(handle).toBeVisible();
  const box = await handle.boundingBox();
  expect(box).toBeTruthy();
  const start = { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + dx, start.y + dy, { steps: 8 });
  await page.mouse.up();
  return before!;
}

async function canvasColorCount(page: Page, target: Locator) {
  return target.evaluate((node: HTMLElement) => {
    const sheet = node.closest('.oo-pdf-sheet');
    const canvas = sheet?.querySelector('canvas[data-render-engine="pdfium-session"]') || sheet?.querySelector('canvas');
    if (!(canvas instanceof HTMLCanvasElement)) return { red: 0, blue: 0 };
    const canvasRect = canvas.getBoundingClientRect();
    const targetRect = node.getBoundingClientRect();
    const sx = canvas.width / Math.max(1, canvasRect.width);
    const sy = canvas.height / Math.max(1, canvasRect.height);
    const x = Math.max(0, Math.floor((targetRect.left - canvasRect.left) * sx));
    const y = Math.max(0, Math.floor((targetRect.top - canvasRect.top) * sy));
    const width = Math.max(1, Math.min(canvas.width - x, Math.ceil(targetRect.width * sx)));
    const height = Math.max(1, Math.min(canvas.height - y, Math.ceil(targetRect.height * sy)));
    const pixels = canvas.getContext('2d')?.getImageData(x, y, width, height).data;
    let red = 0;
    let blue = 0;
    for (let offset = 0; pixels && offset < pixels.length; offset += 4) {
      const r = pixels[offset];
      const g = pixels[offset + 1];
      const b = pixels[offset + 2];
      if (r > 150 && r > g * 1.5 && r > b * 1.5) red += 1;
      if (b > 120 && b > r * 1.35 && b > g * 1.15) blue += 1;
    }
    return { red, blue };
  });
}

async function screenshotColorCount(page: Page, target: Locator) {
  const png = await target.screenshot();
  return page.evaluate(async (base64) => {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext('2d');
    context?.drawImage(bitmap, 0, 0);
    const pixels = context?.getImageData(0, 0, canvas.width, canvas.height).data;
    bitmap.close();
    let red = 0;
    let blue = 0;
    for (let offset = 0; pixels && offset < pixels.length; offset += 4) {
      const r = pixels[offset];
      const g = pixels[offset + 1];
      const b = pixels[offset + 2];
      if (r > 150 && r > g * 1.5 && r > b * 1.5) red += 1;
      if (b > 120 && b > r * 1.35 && b > g * 1.15) blue += 1;
    }
    return { red, blue };
  }, png.toString('base64'));
}

async function canvasMeanColor(page: Page, target: Locator) {
  return target.evaluate((node: HTMLElement) => {
    const sheet = node.closest('.oo-pdf-sheet');
    const canvas = sheet?.querySelector('canvas[data-render-engine="pdfium-session"]') || sheet?.querySelector('canvas');
    if (!(canvas instanceof HTMLCanvasElement)) return { r: 0, g: 0, b: 0 };
    const canvasRect = canvas.getBoundingClientRect();
    const targetRect = node.getBoundingClientRect();
    const sx = canvas.width / Math.max(1, canvasRect.width);
    const sy = canvas.height / Math.max(1, canvasRect.height);
    const insetX = targetRect.width * 0.2;
    const insetY = targetRect.height * 0.2;
    const x = Math.max(0, Math.floor((targetRect.left + insetX - canvasRect.left) * sx));
    const y = Math.max(0, Math.floor((targetRect.top + insetY - canvasRect.top) * sy));
    const width = Math.max(1, Math.min(canvas.width - x, Math.ceil(targetRect.width * 0.6 * sx)));
    const height = Math.max(1, Math.min(canvas.height - y, Math.ceil(targetRect.height * 0.6 * sy)));
    const pixels = canvas.getContext('2d')?.getImageData(x, y, width, height).data;
    let r = 0;
    let g = 0;
    let b = 0;
    const count = Math.max(1, (pixels?.length || 0) / 4);
    for (let offset = 0; pixels && offset < pixels.length; offset += 4) {
      r += pixels[offset];
      g += pixels[offset + 1];
      b += pixels[offset + 2];
    }
    return { r: r / count, g: g / count, b: b / count };
  });
}

async function canvasRegionMeanColor(
  page: Page,
  surface: Locator,
  rect: { x: number; y: number; w: number; h: number },
) {
  return surface.evaluate((node: HTMLElement, sample) => {
    const canvas = node.querySelector('canvas[data-render-engine="pdfium-session"]') || node.querySelector('canvas');
    if (!(canvas instanceof HTMLCanvasElement)) return { r: 255, g: 255, b: 255 };
    const canvasRect = canvas.getBoundingClientRect();
    const surfaceRect = node.getBoundingClientRect();
    const sx = canvas.width / Math.max(1, canvasRect.width);
    const sy = canvas.height / Math.max(1, canvasRect.height);
    const x = Math.max(0, Math.floor((surfaceRect.left + sample.x - canvasRect.left) * sx));
    const y = Math.max(0, Math.floor((surfaceRect.top + sample.y - canvasRect.top) * sy));
    const width = Math.max(1, Math.min(canvas.width - x, Math.ceil(sample.w * sx)));
    const height = Math.max(1, Math.min(canvas.height - y, Math.ceil(sample.h * sy)));
    const pixels = canvas.getContext('2d')?.getImageData(x, y, width, height).data;
    let r = 0;
    let g = 0;
    let b = 0;
    const count = Math.max(1, (pixels?.length || 0) / 4);
    for (let offset = 0; pixels && offset < pixels.length; offset += 4) {
      r += pixels[offset];
      g += pixels[offset + 1];
      b += pixels[offset + 2];
    }
    return { r: r / count, g: g / count, b: b / count };
  }, rect);
}

async function pdfAnnotationSubtypes(bytes: Buffer | Uint8Array) {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const document = await pdfjs.getDocument({
    data: new Uint8Array(bytes),
    useWorker: false,
    isEvalSupported: false,
    standardFontDataUrl: join(process.cwd(), 'tools/vendor/pdf-runtime/standard_fonts') + '/',
  }).promise;
  try {
    const page = await document.getPage(1);
    return (await page.getAnnotations({ intent: 'display' })).map((annotation: any) => (
      String(annotation.subtype || '').toLowerCase()
    ));
  } finally {
    await document.destroy();
  }
}

async function pdfTextTransform(bytes: Buffer | Uint8Array, needle: string) {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const document = await pdfjs.getDocument({
    data: new Uint8Array(bytes),
    useWorker: false,
    isEvalSupported: false,
    standardFontDataUrl: join(process.cwd(), 'tools/vendor/pdf-runtime/standard_fonts') + '/',
  }).promise;
  try {
    const pdfPage = await document.getPage(1);
    const content = await pdfPage.getTextContent();
    return content.items.find((item: any) => String(item.str || '').includes(needle))?.transform || null;
  } finally {
    await document.destroy();
  }
}

async function freshPdfiumPageInspection(page: Page, bytes: Buffer | Uint8Array) {
  return page.evaluate(async (sourceBytes) => {
    const worker = new Worker('/tools/vendor/pdf-tools/pdfium-worker.js', { type: 'module' });
    const requestId = `fresh-pdfium-inspection-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const input = Uint8Array.from(sourceBytes);
    try {
      const inspection = await new Promise<any>((resolve, reject) => {
        const timeout = window.setTimeout(() => reject(new Error('PDFium inspection timed out')), 30_000);
        worker.onerror = event => {
          window.clearTimeout(timeout);
          reject(new Error(event.message || 'PDFium worker error'));
        };
        worker.onmessage = event => {
          if (event.data?.id !== requestId) return;
          window.clearTimeout(timeout);
          if (event.data.ok) resolve(event.data.result);
          else reject(new Error(event.data?.error || 'PDFium worker returned an error'));
        };
        worker.postMessage({
          id: requestId,
          type: 'inspect',
          bytes: input,
          maxPages: 1,
          maxObjects: 32,
        }, [input.buffer]);
      });
      const inspectedPage = inspection?.pages?.[0];
      if (!inspectedPage) throw new Error('PDFium returned no inspected page.');
      return inspectedPage;
    } finally {
      worker.terminate();
    }
  }, Array.from(bytes));
}

async function freshPdfiumTextBounds(page: Page, bytes: Buffer | Uint8Array, needle: string) {
  const inspectedPage = await freshPdfiumPageInspection(page, bytes);
  const matches = (inspectedPage.objects || []).filter((object: any) =>
    object.typeName === 'text' && String(object.text || '').trim() === needle);
  if (matches.length !== 1) {
    throw new Error(`Expected one native text object for ${needle}, found ${matches.length}.`);
  }
  const bounds = matches[0].bounds;
  if (!bounds || !['left', 'bottom', 'right', 'top']
    .every(key => Number.isFinite(Number(bounds[key])))) {
    throw new Error('PDFium returned invalid text bounds.');
  }
  return {
    bounds,
    pageBox: inspectedPage.pageBox || null,
    width: inspectedPage.width,
    height: inspectedPage.height,
  };
}

async function freshPdfiumTextGroup(page: Page, bytes: Buffer | Uint8Array, expectedText: string) {
  const inspectedPage = await freshPdfiumPageInspection(page, bytes);
  const objects = (inspectedPage.objects || []).filter((object: any) =>
    object.typeName === 'text' && !object.nested && String(object.text || ''));
  const compact = (value: string) => value.replace(/\s+/g, '');
  const expected = compact(expectedText);
  for (let start = 0; start < objects.length; start += 1) {
    let combined = '';
    for (let end = start; end < objects.length; end += 1) {
      combined += String(objects[end].text || '');
      const candidate = compact(combined);
      if (candidate === expected) return objects.slice(start, end + 1);
      if (candidate.length > expected.length) break;
    }
  }
  return [];
}

async function pdfTextItem(bytes: Buffer | Uint8Array, needle: string) {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const document = await pdfjs.getDocument({
    data: new Uint8Array(bytes),
    useWorker: false,
    isEvalSupported: false,
    standardFontDataUrl: join(process.cwd(), 'tools/vendor/pdf-runtime/standard_fonts') + '/',
  }).promise;
  try {
    const pdfPage = await document.getPage(1);
    const content = await pdfPage.getTextContent();
    const items = content.items.filter((candidate: any) => candidate?.transform);
    const compact = (value: string) => value.replace(/\s+/g, '');
    if (!compact(items.map((item: any) => String(item.str || '')).join('')).includes(compact(needle))) {
      return null;
    }
    const first = items[0];
    const start = Number(first.transform[4]);
    const end = Math.max(...items.map((item: any) => Number(item.transform[4]) + Number(item.width || 0)));
    return {
      transform: [...first.transform],
      width: end - start,
      height: Math.max(...items.map((item: any) => Number(item.height || 0))),
    };
  } finally {
    await document.destroy();
  }
}

async function pdfTextOperatorState(bytes: Buffer | Uint8Array, needle: string) {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const document = await pdfjs.getDocument({
    data: new Uint8Array(bytes),
    useWorker: false,
    isEvalSupported: false,
    standardFontDataUrl: join(process.cwd(), 'tools/vendor/pdf-runtime/standard_fonts') + '/',
  }).promise;
  try {
    const pdfPage = await document.getPage(1);
    const operations = await pdfPage.getOperatorList();
    const compact = (value: string) => value.replace(/\s+/g, '');
    const expected = compact(needle);
    const decodeText = (value: any): string => {
      if (Array.isArray(value)) return value.map(decodeText).join('');
      if (typeof value === 'string') return value;
      return typeof value?.unicode === 'string' ? value.unicode : '';
    };
    let text = '';
    const state = { Tc: 0, Tw: 0, Tz: 100, Ts: 0, fontSize: 0 };
    for (let index = 0; index < operations.fnArray.length; index += 1) {
      const operation = operations.fnArray[index];
      const args = operations.argsArray[index] || [];
      if (operation === pdfjs.OPS.beginText) text = '';
      else if (operation === pdfjs.OPS.setCharSpacing) state.Tc = Number(args[0]);
      else if (operation === pdfjs.OPS.setWordSpacing) state.Tw = Number(args[0]);
      else if (operation === pdfjs.OPS.setHScale) state.Tz = Number(args[0]);
      else if (operation === pdfjs.OPS.setTextRise) state.Ts = Number(args[0]);
      else if (operation === pdfjs.OPS.setFont) state.fontSize = Number(args[1]);
      else if (operation === pdfjs.OPS.nextLineSetSpacingShowText) {
        state.Tw = Number(args[0]);
        state.Tc = Number(args[1]);
        text += decodeText(args.slice(2));
      } else if ([
        pdfjs.OPS.showText,
        pdfjs.OPS.showSpacedText,
        pdfjs.OPS.nextLineShowText,
      ].includes(operation)) {
        text += decodeText(args);
      }
      if (expected && compact(text).includes(expected)) return { ...state };
      if (operation === pdfjs.OPS.endText) text = '';
    }
    return null;
  } finally {
    await document.destroy();
  }
}

async function pdfImageTransform(bytes: Buffer | Uint8Array) {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const document = await pdfjs.getDocument({
    data: new Uint8Array(bytes),
    useWorker: false,
    isEvalSupported: false,
    standardFontDataUrl: join(process.cwd(), 'tools/vendor/pdf-runtime/standard_fonts') + '/',
  }).promise;
  try {
    const pdfPage = await document.getPage(1);
    const operations = await pdfPage.getOperatorList();
    const stack: number[][] = [];
    let matrix = [1, 0, 0, 1, 0, 0];
    for (let index = 0; index < operations.fnArray.length; index += 1) {
      const operation = operations.fnArray[index];
      const args = operations.argsArray[index] || [];
      if (operation === pdfjs.OPS.save) stack.push([...matrix]);
      else if (operation === pdfjs.OPS.restore) matrix = stack.pop() || [1, 0, 0, 1, 0, 0];
      else if (operation === pdfjs.OPS.transform) matrix = pdfjs.Util.transform(matrix, args);
      else if ([
        pdfjs.OPS.paintImageXObject,
        pdfjs.OPS.paintJpegXObject,
        pdfjs.OPS.paintInlineImageXObject,
      ].includes(operation)) return matrix;
    }
    return null;
  } finally {
    await document.destroy();
  }
}

// Every /CA and /ca constant alpha in the document's dictionaries (ExtGState,
// annotations). Exports are packed into compressed object streams, so the
// dictionaries are read through a PDF parser instead of the raw file bytes.
async function pdfGraphicsStateAlphas(bytes: Buffer | Uint8Array) {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  const alphas: number[] = [];
  const visit = (object: unknown) => {
    if (object instanceof PDFArray) {
      object.asArray().forEach(visit);
      return;
    }
    const dict = object instanceof PDFDict
      ? object
      : (object as { dict?: unknown } | null)?.dict instanceof PDFDict
        ? (object as { dict: PDFDict }).dict
        : null;
    if (!dict) return;
    for (const [key, value] of dict.entries()) {
      if ((key === PDFName.of('CA') || key === PDFName.of('ca')) && value instanceof PDFNumber) {
        alphas.push(value.asNumber());
      } else {
        visit(value);
      }
    }
  };
  for (const [, object] of pdf.context.enumerateIndirectObjects()) visit(object);
  return alphas.filter(Number.isFinite);
}

async function pdfJsRenderedBlueCount(
  page: Page,
  bytes: Buffer | Uint8Array,
  rect: { x: number; y: number; w: number; h: number },
) {
  return page.evaluate(async ({ pdfBytes, sample }) => {
    const pdf = await (window as any).pdfjsLib.getDocument({ data: new Uint8Array(pdfBytes), isEvalSupported: false, standardFontDataUrl: '/tools/vendor/pdf-runtime/standard_fonts/' }).promise;
    try {
      const pdfPage = await pdf.getPage(1);
      const viewport = pdfPage.getViewport({ scale: 1 });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const context = canvas.getContext('2d', { alpha: false });
      if (!context) return 0;
      await pdfPage.render({ canvasContext: context, viewport }).promise;
      const pixels = context.getImageData(sample.x, sample.y, sample.w, sample.h).data;
      let blue = 0;
      for (let offset = 0; offset < pixels.length; offset += 4) {
        const r = pixels[offset];
        const g = pixels[offset + 1];
        const b = pixels[offset + 2];
        if (b > 150 && b > r * 1.25 && b > g * 1.08) blue += 1;
      }
      return blue;
    } finally {
      await pdf.destroy();
    }
  }, { pdfBytes: [...bytes], sample: rect });
}

// Every case creates its fixture and resets its own browser context. Keep
// collecting independent failures instead of skipping the matrix after one.
test.describe('live edit operation matrix', () => {
  test.beforeAll(() => mkdirSync(OUT_DIR, { recursive: true }));

  test('mobile pure text move preserves the native glyph transform exactly', async ({ page }, testInfo) => {
    const fixture = testInfo.outputPath('mobile-text-move.pdf');
    await createMixedObjectFixture(fixture);
    const sourceTransform = await pdfTextTransform(readFileSync(fixture), 'MATRIX EDIT TEXT');
    expect(sourceTransform).toBeTruthy();

    await page.setViewportSize({ width: 390, height: 844 });
    await resetAndOpen(page, fixture);
    const text = page.locator('.oo-pdf-textbox[data-source-text*="MATRIX EDIT TEXT"]').first();
    await expect(text).toBeVisible({ timeout: 30_000 });
    await text.scrollIntoViewIfNeeded();
    const beforeBox = await text.boundingBox();
    expect(beforeBox).toBeTruthy();
    const beforeRevision = await revision(page);
    const start = {
      x: beforeBox!.x + beforeBox!.width / 2,
      y: beforeBox!.y + beforeBox!.height / 2,
    };
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + 36, start.y + 28, { steps: 8 });
    await page.mouse.up();
    await waitForNextRevision(page, beforeRevision);

    const afterBox = await text.boundingBox();
    expect(afterBox).toBeTruthy();
    expect(afterBox!.width).toBeCloseTo(beforeBox!.width, 4);
    expect(afterBox!.height).toBeCloseTo(beforeBox!.height, 4);
    expect(afterBox!.x).toBeGreaterThan(beforeBox!.x + 25);
    expect(afterBox!.y).toBeGreaterThan(beforeBox!.y + 18);

    const exported = await clickAndDownload(
      page,
      () => exportPdf(page),
      'mobile-pure-text-move',
    );
    const movedTransform = await pdfTextTransform(exported.bytes, 'MATRIX EDIT TEXT');
    expect(movedTransform).toBeTruthy();
    for (let index = 0; index < 4; index += 1) {
      expect(movedTransform[index]).toBeCloseTo(sourceTransform[index], 4);
    }
    expect(Math.abs(movedTransform[4] - sourceTransform[4])).toBeGreaterThan(20);
    expect(Math.abs(movedTransform[5] - sourceTransform[5])).toBeGreaterThan(15);

    // Replacing glyphs is a semantic text operation: the baseline, font size,
    // rotation and horizontal scale remain native primitives. A new ink AABB
    // must never be fitted back into the old selection rectangle.
    const beforeEditBox = await text.boundingBox();
    const editRevision = await revision(page);
    await text.dispatchEvent('dblclick', { detail: 2 });
    const editor = text.locator('textarea');
    await editor.fill('TEXT');
    await editor.press('Control+Enter');
    await waitForNextRevision(page, editRevision);
    const afterEditBox = await text.boundingBox();
    expect(beforeEditBox).toBeTruthy();
    expect(afterEditBox).toBeTruthy();
    // The committed selection follows the new glyph ink bounds. Helvetica's
    // T starts 0.308pt after the baseline origin in this fixture, so the
    // selection edge is not the native text baseline. It must remain
    // visually at the clamped page edge; the independent exported six-value
    // text matrix below checks the actual baseline/scale without tolerance loss.
    expect(Math.abs(afterEditBox!.x - beforeEditBox!.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(afterEditBox!.y - beforeEditBox!.y)).toBeLessThanOrEqual(1);

    const edited = await clickAndDownload(
      page,
      () => exportPdf(page),
      'mobile-text-edit-after-move',
    );
    const editedTransform = await pdfTextTransform(edited.bytes, 'TEXT');
    expect(editedTransform).toBeTruthy();
    for (let index = 0; index < 6; index += 1) {
      expect(editedTransform[index]).toBeCloseTo(movedTransform[index], 4);
    }

    // Finally force page-edge clamping. This is a distinct path from a free
    // move and used to leave display and native coordinates out of sync.
    // Export assertions stay above: PDF text extraction intentionally clips
    // glyphs outside the page and therefore cannot identify the full string
    // once only the required grab area remains visible.
    const secondRevision = await revision(page);
    const secondStart = {
      x: afterEditBox!.x + afterEditBox!.width / 2,
      y: afterEditBox!.y + afterEditBox!.height / 2,
    };
    await page.mouse.move(secondStart.x, secondStart.y);
    await page.mouse.down();
    await page.mouse.move(-80, -80, { steps: 8 });
    await page.mouse.up();
    await waitForNextRevision(page, secondRevision);
    const clampedBox = await text.boundingBox();
    const surfaceBox = await page.locator('.oo-pdf-page-surface').first().boundingBox();
    expect(clampedBox).toBeTruthy();
    expect(surfaceBox).toBeTruthy();
    expect(clampedBox!.width).toBeCloseTo(afterEditBox!.width, 4);
    expect(clampedBox!.height).toBeCloseTo(afterEditBox!.height, 4);
    // Objects may cross the page edge, but a deliberate grab area must stay
    // visible: 24 px, or half of a smaller object.
    expect(clampedBox!.x).toBeLessThan(surfaceBox!.x + 1);
    expect(clampedBox!.x + clampedBox!.width - surfaceBox!.x).toBeGreaterThan(12);
    expect(clampedBox!.y).toBeLessThan(surfaceBox!.y);
    expect(clampedBox!.y + clampedBox!.height - surfaceBox!.y)
      .toBeGreaterThanOrEqual(Math.min(24, clampedBox!.height / 2) - 1);
  });

  test('fragmented logical text stays one editable object through move, replace, reopen and move', async ({ page }, testInfo) => {
    await page.addInitScript(() => {
      const NativeWorker = window.Worker;
      const failures: unknown[] = [];
      const requests: unknown[] = [];
      (window as any).__operationMatrixNativeFailureDetails = failures;
      (window as any).__operationMatrixNativeRequestDetails = requests;
      window.Worker = class extends NativeWorker {
        constructor(...args: ConstructorParameters<typeof Worker>) {
          super(...args);
          this.addEventListener('message', event => {
            if (event.data?.type === 'applyTransaction' && event.data.ok === false) {
              failures.push(event.data.error);
              if (failures.length > 8) failures.shift();
            }
          });
        }
        postMessage(message: any, transferOrOptions: any = []) {
          if (message?.type === 'applyTransaction') {
            requests.push((message.payload?.commands || []).map((command: any) => ({
              type: command.type, targetId: command.targetId,
              sourceText: command.payload?.sourceText, text: command.payload?.text,
              semanticText: command.payload?.semanticText,
              logicalTextGroup: command.payload?.logicalTextGroup,
            })));
            if (requests.length > 8) requests.shift();
          }
          return super.postMessage(message, transferOrOptions);
        }
      } as typeof Worker;
    });
    const fixture = testInfo.outputPath('fragmented-logical-text.pdf');
    await createFragmentedLogicalTextFixture(fixture);
    await page.setViewportSize({ width: 390, height: 844 });
    await resetAndOpen(page, fixture);

    const originalText = 'folgt der letzten Ausgabe von 2019.';
    const replacementText = 'hshhshd';
    const target = page.locator(`.oo-pdf-textbox[data-source-text*="${originalText}"]`).first();
    await expect(target).toBeVisible({ timeout: 30_000 });
    await target.scrollIntoViewIfNeeded();
    const originalBox = await target.boundingBox();
    expect(originalBox).toBeTruthy();

    let beforeRevision = await revision(page);
    const start = {
      x: originalBox!.x + originalBox!.width / 2,
      y: originalBox!.y + originalBox!.height / 2,
    };
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + 36, start.y + 28, { steps: 8 });
    await page.mouse.up();
    await waitForNextRevision(page, beforeRevision);
    const moveEffect = await page.evaluate(() => {
      const transactions = (window as any).__fernworkPdfSession?.transactionLog || [];
      return transactions.at(-1)?.effects?.find((effect: any) => effect.action === 'object.transform');
    });
    expect(moveEffect?.logicalObjectCount).toBe(4);
    const movedBox = await target.boundingBox();
    expect(movedBox!.width).toBeCloseTo(originalBox!.width, 4);
    expect(movedBox!.height).toBeCloseTo(originalBox!.height, 4);

    beforeRevision = await revision(page);
    await page.keyboard.press('Control+z');
    await waitForNextRevision(page, beforeRevision);
    // The box follows the new revision when the page objects are drawn again, on a busy machine a moment later
    // (Oracle 2026-12-19: read at once it still stood where it was moved): wait for the box, not for the revision only.
    await expect.poll(async () => (await target.boundingBox())?.x).toBeCloseTo(originalBox!.x, 1);
    const undoneBox = await target.boundingBox();
    expect(undoneBox!.x).toBeCloseTo(originalBox!.x, 1);
    expect(undoneBox!.y).toBeCloseTo(originalBox!.y, 1);
    expect(undoneBox!.width).toBeCloseTo(originalBox!.width, 4);
    expect(undoneBox!.height).toBeCloseTo(originalBox!.height, 4);

    beforeRevision = await revision(page);
    await page.keyboard.press('Control+y');
    await waitForNextRevision(page, beforeRevision);
    await expect.poll(async () => (await target.boundingBox())?.x).toBeCloseTo(movedBox!.x, 1);
    const redoneBox = await target.boundingBox();
    expect(redoneBox!.x).toBeCloseTo(movedBox!.x, 1);
    expect(redoneBox!.y).toBeCloseTo(movedBox!.y, 1);
    const redoEffect = await page.evaluate(() => {
      const transactions = (window as any).__fernworkPdfSession?.transactionLog || [];
      return transactions.at(-1)?.effects?.find((effect: any) => effect.action === 'object.transform');
    });
    expect(redoEffect?.logicalObjectCount).toBe(4);

    beforeRevision = await revision(page);
    await target.dispatchEvent('dblclick', { detail: 2 });
    await target.locator('textarea').fill(replacementText);
    await target.locator('textarea').press('ControlOrMeta+Enter');
    await waitForNextRevision(page, beforeRevision);
    const replaceEffect = await page.evaluate(() => {
      const transactions = (window as any).__fernworkPdfSession?.transactionLog || [];
      return transactions.at(-1)?.effects?.find((effect: any) => effect.action === 'text.replace');
    });
    expect(replaceEffect?.removedObjectCount).toBe(4);
    expect(replaceEffect.beforeBounds.right - replaceEffect.beforeBounds.left)
      .toBeGreaterThan(120);

    beforeRevision = await revision(page);
    await page.keyboard.press('Control+z');
    await waitForNextRevision(page, beforeRevision);
    await expect(target).toHaveAttribute('data-current-text', originalText);

    const afterReplaceUndo = await target.boundingBox();
    expect(afterReplaceUndo).toBeTruthy();
    beforeRevision = await revision(page);
    await page.mouse.move(
      afterReplaceUndo!.x + afterReplaceUndo!.width / 2,
      afterReplaceUndo!.y + afterReplaceUndo!.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(
      afterReplaceUndo!.x + afterReplaceUndo!.width / 2 + 18,
      afterReplaceUndo!.y + afterReplaceUndo!.height / 2 + 14,
      { steps: 8 },
    );
    await page.mouse.up();
    await waitForNextRevision(page, beforeRevision);
    const moveAfterReplaceUndoState = await page.evaluate(() => {
      const transactions = (window as any).__fernworkPdfSession?.transactionLog || [];
      return {
        effect: transactions.at(-1)?.effects?.find((effect: any) => effect.action === 'object.transform'),
        actions: (transactions.at(-1)?.effects || []).map((effect: any) => effect.action),
        tail: transactions.slice(-3).map((transaction: any) => ({
          revision: transaction.revision,
          effects: (transaction.effects || []).map((effect: any) => ({
            action: effect.action,
            logicalObjectCount: effect.logicalObjectCount,
          })),
        })),
      };
    });
    expect(
      moveAfterReplaceUndoState.effect,
      JSON.stringify(moveAfterReplaceUndoState.tail, null, 2),
    ).toBeTruthy();
    expect(moveAfterReplaceUndoState.actions).not.toContain('text.replace');

    beforeRevision = await revision(page);
    await target.dispatchEvent('dblclick', { detail: 2 });
    await target.locator('textarea').fill(replacementText);
    await target.locator('textarea').press('ControlOrMeta+Enter');
    await waitForNextRevision(page, beforeRevision);
    await expect(target).toHaveAttribute('data-current-text', replacementText);
    const secondReplaceEffect = await page.evaluate(() => {
      const transactions = (window as any).__fernworkPdfSession?.transactionLog || [];
      return transactions.at(-1)?.effects?.find((effect: any) => effect.action === 'text.replace');
    });
    expect(secondReplaceEffect).toBeTruthy();

    const edited = await clickAndDownload(
      page,
      () => exportPdf(page),
      'fragmented-logical-text-edited',
    );
    const editedText = (await extractPdfText(edited.bytes)).replace(/\s+/g, ' ').trim();
    expect(editedText).toContain(replacementText);
    expect(editedText).not.toContain('letzten Ausgabe von 2019.');
    expect((editedText.match(/hshhshd/g) || []).length).toBe(1);
    await validatePdfWithExternalReaders(edited.path);
    await validatePdfWithQpdfWasm(new Uint8Array(edited.bytes));

    await uploadPdf(page, edited.path);
    await selectAllObjects(page);
    const reopened = page.locator(`.oo-pdf-textbox[data-source-text*="${replacementText}"]`).last();
    await expect(reopened).toBeVisible({ timeout: 30_000 });
    // Selecting every object draws the page objects again: wait until the box is there (it was null once on Oracle).
    await expect.poll(async () => Boolean(await reopened.boundingBox())).toBe(true);
    const reopenedBefore = await reopened.boundingBox();
    beforeRevision = await revision(page);
    const reopenedStart = {
      x: reopenedBefore!.x + reopenedBefore!.width / 2,
      y: reopenedBefore!.y + reopenedBefore!.height / 2,
    };
    await page.mouse.move(reopenedStart.x, reopenedStart.y);
    await page.mouse.down();
    await page.mouse.move(reopenedStart.x + 22, reopenedStart.y + 18, { steps: 8 });
    await page.mouse.up();
    await waitForNextRevision(page, beforeRevision);
    await expect.poll(async () => (await reopened.boundingBox())?.x ?? 0).toBeGreaterThan(reopenedBefore!.x + 15);
    const reopenedAfter = await reopened.boundingBox();
    expect(reopenedAfter!.x).toBeGreaterThan(reopenedBefore!.x + 15);
    expect(reopenedAfter!.y).toBeGreaterThan(reopenedBefore!.y + 11);
    expect(reopenedAfter!.width).toBeCloseTo(reopenedBefore!.width, 4);
    expect(reopenedAfter!.height).toBeCloseTo(reopenedBefore!.height, 4);
  });

  test('Escape keeps a fresh text edit and Undo restores it without native identity drift', async ({ page }, testInfo) => {
    const fixture = testInfo.outputPath('fragmented-text-fresh-escape.pdf');
    await createFragmentedLogicalTextFixture(fixture);
    await resetAndOpen(page, fixture);

    const originalText = 'folgt der letzten Ausgabe von 2019.';
    const target = page.locator(`.oo-pdf-textbox[data-source-text*="${originalText}"]`).first();
    await expect(target).toBeVisible({ timeout: 30_000 });
    const beforeEscapeRevision = await revision(page);
    await target.dispatchEvent('dblclick', { detail: 2 });
    const textarea = target.locator('textarea');
    await textarea.fill('abc');
    await expect(textarea).toHaveValue('abc');
    await expect(target).toHaveAttribute('data-current-text', originalText);
    await textarea.press('Escape');

    await waitForNextRevision(page, beforeEscapeRevision);
    await expect(target).toHaveAttribute('data-current-text', 'abc');
    const beforeEscapeUndo = await revision(page);
    await page.getByRole('button', { name: 'Undo' }).first().click();
    await waitForNextRevision(page, beforeEscapeUndo);
    await expect(target).toHaveAttribute('data-current-text', originalText);
    await expect(page.getByRole('button', { name: 'Undo' }).first()).toBeDisabled();

    const beforeMove = await target.boundingBox();
    expect(beforeMove).toBeTruthy();
    let beforeRevision = await revision(page);
    await page.mouse.move(beforeMove!.x + beforeMove!.width / 2, beforeMove!.y + beforeMove!.height / 2);
    await page.mouse.down();
    await page.mouse.move(beforeMove!.x + beforeMove!.width / 2 + 20, beforeMove!.y + beforeMove!.height / 2 + 15, { steps: 8 });
    await page.mouse.up();
    await waitForNextRevision(page, beforeRevision);
    const moveActions = await page.evaluate(() => {
      const transactions = (window as any).__fernworkPdfSession?.transactionLog || [];
      return (transactions.at(-1)?.effects || []).map((effect: any) => effect.action);
    });
    expect(moveActions).toContain('object.transform');
    expect(moveActions).not.toContain('text.replace');

    beforeRevision = await revision(page);
    await target.dispatchEvent('dblclick', { detail: 2 });
    await target.locator('textarea').fill('vier');
    await target.locator('textarea').press('ControlOrMeta+Enter');
    await waitForNextRevision(page, beforeRevision);
    await expect(target).toHaveAttribute('data-current-text', 'vier');

    const edited = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'fragmented-text-after-fresh-escape',
    );
    const editedText = (await extractPdfText(edited.bytes)).replace(/\s+/g, ' ').trim();
    expect(editedText).toContain('vier');
    expect(editedText).not.toContain('letzten Ausgabe von 2019.');
    expect((editedText.match(/vier/g) || []).length).toBe(1);
    await validatePdfWithQpdfWasm(new Uint8Array(edited.bytes));
  });

  test('Escape keeps a second replacement and its Undo keeps later replacement history aligned', async ({ page }, testInfo) => {
    const fixture = testInfo.outputPath('fragmented-text-committed-escape.pdf');
    await createFragmentedLogicalTextFixture(fixture);
    await resetAndOpen(page, fixture);

    const originalText = 'folgt der letzten Ausgabe von 2019.';
    const target = page.locator(`.oo-pdf-textbox[data-source-text*="${originalText}"]`).first();
    await expect(target).toBeVisible({ timeout: 30_000 });
    let beforeRevision = await revision(page);
    await target.dispatchEvent('dblclick', { detail: 2 });
    await target.locator('textarea').fill('eins');
    await target.locator('textarea').press('ControlOrMeta+Enter');
    await waitForNextRevision(page, beforeRevision);
    await expect(target).toHaveAttribute('data-current-text', 'eins');
    await expect(page.locator('.oo-pdf-shell')).toHaveAttribute('data-live-commit-count', '0');

    const beforeEscapeRevision = await revision(page);
    await target.dispatchEvent('dblclick', { detail: 2 });
    const textarea = target.locator('textarea');
    await textarea.fill('zwei');
    await expect(textarea).toHaveValue('zwei');
    await expect(target).toHaveAttribute('data-current-text', 'eins');
    await textarea.press('Escape');
    await waitForNextRevision(page, beforeEscapeRevision);
    await expect(target).toHaveAttribute('data-current-text', 'zwei');
    const beforeEscapeUndo = await revision(page);
    await page.getByRole('button', { name: 'Undo' }).first().click();
    await waitForNextRevision(page, beforeEscapeUndo);
    await expect(target).toHaveAttribute('data-current-text', 'eins');
    await expect(page.getByRole('button', { name: 'Undo' }).first()).toBeEnabled();

    beforeRevision = await revision(page);
    await target.dispatchEvent('dblclick', { detail: 2 });
    await target.locator('textarea').fill('drei');
    await target.locator('textarea').press('ControlOrMeta+Enter');
    await waitForNextRevision(page, beforeRevision);
    await expect(target).toHaveAttribute('data-current-text', 'drei');

    const replaced = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'fragmented-text-after-committed-escape',
    );
    const replacedText = (await extractPdfText(replaced.bytes)).replace(/\s+/g, ' ').trim();
    expect(replacedText).toContain('drei');
    expect(replacedText).not.toContain('eins');
    expect(replacedText).not.toContain('zwei');

    beforeRevision = await revision(page);
    await page.keyboard.press('Control+z');
    await waitForNextRevision(page, beforeRevision);
    await expect(target).toHaveAttribute('data-current-text', 'eins');
    const undone = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'fragmented-text-after-committed-escape-undo',
    );
    const undoneText = (await extractPdfText(undone.bytes)).replace(/\s+/g, ' ').trim();
    expect(undoneText).toContain('eins');
    expect(undoneText).not.toContain('drei');
    expect(undoneText).not.toContain('zwei');
    await validatePdfWithQpdfWasm(new Uint8Array(undone.bytes));
  });

  test('fragmented logical text keeps its complete native group after delete restore and a second move', async ({ page }, testInfo) => {
    const fixture = testInfo.outputPath('fragmented-logical-text-delete-restore.pdf');
    await createFragmentedLogicalTextFixture(fixture);
    await resetAndOpen(page, fixture);

    const originalText = 'folgt der letzten Ausgabe von 2019.';
    const target = page.locator(`.oo-pdf-textbox[data-source-text*="${originalText}"]`).first();
    await expect(target).toBeVisible({ timeout: 30_000 });

    const dragBy = async (dx: number, dy: number) => {
      const box = await target.boundingBox();
      expect(box).toBeTruthy();
      const beforeRevision = await revision(page);
      await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
      await page.mouse.down();
      await page.mouse.move(box!.x + box!.width / 2 + dx, box!.y + box!.height / 2 + dy, { steps: 8 });
      await page.mouse.up();
      await waitForNextRevision(page, beforeRevision);
      return page.evaluate(() => {
        const transactions = (window as any).__fernworkPdfSession?.transactionLog || [];
        return transactions.at(-1)?.effects?.find((effect: any) => effect.action === 'object.transform');
      });
    };

    let moveEffect = await dragBy(30, 25);
    expect(moveEffect?.logicalObjectCount).toBe(4);
    const beforeDelete = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'fragmented-logical-text-before-delete',
    );
    const beforeDeleteGroup = await freshPdfiumTextGroup(page, beforeDelete.bytes, originalText);
    expect(beforeDeleteGroup).toHaveLength(4);
    expect(beforeDeleteGroup.map((object: any) => object.text).join('')).toBe(originalText);

    await target.click();
    let beforeRevision = await revision(page);
    await page.keyboard.press('Delete');
    await waitForNextRevision(page, beforeRevision);
    const deleteEffect = await page.evaluate(() => {
      const transactions = (window as any).__fernworkPdfSession?.transactionLog || [];
      return transactions.at(-1)?.effects?.find((effect: any) => effect.action === 'delete');
    });
    expect(deleteEffect?.removedObjectCount).toBe(4);

    beforeRevision = await revision(page);
    await page.keyboard.press('Control+z');
    await waitForNextRevision(page, beforeRevision);
    await expect(target).toBeVisible();
    const restored = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'fragmented-logical-text-restored',
    );
    const restoredGroup = await freshPdfiumTextGroup(page, restored.bytes, originalText);
    expect(restoredGroup).toHaveLength(4);
    expect(restoredGroup.map((object: any) => object.text).join('')).toBe(originalText);
    for (let objectIndex = 0; objectIndex < beforeDeleteGroup.length; objectIndex += 1) {
      expect(restoredGroup[objectIndex].text).toBe(beforeDeleteGroup[objectIndex].text);
      for (const key of ['a', 'b', 'c', 'd', 'e', 'f']) {
        expect(Number(restoredGroup[objectIndex].matrix?.[key]), `restored object ${objectIndex + 1} matrix ${key}`)
          .toBeCloseTo(Number(beforeDeleteGroup[objectIndex].matrix?.[key]), 5);
      }
    }
    await validatePdfWithQpdfWasm(new Uint8Array(restored.bytes));

    // The restored live semantic binding must remain usable as one logical
    // line. PDFium serializes its four native objects independently, so a
    // clean PDF.js reopen exposes four text items and cannot prove this
    // session-level invariant.
    moveEffect = await dragBy(20, 20);
    expect(moveEffect?.logicalObjectCount).toBe(4);
    expect(moveEffect.beforeBounds.right - moveEffect.beforeBounds.left).toBeGreaterThan(120);

    beforeRevision = await revision(page);
    await target.dispatchEvent('dblclick', { detail: 2 });
    await target.locator('textarea').fill('hshhshd');
    await target.locator('textarea').press('ControlOrMeta+Enter');
    await waitForNextRevision(page, beforeRevision);
    const replaceEffect = await page.evaluate(() => {
      const transactions = (window as any).__fernworkPdfSession?.transactionLog || [];
      return transactions.at(-1)?.effects?.find((effect: any) => effect.action === 'text.replace');
    });
    expect(replaceEffect?.removedObjectCount).toBe(4);

    const edited = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'fragmented-logical-text-delete-restore-edited',
    );
    const editedText = (await extractPdfText(edited.bytes)).replace(/\s+/g, ' ').trim();
    expect(editedText).toContain('hshhshd');
    expect(editedText).not.toContain('letzten Ausgabe von 2019.');
    await validatePdfWithExternalReaders(edited.path);
    await validatePdfWithQpdfWasm(new Uint8Array(edited.bytes));

    await uploadPdf(page, edited.path);
    await selectAllObjects(page);
    const reopenedReplacement = page.locator('.oo-pdf-textbox[data-source-text*="hshhshd"]').last();
    await expect(reopenedReplacement).toBeVisible({ timeout: 30_000 });
  });

  test('nested fragmented text collapses to one Form child for move and replacement', async ({ page }, testInfo) => {
    const fixture = testInfo.outputPath('nested-fragmented-logical-text.pdf');
    await createNestedFragmentedLogicalTextFixture(fixture);
    await resetAndOpen(page, fixture);

    const originalText = 'folgt der letzten Ausgabe von 2019.';
    const target = page.locator(`.oo-pdf-textbox[data-source-text*="${originalText}"]`).first();
    await expect(target).toBeVisible({ timeout: 30_000 });
    const before = await target.boundingBox();
    const beforeRevision = await revision(page);
    // The notice below sits in the viewport flow and shifts the page, so
    // geometry is compared relative to the page surface.
    const surface = page.locator('.oo-pdf-page-surface').first();
    const relativeBox = async () => {
      const [box, origin] = await Promise.all([target.boundingBox(), surface.boundingBox()]);
      return { x: box!.x - origin!.x, y: box!.y - origin!.y, width: box!.width, height: box!.height };
    };
    const relativeBefore = await relativeBox();
    const start = {
      x: before!.x + before!.width / 2,
      y: before!.y + before!.height / 2,
    };
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + 30, start.y + 25, { steps: 8 });
    await page.mouse.up();

    await waitForNextRevision(page, beforeRevision);
    await expect.poll(async () => {
      const now = await relativeBox();
      return Math.hypot(now.x - relativeBefore.x, now.y - relativeBefore.y);
    }).toBeGreaterThan(20);

    const replaceRevision = await revision(page);
    await target.dispatchEvent('dblclick', { detail: 2 });
    const editor = page.locator('.oo-pdf-textbox textarea');
    await expect(editor).toHaveValue(originalText);
    await editor.fill('hshhshd');
    await editor.press('Control+Enter');
    await waitForNextRevision(page, replaceRevision);

    const changed = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'nested-fragmented-after-collapse',
    );
    const changedText = (await extractPdfText(changed.bytes)).replace(/\s+/g, ' ');
    expect(changedText).not.toContain(originalText);
    expect(changedText).toContain('Plain page text');
    expect(changedText.replace(/\s+/g, '').match(/hshhshd/gu)).toHaveLength(1);
    await validatePdfWithQpdfWasm(new Uint8Array(changed.bytes));

    await page.keyboard.press('Escape');
    const plainText = page.locator('.oo-pdf-textbox[data-source-text*="Plain page text"]').first();
    await scrollClearOfFloatingToolbar(page, plainText);
    const plainBefore = await plainText.boundingBox();
    expect(plainBefore).toBeTruthy();
    const validEditRevision = await revision(page);
    await page.mouse.move(plainBefore!.x + plainBefore!.width / 2, plainBefore!.y + plainBefore!.height / 2);
    await page.mouse.down();
    await page.mouse.move(plainBefore!.x + plainBefore!.width / 2 + 20, plainBefore!.y + plainBefore!.height / 2 + 10, { steps: 8 });
    await page.mouse.up();
    await waitForNextRevision(page, validEditRevision);
    const valid = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'nested-fragmented-after-later-valid-edit',
    );
    const validText = (await extractPdfText(valid.bytes)).replace(/\s+/g, ' ');
    expect(validText.replace(/\s+/g, '')).toContain('hshhshd');
    expect(validText).toContain('Plain page text');
    await validatePdfWithExternalReaders(valid.path);
    await validatePdfWithQpdfWasm(new Uint8Array(valid.bytes));
  });

  test('mobile oversized scan stays clipped while dragging and remains movable', async ({ page }, testInfo) => {
    const fixture = testInfo.outputPath('mobile-oversized-scan.pdf');
    await createOversizedScanFixture(fixture);
    const sourceTransform = await pdfImageTransform(readFileSync(fixture));
    expect(sourceTransform).toBeTruthy();
    await page.setViewportSize({ width: 390, height: 844 });
    await resetAndOpen(page, fixture);

    const image = page.locator('.oo-pdf-imagebox').first();
    const surface = page.locator('.oo-pdf-page-surface').first();
    await expect(image).toBeVisible({ timeout: 30_000 });
    await surface.scrollIntoViewIfNeeded();
    const [before, surfaceBox] = await Promise.all([
      image.evaluate((node: HTMLElement) => ({
        x: parseFloat(node.style.left),
        y: parseFloat(node.style.top),
        w: parseFloat(node.style.width),
        h: parseFloat(node.style.height),
      })),
      surface.boundingBox(),
    ]);
    expect(surfaceBox).toBeTruthy();
    expect(before.w).toBeGreaterThan(surfaceBox!.width);
    expect(before.h).toBeGreaterThan(surfaceBox!.height);

    const beforeRevision = await revision(page);
    const start = {
      x: surfaceBox!.x + surfaceBox!.width / 2,
      y: surfaceBox!.y + surfaceBox!.height / 2,
    };
    // A mouse click passes through a page-sized scan to the page (PDF-A17); Alt+click selects it, then it moves.
    await page.keyboard.down('Alt');
    await page.mouse.click(start.x, start.y);
    await page.keyboard.up('Alt');
    await expect(image).toHaveClass(/is-selected/);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + 24, start.y + 30, { steps: 8 });
    await expect(page.locator('.oo-pdf-sheet').first()).not.toHaveClass(/is-cross-drag-source/);
    await expect(surface).toHaveCSS('overflow', 'clip');
    expect(await surface.evaluate((node: HTMLElement) => ({ x: node.scrollLeft, y: node.scrollTop })))
      .toEqual({ x: 0, y: 0 });
    await page.mouse.up();
    await waitForNextRevision(page, beforeRevision);

    const after = await image.evaluate((node: HTMLElement) => ({
      x: parseFloat(node.style.left),
      y: parseFloat(node.style.top),
      w: parseFloat(node.style.width),
      h: parseFloat(node.style.height),
    }));
    expect(after.w).toBeCloseTo(before.w, 4);
    expect(after.h).toBeCloseTo(before.h, 4);
    expect(after.x).toBeGreaterThan(before.x + 12);
    expect(after.y).toBeGreaterThan(before.y + 18);

    const exported = await clickAndDownload(
      page,
      () => exportPdf(page),
      'mobile-oversized-scan-moved',
    );
    const movedTransform = await pdfImageTransform(exported.bytes);
    expect(movedTransform).toBeTruthy();
    for (let index = 0; index < 4; index += 1) {
      expect(movedTransform![index]).toBeCloseTo(sourceTransform![index], 6);
    }
  });

  test('inline text edits preserve baseline and intentional horizontal scaling', async ({ page }, testInfo) => {
    const fixture = testInfo.outputPath('squeezed-source-text.pdf');
    await createSqueezedTextFixture(fixture);
    const sourceTransform = await pdfTextTransform(readFileSync(fixture), 'SQUEEZED EDIT');
    expect(sourceTransform).toBeTruthy();
    const sourceRatio = Math.hypot(sourceTransform[0], sourceTransform[1]) /
      Math.hypot(sourceTransform[2], sourceTransform[3]);
    expect(sourceRatio).toBeCloseTo(0.73, 2);

    await resetAndOpen(page, fixture);
    const text = page.locator('.oo-pdf-textbox[data-source-text*="SQUEEZED EDIT"]').first();
    await expect(text).toBeVisible({ timeout: 30_000 });
    const beforeBox = await text.boundingBox();
    const beforeRevision = await revision(page);
    await text.dispatchEvent('dblclick', { detail: 2 });
    await text.locator('textarea').fill('EDIT');
    await text.locator('textarea').press('ControlOrMeta+Enter');
    await waitForNextRevision(page, beforeRevision);
    const visualAfterBox = await text.boundingBox();
    expect(beforeBox).toBeTruthy();
    expect(visualAfterBox).toBeTruthy();
    // A changed first glyph has a different ink bearing, amplified here by
    // the deliberate 73% squeeze. The native baseline below is the canonical
    // invariant; only guard the visual box against a perceptible jump.
    expect(Math.abs(visualAfterBox!.x - beforeBox!.x)).toBeLessThan(2);
    expect(Math.abs(visualAfterBox!.y - beforeBox!.y)).toBeLessThan(0.5);

    const edited = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'squeezed-source-text-edited',
    );
    const editedTransform = await pdfTextTransform(edited.bytes, 'EDIT');
    expect(editedTransform).toBeTruthy();
    for (let index = 0; index < 6; index += 1) {
      expect(editedTransform[index]).toBeCloseTo(sourceTransform[index], 4);
    }

    const nativeText = await freshPdfiumTextBounds(page, edited.bytes, 'EDIT');
    const surfaceBox = await page.locator('.oo-pdf-page-surface').first().boundingBox();
    const afterBox = await text.boundingBox();
    expect(surfaceBox).toBeTruthy();
    expect(afterBox).toBeTruthy();
    const pageLeft = Number(nativeText.pageBox?.left || 0);
    const pageTop = Number(nativeText.pageBox?.top ?? nativeText.height);
    const pageWidth = Number(nativeText.pageBox
      ? nativeText.pageBox.right - nativeText.pageBox.left
      : nativeText.width);
    const pageHeight = Number(nativeText.pageBox
      ? nativeText.pageBox.top - nativeText.pageBox.bottom
      : nativeText.height);
    expect(pageWidth).toBeGreaterThan(0);
    expect(pageHeight).toBeGreaterThan(0);
    const scaleX = surfaceBox!.width / pageWidth;
    const scaleY = surfaceBox!.height / pageHeight;
    const expectedBox = {
      x: surfaceBox!.x + (nativeText.bounds.left - pageLeft) * scaleX,
      y: surfaceBox!.y + (pageTop - nativeText.bounds.top) * scaleY,
      width: (nativeText.bounds.right - nativeText.bounds.left) * scaleX,
      height: (nativeText.bounds.top - nativeText.bounds.bottom) * scaleY,
    };
    for (const key of ['x', 'y', 'width', 'height'] as const) {
      expect(Math.abs(afterBox![key] - expectedBox[key]), `${key} follows reopened native bounds`)
        .toBeLessThanOrEqual(0.02);
    }

    await text.click();
    // Selecting opens Properties by itself; make sure it shows.
    await openLayers(page, 'Properties');
    const layer = page.locator('.oo-pdf-layer-item').filter({ hasText: 'EDIT' }).first();
    if (!await layer.locator('.oo-pdf-layer-details').isVisible()) {
      await layer.locator('.oo-pdf-layer-row').click();
    }
    const sizeRevision = await revision(page);
    await layer.getByLabel('Size', { exact: true }).fill('28');
    await layer.getByLabel('Size', { exact: true }).press('Enter');
    await waitForNextRevision(page, sizeRevision);
    const resized = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'squeezed-source-text-resized',
    );
    const resizedTransform = await pdfTextTransform(resized.bytes, 'EDIT');
    expect(resizedTransform).toBeTruthy();
    const resizedRatio = Math.hypot(resizedTransform[0], resizedTransform[1]) /
      Math.hypot(resizedTransform[2], resizedTransform[3]);
    expect(resizedRatio).toBeCloseTo(sourceRatio, 6);
    expect(Math.hypot(resizedTransform[2], resizedTransform[3]) /
      Math.hypot(editedTransform[2], editedTransform[3])).toBeCloseTo(28 / 22, 4);
    expect(resizedTransform[4]).toBeCloseTo(editedTransform[4], 6);
    expect(resizedTransform[5]).toBeCloseTo(editedTransform[5], 6);
  });

  test('moves and resizes the containing Form for a nested image without leaving its original raster behind', async ({ page }, testInfo) => {
    const fixture = testInfo.outputPath('nested-form-image.pdf');
    await createNestedImageFixture(fixture);
    await resetAndOpen(page, fixture);

    await expect(page.locator('.oo-pdf-imagebox')).toHaveCount(0, { timeout: 30_000 });
    const form = page.locator('.oo-pdf-native-object[data-object-type="form"]').first();
    const surface = page.locator('.oo-pdf-page-surface').first();
    await expect(form).toBeVisible({ timeout: 30_000 });
    const initial = await form.boundingBox();
    const initialStyle = await form.evaluate((node: HTMLElement) => ({
      x: parseFloat(node.style.left),
      y: parseFloat(node.style.top),
      w: parseFloat(node.style.width),
      h: parseFloat(node.style.height),
    }));
    expect(initial).toBeTruthy();

    const moveRevision = await revision(page);
    await page.mouse.move(initial!.x + initial!.width / 2, initial!.y + initial!.height / 2);
    await page.mouse.down();
    await page.mouse.move(initial!.x + initial!.width / 2 + 205, initial!.y + initial!.height / 2 + 18, { steps: 10 });
    await page.mouse.up();
    await waitForNextRevision(page, moveRevision);
    const renderedMoveRevision = await revision(page);
    await expect(page.locator('.oo-pdf-page-canvas').first()).toHaveAttribute(
      'data-render-revision', String(renderedMoveRevision), { timeout: 30_000 },
    );
    const moved = await form.boundingBox();
    expect(moved!.x - initial!.x).toBeCloseTo(205, 1);
    expect(moved!.y - initial!.y).toBeCloseTo(18, 1);
    expect(moved!.width).toBeCloseTo(initial!.width, 1);
    expect(moved!.height).toBeCloseTo(initial!.height, 1);
    const oldPixels = await canvasRegionMeanColor(page, surface, {
      x: initialStyle.x + initialStyle.w * 0.2,
      y: initialStyle.y + initialStyle.h * 0.2,
      w: initialStyle.w * 0.35,
      h: initialStyle.h * 0.6,
    });
    expect(oldPixels.r).toBeGreaterThan(245);
    expect(oldPixels.g).toBeGreaterThan(245);
    expect(oldPixels.b).toBeGreaterThan(245);
    expect((await canvasMeanColor(page, form)).b).toBeGreaterThan(120);

    // The Properties panel opened for the selection covers the moved Form's
    // resize handle; close it so the handle can be dragged.
    const inspector = page.locator('.oo-pdf-inspector');
    if (await inspector.isVisible()) {
      await inspector.getByRole('button', { name: 'Close layers', exact: true }).click();
      await expect(inspector).toBeHidden();
    }
    const resizeRevision = await revision(page);
    const beforeResize = await resizeFromSouthEast(page, form, 44, 30);
    await waitForNextRevision(page, resizeRevision);
    const resized = await form.boundingBox();
    expect(resized!.width).toBeGreaterThan(beforeResize.width + 25);
    expect(resized!.height).toBeGreaterThan(beforeResize.height + 18);

    const exported = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'nested-form-image-moved-resized',
    );
    await validatePdfWithExternalReaders(exported.path);
    await validatePdfWithQpdfWasm(new Uint8Array(exported.bytes));
    await uploadPdf(page, exported.path);
    await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
    await selectAllObjects(page);
    await expect(page.locator('.oo-pdf-imagebox')).toHaveCount(0, { timeout: 30_000 });
    const reopened = page.locator('.oo-pdf-native-object[data-object-type="form"]').first();
    await expect(reopened).toBeVisible({ timeout: 30_000 });
    const reopenedBox = await reopened.boundingBox();
    expect(reopenedBox!.x).toBeCloseTo(resized!.x, 0);
    expect(reopenedBox!.y).toBeCloseTo(resized!.y, 0);
    expect(reopenedBox!.width).toBeCloseTo(resized!.width, 0);
    expect(reopenedBox!.height).toBeCloseTo(resized!.height, 0);
  });

  test('short synthetic touch swipe does not move or mutate a selected full-page scan', async ({ page }, testInfo) => {
    const fixture = testInfo.outputPath('touch-full-page-scan.pdf');
    await createOversizedScanFixture(fixture);
    await page.setViewportSize({ width: 390, height: 844 });
    await resetAndOpen(page, fixture);

    const image = page.locator('.oo-pdf-imagebox').first();
    await expect(image).toBeVisible({ timeout: 30_000 });
    await image.scrollIntoViewIfNeeded();
    // A full-page scan is selected on touch by a long press (550 ms); a plain
    // tap belongs to the page, not to the image that covers it.
    await dispatchTouchGesture(image, 0, 0, 711, 700);
    await expect(image).toHaveClass(/is-selected/);
    const before = await image.boundingBox();
    const beforeRevision = await revision(page);

    // Finish well before the 350 ms full-page-object long-press gate. This is
    // the ordinary one-finger scroll gesture over a scanned page. These
    // synthetic PointerEvents verify non-mutation only, not browser scrolling;
    // pdf-scan-touch-performance.spec.ts covers native touch scrolling.
    await dispatchTouchGesture(image, 0, -90, 712);
    await page.waitForTimeout(450);
    expect(await revision(page)).toBe(beforeRevision);
    const after = await image.boundingBox();
    expect(after).toBeTruthy();
    expect(after!.x).toBeCloseTo(before!.x, 4);
    expect(after!.y).toBeCloseTo(before!.y, 4);
    expect(after!.width).toBeCloseTo(before!.width, 4);
    expect(after!.height).toBeCloseTo(before!.height, 4);
  });

  test('three successive touch drags accumulate movement without resizing the native image', async ({ page }, testInfo) => {
    const fixture = testInfo.outputPath('touch-cumulative-image.pdf');
    await createMixedObjectFixture(fixture);
    await page.setViewportSize({ width: 390, height: 844 });
    await resetAndOpen(page, fixture);

    const image = page.locator('.oo-pdf-imagebox').first();
    await expect(image).toBeVisible({ timeout: 30_000 });
    await image.scrollIntoViewIfNeeded();
    await dispatchTouchGesture(image, 0, 0, 721);
    await expect(image).toHaveClass(/is-selected/);
    const initial = await image.boundingBox();
    expect(initial).toBeTruthy();

    for (let index = 0; index < 3; index += 1) {
      const before = await image.boundingBox();
      const beforeRevision = await revision(page);
      await dispatchTouchGesture(image, 14, 11, 722 + index);
      await waitForNextRevision(page, beforeRevision);
      const after = await image.boundingBox();
      expect(after).toBeTruthy();
      expect(after!.x).toBeGreaterThan(before!.x + 8);
      expect(after!.y).toBeGreaterThan(before!.y + 6);
      expect(after!.width).toBeCloseTo(before!.width, 4);
      expect(after!.height).toBeCloseTo(before!.height, 4);
    }

    const final = await image.boundingBox();
    expect(final!.x).toBeGreaterThan(initial!.x + 28);
    expect(final!.y).toBeGreaterThan(initial!.y + 20);
    expect(final!.width).toBeCloseTo(initial!.width, 4);
    expect(final!.height).toBeCloseTo(initial!.height, 4);
  });

  test('inline text replacement preserves character spacing, word spacing, squeeze and rise', async ({ page }, testInfo) => {
    const fixture = testInfo.outputPath('text-state-source.pdf');
    const expectedFixture = testInfo.outputPath('text-state-expected.pdf');
    await createTextStateFixture(fixture);
    await createTextStateFixture(expectedFixture, 'SPACE MAP GAP');
    const source = await pdfTextItem(readFileSync(fixture), 'STATE GAP');
    const expectedState = await pdfTextItem(readFileSync(expectedFixture), 'SPACE MAP GAP');
    expect(source).toBeTruthy();
    expect(expectedState).toBeTruthy();

    await resetAndOpen(page, fixture);
    const text = page.locator('.oo-pdf-textbox').first();
    await expect(text).toBeVisible({ timeout: 30_000 });
    const beforeRevision = await revision(page);
    await text.dispatchEvent('dblclick', { detail: 2 });
    const inlineEditor = text.locator('textarea');
    // The editor now exposes the complete native line, not a PDF.js word
    // fragment. Replace only STATE and prove its suffix remains untouched.
    await expect(inlineEditor).toHaveValue('STATE GAP');
    await inlineEditor.press('ControlOrMeta+Home');
    for (let index = 0; index < 5; index += 1) await inlineEditor.press('Shift+ArrowRight');
    await inlineEditor.pressSequentially('SPACE MAP');
    await expect(inlineEditor).toHaveValue('SPACE MAP GAP');
    await inlineEditor.press('ControlOrMeta+Enter');
    await waitForNextRevision(page, beforeRevision);
    const projectedTextboxes = page.locator('.oo-pdf-textbox');
    await expect(projectedTextboxes).toHaveCount(1);
    await expect(projectedTextboxes.first()).toHaveAttribute('data-current-text', 'SPACE MAP GAP');
    await expect(page.getByRole('button', { name: 'PDF text: G A P' })).toHaveCount(0);

    const edited = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'text-state-edited',
    );
    const actualCharacters = nativeCharacters(edited.path, 'SPACE MAP GAP');
    const expectedCharacters = nativeCharacters(expectedFixture, 'SPACE MAP GAP');
    expect(actualCharacters.text).toBe(expectedCharacters.text);
    expect(actualCharacters.characters).toHaveLength(expectedCharacters.characters.length);
    actualCharacters.characters.forEach((character, index) => {
      character.matrix.forEach((value, component) =>
        expect(value).toBeCloseTo(expectedCharacters.characters[index].matrix[component], 4));
      character.origin.forEach((value, axis) =>
        expect(value).toBeCloseTo(expectedCharacters.characters[index].origin[axis], 4));
      expect(character.fontSize).toBeCloseTo(expectedCharacters.characters[index].fontSize, 5);
    });
    expect(rasterForTextState(edited.path, testInfo.outputPath('inline-spacing-edited')))
      .toBe(rasterForTextState(expectedFixture, testInfo.outputPath('inline-spacing-expected')));
  });

  test('numeric text frame resize preserves glyph scale and native text state through replace, Undo and reopen', async ({ page }, testInfo) => {
    const fixture = testInfo.outputPath('text-state-width-resize-source.pdf');
    const expectedFixture = testInfo.outputPath('text-state-width-resize-expected.pdf');
    await createTextStateFixture(fixture);
    await createTextStateFixture(expectedFixture, 'WIDTH MAP GAP');
    const sourceBytes = readFileSync(fixture);
    const source = await pdfTextItem(sourceBytes, 'STATE GAP');
    const expectedReplacement = await pdfTextItem(readFileSync(expectedFixture), 'WIDTH MAP GAP');
    const expectedTextState = { Tc: 4.5, Tw: 11, Tz: 81, Ts: 7, fontSize: 22 };
    expect(source).toBeTruthy();
    expect(expectedReplacement).toBeTruthy();
    expect(await pdfTextOperatorState(sourceBytes, 'STATE GAP')).toEqual(expectedTextState);
    const originalRaster = rasterForTextState(fixture, testInfo.outputPath('source-raster'));
    const expectedReplacementRaster = rasterForTextState(expectedFixture, testInfo.outputPath('replacement-raster'));

    await resetAndOpen(page, fixture);
    const sourceNativeGroup = await freshPdfiumTextGroup(page, sourceBytes, 'STATE GAP');
    expect(sourceNativeGroup).toHaveLength(1);
    const text = page.locator('.oo-pdf-textbox[data-source-text="STATE GAP"]');
    await expect(text).toHaveCount(1);
    await expect(text).toBeVisible({ timeout: 30_000 });
    await text.click();
    const inspector = await openLayers(page, 'Properties');
    const layer = inspector.locator('.oo-pdf-layer-item.is-active');
    await expect(layer).toBeVisible();
    const row = layer.locator('.oo-pdf-layer-row');
    if (await row.getAttribute('aria-expanded') !== 'true') await row.click();
    await openPropertySection(layer, 'Font');
    const geometrySection = layer.locator('.oo-pdf-geometry-section');
    await openDetails(geometrySection);
    const geometry = layer.getByRole('group', { name: 'Position and size' });
    const width = geometry.getByLabel('Width', { exact: true });
    const originalWidth = Number(await width.inputValue());
    // This is one native line even though PDF.js exposes separate word runs.
    // A fragment-width frame would wrap GAP while ostensibly growing the box.
    expect(originalWidth).toBeGreaterThan(130);
    // This case tests invariant spacing, not intentional wrapping: both the
    // original and longer replacement must fit the explicitly enlarged frame.
    const requestedWidth = Number(Math.max(originalWidth * 1.5, expectedReplacement!.width + 20).toFixed(3));
    let beforeRevision = await revision(page);
    await width.fill(String(requestedWidth));
    await width.press('Enter');
    await waitForNextRevision(page, beforeRevision);

    const resizeEffect = await page.evaluate(() => {
      const transactions = (window as any).__fernworkPdfSession?.transactionLog || [];
      return transactions.at(-1)?.effects?.find((effect: any) => effect.action === 'text-block.replace');
    });
    expect(resizeEffect).toBeTruthy();

    const resized = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'text-state-width-resized',
    );
    const resizedText = await pdfTextItem(resized.bytes, 'STATE GAP');
    expect(resizedText).toBeTruthy();
    // Reflow can represent native Tc/Tw/Ts as positioned glyphs, not a single
    // Tj. The contract is their identical visible effect, not one serialization.
    // Independent rendering catches redistributed internal character/word gaps
    // that aggregate width and a nominal font-size assertion would miss.
    expect(rasterForTextState(resized.path, testInfo.outputPath('resized-raster'))).toEqual(originalRaster);
    // Expanding a frame that already fits this line must preserve its baseline,
    // tracking and word spacing too, not only its nominal font-size number.
    for (let index = 0; index < 6; index += 1) {
      expect(resizedText!.transform[index]).toBeCloseTo(source!.transform[index], 3);
    }
    expect(resizedText!.width).toBeCloseTo(source!.width, 3);
    expect(resizedText!.height).toBeCloseTo(source!.height, 3);

    const height = geometry.getByLabel('Height', { exact: true });
    beforeRevision = await revision(page);
    await height.fill(String(Number(await height.inputValue()) + 40));
    await height.press('Enter');
    await waitForNextRevision(page, beforeRevision);
    const taller = await clickAndDownload(page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(), 'text-state-height-expanded');
    const tallerText = await pdfTextItem(taller.bytes, 'STATE GAP');
    expect(tallerText).toBeTruthy();
    expect(rasterForTextState(taller.path, testInfo.outputPath('taller-raster'))).toEqual(originalRaster);

    const frameBeforeContent = await text.boundingBox();
    expect(frameBeforeContent).toBeTruthy();
    beforeRevision = await revision(page);
    await text.dispatchEvent('dblclick', { detail: 2 });
    const editor = text.locator('textarea');
    await expect(editor).toHaveValue('STATE GAP');
    await editor.press('ControlOrMeta+Home');
    for (let index = 0; index < 5; index += 1) await editor.press('Shift+ArrowRight');
    await editor.pressSequentially('WIDTH MAP');
    await expect(editor).toHaveValue('WIDTH MAP GAP');
    await editor.press('ControlOrMeta+Enter');
    await waitForNextRevision(page, beforeRevision);

    const replacementEffects = await page.evaluate(() =>
      (window as any).__fernworkPdfSession?.transactionLog?.at(-1)?.effects || []);
    expect(replacementEffects.some((effect: any) => effect.action === 'text-block.replace')).toBe(true);
    const replacedFrame = page.locator('.oo-pdf-textbox[data-current-text="WIDTH MAP GAP"]');
    await expect(replacedFrame).toHaveCount(1);
    for (const dimension of ['width', 'height'] as const) {
      await expect.poll(async () => Math.abs((await replacedFrame.boundingBox())![dimension] - frameBeforeContent![dimension]))
        .toBeLessThan(0.1);
    }
    const replaced = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'text-state-width-resized-replaced',
    );
    const replacedText = await pdfTextItem(replaced.bytes, 'WIDTH MAP GAP');
    expect(replacedText).toBeTruthy();
    expect(rasterForTextState(replaced.path, testInfo.outputPath('replaced-raster'))).toEqual(expectedReplacementRaster);
    for (let index = 0; index < 6; index += 1) {
      // Native matrices use float32 and the expanded Form origin adds two
      // serialized translations. Allow at most 0.0001 pt of positional rounding
      // (observed 0.000011 pt), never a scale change or a changed raster above.
      if (index < 4) expect(replacedText!.transform[index]).toBeCloseTo(tallerText!.transform[index], 5);
      else expect(Math.abs(replacedText!.transform[index] - tallerText!.transform[index])).toBeLessThanOrEqual(0.0001);
    }
    expect(replacedText!.width).toBeCloseTo(expectedReplacement!.width, 2);
    expect(replacedText!.height).toBeCloseTo(expectedReplacement!.height, 2);

    beforeRevision = await revision(page);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await waitForNextRevision(page, beforeRevision);
    const undone = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'text-state-width-resized-replace-undone',
    );
    const undoneText = await pdfTextItem(undone.bytes, 'STATE GAP');
    expect(undoneText).toBeTruthy();
    expect((await extractPdfText(undone.bytes)).replace(/\s+/g, '')).not.toContain('WIDTHMAP');
    expect(rasterForTextState(undone.path, testInfo.outputPath('undone-raster'))).toEqual(originalRaster);
    for (let index = 0; index < 6; index += 1) {
      expect(undoneText!.transform[index]).toBeCloseTo(tallerText!.transform[index], 5);
    }
    expect(undoneText!.width).toBeCloseTo(tallerText!.width, 5);
    expect(undoneText!.height).toBeCloseTo(tallerText!.height, 5);

    beforeRevision = await revision(page);
    await page.getByRole('button', { name: 'Redo', exact: true }).click();
    await waitForNextRevision(page, beforeRevision);
    const redone = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'text-state-width-resized-replace-redone',
    );
    const redoneText = await pdfTextItem(redone.bytes, 'WIDTH MAP GAP');
    expect(redoneText).toBeTruthy();
    expect(rasterForTextState(redone.path, testInfo.outputPath('redone-raster'))).toEqual(expectedReplacementRaster);
    for (let index = 0; index < 6; index += 1) {
      expect(redoneText!.transform[index]).toBeCloseTo(replacedText!.transform[index], 5);
    }
    expect(redoneText!.width).toBeCloseTo(replacedText!.width, 5);
    expect(redoneText!.height).toBeCloseTo(replacedText!.height, 5);
    await validatePdfWithQpdfWasm(new Uint8Array(redone.bytes));

    await uploadPdf(page, redone.path);
    await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
    await expect(page.locator('.oo-pdf-sheet').first()).toBeVisible({ timeout: 30_000 });
    const reopened = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'text-state-width-resized-reopened',
    );
    const reopenedText = await pdfTextItem(reopened.bytes, 'WIDTH MAP GAP');
    expect(reopenedText).toBeTruthy();
    expect(rasterForTextState(reopened.path, testInfo.outputPath('reopened-raster'))).toEqual(expectedReplacementRaster);
    for (let index = 0; index < 6; index += 1) {
      expect(reopenedText!.transform[index]).toBeCloseTo(replacedText!.transform[index], 5);
    }
    expect(reopenedText!.width).toBeCloseTo(replacedText!.width, 5);
    expect(reopenedText!.height).toBeCloseTo(replacedText!.height, 5);

    await selectAllObjects(page);
    await page.locator('.oo-pdf-textbox[data-current-text="WIDTH MAP GAP"]').click();
    if (!await inspector.isVisible()) await openLayers(page);
    const reopenedLayer = inspector.locator('.oo-pdf-layer-item.is-active');
    const reopenedRow = reopenedLayer.locator('.oo-pdf-layer-row');
    if (await reopenedRow.getAttribute('aria-expanded') !== 'true') await reopenedRow.click();
    const reopenedSection = reopenedLayer.locator('.oo-pdf-geometry-section');
    await openDetails(reopenedSection);
    const reopenedHeight = reopenedSection.getByLabel('Height', { exact: true });
    beforeRevision = await revision(page);
    await reopenedHeight.fill(String(Number(await reopenedHeight.inputValue()) + 30));
    await reopenedHeight.press('Enter');
    await waitForNextRevision(page, beforeRevision);
    const reopenedTaller = await clickAndDownload(page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(), 'text-state-reopened-height-expanded');
    expect(rasterForTextState(reopenedTaller.path, testInfo.outputPath('reopened-taller-raster')))
      .toEqual(expectedReplacementRaster);
  });

  test('font size change Undo restores native text state, matrix and width from the exact snapshot', async ({ page }, testInfo) => {
    const fixture = testInfo.outputPath('text-state-font-size-undo-source.pdf');
    await createTextStateFixture(fixture);
    await resetAndOpen(page, fixture);

    const baseline = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'text-state-font-size-before-change',
    );
    const baselineText = await pdfTextItem(baseline.bytes, 'STATE GAP');
    const baselineOperatorState = await pdfTextOperatorState(baseline.bytes, 'STATE GAP');
    const baselineNativeGroup = await freshPdfiumTextGroup(page, baseline.bytes, 'STATE GAP');
    expect(baselineText).toBeTruthy();
    expect(baselineOperatorState).toBeTruthy();
    expect(baselineNativeGroup).toHaveLength(1);

    const text = page.locator('.oo-pdf-textbox[data-source-text="STATE GAP"]');
    await expect(text).toBeVisible({ timeout: 30_000 });
    await text.click();
    const inspector = await openLayers(page, 'Properties');
    const layer = inspector.locator('.oo-pdf-layer-item.is-active');
    await expect(layer).toBeVisible();
    const row = layer.locator('.oo-pdf-layer-row');
    if (await row.getAttribute('aria-expanded') !== 'true') await row.click();
    await openPropertySection(layer, 'Font');
    const fontSize = layer.getByLabel('Size', { exact: true });
    await expect(fontSize).toHaveValue('22');
    let beforeRevision = await revision(page);
    await fontSize.fill('30');
    await fontSize.press('Enter');
    await waitForNextRevision(page, beforeRevision);

    const changed = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'text-state-font-size-changed',
    );
    const changedText = await pdfTextItem(changed.bytes, 'STATE GAP');
    expect(changedText).toBeTruthy();
    // The size as it is seen: a new size scales the letters as they are, their own size and spacing stay in the file.
    expect(Math.hypot(changedText!.transform[2], changedText!.transform[3])).toBeCloseTo(30, 4);
    expect(changedText!.width / baselineText!.width).toBeCloseTo(30 / 22, 4);
    expect(changedText!.height).toBeGreaterThan(baselineText!.height + 5);

    beforeRevision = await revision(page);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await waitForNextRevision(page, beforeRevision);
    const undoEffects = await page.evaluate(() => {
      const transactions = (window as any).__fernworkPdfSession?.transactionLog || [];
      return (transactions.at(-1)?.effects || []).map((effect: any) => effect.action);
    });
    expect(undoEffects).toContain('document.restore-snapshot');

    const undone = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'text-state-font-size-undone',
    );
    const undoneText = await pdfTextItem(undone.bytes, 'STATE GAP');
    const undoneOperatorState = await pdfTextOperatorState(undone.bytes, 'STATE GAP');
    const undoneNativeGroup = await freshPdfiumTextGroup(page, undone.bytes, 'STATE GAP');
    expect(undoneText).toBeTruthy();
    expect(undoneOperatorState).toEqual(baselineOperatorState);
    expect(undoneNativeGroup).toHaveLength(1);
    for (let index = 0; index < 6; index += 1) {
      expect(undoneText!.transform[index]).toBeCloseTo(baselineText!.transform[index], 5);
    }
    expect(undoneText!.width).toBeCloseTo(baselineText!.width, 5);
    expect(undoneText!.height).toBeCloseTo(baselineText!.height, 5);
    for (const key of ['a', 'b', 'c', 'd', 'e', 'f']) {
      expect(Number(undoneNativeGroup[0].matrix?.[key]), `undone native matrix ${key}`)
        .toBeCloseTo(Number(baselineNativeGroup[0].matrix?.[key]), 5);
    }
    await validatePdfWithQpdfWasm(new Uint8Array(undone.bytes));
  });

  test('moving a PDF.js-split text run changes only its transform and preserves native text state', async ({ page }, testInfo) => {
    const fixture = testInfo.outputPath('split-text-state-move-source.pdf');
    await createTextStateFixture(fixture);
    const source = await pdfTextItem(readFileSync(fixture), 'STATE GAP');
    expect(source).toBeTruthy();

    await resetAndOpen(page, fixture);
    const text = page.locator('.oo-pdf-textbox[data-source-text="STATE GAP"]');
    await expect(text).toBeVisible({ timeout: 30_000 });
    const box = await text.boundingBox();
    expect(box).toBeTruthy();
    const beforeRevision = await revision(page);
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await page.mouse.down();
    await page.mouse.move(box!.x + box!.width / 2 + 25, box!.y + box!.height / 2 + 15, { steps: 8 });
    await page.mouse.up();
    await waitForNextRevision(page, beforeRevision);

    const actions = await page.evaluate(() => {
      const transactions = (window as any).__fernworkPdfSession?.transactionLog || [];
      return (transactions.at(-1)?.effects || []).map((effect: any) => effect.action);
    });
    expect(actions.filter((action: string) => action === 'object.transform')).toHaveLength(1);
    expect(actions).not.toContain('text.replace');

    const moved = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'split-text-state-moved',
    );
    const movedText = (await extractPdfText(moved.bytes)).replace(/\s+/g, '');
    expect(movedText).toContain('STATEGAP');
    const result = await pdfTextItem(moved.bytes, 'STATE GAP');
    expect(result).toBeTruthy();
    for (let index = 0; index < 4; index += 1) {
      expect(result!.transform[index]).toBeCloseTo(source!.transform[index], 5);
    }
    expect(Math.abs(result!.transform[4] - source!.transform[4])).toBeGreaterThan(10);
    expect(Math.abs(result!.transform[5] - source!.transform[5])).toBeGreaterThan(5);
    expect(result!.width).toBeCloseTo(source!.width, 5);
    expect(result!.height).toBeCloseTo(source!.height, 5);
    await validatePdfWithExternalReaders(moved.path);
    await validatePdfWithQpdfWasm(new Uint8Array(moved.bytes));
  });

  test('multi-selection move translates native text and image without resizing either', async ({ page }, testInfo) => {
    const fixture = testInfo.outputPath('multi-source-move.pdf');
    await createMixedObjectFixture(fixture);
    const sourceBytes = readFileSync(fixture);
    const sourceTextTransform = await pdfTextTransform(sourceBytes, 'MATRIX EDIT TEXT');
    const sourceImageTransform = await pdfImageTransform(sourceBytes);
    expect(sourceTextTransform).toBeTruthy();
    expect(sourceImageTransform).toBeTruthy();
    await resetAndOpen(page, fixture);

    const text = page.locator('.oo-pdf-textbox[data-source-text*="MATRIX EDIT TEXT"]').first();
    const image = page.locator('.oo-pdf-imagebox').first();
    await expect(text).toBeVisible({ timeout: 30_000 });
    await expect(image).toBeVisible();
    const [textBefore, imageBefore] = await Promise.all([text.boundingBox(), image.boundingBox()]);
    await text.click();
    await image.click({ modifiers: ['Shift'] });
    const selection = page.locator('.oo-pdf-multi-selection');
    await expect(selection).toBeVisible();
    const selectionBox = await selection.boundingBox();
    expect(selectionBox).toBeTruthy();

    const beforeRevision = await revision(page);
    const start = {
      x: selectionBox!.x + selectionBox!.width / 2,
      y: selectionBox!.y + selectionBox!.height / 2,
    };
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + 44, start.y + 30, { steps: 8 });
    await page.mouse.up();
    await waitForNextRevision(page, beforeRevision);

    const [textAfter, imageAfter] = await Promise.all([text.boundingBox(), image.boundingBox()]);
    expect(textAfter!.width).toBeCloseTo(textBefore!.width, 4);
    expect(textAfter!.height).toBeCloseTo(textBefore!.height, 4);
    expect(imageAfter!.width).toBeCloseTo(imageBefore!.width, 4);
    expect(imageAfter!.height).toBeCloseTo(imageBefore!.height, 4);
    expect(textAfter!.x - textBefore!.x).toBeCloseTo(44, 1);
    expect(imageAfter!.y - imageBefore!.y).toBeCloseTo(30, 1);

    const exported = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'multi-source-move',
    );
    const movedTextTransform = await pdfTextTransform(exported.bytes, 'MATRIX EDIT TEXT');
    const movedImageTransform = await pdfImageTransform(exported.bytes);
    expect(movedTextTransform).toBeTruthy();
    expect(movedImageTransform).toBeTruthy();
    for (let index = 0; index < 4; index += 1) {
      expect(movedTextTransform![index]).toBeCloseTo(sourceTextTransform![index], 6);
      expect(movedImageTransform![index]).toBeCloseTo(sourceImageTransform![index], 6);
    }
  });

  test('resizes text, image and vector; commits vector style; undo/redo and reopen stay native', async ({ page }, testInfo) => {
    const fixture = testInfo.outputPath('mixed-objects.pdf');
    await createMixedObjectFixture(fixture);
    await resetAndOpen(page, fixture);

    const text = page.locator('.oo-pdf-textbox[data-source-text*="MATRIX EDIT TEXT"]').first();
    const image = page.locator('.oo-pdf-imagebox').first();
    const vectorCandidate = page.locator('.oo-pdf-native-object[data-object-type="path"]').first();
    await expect(text).toBeVisible({ timeout: 30_000 });
    await expect(image).toBeVisible();
    await expect(vectorCandidate).toBeVisible();
    const vectorSourceId = await vectorCandidate.getAttribute('data-source-id');
    expect(vectorSourceId).toBeTruthy();
    const vector = page.locator(
      `.oo-pdf-native-object[data-object-type="path"][data-source-id=${JSON.stringify(vectorSourceId)}]`,
    );

    await text.dblclick();
    let beforeRevision = await revision(page);
    const textBefore = await resizeFromSouthEast(page, text, 100, 12);
    await waitForNextRevision(page, beforeRevision);
    await page.keyboard.press('Escape');
    const textAfter = await text.boundingBox();
    expect(textAfter!.width).toBeGreaterThan(textBefore.width + 70);

    await image.click();
    beforeRevision = await revision(page);
    const imageBefore = await resizeFromSouthEast(page, image, 58, 44);
    await waitForNextRevision(page, beforeRevision);
    const imageAfter = await image.boundingBox();
    expect(imageAfter!.width).toBeGreaterThan(imageBefore.width + 30);
    expect(imageAfter!.height).toBeGreaterThan(imageBefore.height + 20);
    expect(imageAfter!.width / imageAfter!.height)
      .toBeCloseTo(imageBefore.width / imageBefore.height, 1);

    const opaqueImageColor = await canvasMeanColor(page, image);
    await image.dblclick();
    await openLayers(page, 'Properties');
    const imageLayer = page.locator('.oo-pdf-layer-item').filter({ hasText: 'Image region' }).first();
    await expect(imageLayer).toBeVisible();
    await openPropertySection(imageLayer, 'Appearance');
    await openPropertySection(imageLayer, 'Position & size');
    const opacity = imageLayer.getByLabel('Opacity');
    beforeRevision = await revision(page);
    await opacity.fill('0.35');
    await waitForNextRevision(page, beforeRevision);
    await expect.poll(async () => (await canvasMeanColor(page, image)).r, { timeout: 30_000 })
      .toBeGreaterThan(opaqueImageColor.r + 20);
    const translucentImageColor = await canvasMeanColor(page, image);
    expect(translucentImageColor.g).toBeGreaterThan(opaqueImageColor.g + 20);
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect.poll(async () => (await canvasMeanColor(page, image)).r, { timeout: 30_000 })
      .toBeLessThan(translucentImageColor.r - 15);
    await page.getByRole('button', { name: 'Redo' }).click();
    await expect.poll(async () => (await canvasMeanColor(page, image)).r, { timeout: 30_000 })
      .toBeGreaterThan(opaqueImageColor.r + 18);
    const keepRatio = imageLayer.getByRole('checkbox', { name: 'Keep proportions' });
    await expect(keepRatio).toBeChecked();
    await keepRatio.uncheck();
    await expect(keepRatio).not.toBeChecked();
    await image.click();
    beforeRevision = await revision(page);
    const unlockedBefore = await image.boundingBox();
    await resizeFromSouthEast(page, image, 64, 5);
    await waitForNextRevision(page, beforeRevision);
    const unlockedAfter = await image.boundingBox();
    expect(unlockedAfter!.width - unlockedBefore!.width).toBeGreaterThan(45);
    expect(unlockedAfter!.height - unlockedBefore!.height).toBeLessThan(20);

    // Path interiors are intentionally not hit targets unless they are truly
    // filled; keyboard focus selects the exact semantic path without relying
    // on the transparent centre of its bounding box.
    await vector.focus();
    await expect(vector).toHaveClass(/is-selected/);
    beforeRevision = await revision(page);
    const vectorBefore = await resizeFromSouthEast(page, vector, 62, 38);
    await waitForNextRevision(page, beforeRevision);
    const vectorAfter = await vector.boundingBox();
    expect(vectorAfter!.width).toBeGreaterThan(vectorBefore.width + 35);
    expect(vectorAfter!.height).toBeGreaterThan(vectorBefore.height + 20);

    await page.getByRole('button', { name: 'Undo' }).click();
    await expect.poll(async () => (await vector.boundingBox())?.width || 0, { timeout: 30_000 })
      .toBeLessThan(vectorAfter!.width - 25);
    await page.getByRole('button', { name: 'Redo' }).click();
    await expect.poll(async () => (await vector.boundingBox())?.width || 0, { timeout: 30_000 })
      .toBeGreaterThan(vectorBefore.width + 35);

    // Double-clicking a path now opens its point editor; its properties show
    // in the Properties panel of the selection.
    await expect(vector).toHaveClass(/is-selected/);
    await openLayers(page, 'Properties');
    const layer = page.locator('.oo-pdf-layer-item').filter({ hasText: 'PDF object: Path' }).first();
    await expect(layer).toBeVisible();
    const details = layer.locator('.oo-pdf-layer-details');
    const fill = details.getByLabel('Fill', { exact: true });
    const stroke = details.getByLabel('Stroke', { exact: true });
    const width = details.getByLabel('Stroke width', { exact: true });
    beforeRevision = await revision(page);
    await fill.fill('#e31a1c');
    await waitForNextRevision(page, beforeRevision);
    beforeRevision = await revision(page);
    await stroke.fill('#1976d2');
    await waitForNextRevision(page, beforeRevision);
    beforeRevision = await revision(page);
    await width.fill('6');
    await width.press('Enter');
    await width.press('Enter');
    await waitForNextRevision(page, beforeRevision);

    await expect.poll(async () => (await canvasColorCount(page, vector)).red, { timeout: 30_000 })
      .toBeGreaterThan(200);
    const liveColors = await canvasColorCount(page, vector);
    expect(liveColors.blue).toBeGreaterThan(20);
    const fillToggle = details.getByLabel('Fill shape');
    await expect(fillToggle).toBeChecked();
    beforeRevision = await revision(page);
    await fillToggle.uncheck();
    await waitForNextRevision(page, beforeRevision);
    await expect.poll(async () => (await canvasColorCount(page, vector)).red, { timeout: 30_000 })
      .toBeLessThan(40);
    beforeRevision = await revision(page);
    await fillToggle.check();
    await waitForNextRevision(page, beforeRevision);
    await expect.poll(async () => (await canvasColorCount(page, vector)).red, { timeout: 30_000 })
      .toBeGreaterThan(200);
    const strokeToggle = details.getByLabel('Stroke shape');
    await expect(strokeToggle).toBeChecked();
    beforeRevision = await revision(page);
    await strokeToggle.uncheck();
    await waitForNextRevision(page, beforeRevision);
    await expect.poll(async () => (await canvasColorCount(page, vector)).blue, { timeout: 30_000 })
      .toBeLessThan(12);
    beforeRevision = await revision(page);
    await strokeToggle.check();
    await waitForNextRevision(page, beforeRevision);
    await expect.poll(async () => (await canvasColorCount(page, vector)).blue, { timeout: 30_000 })
      .toBeGreaterThan(20);
    const opaqueVectorColor = await canvasMeanColor(page, vector);
    const vectorOpacity = details.getByLabel('Opacity');
    beforeRevision = await revision(page);
    await vectorOpacity.fill('0.55');
    await waitForNextRevision(page, beforeRevision);
    await expect.poll(async () => (await canvasMeanColor(page, vector)).g, { timeout: 30_000 })
      .toBeGreaterThan(opaqueVectorColor.g + 30);
    const translucentVectorColor = await canvasMeanColor(page, vector);
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect.poll(async () => (await canvasMeanColor(page, vector)).g, { timeout: 30_000 })
      .toBeLessThan(translucentVectorColor.g - 25);
    await page.getByRole('button', { name: 'Redo' }).click();
    await expect.poll(async () => (await canvasMeanColor(page, vector)).g, { timeout: 30_000 })
      .toBeGreaterThan(opaqueVectorColor.g + 30);
    await page.locator('.oo-pdf-sheet').first().screenshot({
      path: join(OUT_DIR, 'mixed-objects-after-resize-style.png'),
    });

    const project = await clickAndDownload(
      page,
      () => saveWorkspaceFromSettings(page),
      'mixed-operation-matrix-project',
    );
    const model = JSON.parse(project.bytes.toString('utf8'));
    expect(Object.values(model.docs?.[0]?.textEdits || {})).toHaveLength(1);
    expect(Object.values(model.docs?.[0]?.imageEdits || {})).toHaveLength(1);
    expect((Object.values(model.docs?.[0]?.imageEdits || {}) as any[])[0]?.opacity).toBeCloseTo(0.35, 2);
    expect((Object.values(model.docs?.[0]?.imageEdits || {}) as any[])[0]?.keepAspectRatio).toBe(false);
    const objectEdits = Object.values(model.docs?.[0]?.objectEdits || {}) as any[];
    expect(objectEdits).toHaveLength(1);
    expect(objectEdits[0]).toMatchObject({
      fillColor: '#e31a1c',
      strokeColor: '#1976d2',
      strokeWidth: 6,
      opacity: 0.55,
    });

    const exported = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'mixed-operation-matrix',
    );
    writeFileSync(join(OUT_DIR, 'mixed-operation-matrix.pdf'), exported.bytes);
    const textCharacters = nativeCharacters(exported.path, 'MATRIX EDIT TEXT');
    expect(textCharacters.text).toBe('MATRIXEDITTEXT');
    expect(textCharacters.characters).toHaveLength(14);
    const textTransform = textCharacters.characters[0].matrix;
    const horizontalScale = Math.hypot(textTransform[0], textTransform[1]);
    const verticalScale = Math.hypot(textTransform[2], textTransform[3]);
    expect(horizontalScale / verticalScale).toBeCloseTo(1, 2);
    expect((await pdfGraphicsStateAlphas(exported.bytes)).some(alpha => Math.abs(alpha - 0.55) < 0.02)).toBe(true);
    await uploadPdf(page, exported.path);
    await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
    await selectAllObjects(page);
    const reopenedText = page.locator('.oo-pdf-textbox[data-source-text*="MATRIX EDIT TEXT"]').first();
    const reopenedImage = page.locator('.oo-pdf-imagebox').first();
    const reopenedVector = page.locator('.oo-pdf-native-object[data-object-type="path"]').first();
    await expect(reopenedText).toBeVisible({ timeout: 30_000 });
    await expect(reopenedImage).toBeVisible();
    await expect(reopenedVector).toBeVisible();
    const reopenedTextBox = await reopenedText.boundingBox();
    const reopenedImageBox = await reopenedImage.boundingBox();
    const reopenedVectorBox = await reopenedVector.boundingBox();
    expect(reopenedTextBox!.width).toBeGreaterThan(textBefore.width + 65);
    expect(reopenedImageBox!.width).toBeGreaterThan(imageBefore.width + 25);
    expect(reopenedVectorBox!.width).toBeGreaterThan(vectorBefore.width + 30);
    const reopenedColors = await canvasColorCount(page, reopenedVector);
    expect(reopenedColors.red).toBeGreaterThan(200);
    expect(reopenedColors.blue).toBeGreaterThan(20);
    const reopenedVectorColor = await canvasMeanColor(page, reopenedVector);
    expect(reopenedVectorColor.g).toBeGreaterThan(opaqueVectorColor.g + 25);
    const reopenedImageColor = await canvasMeanColor(page, reopenedImage);
    expect(reopenedImageColor.r).toBeGreaterThan(opaqueImageColor.r + 18);
    expect(reopenedImageColor.g).toBeGreaterThan(opaqueImageColor.g + 18);
    await page.locator('.oo-pdf-sheet').first().screenshot({
      path: join(OUT_DIR, 'mixed-objects-reopened.png'),
    });
  });

  test('commits every source-text inspector control through the native session', async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    const fixture = testInfo.outputPath('source-text-inspector-controls.pdf');
    await createMixedObjectFixture(fixture);
    await resetAndOpen(page, fixture);

    const text = page.locator('.oo-pdf-textbox[data-source-text*="MATRIX EDIT TEXT"]').first();
    await expect(text).toBeVisible({ timeout: 30_000 });
    await text.click();
    // Selecting opens Properties by itself; make sure it shows.
    await openLayers(page, 'Properties');
    const layer = page.locator('.oo-pdf-layer-item').filter({ hasText: 'MATRIX EDIT TEXT' }).first();
    await expect(layer).toBeVisible();
    if (!await layer.locator('.oo-pdf-layer-details').isVisible()) {
      await layer.locator('.oo-pdf-layer-row').click();
    }
    const details = layer.locator('.oo-pdf-layer-details');
    await expect(details.getByRole('combobox', { name: 'Font', exact: true })).toHaveAttribute('data-value', 'Helvetica');
    await expect(details.getByRole('button', { name: 'Bold', exact: true })).toBeEnabled();
    await expect(details.getByRole('button', { name: 'Italic', exact: true })).toBeEnabled();
    const commit = async (action: () => Promise<unknown>) => {
      const before = await revision(page);
      await action();
      await waitForNextRevision(page, before);
      await expect(page.getByRole('status').filter({ hasText: /Applying .*change/ }))
        .toHaveCount(0, { timeout: 30_000 });
      expect(await page.evaluate(() => (window as any).__fernworkLastLivePdfError || '')).toBe('');
    };
    const commitRich = async (action: () => Promise<unknown>) => {
      await selectAllRichText(details);
      await commit(async () => {
        await action();
        await details.getByRole('textbox', { name: 'Rich text', exact: true }).press('ControlOrMeta+Enter');
      });
    };

    const blockMode = details.getByLabel('Wrap text in a box');
    if (await blockMode.isChecked()) {
      await expect(blockMode).toBeDisabled();
    } else {
      await expect(blockMode).toBeEnabled();
      // Native promotion replaces the controlled checkbox after the async
      // transaction. Assert its new state after the revision, not inside
      // Playwright's synchronous check-state postcondition on the old node.
      await commit(() => blockMode.click());
      await expect(blockMode).toBeChecked();
      await expect(blockMode).toBeDisabled();
    }
    // The fixture starts centered. Exercise actual transitions rather than
    // asserting that re-selecting the current option creates a PDF revision.
    for (const value of ['right', 'center', 'left']) {
      const name = { right: 'Align text right', center: 'Center text', left: 'Align text left' }[value]!;
      await commit(() => details.getByRole('button', { name, exact: true }).click());
    }
    for (const value of ['middle', 'bottom', 'top']) {
      await commit(() => chooseInspectorOption(details, 'Vertical', value[0].toUpperCase() + value.slice(1)));
    }
    for (const value of ['clip', 'visible']) {
      await commit(() => chooseInspectorOption(details, 'Overflow', value === 'clip' ? 'Clip frame (keep text)' : 'Show overflow'));
    }
    await commit(async () => {
      await details.getByLabel('Line height').fill('1.65');
      await details.getByLabel('Line height').press('Enter');
    });
    await commitRich(() => chooseInspectorOption(details, 'Font', 'Courier'));
    await commitRich(() => details.getByRole('button', { name: 'Bold', exact: true }).click());
    await commitRich(() => details.getByRole('button', { name: 'Italic', exact: true }).click());
    await commitRich(async () => {
      await details.getByLabel('Rich text size', { exact: true }).fill('28');
      await details.getByLabel('Rich text size', { exact: true }).press('Enter');
    });
    await commitRich(() => details.getByLabel('Rich text color').fill('#d7191c'));

    const project = await clickAndDownload(
      page,
      () => saveWorkspaceFromSettings(page),
      'source-text-inspector-controls-project',
    );
    const model = JSON.parse(project.bytes.toString('utf8'));
    const edit = (Object.values(model.docs?.[0]?.textEdits || {}) as any[])
      .find(item => String(item.sourceText || item.text || '').includes('MATRIX EDIT TEXT'));
    expect(edit).toMatchObject({
      textBlock: true,
      textAlign: 'left',
      verticalAlign: 'top',
      textOverflow: 'visible',
      lineHeight: 1.65,
      richTextDocument: {
        text: 'MATRIX EDIT TEXT',
        fontResources: expect.arrayContaining([expect.objectContaining({
          resourceId: 'base14:Courier-BoldOblique', family: 'Courier', weight: '700', style: 'oblique',
        })]),
        runs: [expect.objectContaining({ start: 0, end: 16, style: expect.objectContaining({
          resourceId: 'base14:Courier-BoldOblique', fontSize: 28, color: '#d7191cff',
        }) })],
      },
    });

    const exported = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'source-text-inspector-controls',
    );
    const nativeStyled = base14RichProvenance(exported.path, 'MATRIX EDIT TEXT');
    // The writer intentionally keeps one independently verifiable native text
    // child per glyph. Prove the two authored spaces from the native source
    // ranges, then require an independent reader to preserve the exact phrase
    // while normalizing the expected visual-line break to ordinary whitespace.
    expect(nativeStyled.text).toBe('MATRIX EDIT TEXT');
    expect(nativeStyled.glyphs.map(child => child.text).join('')).toBe('MATRIX EDIT TEXT');
    expect(nativeStyled.glyphs.filter(child => child.text === ' '))
      .toHaveLength(2);
    const searchableStyledText = execFileSync('pdftotext', [exported.path, '-'], { encoding: 'utf8' })
      .replace(/\s+/gu, ' ')
      .trim();
    expect(searchableStyledText).toContain('MATRIX EDIT TEXT');
    const styledGlyphs = nativeStyled.glyphs.filter(child => child.text.trim());
    expect(styledGlyphs).toHaveLength(14);
    for (const glyph of styledGlyphs) {
      expect(glyph.baseFont).toBe('Courier-BoldOblique');
      expect(glyph.fontSize).toBeCloseTo(28, 4);
      expect(glyph.color).toEqual([215, 25, 28, 255]);
    }
    await uploadPdf(page, exported.path);
    await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
    await selectAllObjects(page);
    const reopened = page.locator('.oo-pdf-textbox[data-source-text*="MATRIX EDIT TEXT"]').first();
    await expect(reopened).toBeVisible({ timeout: 30_000 });
    expect((await canvasColorCount(page, reopened)).red).toBeGreaterThan(8);
    await page.locator('.oo-pdf-sheet').first().screenshot({
      path: join(OUT_DIR, 'source-text-inspector-controls-reopened.png'),
    });
  });

  test('embeds an uploaded font, reuses it on another text run and keeps searchable colored text', async ({ page }, testInfo) => {
    const fixture = testInfo.outputPath('source-text-exact-font.pdf');
    await createMixedObjectFixture(fixture);
    const fixtureDocument = await PDFDocument.load(readFileSync(fixture));
    fixtureDocument.getPage(0).drawText('SECOND FONT TARGET', { x: 72, y: 645, size: 18 });
    writeFileSync(fixture, await fixtureDocument.save({ useObjectStreams: false }));
    await resetAndOpen(page, fixture);
    const text = page.locator('.oo-pdf-textbox[data-source-text*="MATRIX EDIT TEXT"]').first();
    await expect(text).toBeVisible({ timeout: 30_000 });
    await text.click();
    // Selecting opens Properties by itself; make sure it shows.
    await openLayers(page, 'Properties');
    const layer = page.locator('.oo-pdf-layer-item').filter({ hasText: 'MATRIX EDIT TEXT' }).first();
    if (!await layer.locator('.oo-pdf-layer-details').isVisible()) {
      await layer.locator('.oo-pdf-layer-row').click();
    }
    await uploadFontThroughPicker(layer,
      join(process.cwd(), 'tools', 'vendor', 'pdf-tools', 'fallback-fonts', 'NotoSans-Regular.ttf'));
    expect(await page.evaluate(() => (window as any).__fernworkLastLivePdfError || '')).toBe('');
    const richEditor = layer.locator('.oo-rich-text-inspector');
    await expect(richEditor).toBeVisible();
    await expect(richEditor.getByRole('combobox', { name: 'Font', exact: true })).toHaveAttribute('data-value', 'Noto Sans');
    await expect(richEditor.getByRole('button', { name: 'Bold', exact: true })).toBeDisabled();
    await expect(richEditor.getByRole('button', { name: 'Italic', exact: true })).toBeDisabled();
    // Properties lists only the selection; pick the other run from Layers,
    // which selects it and switches back to Properties.
    const layersPanel = await openLayers(page, 'Layers');
    await layersPanel.locator('.oo-pdf-layer-item').filter({ hasText: 'SECOND FONT TARGET' }).first()
      .locator('.oo-pdf-layer-row').click();
    await expect(layersPanel.getByRole('tab', { name: 'Properties', exact: true })).toHaveAttribute('aria-selected', 'true');
    const otherLayer = page.locator('.oo-pdf-layer-item').filter({ hasText: 'SECOND FONT TARGET' }).first();
    if (!await otherLayer.locator('.oo-pdf-layer-details').isVisible()) {
      await otherLayer.locator('.oo-pdf-layer-row').click();
    }
    await selectAllRichText(otherLayer);
    const beforeColor = await revision(page);
    await otherLayer.getByLabel('Rich text color').fill('#1457d9');
    await otherLayer.getByRole('textbox', { name: 'Rich text', exact: true }).press('ControlOrMeta+Enter');
    await waitForNextRevision(page, beforeColor);
    const beforeReuse = await revision(page);
    await selectAllRichText(otherLayer);
    await chooseInspectorOption(otherLayer, 'Font', 'Noto Sans');
    await otherLayer.getByRole('textbox', { name: 'Rich text', exact: true }).press('ControlOrMeta+Enter');
    await waitForNextRevision(page, beforeReuse);
    const fontEffects = await page.evaluate(() => (
      ((window as any).__fernworkPdfSession?.transactionLog || [])
        .flatMap((entry: any) => entry.effects || [])
        .filter((effect: any) => effect.fontPolicy)
    ));
    expect(fontEffects, JSON.stringify(fontEffects, null, 2)).toEqual(expect.arrayContaining([
      expect.objectContaining({
        fontPolicy: expect.stringContaining('cidtype2'),
        shaping: expect.objectContaining({ searchableToUnicode: true }),
      }),
    ]));
    const project = await clickAndDownload(
      page,
      () => saveWorkspaceFromSettings(page),
      'source-text-exact-font-project',
    );
    const model = JSON.parse(project.bytes.toString('utf8'));
    const edits = Object.values(model.docs?.[0]?.textEdits || {}) as any[];
    expect(model.docs?.[0]?.fontCatalog).toEqual(expect.arrayContaining([
      expect.objectContaining({ family: 'NotoSans-Regular', fontWeight: '400', fontStyle: 'normal' }),
    ]));
    const uploadedHash = model.docs?.[0]?.fontCatalog
      .find((entry: any) => entry.family === 'NotoSans-Regular')?.hash;
    expect(uploadedHash).toMatch(/^[a-f0-9]{64}$/u);
    expect(edits.filter(edit => edit.embeddedFontFamily === 'Noto Sans')).toHaveLength(2);
    expect(edits.filter(edit => edit.fontResourceHashes?.length === 1)).toHaveLength(2);
    const coloredTargetEdit = edits.find(edit => edit.richTextDocument?.text === 'SECOND FONT TARGET');
    expect(coloredTargetEdit?.richTextDocument?.runs).toEqual(expect.arrayContaining([
      expect.objectContaining({
        start: 0,
        end: 'SECOND FONT TARGET'.length,
        style: expect.objectContaining({ color: '#1457d9ff' }),
      }),
    ]));
    await selectPdfTool(page, 'Text');
    const textOptions = page.locator('[aria-label="Text options"]');
    const uploadedOption = `uploaded-font:${uploadedHash}`;
    await textOptions.getByLabel('Font', { exact: true }).selectOption(uploadedOption!);
    await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
    const beforeInsert = await revision(page);
    const surface = page.locator('.oo-pdf-page-surface').first();
    const surfaceBox = await surface.boundingBox();
    expect(surfaceBox).toBeTruthy();
    await surface.click({ position: { x: 430, y: 180 } });
    const newTextEditor = page.locator('.oo-pdf-object.type-text textarea').last();
    await expect(newTextEditor).toBeVisible();
    await newTextEditor.fill('NEW FONT TEXT Ω Ж');
    await newTextEditor.blur();
    await waitForNextRevision(page, beforeInsert);
    await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
    const exported = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'source-text-exact-font',
    );
    const notoRegularHash = createHash('sha256').update(readFileSync(
      join(process.cwd(), 'tools', 'vendor', 'pdf-tools', 'fallback-fonts', 'NotoSans-Regular.ttf'),
    )).digest('hex');
    const assertExactFormFont = (targetText: string) => {
      const provenance = targetFontProvenance(exported.path, targetText);
      expect(provenance.matches).toHaveLength(1);
      expect(provenance.matches[0].children.map(child => child.text).join('').replace(/\s+/gu, ''))
        .toBe(targetText.replace(/\s+/gu, ''));
      // The shipped Noto Sans program is embedded as a subset of itself.
      expect(provenance.matches[0].fontSourceHashes).toEqual([notoRegularHash]);
      return provenance.matches[0];
    };
    const originalTarget = assertExactFormFont('MATRIX EDIT TEXT');
    for (const glyph of originalTarget.children) expect(glyph.color).toEqual([20, 20, 20, 255]);
    const reusedTarget = assertExactFormFont('SECOND FONT TARGET');
    expect(reusedTarget.children.map(child => child.text).join('').replace(/\s+/gu, ''))
      .toBe('SECONDFONTTARGET');
    for (const glyph of reusedTarget.children) expect(glyph.color).toEqual([20, 87, 217, 255]);
    assertExactFormFont('NEW FONT TEXT Ω Ж');
    // Each native shaped glyph is a PDF.js item; the generic helper inserts
    // spaces between items. Check searchable words with an independent reader.
    const searchableText = execFileSync('pdftotext', [exported.path, '-'], { encoding: 'utf8' })
      .replace(/\s+/gu, ' ').trim();
    expect(searchableText).toContain('MATRIX EDIT TEXT');
    expect(searchableText).toContain('SECOND FONT TARGET');
    expect(searchableText).toContain('NEW FONT TEXT Ω Ж');
    await uploadPdf(page, exported.path);
    await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
    await expect(page.locator('.oo-pdf-sheet').first()).toBeVisible({ timeout: 30_000 });
    await page.locator('.oo-pdf-sheet').first().screenshot({
      path: join(OUT_DIR, 'source-text-exact-font-reopened.png'),
    });
  });

  test('uses real uploaded bold and italic faces and preserves the selected face through export and undo', async ({ page }, testInfo) => {
    test.setTimeout(150_000);
    const fixture = testInfo.outputPath('source-text-real-font-faces.pdf');
    await createMixedObjectFixture(fixture);
    await resetAndOpen(page, fixture);
    const text = page.locator('.oo-pdf-textbox[data-source-text*="MATRIX EDIT TEXT"]').first();
    await expect(text).toBeVisible({ timeout: 30_000 });
    await text.click();
    // Selecting opens Properties by itself; make sure it shows.
    await openLayers(page, 'Properties');
    const layer = page.locator('.oo-pdf-layer-item').filter({ hasText: 'MATRIX EDIT TEXT' }).first();
    if (!await layer.locator('.oo-pdf-layer-details').isVisible()) await layer.locator('.oo-pdf-layer-row').click();
    const fontDirectory = join(process.cwd(), 'tools', 'vendor', 'pdf-runtime', 'standard_fonts');
    await uploadFontThroughPicker(layer, join(fontDirectory, 'LiberationSans-Regular.ttf'));
    let before = await revision(page);
    const richEditor = layer.locator('.oo-rich-text-inspector');
    await expect(richEditor).toBeVisible();
    for (const filename of ['LiberationSans-Bold.ttf', 'LiberationSans-Italic.ttf', 'LiberationSans-BoldItalic.ttf']) {
      await uploadFontThroughPicker(layer, join(fontDirectory, filename));
    }
    // Upload applies the chosen face; return to Regular before independently
    // proving the B/I buttons resolve the registered real siblings.
    await uploadFontThroughPicker(layer, join(fontDirectory, 'LiberationSans-Regular.ttf'));
    const richText = richEditor.getByLabel('Rich text', { exact: true });
    const selectAll = async () => {
      await richText.focus();
      await richText.press('ControlOrMeta+A');
      await expect.poll(() => richText.evaluate((node: HTMLTextAreaElement) =>
        [node.selectionStart, node.selectionEnd, node.value.length])).toEqual([
        0, 'MATRIX EDIT TEXT'.length, 'MATRIX EDIT TEXT'.length,
      ]);
    };
    const commitFormatting = async (action: () => Promise<void>) => {
      await selectAll();
      const beforeCommit = await revision(page);
      await action();
      await richText.press('ControlOrMeta+Enter');
      await waitForNextRevision(page, beforeCommit);
      try {
        await expect(richText).toBeEnabled({ timeout: 15_000 });
      } catch (error) {
        await testInfo.attach('rich-font-commit-state', { contentType: 'application/json', body: JSON.stringify(await page.evaluate(() => ({
          session: (window as any).__fernworkPdfSession,
          error: (window as any).__fernworkLastLivePdfError,
          transition: (window as any).__fernworkLastLivePdfUiTransitionError,
          recovery: (window as any).__fernworkPdfRecovery,
          busyEditors: [...document.querySelectorAll('.oo-rich-text-inspector')].map(node => ({ busy: node.getAttribute('aria-busy'), disabled: node.getAttribute('aria-disabled') })),
        })), null, 2) });
        throw error;
      }
    };
    await expect(richEditor.getByRole('button', { name: 'Bold', exact: true })).toBeEnabled();
    await expect(richEditor.getByRole('button', { name: 'Italic', exact: true })).toBeEnabled();
    await commitFormatting(() => richEditor.getByRole('button', { name: 'Bold', exact: true }).click());
    await expect(richEditor.getByRole('button', { name: 'Bold', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await commitFormatting(() => richEditor.getByRole('button', { name: 'Italic', exact: true }).click());
    await expect(richEditor.getByRole('button', { name: 'Italic', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await commitFormatting(() => richEditor.getByLabel('Rich text color').fill('#7b1fa2'));
    const exported = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'source-text-real-font-faces',
    );
    // PDF.js returns one item per shaped glyph here. The generic helper joins
    // items with invented spaces; use the independent reader and retain word
    // boundaries while normalizing only actual visual line breaks/whitespace.
    expect(execFileSync('pdftotext', [exported.path, '-'], { encoding: 'utf8' }).replace(/\s+/gu, ' ').trim())
      .toContain('MATRIX EDIT TEXT');
    expect(fontReport(exported.path)).toMatch(/LiberationSans-BoldItalic/iu);
    const boldItalicHash = createHash('sha256')
      .update(readFileSync(join(fontDirectory, 'LiberationSans-BoldItalic.ttf'))).digest('hex');
    const coloredProvenance = targetFontProvenance(exported.path, 'MATRIX EDIT TEXT');
    expect(coloredProvenance.matches).toHaveLength(1);
    expect(coloredProvenance.matches[0].fontHashes).toEqual([boldItalicHash]);
    before = await revision(page);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await waitForNextRevision(page, before);
    expect(await page.evaluate(() => (window as any).__fernworkLastLivePdfError || '')).toBe('');
    const colorUndone = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'source-text-real-font-faces-color-undone',
    );
    const undoneProvenance = targetFontProvenance(colorUndone.path, 'MATRIX EDIT TEXT');
    expect(undoneProvenance.matches).toHaveLength(1);
    expect(undoneProvenance.matches[0].fontHashes).toEqual([boldItalicHash]);
    await uploadPdf(page, colorUndone.path);
    await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
    await expect(page.locator('.oo-pdf-viewport[data-pdf-session-status="open"]'))
      .toBeVisible({ timeout: 30_000 });
    await selectAllObjects(page);
    const reopened = page.locator('.oo-pdf-textbox[data-source-text*="MATRIX EDIT TEXT"]').first();
    await expect(reopened).toBeVisible({ timeout: 30_000 });
    await reopened.click();
    const reopenedLayer = page.locator('.oo-pdf-layer-item').filter({ hasText: 'MATRIX EDIT TEXT' }).first();
    if (!await reopenedLayer.locator('.oo-pdf-layer-details').isVisible()) {
      await reopenedLayer.locator('.oo-pdf-layer-row').click();
    }
    await expect(reopenedLayer.locator('.oo-pdf-mini-stat').filter({ hasText: /Actual rendered font:/iu }))
      .toContainText('Liberation Sans 700 italic');
    await expect(reopenedLayer.getByRole('combobox', { name: 'Font', exact: true })).toHaveAttribute('data-value', 'Liberation Sans');
    await expect(reopenedLayer.getByRole('button', { name: 'Bold', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(reopenedLayer.getByRole('button', { name: 'Italic', exact: true })).toHaveAttribute('aria-pressed', 'true');
  });

  test('shapes newly inserted Unicode text with named fallback fonts and searchable export', async ({ page }, testInfo) => {
    const fixture = testInfo.outputPath('new-unicode-text-fallback.pdf');
    await createMixedObjectFixture(fixture);
    await resetAndOpen(page, fixture);
    await selectPdfTool(page, 'Text');
    const before = await revision(page);
    const surface = page.locator('.oo-pdf-page-surface').first();
    await surface.click({ position: { x: 420, y: 230 } });
    await page.waitForTimeout(100);
    const editor = page.locator('.oo-pdf-object.type-text textarea').last();
    await expect(editor).toBeVisible();
    await editor.focus();
    await editor.pressSequentially('GENERIC UNICODE Ω Ж 编 नमस्ते');
    await editor.press('Control+Enter');
    await page.waitForTimeout(1_000);
    await waitForNextRevision(page, before);
    const fallbackDiagnostic = await page.evaluate(() => {
      const transactions = (window as any).__fernworkPdfSession?.transactionLog || [];
      return {
        effect: transactions.at(-1)?.effects?.find((effect: any) => effect.fontFallbacks?.length) || null,
        transactions,
        error: String((window as any).__fernworkLastLivePdfError || ''),
      };
    });
    expect(fallbackDiagnostic.effect?.fontFallbacks, JSON.stringify(fallbackDiagnostic, null, 2))
      .toEqual(expect.arrayContaining(['Noto Sans', 'Noto Sans SC Regular', 'Noto Sans Devanagari']));
    await expect(page.locator('.toast-warning').filter({ hasText: 'Noto Sans SC Regular' }).last())
      .toContainText(/Fallback font embedded .*Noto Sans SC Regular/i);
    const exported = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'new-unicode-text-fallback',
    );
    // Complex Forms intentionally keep one visible PDF text object per mapped
    // glyph. The shared helper inserts a separator between PDF.js items, so
    // compare the actual character stream without those synthetic separators.
    const insertedText = (await extractPdfText(exported.bytes)).replace(/\s+/gu, '');
    const insertedNeedle = 'GENERICUNICODEΩЖ编नमस्ते';
    expect(insertedText).toContain(insertedNeedle);
    expect(insertedText.split(insertedNeedle)).toHaveLength(2);
    expect(fontReport(exported.path)).toMatch(/NotoSansSC/iu);
    expect(fontReport(exported.path)).toMatch(/NotoSansDevanagari/iu);
    await uploadPdf(page, exported.path);
    await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
    await selectAllObjects(page);
    const reopened = page.locator('.oo-pdf-textbox[data-source-text*="GENERIC UNICODE"]').first();
    await expect(reopened).toBeVisible({ timeout: 30_000 });
    await reopened.click();
    if (!await page.locator('.oo-pdf-inspector').isVisible()) {
      await openLayers(page);
    }
    const reopenedDetails = page.locator('.oo-pdf-inspector .oo-pdf-layer-item.is-active .oo-pdf-layer-details');
    await openPropertySection(reopenedDetails, 'Text');
    await expect(reopenedDetails.getByLabel('Wrap text in a box')).toBeChecked();
    const reopenedBefore = await revision(page);
    await reopenedDetails.getByRole('textbox', { name: 'Text', exact: true }).fill('REOPENED UNICODE Ω Ж 编 नमस्ते');
    await reopenedDetails.getByRole('textbox', { name: 'Text', exact: true }).press('Control+Enter');
    await waitForNextRevision(page, reopenedBefore);
    const reopenedExport = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'new-unicode-text-fallback-reopened',
    );
    const reopenedText = (await extractPdfText(reopenedExport.bytes)).replace(/\s+/gu, '');
    const reopenedNeedle = 'REOPENEDUNICODEΩЖ编नमस्ते';
    expect(reopenedText).toContain(reopenedNeedle);
    expect(reopenedText.split(reopenedNeedle)).toHaveLength(2);
  });

  test('selecting existing sub-4pt text keeps properties valid and export available', async ({ page }, testInfo) => {
    const fixture = testInfo.outputPath('tiny-font-source.pdf');
    await createTinyFontFixture(fixture);
    const sourceBytes = readFileSync(fixture);
    const sourceTransforms = new Map<string, number[]>();
    for (const label of ['TWO POINT SOURCE', 'HALF POINT SOURCE']) {
      const transform = await pdfTextTransform(sourceBytes, label);
      expect(transform).not.toBeNull();
      sourceTransforms.set(label, transform);
    }
    await resetAndOpen(page, fixture);
    for (const [label, size] of [['TWO POINT SOURCE', '2'], ['HALF POINT SOURCE', '0.5']] as const) {
      // A Layers row selects its object and switches to Properties.
      const panel = await openLayers(page, 'Layers');
      await panel.locator('.oo-pdf-layer-item').filter({ hasText: label }).first().locator('.oo-pdf-layer-row').click();
      await expect(panel.getByRole('tab', { name: 'Properties', exact: true })).toHaveAttribute('aria-selected', 'true');
      const layer = panel.locator('.oo-pdf-layer-item').filter({ hasText: label }).first();
      const input = layer.getByLabel('Size', { exact: true });
      await expect(input).toHaveValue(size);
      expect(await input.evaluate((node: HTMLInputElement) => node.checkValidity())).toBe(true);
    }
    const exported = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'tiny-font-source-unchanged',
    );
    expect(await extractPdfText(exported.bytes)).toContain('TWO POINT SOURCE');
    expect(await extractPdfText(exported.bytes)).toContain('HALF POINT SOURCE');
    for (const label of ['TWO POINT SOURCE', 'HALF POINT SOURCE']) {
      const exportedTransform = await pdfTextTransform(exported.bytes, label);
      expect(exportedTransform).not.toBeNull();
      expect(exportedTransform).toEqual(sourceTransforms.get(label));
    }
  });

  test('resizes and restyles a created rectangle with undo/redo and native reopen', async ({ page }, testInfo) => {
    const fixture = testInfo.outputPath('annotation-operations.pdf');
    await createMixedObjectFixture(fixture);
    await resetAndOpen(page, fixture);

    const surface = page.locator('.oo-pdf-page-surface').first();
    let surfaceBox = await surface.boundingBox();
    expect(surfaceBox).toBeTruthy();
    let beforeRevision = await revision(page);
    await selectPdfTool(page, 'Rect');
    await setBarOpacity(page, 'Rect', 0.55);
    surfaceBox = await scrollSurfaceBandClear(page, surface, 470, 535);
    await page.mouse.move(surfaceBox!.x + 315, surfaceBox!.y + 470);
    await page.mouse.down();
    await page.mouse.move(surfaceBox!.x + 425, surfaceBox!.y + 535, { steps: 6 });
    await page.mouse.up();
    await waitForNextRevision(page, beforeRevision);

    await selectAllObjects(page);
    const rectangle = page.locator('.oo-pdf-object.type-rect').first();
    await expect(rectangle).toBeVisible();
    await rectangle.click();
    beforeRevision = await revision(page);
    const rectBefore = await resizeFromSouthEast(page, rectangle, 48, 34);
    await waitForNextRevision(page, beforeRevision);
    const rectAfter = await rectangle.boundingBox();
    expect(rectAfter!.width).toBeGreaterThan(rectBefore.width + 25);
    expect(rectAfter!.height).toBeGreaterThan(rectBefore.height + 18);

    // A double click writes in the shape, as in PowerPoint; its look is in Properties.
    await openLayers(page, 'Properties');
    const layer = page.locator('.oo-pdf-layer-item').filter({ hasText: /^Rect/ }).first();
    await expect(layer).toBeVisible();
    const layerKey = await layer.getAttribute('data-layer-key');
    expect(layerKey).toBeTruthy();
    const details = page.locator('.oo-pdf-inspector')
      .locator(`[data-layer-key=${JSON.stringify(layerKey)}] .oo-pdf-layer-details`);
    await openPropertySection(details, 'Appearance');
    await openPropertySection(details, 'Position & size');
    beforeRevision = await revision(page);
    await details.getByLabel('Fill', { exact: true }).fill('#ef233c');
    await waitForNextRevision(page, beforeRevision);
    beforeRevision = await revision(page);
    await details.getByLabel('Stroke', { exact: true }).fill('#0066cc');
    await waitForNextRevision(page, beforeRevision);
    const shape = rectangle.locator('.oo-pdf-shape-picture path');
    await expect(shape).toHaveAttribute('fill', '#ef233c');
    await expect(shape).toHaveAttribute('stroke', '#0066cc');
    const translucentShapeColor = await canvasMeanColor(page, rectangle);
    expect(translucentShapeColor.g).toBeGreaterThan(70);
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(shape).not.toHaveAttribute('stroke', '#0066cc');
    await page.getByRole('button', { name: 'Redo' }).click();
    await expect(shape).toHaveAttribute('stroke', '#0066cc');
    beforeRevision = await revision(page);
    await details.getByLabel('Stroke width', { exact: true }).fill('7');
    await details.getByLabel('Stroke width', { exact: true }).press('Enter');
    await waitForNextRevision(page, beforeRevision);
    const fillShape = details.getByRole('checkbox', { name: 'Fill shape' });
    const strokeShape = details.getByRole('checkbox', { name: 'Stroke shape' });
    await expect(fillShape).toBeChecked();
    await expect(strokeShape).toBeChecked();
    beforeRevision = await revision(page);
    await fillShape.uncheck();
    await waitForNextRevision(page, beforeRevision);
    await expect(shape).toHaveAttribute('fill', 'none');
    beforeRevision = await revision(page);
    await fillShape.check();
    await waitForNextRevision(page, beforeRevision);
    await expect(shape).toHaveAttribute('fill', '#ef233c');
    beforeRevision = await revision(page);
    await strokeShape.uncheck();
    await waitForNextRevision(page, beforeRevision);
    await expect(shape).toHaveAttribute('stroke', 'none');
    beforeRevision = await revision(page);
    await strokeShape.check();
    await waitForNextRevision(page, beforeRevision);
    await expect(shape).toHaveAttribute('stroke', '#0066cc');

    const beforeRotation = await rectangle.boundingBox();
    beforeRevision = await revision(page);
    await layer.getByRole('button', { name: 'Rotate right' }).click();
    await waitForNextRevision(page, beforeRevision);
    const afterRotation = await rectangle.boundingBox();
    expect(afterRotation!.width).toBeLessThan(beforeRotation!.width - 25);
    expect(afterRotation!.height).toBeGreaterThan(beforeRotation!.height + 25);
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect.poll(async () => (await rectangle.boundingBox())?.width || 0, { timeout: 30_000 })
      .toBeGreaterThan(beforeRotation!.width - 5);
    await page.getByRole('button', { name: 'Redo' }).click();
    await expect.poll(async () => (await rectangle.boundingBox())?.height || 0, { timeout: 30_000 })
      .toBeGreaterThan(beforeRotation!.height + 25);

    await page.locator('.oo-pdf-sheet').first().screenshot({
      path: join(OUT_DIR, 'created-rectangle-after.png'),
    });
    const exported = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'created-rectangle-operation-matrix',
    );
    writeFileSync(join(OUT_DIR, 'created-rectangle-operation-matrix.pdf'), exported.bytes);
    const alphas = await pdfGraphicsStateAlphas(exported.bytes);
    expect(alphas.some(alpha => Math.abs(alpha - 0.55) < 0.02)).toBe(true);
    await uploadPdf(page, exported.path);
    await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
    await selectAllObjects(page);
    const reopened = page.locator('.oo-pdf-object.type-rect').first();
    await expect(reopened).toBeVisible({ timeout: 30_000 });
    const reopenedBox = await reopened.boundingBox();
    expect(Math.abs(reopenedBox!.width - afterRotation!.width)).toBeLessThan(12);
    expect(Math.abs(reopenedBox!.height - afterRotation!.height)).toBeLessThan(12);
    const reopenedColors = await canvasColorCount(page, reopened);
    expect(reopenedColors.red).toBeGreaterThan(150);
    expect(reopenedColors.blue).toBeGreaterThan(10);
    const reopenedMean = await canvasMeanColor(page, reopened);
    expect(reopenedMean.g).toBeGreaterThan(70);
    await page.locator('.oo-pdf-sheet').first().screenshot({
      path: join(OUT_DIR, 'created-rectangle-reopened.png'),
    });
  });

  test('creates, edits and moves translucent native text without a duplicate or background cover', async ({ page }, testInfo) => {
    const fixture = testInfo.outputPath('freetext-operations.pdf');
    await createMixedObjectFixture(fixture);
    await resetAndOpen(page, fixture);

    const surface = page.locator('.oo-pdf-page-surface').first();
    const surfaceBox = await surface.boundingBox();
    expect(surfaceBox).toBeTruthy();
    await selectPdfTool(page, 'Text');
    const options = page.locator('[aria-label="Text options"]');
    await options.getByLabel('Size', { exact: true }).fill('26');
    await options.getByLabel('Color').fill('#0066cc');
    await setBarOpacity(page, 'Text', 0.4);
    let beforeRevision = await revision(page);
    await page.mouse.click(surfaceBox!.x + 260, surfaceBox!.y + 330);
    const editor = page.locator('.oo-pdf-inline-textarea');
    await expect(editor).toBeVisible();
    await editor.fill('NATIVE FREE TEXT');
    await editor.press('ControlOrMeta+Enter');
    await waitForNextRevision(page, beforeRevision);

    await selectAllObjects(page);
    // The Properties row of the selection has the same accessible name.
    const text = page.locator('.oo-pdf-object').and(page.getByRole('button', { name: 'Text: NATIVE FREE TEXT', exact: true }));
    await expect(text).toBeVisible();
    await expect.poll(async () => (await screenshotColorCount(page, text)).blue,
      { timeout: 30_000 },
    ).toBeGreaterThan(20);
    const beforeMove = await text.boundingBox();
    expect(beforeMove).toBeTruthy();
    beforeRevision = await revision(page);
    await page.mouse.move(beforeMove!.x + beforeMove!.width / 2, beforeMove!.y + beforeMove!.height / 2);
    await page.mouse.down();
    await page.mouse.move(beforeMove!.x + beforeMove!.width / 2 + 84, beforeMove!.y + beforeMove!.height / 2 + 52, { steps: 8 });
    await page.mouse.up();
    await waitForNextRevision(page, beforeRevision);
    const afterMove = await text.boundingBox();
    expect(afterMove!.x).toBeGreaterThan(beforeMove!.x + 60);
    expect(afterMove!.y).toBeGreaterThan(beforeMove!.y + 35);

    const exported = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'created-freetext-operation-matrix',
    );
    writeFileSync(join(OUT_DIR, 'created-freetext-operation-matrix.pdf'), exported.bytes);
    const alphas = await pdfGraphicsStateAlphas(exported.bytes);
    expect(alphas.some(alpha => Math.abs(alpha - 0.4) < 0.02)).toBe(true);
    expect(await pdfJsRenderedBlueCount(
      page,
      exported.bytes,
      { x: 330, y: 360, w: 270, h: 80 },
    )).toBeGreaterThan(40);

    await uploadPdf(page, exported.path);
    await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
    await selectAllObjects(page);
    const reopened = page.locator('.oo-pdf-textbox[data-current-text="NATIVE FREE TEXT"]').first();
    await expect(reopened).toBeVisible({ timeout: 30_000 });
    const reopenedBox = await reopened.boundingBox();
    expect(Math.abs(reopenedBox!.x - afterMove!.x)).toBeLessThan(12);
    expect(Math.abs(reopenedBox!.y - afterMove!.y)).toBeLessThan(12);
    await expect(reopened).toHaveAttribute('data-current-text', 'NATIVE FREE TEXT');
    await expect.poll(
      async () => (await screenshotColorCount(page, reopened)).blue,
      { timeout: 30_000 },
    ).toBeGreaterThan(20);
    await reopened.click();
    // Selecting opens Properties by itself; make sure it shows.
    await openLayers(page, 'Properties');
    const layer = page.locator('.oo-pdf-layer-item').filter({ hasText: 'NATIVE FREE TEXT' }).first();
    await expect(layer).toBeVisible();
    await expect(layer.getByRole('textbox', { name: 'Text', exact: true })).toHaveValue('NATIVE FREE TEXT');
    const opacity = layer.getByLabel('Opacity');
    await expect(opacity).toHaveValue(/0\.4/);
    const reopenedFontReport = fontReport(exported.path);
    const targetAppearance = (path: string) => {
      const report = targetFontProvenance(path, 'NATIVE FREE TEXT');
      expect(report.matches).toHaveLength(1);
      const match = report.matches[0];
      expect(match.text.replace(/\s+/gu, '')).toBe('NATIVEFREETEXT');
      const children = match.children.filter(child => child.text.length > 0);
      expect(children.map(child => child.text).join('').replace(/\s+/gu, '')).toBe('NATIVEFREETEXT');
      expect(children.length).toBeGreaterThan(0);
      return { fontHashes: match.fontHashes, children: children.map(child => ({
        text: child.text,
        baseFont: child.baseFont,
        fontSize: child.fontSize,
        color: child.color,
        matrix: (child as any).matrix,
      })) };
    };
    const baselineTargetAppearance = targetAppearance(exported.path);
    beforeRevision = await revision(page);
    await layer.getByLabel('Color', { exact: true }).fill('#22aa44');
    await waitForNextRevision(page, beforeRevision);
    const recolored = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'created-freetext-color-preserves-opacity',
    );
    const recoloredTargetAppearance = targetAppearance(recolored.path);
    expect(recoloredTargetAppearance.fontHashes).toEqual(baselineTargetAppearance.fontHashes);
    expect(recoloredTargetAppearance.children).toHaveLength(baselineTargetAppearance.children.length);
    for (const [index, child] of recoloredTargetAppearance.children.entries()) {
      expect(child.color).toEqual([34, 170, 68, 102]);
      expect(child.baseFont).toBe(baselineTargetAppearance.children[index].baseFont);
      expect(child.fontSize).toBeCloseTo(baselineTargetAppearance.children[index].fontSize, 4);
    }
    const colorUndoRevision = await revision(page);
    await page.getByRole('button', { name: /^Undo$/ }).click();
    await waitForNextRevision(page, colorUndoRevision);
    await expect(layer.getByLabel('Opacity')).toHaveValue(/0\.4/);
    const colorUndone = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'created-freetext-color-undo',
    );
    expect(targetAppearance(colorUndone.path)).toEqual(baselineTargetAppearance);
    beforeRevision = await revision(page);
    await opacity.focus();
    await opacity.press('End');
    await opacity.blur();
    await waitForNextRevision(page, beforeRevision);
    await expect(layer.getByLabel('Opacity')).toHaveValue('1');

    beforeRevision = await revision(page);
    await opacity.focus();
    // One burst like a held key: a step per awaited round trip would measure
    // the test process, whose gaps reach the gesture's idle time under load.
    await Promise.all(Array.from({ length: 30 }, () => page.keyboard.press('ArrowLeft')));
    await opacity.blur();
    await waitForNextRevision(page, beforeRevision);
    const seventy = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'created-freetext-opacity-70',
    );
    await test.info().attach('native-text-opacity-export-state', {
      body: JSON.stringify(await page.evaluate(() => ({
        sliderValue: (document.querySelector('.oo-pdf-layer-item.is-active input[type="range"]') as HTMLInputElement | null)?.value,
        liveCommitCount: document.querySelector('.oo-pdf-shell')?.getAttribute('data-live-commit-count'),
        session: (window as any).__fernworkPdfSession,
        nativeError: (window as any).__fernworkLastLivePdfError,
        exportReport: (window as any).__fernworkLastPdfExportReport,
      })), null, 2),
      contentType: 'application/json',
    });
    expect((await pdfGraphicsStateAlphas(seventy.bytes)).some(alpha => Math.abs(alpha - 0.7) < 0.02)).toBe(true);
    expect(fontReport(seventy.path)).toBe(reopenedFontReport);

    let beforeUndoRevision = await revision(page);
    await page.getByRole('button', { name: /^Undo$/ }).click();
    await waitForNextRevision(page, beforeUndoRevision);
    await expect(layer.locator('.oo-pdf-layer-row')).toHaveAttribute('aria-pressed', 'true');
    await expect(layer.locator('.oo-pdf-layer-row')).toHaveAttribute('aria-expanded', 'true');
    await expect(layer.getByLabel('Opacity')).toHaveValue('1');
    beforeUndoRevision = await revision(page);
    await page.getByRole('button', { name: /^Undo$/ }).click();
    await waitForNextRevision(page, beforeUndoRevision);
    const undone = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'created-freetext-opacity-undone',
    );
    expect((await pdfGraphicsStateAlphas(undone.bytes)).some(alpha => Math.abs(alpha - 0.4) < 0.02)).toBe(true);
    expect(fontReport(undone.path)).toBe(reopenedFontReport);
    await page.getByRole('button', { name: /^Properties$/ }).click();
    await page.locator('.oo-pdf-sheet').first().screenshot({
      path: join(OUT_DIR, 'created-freetext-reopened.png'),
    });
  });

  test('keyboard steps pressed while an earlier opacity commit lands are all kept', async ({ page }, testInfo) => {
    const fixture = testInfo.outputPath('freetext-keyboard-steps.pdf');
    await createMixedObjectFixture(fixture);
    await resetAndOpen(page, fixture);

    const surfaceBox = await page.locator('.oo-pdf-page-surface').first().boundingBox();
    await selectPdfTool(page, 'Text');
    const options = page.locator('[aria-label="Text options"]');
    await options.getByLabel('Size', { exact: true }).fill('26');
    await options.getByLabel('Color').fill('#0066cc');
    const created = await revision(page);
    await page.mouse.click(surfaceBox!.x + 260, surfaceBox!.y + 330);
    const editor = page.locator('.oo-pdf-inline-textarea');
    await editor.fill('NATIVE FREE TEXT');
    await editor.press('ControlOrMeta+Enter');
    await waitForNextRevision(page, created);
    const exported = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'keyboard-steps-source',
    );
    await uploadPdf(page, exported.path);
    await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
    await selectAllObjects(page);
    const line = page.locator('.oo-pdf-textbox[data-current-text="NATIVE FREE TEXT"]').first();
    await expect(line).toBeVisible({ timeout: 30_000 });
    await line.click();
    await openLayers(page, 'Properties');
    const layer = page.locator('.oo-pdf-layer-item').filter({ hasText: 'NATIVE FREE TEXT' }).first();
    const opacity = layer.getByLabel('Opacity');
    await expect(opacity).toHaveValue('1');

    // Each pause outlasts the gesture's idle time and every transaction reaches
    // the worker late, so a commit is in flight while the next steps are
    // pressed. No step may be lost to its landing.
    await page.evaluate(() => {
      const original = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (message: any, ...rest: any[]) {
        if (message?.type !== 'applyTransaction') return (original as any).call(this, message, ...rest);
        setTimeout(() => (original as any).call(this, message, ...rest), 300);
      };
    });
    await opacity.focus();
    for (let index = 1; index <= 30; index += 1) {
      await opacity.press('ArrowLeft');
      await expect(opacity).toHaveValue(String(Number((1 - index / 100).toFixed(2))));
      if (index % 6 === 0) await page.waitForTimeout(640);
    }
    await opacity.blur();
    await expect(page.locator('.oo-pdf-shell')).toHaveAttribute('data-live-commit-count', '0', { timeout: 30_000 });
    await expect(opacity).toHaveValue('0.7');
    const saved = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'keyboard-steps-saved',
    );
    expect((await pdfGraphicsStateAlphas(saved.bytes)).some(alpha => Math.abs(alpha - 0.7) < 0.02)).toBe(true);

    // Ctrl+S does not take the focus away, so it has to collect the waiting step.
    await opacity.focus();
    await opacity.press('ArrowLeft');
    const collected = await clickAndDownload(
      page,
      () => page.keyboard.press('ControlOrMeta+s'),
      'keyboard-steps-collected',
    );
    expect((await pdfGraphicsStateAlphas(collected.bytes)).some(alpha => Math.abs(alpha - 0.69) < 0.004)).toBe(true);
  });

  test('a key held on the opacity slider stays one Undo step when the main thread stalls', async ({ page }, testInfo) => {
    const fixture = testInfo.outputPath('freetext-keyboard-undo.pdf');
    await createMixedObjectFixture(fixture);
    await resetAndOpen(page, fixture);

    const surfaceBox = await page.locator('.oo-pdf-page-surface').first().boundingBox();
    await selectPdfTool(page, 'Text');
    const created = await revision(page);
    await page.mouse.click(surfaceBox!.x + 260, surfaceBox!.y + 330);
    const editor = page.locator('.oo-pdf-inline-textarea');
    await editor.fill('NATIVE FREE TEXT');
    await editor.press('ControlOrMeta+Enter');
    await waitForNextRevision(page, created);
    const exported = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'keyboard-undo-source',
    );
    await uploadPdf(page, exported.path);
    await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
    await selectAllObjects(page);
    const line = page.locator('.oo-pdf-textbox[data-current-text="NATIVE FREE TEXT"]').first();
    await expect(line).toBeVisible({ timeout: 30_000 });
    await line.click();
    await openLayers(page, 'Properties');
    const layer = page.locator('.oo-pdf-layer-item').filter({ hasText: 'NATIVE FREE TEXT' }).first();
    const opacity = layer.getByLabel('Opacity');
    await expect(opacity).toHaveValue('1');

    await opacity.focus();
    const before = await revision(page);
    const press = (count: number) => Array.from({ length: count }, () => page.keyboard.press('ArrowLeft'));
    // A long task past the idle time sits between the steps of one burst.
    await Promise.all([
      ...press(5),
      page.evaluate(() => { const end = performance.now() + 700; while (performance.now() < end); }),
      ...press(5),
    ]);
    await opacity.blur();
    await waitForNextRevision(page, before);
    await expect(page.locator('.oo-pdf-shell')).toHaveAttribute('data-live-commit-count', '0', { timeout: 30_000 });
    await expect(opacity).toHaveValue('0.9');
    const beforeUndo = await revision(page);
    await page.getByRole('button', { name: /^Undo$/ }).click();
    await waitForNextRevision(page, beforeUndo);
    await expect(layer.getByLabel('Opacity')).toHaveValue('1');
  });

  test('round-trips ellipse, arrow, ink and highlight as editable native annotations', async ({ page }, testInfo) => {
    const fixture = testInfo.outputPath('markup-annotation-operations.pdf');
    await createMixedObjectFixture(fixture);
    await resetAndOpen(page, fixture);
    const toolbar = page.locator('.oo-pdf-topbar, .oo-pdf-toolbar');
    const surface = page.locator('.oo-pdf-page-surface').first();
    const box = await surface.boundingBox();
    expect(box).toBeTruthy();
    const drawMarkup = async (toolName: string, start: [number, number], end: [number, number], opacity: string) => {
      await page.evaluate(() => { (window as any).__fernworkLastLivePdfError = ''; });
      await selectPdfTool(page, toolName);
      await setBarOpacity(page, toolName, Number(opacity));
      const before = await revision(page);
      await page.mouse.move(box!.x + start[0], box!.y + start[1]);
      await page.mouse.down();
      await page.mouse.move(box!.x + end[0], box!.y + end[1], { steps: 10 });
      await page.mouse.up();
      await page.waitForTimeout(250);
      expect(await page.evaluate(() => (window as any).__fernworkLastLivePdfError || '')).toBe('');
      await waitForNextRevision(page, before);
    };

    await drawMarkup('Ellipse', [80, 360], [190, 425], '0.45');
    await drawMarkup('Arrow', [245, 380], [390, 440], '0.35');
    await drawMarkup('Draw', [90, 445], [230, 500], '0.3');
    await drawMarkup('Highlight', [275, 460], [465, 510], '0.25');
    await selectAllObjects(toolbar);

    const ellipse = page.locator('.oo-pdf-object.type-ellipse').first();
    const arrow = page.locator('.oo-pdf-object.type-arrow').first();
    const ink = page.locator('.oo-pdf-object.type-draw').first();
    const highlight = page.locator('.oo-pdf-object.type-highlight').first();
    await expect(ellipse).toBeVisible();
    await expect(arrow).toBeVisible();
    await expect(ink).toBeVisible();
    await expect(highlight).toBeVisible();

    await arrow.dblclick();
    const arrowLayer = page.locator('.oo-pdf-layer-item').filter({ hasText: /^Arrow/ }).first();
    await expect(arrowLayer).toBeVisible();
    const arrowDetails = arrowLayer.locator('.oo-pdf-layer-details');
    await openPropertySection(arrowDetails, 'Appearance');
    let beforeRevision = await revision(page);
    await arrowDetails.getByLabel('Stroke', { exact: true }).fill('#7c3aed');
    await waitForNextRevision(page, beforeRevision);
    beforeRevision = await revision(page);
    await arrowDetails.getByLabel('Stroke width', { exact: true }).fill('6');
    await arrowDetails.getByLabel('Stroke width', { exact: true }).press('Enter');
    await waitForNextRevision(page, beforeRevision);
    beforeRevision = await revision(page);
    await arrowDetails.getByLabel('Opacity').fill('0.2');
    await waitForNextRevision(page, beforeRevision);

    const inkBefore = await ink.boundingBox();
    expect(inkBefore).toBeTruthy();
    beforeRevision = await revision(page);
    await page.mouse.move(inkBefore!.x + inkBefore!.width / 2, inkBefore!.y + inkBefore!.height / 2);
    await page.mouse.down();
    await page.mouse.move(inkBefore!.x + inkBefore!.width / 2 + 54, inkBefore!.y + inkBefore!.height / 2 - 28, { steps: 8 });
    await page.mouse.up();
    await waitForNextRevision(page, beforeRevision);

    const exported = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'native-markup-operation-matrix',
    );
    writeFileSync(join(OUT_DIR, 'native-markup-operation-matrix.pdf'), exported.bytes);
    const alphas = await pdfGraphicsStateAlphas(exported.bytes);
    for (const expectedAlpha of [0.45, 0.2, 0.3, 0.25]) {
      expect(alphas.some(alpha => Math.abs(alpha - expectedAlpha) < 0.02)).toBe(true);
    }

    await uploadPdf(page, exported.path);
    await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
    await selectAllObjects(toolbar);
    await expect(page.locator('.oo-pdf-object.type-ellipse')).toHaveCount(1, { timeout: 30_000 });
    await expect(page.locator('.oo-pdf-object.type-arrow')).toHaveCount(1);
    await expect(page.locator('.oo-pdf-object.type-draw')).toHaveCount(1);
    await expect(page.locator('.oo-pdf-object.type-highlight')).toHaveCount(1);
    await page.locator('.oo-pdf-sheet').first().screenshot({
      path: join(OUT_DIR, 'native-markup-reopened.png'),
    });
  });

  test('exports redaction as destructive content removal without mutating the live undo session', async ({ page }, testInfo) => {
    const fixture = testInfo.outputPath('destructive-redaction.pdf');
    await createMixedObjectFixture(fixture);
    await resetAndOpen(page, fixture);
    const sourceText = page.locator('.oo-pdf-textbox[data-source-text*="MATRIX EDIT TEXT"]').first();
    await expect(sourceText).toBeVisible({ timeout: 30_000 });
    const sourceBox = await sourceText.boundingBox();
    const surface = page.locator('.oo-pdf-page-surface').first();
    const surfaceBox = await surface.boundingBox();
    expect(sourceBox).toBeTruthy();
    expect(surfaceBox).toBeTruthy();

    await selectPdfTool(page, 'Redact');
    const before = await revision(page);
    await page.mouse.move(sourceBox!.x - 6, sourceBox!.y - 5);
    await page.mouse.down();
    await page.mouse.move(sourceBox!.x + sourceBox!.width + 8, sourceBox!.y + sourceBox!.height + 7, { steps: 8 });
    await page.mouse.up();
    await waitForNextRevision(page, before);
    await selectAllObjects(page);
    const redaction = page.locator('.oo-pdf-object.type-redact').first();
    await expect(redaction).toBeVisible();

    const exported = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'destructive-redaction',
    );
    writeFileSync(join(OUT_DIR, 'destructive-redaction.pdf'), exported.bytes);
    expect(await pdfTextTransform(exported.bytes, 'MATRIX EDIT TEXT')).toBeNull();
    expect(await pdfAnnotationSubtypes(exported.bytes)).not.toContain('redact');

    // Export applies redactions to a clone. The editable live session must
    // retain its redaction object and its compensating undo transaction.
    await expect(redaction).toBeVisible();
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(page.locator('.oo-pdf-object.type-redact')).toHaveCount(0);
    await expect(sourceText).toBeVisible();
    await page.getByRole('button', { name: 'Redo' }).click();
    await expect(page.locator('.oo-pdf-object.type-redact')).toHaveCount(1);

    await uploadPdf(page, exported.path);
    await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
    await selectAllObjects(page);
    await expect(page.locator('.oo-pdf-textbox[data-source-text*="MATRIX EDIT TEXT"]')).toHaveCount(0, { timeout: 30_000 });
    await expect(page.locator('.oo-pdf-object.type-redact')).toHaveCount(0);
    const redactedColor = await canvasRegionMeanColor(page, page.locator('.oo-pdf-page-surface').first(), {
      x: sourceBox!.x - surfaceBox!.x - 4,
      y: sourceBox!.y - surfaceBox!.y - 3,
      w: sourceBox!.width + 8,
      h: sourceBox!.height + 6,
    });
    expect(redactedColor.r).toBeLessThan(70);
    expect(redactedColor.g).toBeLessThan(70);
    expect(redactedColor.b).toBeLessThan(70);
    await page.locator('.oo-pdf-sheet').first().screenshot({
      path: join(OUT_DIR, 'destructive-redaction-reopened.png'),
    });
  });

  test('writes arbitrary Form/XObject opacity as a native ExtGState and preserves it live, on undo, and after reopen', async ({ page }, testInfo) => {
    const fixture = testInfo.outputPath('form-object-opacity.pdf');
    await createFormOpacityFixture(fixture);
    await resetAndOpen(page, fixture);

    const form = page.locator('.oo-pdf-native-object[data-object-type="form"]').first();
    await expect(form).toBeVisible({ timeout: 30_000 });
    const beforeColor = await canvasMeanColor(page, form);
    expect(beforeColor.b).toBeGreaterThan(beforeColor.r + 80);

    // Exclude text so the drag reaches the Form object below it.
    await setSelectableType(page, 'Text', false);
    const formBox = await form.boundingBox();
    expect(formBox).toBeTruthy();
    let beforeRevision = await revision(page);
    await page.mouse.move(formBox!.x + formBox!.width / 2, formBox!.y + formBox!.height / 2);
    await page.mouse.down();
    // Clear the intentional 3 px drag slop; sub-threshold movement is a click
    // and must not create a journal entry.
    await page.mouse.move(formBox!.x + formBox!.width / 2 + 8, formBox!.y + formBox!.height / 2 + 8);
    await page.mouse.up();
    await waitForNextRevision(page, beforeRevision);
    await form.dblclick();
    const formLayer = page.locator('.oo-pdf-layer-item').filter({ hasText: 'PDF object: Group' }).first();
    await expect(formLayer).toBeVisible();
    await openPropertySection(formLayer, 'Appearance');
    const slider = formLayer.getByLabel('Opacity');
    await expect(slider).toBeVisible();
    beforeRevision = await revision(page);
    const originalOpacity = await slider.inputValue();
    const untouchedBox = await slider.boundingBox();
    if (!untouchedBox) throw new Error('Opacity slider has no bounds.');
    await page.mouse.move(untouchedBox.x + untouchedBox.width - 4, untouchedBox.y + untouchedBox.height / 2);
    await page.mouse.down();
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await page.waitForTimeout(250);
    expect(await revision(page)).toBe(beforeRevision);
    await form.dblclick();
    const untouchedLayer = page.locator('.oo-pdf-layer-item').filter({ hasText: 'PDF object: Group' }).first();
    const untouchedSlider = untouchedLayer.getByLabel('Opacity');
    await expect(untouchedSlider).toHaveValue(originalOpacity);
    await untouchedSlider.focus();
    await untouchedSlider.press('ArrowLeft');
    await waitForNextRevision(page, beforeRevision);
    expect(await revision(page)).toBe(beforeRevision + 1);
    await expect(untouchedSlider).toBeFocused();
    await untouchedSlider.press('ArrowLeft');
    await waitForNextRevision(page, beforeRevision + 1);
    expect(await revision(page)).toBe(beforeRevision + 2);
    await expect(untouchedSlider).toBeFocused();
    let undoRevision = await revision(page);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await waitForNextRevision(page, undoRevision);
    undoRevision = await revision(page);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await waitForNextRevision(page, undoRevision);
    await form.dblclick();
    const restoredFormLayer = page.locator('.oo-pdf-layer-item').filter({ hasText: 'PDF object: Group' }).first();
    const restoredSlider = restoredFormLayer.getByLabel('Opacity');
    await expect(restoredSlider).toHaveValue(originalOpacity);
    beforeRevision = await revision(page);
    const sliderBox = await restoredSlider.boundingBox();
    if (!sliderBox) throw new Error('Opacity slider has no bounds.');
    await page.mouse.move(sliderBox.x + sliderBox.width * 0.9, sliderBox.y + sliderBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(sliderBox.x + sliderBox.width * 0.35, sliderBox.y + sliderBox.height / 2, { steps: 4 });
    await expect(restoredSlider).not.toHaveValue(originalOpacity);
    await page.waitForTimeout(300);
    expect(await revision(page)).toBe(beforeRevision);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await page.waitForTimeout(300);
    const cancelledRevision = await revision(page);
    const cancellationTransaction = await page.evaluate(() => (window as any).__fernworkPdfSession?.transactionLog?.at(-1) || null);
    expect(cancelledRevision, JSON.stringify(cancellationTransaction)).toBe(beforeRevision);
    const cancelledExport = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'form-object-opacity-cancelled',
    );
    expect(validatePdfWithExternalReaders(cancelledExport.path).length).toBeGreaterThan(0);
    expect(await revision(page)).toBe(beforeRevision);
    await uploadPdf(page, cancelledExport.path);
    await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
    await selectAllObjects(page);
    // As above, text stays unselectable so it cannot cover the Form object.
    await setSelectableType(page, 'Text', false);
    const cancelledReopenedForm = page.locator('.oo-pdf-native-object[data-object-type="form"]').first();
    await expect(cancelledReopenedForm).toBeVisible({ timeout: 30_000 });
    await cancelledReopenedForm.dblclick();
    const cancelledReopenedLayer = page.locator('.oo-pdf-layer-item').filter({ hasText: 'PDF object: Group' }).first();
    await expect(cancelledReopenedLayer.getByLabel('Opacity')).toHaveValue(originalOpacity);
    await clickDocTab(page.locator('.oo-pdf-doc-tab').first());
    await selectAllObjects(page);
    // As above, text stays unselectable so it cannot cover the Form object.
    await setSelectableType(page, 'Text', false);
    await form.dblclick();
    const reopenedFormLayer = page.locator('.oo-pdf-layer-item').filter({ hasText: 'PDF object: Group' }).first();
    const reopenedSlider = reopenedFormLayer.getByLabel('Opacity');
    await expect(reopenedSlider).toHaveValue(originalOpacity);
    await reopenedSlider.scrollIntoViewIfNeeded();
    await expect(reopenedSlider).toBeInViewport();
    const reopenedBox = await reopenedSlider.boundingBox();
    if (!reopenedBox) throw new Error('Reopened opacity slider has no bounds.');
    await reopenedSlider.evaluate((node: HTMLInputElement) => {
      const audit: Array<{ type: string; value: string; pointerId: number | null }> = [];
      for (const type of ['pointerdown', 'pointermove', 'input', 'change']) node.addEventListener(type, event => {
        audit.push({ type, value: node.value, pointerId: 'pointerId' in event ? (event as PointerEvent).pointerId : null });
      });
      (window as any).__formOpacityPointerAudit = audit;
    });
    const start = { x: reopenedBox.x + reopenedBox.width - 4, y: reopenedBox.y + reopenedBox.height / 2 };
    expect(await reopenedSlider.evaluate((node, point) => {
      const hit = document.elementFromPoint(point.x, point.y);
      return hit === node || !!hit && node.contains(hit);
    }, start), 'opacity thumb is the top pointer hit').toBe(true);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(reopenedBox.x + reopenedBox.width * 0.45, reopenedBox.y + reopenedBox.height / 2, { steps: 4 });
    await testInfo.attach('form-opacity-pointer-events', { contentType: 'application/json', body: JSON.stringify(
      await page.evaluate(() => (window as any).__formOpacityPointerAudit || []), null, 2) });
    await expect(reopenedSlider).not.toHaveValue(originalOpacity);
    await reopenedSlider.dispatchEvent('pointercancel', { pointerId: 1, pointerType: 'mouse', isPrimary: true });
    await page.mouse.up();
    await page.waitForTimeout(300);
    expect(await revision(page)).toBe(beforeRevision);
    await expect(reopenedSlider).toHaveValue(originalOpacity);
    // Start one real, new gesture after cancellation. A midpoint click followed
    // by synthetic fill creates two racing commits and does not model a drag.
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(reopenedBox.x + reopenedBox.width * .32, start.y, { steps: 6 });
    const requestedFormOpacity = Number(await reopenedSlider.inputValue());
    expect(requestedFormOpacity).toBeGreaterThan(.25);
    expect(requestedFormOpacity).toBeLessThan(.45);
    await page.mouse.up();
    await waitForNextRevision(page, beforeRevision);
    await expect(page.getByRole('status').filter({ hasText: /Applying .*change/ })).toHaveCount(0, { timeout: 30_000 });
    const exported = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'form-object-opacity',
    );
    writeFileSync(join(OUT_DIR, 'form-object-opacity.pdf'), exported.bytes);
    // Native serialization owns resource names. Verify the actually referenced
    // alpha pair rather than the removed JavaScript writer's marker spelling.
    const savedPdf = await PDFDocument.load(exported.bytes);
    const savedPage = savedPdf.getPage(0);
    const graphicsStates = savedPage.node.Resources()?.lookup(PDFName.of('ExtGState'), PDFDict);
    expect(graphicsStates).toBeTruthy();
    const fadedNames = graphicsStates!.entries().filter(([, ref]) => {
      const state = savedPdf.context.lookup(ref, PDFDict);
      const fill = state.lookup(PDFName.of('ca'), PDFNumber).asNumber();
      const stroke = state.lookup(PDFName.of('CA'), PDFNumber).asNumber();
      return Math.abs(fill - requestedFormOpacity) < 1e-6 &&
        Math.abs(stroke - requestedFormOpacity) < 1e-6;
    }).map(([name]) => name.toString());
    expect(fadedNames.length).toBeGreaterThan(0);
    const contents = savedPage.node.Contents();
    const streams = contents instanceof PDFArray ? contents.asArray() : [contents];
    const contentSource = streams.map(ref => {
      const stream = savedPdf.context.lookup(ref);
      if (!(stream instanceof PDFRawStream)) throw new Error('Expected the exported page content stream.');
      return Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1');
    }).join('\n');
    expect(fadedNames.some(name => contentSource.includes(`${name} gs`))).toBe(true);
    expect(contentSource).not.toContain('/FWOpacity');
    expect((await validatePdfWithQpdfWasm(exported.bytes)).pageCount).toBe(1);
    expect(validatePdfWithExternalReaders(exported.path).length).toBeGreaterThan(0);
    const fadedColor = await canvasMeanColor(page, form);
    expect(fadedColor.r).toBeGreaterThan(beforeColor.r + 70);
    expect(fadedColor.g).toBeGreaterThan(beforeColor.g + 45);
    await page.locator('.oo-pdf-sheet').first().screenshot({
      path: join(OUT_DIR, 'form-opacity-live.png'),
    });

    undoRevision = await revision(page);
    await page.getByRole('button', { name: 'Undo' }).click();
    await waitForNextRevision(page, undoRevision);
    // A numeric RGB tuple is also returned by the still-faded previous frame.
    // Wait for both the native history commit and its restored raster.
    await expect.poll(async () => {
      const color = await canvasMeanColor(page, form);
      return color.b - color.r;
    }, { timeout: 30_000 }).toBeGreaterThan(70);
    const undoColor = await canvasMeanColor(page, form);
    expect(undoColor.b - undoColor.r).toBeGreaterThan(70);
    const redoRevision = await revision(page);
    await page.getByRole('button', { name: 'Redo' }).click();
    await waitForNextRevision(page, redoRevision);
    await expect.poll(async () => (await canvasMeanColor(page, form)).r, { timeout: 30_000 })
      .toBeGreaterThan(beforeColor.r + 70);

    await uploadPdf(page, exported.path);
    await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
    await selectAllObjects(page);
    const reopened = page.locator('.oo-pdf-native-object[data-object-type="form"]').first();
    await expect(reopened).toBeVisible({ timeout: 30_000 });
    const reopenedColor = await canvasMeanColor(page, reopened);
    expect(Math.abs(reopenedColor.r - fadedColor.r)).toBeLessThan(20);
    expect(Math.abs(reopenedColor.b - fadedColor.b)).toBeLessThan(20);
    await page.locator('.oo-pdf-sheet').first().screenshot({
      path: join(OUT_DIR, 'form-opacity-reopened.png'),
    });
  });

  test('keeps native annotation geometry and alpha canonical on a rotated page', async ({ page }, testInfo) => {
    // The gestures use fixed page offsets down to y = 530; keep them above the
    // canvas toolbar that floats over the bottom of the page area.
    await page.setViewportSize({ width: 1280, height: 1000 });
    const fixture = testInfo.outputPath('rotated-annotation-operations.pdf');
    await createMixedObjectFixture(fixture, 90);
    await resetAndOpen(page, fixture);
    const surface = page.locator('.oo-pdf-page-surface').first();
    const box = await surface.boundingBox();
    expect(box).toBeTruthy();
    await selectPdfTool(page, 'Ellipse');
    await setBarOpacity(page, 'Ellipse', 0.42);
    let beforeRevision = await revision(page);
    await page.mouse.move(box!.x + 340, box!.y + 210);
    await page.mouse.down();
    await page.mouse.move(box!.x + 475, box!.y + 300, { steps: 8 });
    await page.mouse.up();
    await waitForNextRevision(page, beforeRevision);
    await selectAllObjects(page);
    const ellipse = page.locator('.oo-pdf-object.type-ellipse').first();
    await expect(ellipse).toBeVisible();
    const beforeMove = await ellipse.boundingBox();
    expect(beforeMove).toBeTruthy();
    beforeRevision = await revision(page);
    await page.mouse.move(beforeMove!.x + beforeMove!.width / 2, beforeMove!.y + beforeMove!.height / 2);
    await page.mouse.down();
    await page.mouse.move(beforeMove!.x + beforeMove!.width / 2 - 72, beforeMove!.y + beforeMove!.height / 2 + 48, { steps: 8 });
    await page.mouse.up();
    await waitForNextRevision(page, beforeRevision);
    const afterMove = await ellipse.boundingBox();
    expect(afterMove!.x).toBeLessThan(beforeMove!.x - 50);
    expect(afterMove!.y).toBeGreaterThan(beforeMove!.y + 30);

    const toolbar = page.locator('.oo-pdf-topbar, .oo-pdf-toolbar');
    const addRotatedMarkup = async (
      toolName: string,
      start: [number, number],
      end: [number, number],
      opacity: string,
    ) => {
      await selectPdfTool(page, toolName);
      await setBarOpacity(page, toolName, Number(opacity));
      const before = await revision(page);
      await page.mouse.move(box!.x + start[0], box!.y + start[1]);
      await page.mouse.down();
      await page.mouse.move(box!.x + end[0], box!.y + end[1], { steps: 8 });
      await page.mouse.up();
      await waitForNextRevision(page, before);
    };
    await addRotatedMarkup('Arrow', [110, 350], [290, 420], '0.36');
    await addRotatedMarkup('Draw', [350, 350], [505, 425], '0.31');
    await addRotatedMarkup('Highlight', [145, 475], [375, 530], '0.27');
    await selectAllObjects(toolbar);
    const arrowBox = await page.locator('.oo-pdf-object.type-arrow').first().boundingBox();
    const inkBox = await page.locator('.oo-pdf-object.type-draw').first().boundingBox();
    const highlightBox = await page.locator('.oo-pdf-object.type-highlight').first().boundingBox();
    expect(arrowBox).toBeTruthy();
    expect(inkBox).toBeTruthy();
    expect(highlightBox).toBeTruthy();

    const exported = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'rotated-native-annotation',
    );
    const alphas = await pdfGraphicsStateAlphas(exported.bytes);
    for (const expectedAlpha of [0.42, 0.36, 0.31, 0.27]) {
      expect(alphas.some(alpha => Math.abs(alpha - expectedAlpha) < 0.02)).toBe(true);
    }
    await uploadPdf(page, exported.path);
    await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
    await selectAllObjects(page);
    const reopened = page.locator('.oo-pdf-object.type-ellipse').first();
    await expect(reopened).toBeVisible({ timeout: 30_000 });
    const reopenedBox = await reopened.boundingBox();
    expect(Math.abs(reopenedBox!.x - afterMove!.x)).toBeLessThan(12);
    expect(Math.abs(reopenedBox!.y - afterMove!.y)).toBeLessThan(12);
    expect(Math.abs(reopenedBox!.width - afterMove!.width)).toBeLessThan(12);
    expect(Math.abs(reopenedBox!.height - afterMove!.height)).toBeLessThan(12);
    for (const [selector, expected] of [
      ['.oo-pdf-object.type-arrow', arrowBox],
      ['.oo-pdf-object.type-draw', inkBox],
      ['.oo-pdf-object.type-highlight', highlightBox],
    ] as const) {
      const candidate = page.locator(selector).first();
      await expect(candidate).toBeVisible();
      const candidateBox = await candidate.boundingBox();
      expect(Math.abs(candidateBox!.x - expected!.x)).toBeLessThan(12);
      expect(Math.abs(candidateBox!.y - expected!.y)).toBeLessThan(12);
      expect(Math.abs(candidateBox!.width - expected!.width)).toBeLessThan(12);
      expect(Math.abs(candidateBox!.height - expected!.height)).toBeLessThan(12);
    }
  });

  test('keeps native geometry canonical with an offset MediaBox and CropBox', async ({ page }, testInfo) => {
    const fixture = testInfo.outputPath('offset-media-box.pdf');
    await createOffsetMediaBoxFixture(fixture);
    await resetAndOpen(page, fixture);
    const sourceText = page.locator('.oo-pdf-textbox[data-source-text*="OFFSET MEDIA BOX"]').first();
    await expect(sourceText).toBeVisible({ timeout: 30_000 });
    const sourceTextBefore = await sourceText.boundingBox();
    expect(sourceTextBefore).toBeTruthy();
    let before = await revision(page);
    await page.mouse.move(sourceTextBefore!.x + sourceTextBefore!.width / 2, sourceTextBefore!.y + sourceTextBefore!.height / 2);
    await page.mouse.down();
    await page.mouse.move(sourceTextBefore!.x + sourceTextBefore!.width / 2 + 62, sourceTextBefore!.y + sourceTextBefore!.height / 2 + 44, { steps: 8 });
    await page.mouse.up();
    await waitForNextRevision(page, before);
    const sourceTextMoved = await sourceText.boundingBox();
    expect(sourceTextMoved!.x).toBeGreaterThan(sourceTextBefore!.x + 45);
    expect(sourceTextMoved!.y).toBeGreaterThan(sourceTextBefore!.y + 30);

    const surface = page.locator('.oo-pdf-page-surface').first();
    const box = await surface.boundingBox();
    expect(box).toBeTruthy();
    await selectPdfTool(page, 'Rect');
    await setBarOpacity(page, 'Rect', 0.48);
    before = await revision(page);
    await page.mouse.move(box!.x + 260, box!.y + 300);
    await page.mouse.down();
    await page.mouse.move(box!.x + 410, box!.y + 380, { steps: 8 });
    await page.mouse.up();
    await waitForNextRevision(page, before);
    await selectAllObjects(page);
    const rectangle = page.locator('.oo-pdf-object.type-rect').first();
    await expect(rectangle).toBeVisible();
    const expected = await rectangle.boundingBox();
    expect(expected).toBeTruthy();
    // Creating the rectangle opens the inspector, which re-centres the page.
    // Measure the moved text in that same layout before comparing on reopen.
    const sourceTextInFinalLayout = await sourceText.boundingBox();
    expect(sourceTextInFinalLayout).toBeTruthy();

    const exported = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'offset-media-box-annotation',
    );
    expect((await pdfGraphicsStateAlphas(exported.bytes)).some(alpha => Math.abs(alpha - 0.48) < 0.02)).toBe(true);
    await uploadPdf(page, exported.path);
    await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
    await selectAllObjects(page);
    const reopened = page.locator('.oo-pdf-object.type-rect').first();
    await expect(reopened).toBeVisible({ timeout: 30_000 });
    const reopenedBox = await reopened.boundingBox();
    expect(Math.abs(reopenedBox!.x - expected!.x)).toBeLessThan(12);
    expect(Math.abs(reopenedBox!.y - expected!.y)).toBeLessThan(12);
    expect(Math.abs(reopenedBox!.width - expected!.width)).toBeLessThan(12);
    expect(Math.abs(reopenedBox!.height - expected!.height)).toBeLessThan(12);
    const reopenedSourceText = page.locator('.oo-pdf-textbox[data-source-text*="OFFSET MEDIA BOX"]').first();
    await expect(reopenedSourceText).toBeVisible();
    const reopenedSourceTextBox = await reopenedSourceText.boundingBox();
    expect(Math.abs(reopenedSourceTextBox!.x - sourceTextInFinalLayout!.x)).toBeLessThan(12);
    expect(Math.abs(reopenedSourceTextBox!.y - sourceTextInFinalLayout!.y)).toBeLessThan(12);
  });

  test('rotates source text, image and vector as native PDF matrices and survives reopen', async ({ page }, testInfo) => {
    const fixture = testInfo.outputPath('rotation-operations.pdf');
    // Keep the full logical text box inside the CropBox after a clockwise
    // centre rotation. PDF.js omits an edge glyph when its logical box clips,
    // even though Poppler still extracts that glyph from the content stream.
    await createMixedObjectFixture(fixture, 0, 650);
    await resetAndOpen(page, fixture);

    const text = page.locator('.oo-pdf-textbox[data-source-text*="MATRIX EDIT TEXT"]').first();
    const image = page.locator('.oo-pdf-imagebox').first();
    const vectorCandidate = page.locator('.oo-pdf-native-object[data-object-type="path"]').first();
    await expect(text).toBeVisible({ timeout: 30_000 });
    await expect(image).toBeVisible();
    await expect(vectorCandidate).toBeVisible();
    const vectorSourceId = await vectorCandidate.getAttribute('data-source-id');
    expect(vectorSourceId).toBeTruthy();
    const vector = page.locator(
      `.oo-pdf-native-object[data-object-type="path"][data-source-id=${JSON.stringify(vectorSourceId)}]`,
    );
    const textBefore = await text.boundingBox();
    const imageBefore = await image.boundingBox();
    const vectorBefore = await vector.boundingBox();

    await text.click();
    // Selecting opens Properties by itself; make sure it shows.
    await openLayers(page, 'Properties');
    const textLayer = page.locator('.oo-pdf-layer-item').filter({ hasText: 'Text: MATRIX EDIT TEXT' }).first();
    await expect(textLayer).toBeVisible();
    let beforeRevision = await revision(page);
    await textLayer.getByRole('button', { name: 'Rotate right' }).click();
    await waitForNextRevision(page, beforeRevision);
    const textRotated = await text.boundingBox();
    expect(textRotated!.height).toBeGreaterThan(textRotated!.width * 2);

    // Detected images and paths become editable layers on their first native
    // transform, just like PDF-XChange's object-selection workflow.
    await image.click();
    beforeRevision = await revision(page);
    await resizeFromSouthEast(page, image, 10, 8);
    await waitForNextRevision(page, beforeRevision);
    await image.dblclick();
    const imageLayer = page.locator('.oo-pdf-layer-item').filter({ hasText: 'Image region' }).first();
    await expect(imageLayer).toBeVisible();
    beforeRevision = await revision(page);
    await imageLayer.getByRole('button', { name: 'Rotate right' }).click();
    await waitForNextRevision(page, beforeRevision);
    const imageRotated = await image.boundingBox();
    expect(imageRotated!.height).toBeGreaterThan(imageRotated!.width);

    await vector.focus();
    await expect(vector).toHaveClass(/is-selected/);
    beforeRevision = await revision(page);
    await resizeFromSouthEast(page, vector, 10, 8);
    await waitForNextRevision(page, beforeRevision);
    // Double-clicking a path now opens its point editor; its properties show
    // in the Properties panel of the selection.
    await expect(vector).toHaveClass(/is-selected/);
    await openLayers(page, 'Properties');
    const vectorLayer = page.locator('.oo-pdf-layer-item').filter({ hasText: 'PDF object: Path' }).first();
    await expect(vectorLayer).toBeVisible();
    beforeRevision = await revision(page);
    await vectorLayer.getByRole('button', { name: 'Rotate right' }).click();
    await waitForNextRevision(page, beforeRevision);
    const vectorRotated = await vector.boundingBox();
    expect(vectorRotated!.height).toBeGreaterThan(vectorRotated!.width);

    await page.getByRole('button', { name: 'Undo' }).click();
    await expect.poll(async () => (await vector.boundingBox())?.width || 0, { timeout: 30_000 })
      .toBeGreaterThan(vectorRotated!.width * 1.4);
    await page.getByRole('button', { name: 'Redo' }).click();
    await expect.poll(async () => (await vector.boundingBox())?.height || 0, { timeout: 30_000 })
      .toBeGreaterThan(vectorRotated!.width);

    await page.locator('.oo-pdf-sheet').first().screenshot({
      path: join(OUT_DIR, 'native-rotations-after.png'),
    });
    const exported = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'native-rotation-operation-matrix',
    );
    writeFileSync(join(OUT_DIR, 'native-rotation-operation-matrix.pdf'), exported.bytes);
    const transform = await pdfTextTransform(exported.bytes, 'MATRIX EDIT TEXT');
    expect(transform).toBeTruthy();
    const angle = Math.atan2(transform[1], transform[0]) * 180 / Math.PI;
    expect(Math.abs(angle)).toBeGreaterThan(89);
    expect(Math.abs(angle)).toBeLessThan(91);

    await uploadPdf(page, exported.path);
    await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
    await selectAllObjects(page);
    const reopenedText = page.locator('.oo-pdf-textbox[data-source-text*="MATRIX EDIT TEXT"]').first();
    const reopenedImage = page.locator('.oo-pdf-imagebox').first();
    const reopenedVector = page.locator('.oo-pdf-native-object[data-object-type="path"]').first();
    await expect(reopenedText).toBeVisible({ timeout: 30_000 });
    await expect(reopenedImage).toBeVisible();
    await expect(reopenedVector).toBeVisible();
    const reopenedTextBox = await reopenedText.boundingBox();
    const reopenedImageBox = await reopenedImage.boundingBox();
    const reopenedVectorBox = await reopenedVector.boundingBox();
    expect(reopenedTextBox!.height).toBeGreaterThan(reopenedTextBox!.width * 2);
    expect(reopenedImageBox!.height).toBeGreaterThan(reopenedImageBox!.width);
    expect(reopenedVectorBox!.height).toBeGreaterThan(reopenedVectorBox!.width);
    expect(reopenedImageBox!.height).toBeGreaterThan(imageBefore!.width * 0.8);
    expect(reopenedVectorBox!.height).toBeGreaterThan(vectorBefore!.width * 0.8);
    expect(reopenedTextBox!.height).toBeGreaterThan(textBefore!.width * 0.8);
    await page.locator('.oo-pdf-sheet').first().screenshot({
      path: join(OUT_DIR, 'native-rotations-reopened.png'),
    });
  });

  test('uses oriented text and image hit geometry instead of their axis-aligned bounds', async ({ page }, testInfo) => {
    const fixture = testInfo.outputPath('affine-hit-geometry.pdf');
    await createAffineHitFixture(fixture);
    await resetAndOpen(page, fixture);

    const text = page.locator('.oo-pdf-textbox[data-source-text*="ROTATED HIT TARGET"]').first();
    const image = page.locator('.oo-pdf-imagebox').first();
    await expect(text).toHaveClass(/has-oriented-hit-surface/, { timeout: 30_000 });
    await expect(image).toHaveClass(/has-quad-hit-surface/);

    const textHit = await text.evaluate(node => {
      const parent = (node as HTMLElement).getBoundingClientRect();
      const surface = node.querySelector('.oo-pdf-oriented-hit-surface') as HTMLElement;
      const hit = surface.getBoundingClientRect();
      const corners = [
        { x: parent.left + 2, y: parent.top + 2 },
        { x: parent.right - 2, y: parent.top + 2 },
        { x: parent.right - 2, y: parent.bottom - 2 },
        { x: parent.left + 2, y: parent.bottom - 2 },
      ];
      const outside = corners.find(point => document.elementFromPoint(point.x, point.y)?.closest('.oo-pdf-textbox') !== node);
      return {
        outside,
        inside: { x: hit.left + hit.width / 2, y: hit.top + hit.height / 2 },
      };
    });
    expect(textHit.outside).toBeTruthy();
    await page.mouse.click(textHit.outside!.x, textHit.outside!.y);
    await expect(text).not.toHaveClass(/is-selected/);
    await page.mouse.click(textHit.inside.x, textHit.inside.y);
    await expect(text).toHaveClass(/is-selected/);

    await image.scrollIntoViewIfNeeded();
    const imageHit = await image.evaluate(node => {
      const parent = (node as HTMLElement).getBoundingClientRect();
      const polygon = node.querySelector('.oo-pdf-quad-hit-surface polygon') as SVGPolygonElement;
      const matrix = polygon.getScreenCTM()!;
      const screenPoints = Array.from(polygon.points).map(point => ({
        x: matrix.a * point.x + matrix.c * point.y + matrix.e,
        y: matrix.b * point.x + matrix.d * point.y + matrix.f,
      }));
      const corners = [
        { x: parent.left + 2, y: parent.top + 2 },
        { x: parent.right - 2, y: parent.top + 2 },
        { x: parent.right - 2, y: parent.bottom - 2 },
        { x: parent.left + 2, y: parent.bottom - 2 },
      ];
      const distanceToSegment = (point: { x: number; y: number }, start: { x: number; y: number }, end: { x: number; y: number }) => {
        const dx = end.x - start.x;
        const dy = end.y - start.y;
        const lengthSquared = dx * dx + dy * dy;
        const ratio = lengthSquared
          ? Math.max(0, Math.min(1, ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared))
          : 0;
        return Math.hypot(point.x - (start.x + ratio * dx), point.y - (start.y + ratio * dy));
      };
      const distanceToPolygon = (point: { x: number; y: number }) => Math.min(...screenPoints.map((start, index) => (
        distanceToSegment(point, start, screenPoints[(index + 1) % screenPoints.length])
      )));
      const outsideCandidates = corners.filter(point => document.elementFromPoint(point.x, point.y)?.closest('.oo-pdf-imagebox') !== node);
      const outside = outsideCandidates.sort((left, right) => distanceToPolygon(right) - distanceToPolygon(left))[0];
      return {
        outside,
        outsideDistance: outside ? distanceToPolygon(outside) : 0,
        inside: {
          x: screenPoints.reduce((sum, point) => sum + point.x, 0) / screenPoints.length,
          y: screenPoints.reduce((sum, point) => sum + point.y, 0) / screenPoints.length,
        },
        screenPoints,
      };
    });
    expect(imageHit.outside).toBeTruthy();
    await page.mouse.click(imageHit.outside!.x, imageHit.outside!.y);
    await expect(image).not.toHaveClass(/is-selected/);
    // A right-to-left marquee uses intersection semantics. It may overlap the
    // image's AABB corner, but not select unless it touches the true quad.
    const marqueeRadius = Math.max(2, Math.min(8, imageHit.outsideDistance / 3));
    const surface = page.locator('.oo-pdf-page-surface').first();
    await surface.dispatchEvent('pointerdown', {
      pointerId: 731,
      pointerType: 'mouse',
      isPrimary: true,
      buttons: 1,
      clientX: imageHit.outside!.x + marqueeRadius,
      clientY: imageHit.outside!.y + marqueeRadius,
    });
    await surface.dispatchEvent('pointermove', {
      pointerId: 731,
      pointerType: 'mouse',
      isPrimary: true,
      buttons: 1,
      clientX: imageHit.outside!.x - marqueeRadius,
      clientY: imageHit.outside!.y - marqueeRadius,
    });
    await surface.dispatchEvent('pointerup', {
      pointerId: 731,
      pointerType: 'mouse',
      isPrimary: true,
      buttons: 0,
      clientX: imageHit.outside!.x - marqueeRadius,
      clientY: imageHit.outside!.y - marqueeRadius,
    });
    await expect(image).not.toHaveClass(/is-selected/);
    await page.mouse.click(imageHit.inside.x, imageHit.inside.y);
    await expect(image).toHaveClass(/is-selected/);

    const handles = await image.locator('.oo-pdf-resize').evaluateAll(nodes => nodes.map(node => {
      const rect = (node as HTMLElement).getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    }));
    expect(handles).toHaveLength(4);
    for (const point of imageHit.screenPoints) {
      expect(Math.min(...handles.map(handle => Math.hypot(handle.x - point.x, handle.y - point.y)))).toBeLessThan(4);
    }

    const preview = image.locator('canvas.oo-pdf-image-preview');
    await expect(preview).toHaveCount(0);

    const resizeAnchor = handles[0];
    const resizeCorner = handles[2];
    const diagonalBefore = Math.hypot(
      resizeCorner.x - resizeAnchor.x,
      resizeCorner.y - resizeAnchor.y,
    );
    const revisionBeforeResize = await revision(page);
    await page.mouse.move(resizeCorner.x, resizeCorner.y);
    await page.mouse.down();
    await page.mouse.move(
      resizeCorner.x + (resizeCorner.x - resizeAnchor.x) * 0.25,
      resizeCorner.y + (resizeCorner.y - resizeAnchor.y) * 0.25,
      { steps: 8 },
    );
    await expect(preview).toBeVisible();
    const previewStyle = await preview.evaluate((node: HTMLCanvasElement) => {
      const style = getComputedStyle(node);
      return {
        display: style.display,
        transform: style.transform,
        bitmapWidth: node.width,
        bitmapHeight: node.height,
      };
    });
    expect(previewStyle.display).toBe('block');
    expect(previewStyle.bitmapWidth).toBeGreaterThan(0);
    expect(previewStyle.bitmapHeight).toBeGreaterThan(0);
    expect(previewStyle.bitmapWidth).toBeLessThanOrEqual(512);
    expect(previewStyle.bitmapHeight).toBeLessThanOrEqual(512);
    expect(previewStyle.transform).not.toBe('none');
    await expect(preview).not.toHaveCSS('transform', 'none');
    await page.mouse.up();
    await waitForNextRevision(page, revisionBeforeResize);
    await expect(preview).toHaveCount(0);
    const resizedHandles = await image.locator('.oo-pdf-resize').evaluateAll(nodes => nodes.map(node => {
      const rect = (node as HTMLElement).getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    }));
    expect(Math.hypot(
      resizedHandles[0].x - resizeAnchor.x,
      resizedHandles[0].y - resizeAnchor.y,
    )).toBeLessThan(4);
    const diagonalAfterResize = Math.hypot(
      resizedHandles[2].x - resizedHandles[0].x,
      resizedHandles[2].y - resizedHandles[0].y,
    );
    expect(diagonalAfterResize).toBeGreaterThan(diagonalBefore * 1.18);

    const leftBefore = await image.evaluate(node => parseFloat((node as HTMLElement).style.left));
    const movePoint = await image.locator('.oo-pdf-quad-hit-surface polygon').evaluate(polygon => {
      const points = Array.from((polygon as SVGPolygonElement).points);
      const matrix = (polygon as SVGPolygonElement).getScreenCTM()!;
      const screen = points.map(point => ({
        x: matrix.a * point.x + matrix.c * point.y + matrix.e,
        y: matrix.b * point.x + matrix.d * point.y + matrix.f,
      }));
      return {
        x: screen.reduce((sum, point) => sum + point.x, 0) / screen.length,
        y: screen.reduce((sum, point) => sum + point.y, 0) / screen.length,
      };
    });
    const beforeRevision = await revision(page);
    await page.mouse.move(movePoint.x, movePoint.y);
    await page.mouse.down();
    await page.mouse.move(movePoint.x + 36, movePoint.y + 16, { steps: 8 });
    await page.mouse.up();
    await waitForNextRevision(page, beforeRevision);
    await expect(preview).toHaveCount(0);
    await expect.poll(() => image.evaluate(node => parseFloat((node as HTMLElement).style.left)))
      .toBeGreaterThan(leftBefore + 25);

    const exported = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'affine-hit-resize-move',
    );
    await uploadPdf(page, exported.path);
    await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
    await selectAllObjects(page);
    const reopenedImage = page.locator('.oo-pdf-imagebox').first();
    await expect(reopenedImage).toHaveClass(/has-quad-hit-surface/, { timeout: 30_000 });
    const reopenedDiagonal = await reopenedImage.locator('.oo-pdf-quad-hit-surface polygon').evaluate(polygon => {
      const points = Array.from((polygon as SVGPolygonElement).points);
      const matrix = (polygon as SVGPolygonElement).getScreenCTM()!;
      const screen = points.map(point => ({
        x: matrix.a * point.x + matrix.c * point.y + matrix.e,
        y: matrix.b * point.x + matrix.d * point.y + matrix.f,
      }));
      return Math.hypot(screen[2].x - screen[0].x, screen[2].y - screen[0].y);
    });
    expect(reopenedDiagonal).toBeGreaterThan(diagonalBefore * 1.18);
  });
});
