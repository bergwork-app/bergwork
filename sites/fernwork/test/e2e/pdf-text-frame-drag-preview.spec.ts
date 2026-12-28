import { expect, test, type Locator, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

import { openPdfTools, uploadPdf, selectAllObjects, rotatePage } from './util';
import { compareCompositionPng, compareScaleAwareCompositionPng } from '../helpers/drag-composition-pixels';

const TEXT = 'ALPHA BAND ONE\nALPHA BAND TWO\nALPHA BAND THREE';
const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));

async function makeFixture(path: string, overflow: 'visible' | 'clip' = 'visible', upperPaint = false) {
  const generated = JSON.parse(execFileSync(process.execPath,
    ['test/helpers/create-rich-overflow-drag-fixture.mjs', path, overflow, ...(upperPaint ? ['upper-paint'] : [])], { encoding: 'utf8' }));
  expect(generated.text).toBe(TEXT);
  expect(generated.overflow).toBe(overflow);
  expect(generated.upperPaint).toBe(upperPaint);
}

async function openFixture(page: Page, path: string) {
  // Keep the whole page visible so a held screenshot never pans the viewport.
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  await selectAllObjects(page);
  const frame = page.locator('.oo-pdf-textbox[data-source-text*="ALPHA BAND THREE"]');
  await expect(frame).toHaveCount(1);
  await frame.click();
  return frame;
}

async function waitRevision(page: Page, before: number) {
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(before + 1);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);
}

const quietPdfCaptureCss = `
  .oo-pdf-page-surface .oo-pdf-textbox,
  .oo-pdf-page-surface .oo-pdf-native-path-hit,
  .oo-pdf-page-surface .oo-pdf-imagebox,
  .oo-pdf-page-surface .oo-pdf-object,
  .oo-pdf-hit-cycle-hint,
  .oo-pdf-drag-preview-status { visibility: hidden !important; }
`;

async function pageCanvasAtCssSize(surface: Locator): Promise<Buffer> {
  await expect.poll(() => surface.evaluate(node => {
    const canvas = node.querySelector('canvas.oo-pdf-page-canvas') as HTMLCanvasElement | null;
    return !!canvas?.width && !!canvas.height &&
      canvas.dataset.renderRevision === String((window as any).__fernworkPdfSession?.revision ?? -1);
  }), { timeout: 30_000 }).toBe(true);
  const dataUrl = await surface.evaluate(node => {
    const canvas = node.querySelector('canvas.oo-pdf-page-canvas') as HTMLCanvasElement | null;
    if (!canvas || !canvas.width || !canvas.height) throw new Error('Native page canvas is not painted');
    const surfaceRect = node.getBoundingClientRect();
    const canvasRect = canvas.getBoundingClientRect();
    const display = document.createElement('canvas');
    display.width = Math.round(surfaceRect.width);
    display.height = Math.round(surfaceRect.height);
    const context = display.getContext('2d');
    if (!context) throw new Error('Cannot read native page canvas');
    context.drawImage(canvas, canvasRect.left - surfaceRect.left,
      canvasRect.top - surfaceRect.top, canvasRect.width, canvasRect.height);
    return display.toDataURL('image/png');
  });
  return Buffer.from(dataUrl.split(',')[1], 'base64');
}

const heldPagePixels = (surface: Locator) => surface.screenshot({ scale: 'css', style: quietPdfCaptureCss });

type CompositionWindow = { x: number; y: number; width: number; height: number };
type CompositionEvidence = {
  source: CompositionWindow;
  destination: CompositionWindow;
  bands: number;
  maxAlpha: number;
  alphaPixels: number;
  cleanedSourcePixels: number;
  upperTargetPixels: number;
  spriteOffset: { x: number; y: number };
};

function pdfZone(window: CompositionWindow, pageHeight: number) {
  return { x: window.x, y: pageHeight - window.y - window.height,
    width: window.width, height: window.height };
}

function assertHeldMatchesExport(actual: Buffer, expected: Buffer, before: Buffer,
  evidence: CompositionEvidence, outputPath: string) {
  const { width, height } = (() => {
    // The page canvas and held surface are captured at the same CSS size.
    const png = actual;
    return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
  })();
  const regions = [
    { name: 'source', bounds: pdfZone(evidence.source, height) },
    { name: 'target', bounds: pdfZone(evidence.destination, height) },
  ];
  const comparison = compareCompositionPng({ actual, expected, page: { width, height }, regions,
    channelTolerance: 42, neighborhoodRadius: 1 });
  const content = compareScaleAwareCompositionPng(actual, expected);
  const wrongP0 = compareCompositionPng({ actual, expected: before, page: { width, height }, regions,
    channelTolerance: 42, neighborhoodRadius: 1 });
  writeFileSync(outputPath, JSON.stringify({ comparison, content, wrongP0, evidence }, null, 2));
  expect(content.pass, 'held B/S/U content must match the independently reopened P1 raster').toBe(true);
  expect(comparison.pass, 'source cleanup and destination ink must match committed P1').toBe(true);
  expect(wrongP0.pass, 'a stationary P0 page must not pass the moved-ink oracle').toBe(false);
}

async function dragMidGesture(page: Page, frame: Locator, dx: number, dy: number,
  rotation: number, expectedBands = 3, expectUpperPaint = false) {
  const logical = await frame.boundingBox();
  const surfaceLocator = page.locator('.oo-pdf-page-surface');
  const surface = await surfaceLocator.boundingBox();
  expect(logical).not.toBeNull(); expect(surface).not.toBeNull();
  const beforePixels = await pageCanvasAtCssSize(surfaceLocator);
  const relative = { x: logical!.x - surface!.x, y: logical!.y - surface!.y, width: logical!.width, height: logical!.height };
  const x = logical!.x + logical!.width / 2, y = logical!.y + Math.min(12, logical!.height / 2);
  await page.mouse.move(x, y); await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 8 });
  const overlay = page.locator('.oo-pdf-drag-composition[data-preview-kind="native-composition"][data-target-kind="form"]');
  await expect(overlay).toHaveCount(1);
  await expect(overlay.locator('canvas.oo-pdf-drag-composition-layer')).toHaveCount(3);
  await expect(page.locator('.oo-pdf-drag-preview-status[role="status"]')).toHaveCount(0);
  await expect(page.locator('img.oo-pdf-native-text-drag-preview')).toHaveCount(0);
  await expect(page.locator('.oo-pdf-hit-cycle-hint')).not.toBeVisible();
  const evidence = await overlay.evaluate((node, pageRotation) => {
    const surface = node.closest('.oo-pdf-page-surface') as HTMLElement | null;
    const pageCanvas = surface?.querySelector('canvas.oo-pdf-page-canvas') as HTMLCanvasElement | null;
    const layers = ['below', 'sprite', 'upper'].map(kind =>
      node.querySelector(`canvas.oo-pdf-drag-composition-layer.is-${kind}`) as HTMLCanvasElement | null);
    const windows = ['source', 'destination'].map(kind =>
      node.querySelector(`.oo-pdf-drag-composition-window.is-${kind}`) as HTMLElement | null);
    if (!surface || !pageCanvas || layers.some(layer => !layer) || windows.some(window => !window)) {
      throw new Error('Native B/S/U page, layers or source/destination windows are missing');
    }
    const [below, sprite, upper] = layers as HTMLCanvasElement[];
    const [source, destination] = windows as HTMLElement[];
    // Since PDF-F56 the sprite holds only the target and the upper layer is one pixel when nothing paints above it:
    // every layer is read at the CSS position of a pixel of the below layer (the crop), the sprite without the drag.
    const belowPixels = below.getContext('2d')!.getImageData(0, 0, below.width, below.height).data;
    const spritePixels = sprite.getContext('2d')!.getImageData(0, 0, sprite.width, sprite.height).data;
    const upperPixels = upper.getContext('2d')!.getImageData(0, 0, upper.width, upper.height).data;
    const pagePixels = pageCanvas.getContext('2d')!.getImageData(0, 0, pageCanvas.width, pageCanvas.height).data;
    const surfaceRect = surface.getBoundingClientRect();
    const pageRect = pageCanvas.getBoundingClientRect();
    const belowRect = below.getBoundingClientRect(), upperRect = upper.getBoundingClientRect();
    const spriteRect = sprite.getBoundingClientRect();
    // The sprite sits at the crop's origin, shifted by its holder's transform; its own transform is the drag.
    const holderShift = new DOMMatrixReadOnly(getComputedStyle(sprite.parentElement!).transform);
    const spriteBase = { left: belowRect.left + holderShift.m41, top: belowRect.top + holderShift.m42,
      width: spriteRect.width, height: spriteRect.height };
    const sampleAt = (canvas: HTMLCanvasElement, rect: { left: number; top: number; width: number; height: number },
      clientX: number, clientY: number) => {
      const x = Math.floor((clientX - rect.left) / rect.width * canvas.width);
      const y = Math.floor((clientY - rect.top) / rect.height * canvas.height);
      return x < 0 || y < 0 || x >= canvas.width || y >= canvas.height ? -1 : (y * canvas.width + x) * 4;
    };
    const relativeWindow = (window: HTMLElement) => {
      const rect = window.getBoundingClientRect();
      return { x: rect.left - surfaceRect.left, y: rect.top - surfaceRect.top,
        width: rect.width, height: rect.height };
    };
    const sourceWindow = relativeWindow(source), destinationWindow = relativeWindow(destination);
    const inside = (rect: { x: number; y: number; width: number; height: number }, x: number, y: number) =>
      x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height;
    const occupiedLines = new Set<number>();
    let maxAlpha = 0, alphaPixels = 0, cleanedSourcePixels = 0, upperTargetPixels = 0;
    for (let y = 0; y < below.height; y += 1) for (let x = 0; x < below.width; x += 1) {
      const offset = (y * below.width + x) * 4;
      const clientX = belowRect.left + (x + 0.5) / below.width * belowRect.width;
      const clientY = belowRect.top + (y + 0.5) / below.height * belowRect.height;
      const cssX = clientX - surfaceRect.left, cssY = clientY - surfaceRect.top;
      const upperOffset = sampleAt(upper, upperRect, clientX, clientY);
      const upperAlphaByte = upperOffset < 0 ? 0 : upperPixels[upperOffset + 3];
      if (upperAlphaByte > 200 && inside(destinationWindow, cssX, cssY)) upperTargetPixels += 1;
      const spriteOffset = sampleAt(sprite, spriteBase, clientX, clientY);
      const alpha = spriteOffset < 0 ? 0 : spritePixels[spriteOffset + 3];
      if (!alpha) continue;
      alphaPixels += 1;
      maxAlpha = Math.max(maxAlpha, alpha);
      occupiedLines.add(pageRotation === 90 || pageRotation === 270 ? x : y);
      if (!inside(sourceWindow, cssX, cssY)) continue;
      const px = Math.max(0, Math.min(pageCanvas.width - 1,
        Math.floor((clientX - pageRect.left) / pageRect.width * pageCanvas.width)));
      const py = Math.max(0, Math.min(pageCanvas.height - 1,
        Math.floor((clientY - pageRect.top) / pageRect.height * pageCanvas.height)));
      const oldOffset = (py * pageCanvas.width + px) * 4;
      const upperAlpha = upperAlphaByte / 255;
      const cleaned = [0, 1, 2].map(channel => Math.round(
        (upperOffset < 0 ? 0 : upperPixels[upperOffset + channel]) * upperAlpha +
        belowPixels[offset + channel] * (1 - upperAlpha)));
      if (Math.max(...cleaned.map((value, channel) => Math.abs(value - pagePixels[oldOffset + channel]))) > 24) {
        cleanedSourcePixels += 1;
      }
    }
    let bands = 0, previous = -2;
    for (const line of [...occupiedLines].sort((a, b) => a - b)) {
      if (line > previous + 1) bands += 1;
      previous = line;
    }
    return { source: sourceWindow, destination: destinationWindow, bands, maxAlpha,
      alphaPixels, cleanedSourcePixels, upperTargetPixels,
      spriteOffset: { x: spriteRect.left - spriteBase.left, y: spriteRect.top - spriteBase.top } };
  }, rotation);
  expect(evidence.bands, 'the isolated translucent glyphs retain their visible line count').toBe(expectedBands);
  expect(evidence.alphaPixels).toBeGreaterThan(200);
  expect(evidence.maxAlpha).toBeGreaterThan(0);
  expect(evidence.maxAlpha, '40%-opaque glyphs must not become opaque').toBeLessThanOrEqual(102);
  expect(evidence.cleanedSourcePixels, 'the B/U layers must remove glyph ink at P0').toBeGreaterThan(100);
  if (expectUpperPaint) expect(evidence.upperTargetPixels, 'upper native paint must remain above moved ink').toBeGreaterThan(100);
  expect(evidence.spriteOffset.x).toBeCloseTo(dx, 0);
  expect(evidence.spriteOffset.y).toBeCloseTo(dy, 0);
  expect(evidence.destination.x - evidence.source.x).toBeCloseTo(dx, 0);
  expect(evidence.destination.y - evidence.source.y).toBeCloseTo(dy, 0);
  expect(evidence.destination.width).toBeCloseTo(evidence.source.width, 1);
  expect(evidence.destination.height).toBeCloseTo(evidence.source.height, 1);
  expect((await frame.boundingBox())!.width).toBeCloseTo(logical!.width, 2);
  expect((await frame.boundingBox())!.height).toBeCloseTo(logical!.height, 2);
  const heldPixels = await heldPagePixels(surfaceLocator);
  return { relative, surface: surface!, evidence, beforePixels, heldPixels };
}

async function exportAndInspect(page: Page, output: string) {
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save PDF', exact: true }).click();
  await (await download).saveAs(output);
  execFileSync('qpdf', ['--check', output]);
  const rasterPath = output.replace(/\.pdf$/u, '.png');
  execFileSync('pdftocairo', ['-f', '1', '-l', '1', '-png', '-singlefile', '-r', '144', output, rasterPath.replace(/\.png$/u, '')]);
  const native = JSON.parse(execFileSync(process.execPath,
    ['test/helpers/inspect-base14-rich-text.mjs', output, TEXT], { encoding: 'utf8' }));
  expect(native.text).toBe(TEXT);
  for (const glyph of native.glyphs) {
    expect(glyph.baseFont).toBe('Helvetica'); expect(glyph.fontSize).toBeCloseTo(24, 4);
    expect(glyph.color).toEqual([32, 72, 176, 102]);
  }
  return { native, rasterHash: createHash('sha256').update(readFileSync(rasterPath)).digest('hex') };
}

const exactGlyphState = (result: Awaited<ReturnType<typeof exportAndInspect>>) => result.native.glyphs.map((glyph: any) => ({
  text: glyph.text, baseFont: glyph.baseFont, fontSize: glyph.fontSize, color: glyph.color,
  origin: glyph.origin, matrix: glyph.matrix,
}));

const nativeCanvasPixels = (page: Page) => page.locator('.oo-pdf-page-surface canvas').first().evaluate(canvas =>
  (canvas as HTMLCanvasElement).toDataURL('image/png'));

for (const rotation of [0, 90, 180, 270]) test(`exact translucent overflow drag preview at page rotation ${rotation}`, async ({ page }, info) => {
  test.setTimeout(120_000);
  if (rotation === 0) await page.addInitScript(() => {
    (window as any).__formCompositionPosts = 0;
    (window as any).__fernworkPdfDebug = true;
    const original = (Worker.prototype as any).postMessage;
    (Worker.prototype as any).postMessage = function(this: Worker, ...args: any[]) {
      if (args[0]?.type === 'renderDragComposition') (window as any).__formCompositionPosts++;
      return original.apply(this, args);
    };
  });
  const fixture = info.outputPath('source.pdf'); await makeFixture(fixture);
  const frame = await openFixture(page, fixture);
  for (let angle = 0; angle < rotation; angle += 90) {
    const before = await revision(page); await rotatePage(page, 'right'); await waitRevision(page, before);
  }
  const baseline = await exportAndInspect(page, info.outputPath('before.pdf'));
  const formSourceId = rotation === 0 ? await frame.getAttribute('data-source-id') : null;
  if (rotation === 0 && !(await frame.evaluate(node => node.classList.contains('is-selected'))))
    await frame.click();
  if (rotation === 0) await expect.poll(() => page.evaluate(sourceId => {
    const preview = (window as any).__fernworkPdfDragPreview;
    return preview?.sourceId === sourceId && preview?.targetKind === 'form' &&
      preview?.previewKind === 'raster' && preview?.ready === true;
  }, formSourceId), { timeout: 30_000 }).toBe(true);
  const prepared = rotation === 0 ? await page.evaluate(sourceId => {
    const preview = (window as any).__fernworkPdfDragPreview;
    const events = (window as any).__fernworkPdfDragAdmissionEvents || [];
    return { sourceId, jobId: String(preview?.jobId || ''),
      posts: Number((window as any).__formCompositionPosts || 0),
      selection: events.filter((event: any) => event.sourceId === sourceId &&
        event.targetKind === 'form' && event.caller === 'selection-prewarm') };
  }, formSourceId) : null;
  if (prepared) {
    expect(prepared.jobId).not.toBe('');
    expect(prepared.posts).toBeGreaterThan(0);
    // The first selection click can create this raster as a pointer gesture;
    // the ensuing selection prewarm then takes that same completed lease.
    expect(prepared.selection.some((event: any) => event.jobId === prepared.jobId &&
      ['render-requested', 'reused-existing'].includes(event.reason))).toBe(true);
  }
  const beforeRevision = await revision(page);
  const mid = await dragMidGesture(page, frame, 44, 28, rotation);
  if (prepared) {
    const reuse = await page.evaluate(sourceId => ({
      posts: Number((window as any).__formCompositionPosts || 0),
      previewJobId: String((window as any).__fernworkPdfDragPreview?.jobId || ''),
      gesture: ((window as any).__fernworkPdfDragAdmissionEvents || [])
        .filter((event: any) => event.sourceId === sourceId &&
          event.targetKind === 'form' && event.caller === 'gesture'),
    }), formSourceId);
    writeFileSync(info.outputPath('form-prewarm-gesture-reuse.json'),
      JSON.stringify({ prepared, reuse }, null, 2));
    expect(reuse.gesture.some((event: any) => event.reason === 'reused-existing' &&
      event.jobId === prepared.jobId)).toBe(true);
    expect(reuse.previewJobId).toBe(prepared.jobId);
    expect(reuse.posts, 'Form gesture must not issue a second composition RPC').toBe(prepared.posts);
  }
  writeFileSync(info.outputPath(`preview-${rotation}.png`), mid.heldPixels);
  await page.mouse.up(); await waitRevision(page, beforeRevision);
  const moved = await exportAndInspect(page, info.outputPath('moved.pdf'));
  const undoBefore = await revision(page); await page.getByRole('button', { name: 'Undo', exact: true }).click(); await waitRevision(page, undoBefore);
  const restored = await exportAndInspect(page, info.outputPath('undone.pdf'));
  expect(exactGlyphState(restored)).toEqual(exactGlyphState(baseline));
  expect(restored.rasterHash).toBe(baseline.rasterHash);
  expect(exactGlyphState(moved).map(glyph => glyph.origin)).not.toEqual(exactGlyphState(baseline).map(glyph => glyph.origin));
  expect(moved.rasterHash).not.toBe(baseline.rasterHash);
  const fresh = await page.context().browser()!.newContext({ baseURL: test.info().project.use.baseURL });
  try {
    const cold = await fresh.newPage(); const coldFrame = await openFixture(cold, info.outputPath('moved.pdf'));
    await expect(coldFrame).toHaveAttribute('data-source-text', TEXT);
    const expected = await pageCanvasAtCssSize(cold.locator('.oo-pdf-page-surface'));
    assertHeldMatchesExport(mid.heldPixels, expected, mid.beforePixels,
      mid.evidence, info.outputPath(`preview-${rotation}-pixel-evidence.json`));
  } finally { await fresh.close(); }
  expect(mid.relative.width).toBeCloseTo((await frame.boundingBox())!.width, 2);
});

for (const rotation of [0, 90]) test(`exact translucent clipped-frame drag preview at page rotation ${rotation}`, async ({ page }, info) => {
  test.setTimeout(120_000);
  const fixture = info.outputPath('clip-source.pdf'); await makeFixture(fixture, 'clip');
  const frame = await openFixture(page, fixture);
  for (let angle = 0; angle < rotation; angle += 90) {
    const before = await revision(page);
    await rotatePage(page, 'right');
    await waitRevision(page, before);
  }
  const baseline = await exportAndInspect(page, info.outputPath('clip-before.pdf'));
  const before = await revision(page);
  const mid = await dragMidGesture(page, frame, 36, 24, rotation, 1);
  writeFileSync(info.outputPath(`clip-preview-${rotation}.png`), mid.heldPixels);
  await page.mouse.up(); await waitRevision(page, before);
  const moved = await exportAndInspect(page, info.outputPath('clip-moved.pdf'));
  expect(moved.native.text).toBe(TEXT);
  expect(moved.native.glyphs).toHaveLength(baseline.native.glyphs.length);
  expect(moved.native.glyphs.map((glyph: any) => glyph.origin)).not.toEqual(baseline.native.glyphs.map((glyph: any) => glyph.origin));
  const undoBefore = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click(); await waitRevision(page, undoBefore);
  const restored = await exportAndInspect(page, info.outputPath('clip-undone.pdf'));
  expect(exactGlyphState(restored)).toEqual(exactGlyphState(baseline));
  expect(restored.rasterHash).toBe(baseline.rasterHash);
  const fresh = await page.context().browser()!.newContext({ baseURL: test.info().project.use.baseURL });
  try {
    const cold = await fresh.newPage();
    const coldFrame = await openFixture(cold, info.outputPath('clip-moved.pdf'));
    await expect(coldFrame).toHaveAttribute('data-source-text', TEXT);
    const expected = await pageCanvasAtCssSize(cold.locator('.oo-pdf-page-surface'));
    assertHeldMatchesExport(mid.heldPixels, expected, mid.beforePixels,
      mid.evidence, info.outputPath(`clip-preview-${rotation}-pixel-evidence.json`));
  } finally { await fresh.close(); }
});

test('a translucent verified frame keeps higher native paint above its moved ink', async ({ page }, info) => {
  test.setTimeout(120_000);
  const fixture = info.outputPath('upper-paint-source.pdf'); await makeFixture(fixture, 'visible', true);
  const frame = await openFixture(page, fixture);
  const baseline = await exportAndInspect(page, info.outputPath('upper-paint-before.pdf'));
  const canvasBefore = await nativeCanvasPixels(page);
  const logicalBefore = await frame.boundingBox(); expect(logicalBefore).not.toBeNull();
  const before = await revision(page);
  const mid = await dragMidGesture(page, frame, 44, 28, 0, 3, true);
  const logicalDuring = await frame.boundingBox(); expect(logicalDuring).not.toBeNull();
  expect(logicalDuring!.x - logicalBefore!.x).toBeCloseTo(44, 0);
  expect(logicalDuring!.y - logicalBefore!.y).toBeCloseTo(28, 0);
  expect(logicalDuring!.width).toBeCloseTo(logicalBefore!.width, 2);
  expect(logicalDuring!.height).toBeCloseTo(logicalBefore!.height, 2);
  expect(await revision(page)).toBe(before);
  expect(await nativeCanvasPixels(page)).toBe(canvasBefore);
  writeFileSync(info.outputPath('upper-paint-native-composition.png'), mid.heldPixels);
  await page.mouse.up(); await waitRevision(page, before);
  const moved = await exportAndInspect(page, info.outputPath('upper-paint-moved.pdf'));
  expect(moved.native.glyphs.map((glyph: any) => glyph.origin)).not.toEqual(baseline.native.glyphs.map((glyph: any) => glyph.origin));
  const undoBefore = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click(); await waitRevision(page, undoBefore);
  const restored = await exportAndInspect(page, info.outputPath('upper-paint-undone.pdf'));
  expect(exactGlyphState(restored)).toEqual(exactGlyphState(baseline));
  expect(restored.rasterHash).toBe(baseline.rasterHash);
  const fresh = await page.context().browser()!.newContext({ baseURL: test.info().project.use.baseURL });
  try {
    const cold = await fresh.newPage();
    const coldFrame = await openFixture(cold, info.outputPath('upper-paint-moved.pdf'));
    await expect(coldFrame).toHaveAttribute('data-source-text', TEXT);
    const expected = await pageCanvasAtCssSize(cold.locator('.oo-pdf-page-surface'));
    assertHeldMatchesExport(mid.heldPixels, expected, mid.beforePixels,
      mid.evidence, info.outputPath('upper-paint-pixel-evidence.json'));
  } finally { await fresh.close(); }
});

test('a delayed exact preview never gates commit or replays a cancelled gesture later', async ({ page }, info) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => {
    const nativeAdd = Worker.prototype.addEventListener;
    const nativePost = Worker.prototype.postMessage;
    (window as any).__holdTextFramePreview = true;
    (window as any).__heldTextFramePreviews = [];
    (window as any).__deliveredTextFramePreviews = 0;
    (window as any).__textFrameApplyRequests = 0;
    Worker.prototype.postMessage = function(this: Worker, message: any, transfer?: Transferable[]) {
      if (message?.type === 'applyTransaction') (window as any).__textFrameApplyRequests += 1;
      return (nativePost as any).call(this, message, transfer || []);
    } as typeof Worker.prototype.postMessage;
    Worker.prototype.addEventListener = function(this: Worker, type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) {
      if (type !== 'message') return nativeAdd.call(this, type, listener, options);
      const wrapped: EventListener = (rawEvent) => {
        const event = rawEvent as MessageEvent;
        // Native Form preparation now returns a B/S/U composition, not the
        // legacy page-display-aabb image. Hold its real worker response.
        const result = event.data?.result;
        const preview = !!result?.jobId && ['raster', 'outline'].includes(result.previewKind);
        if (preview && (window as any).__holdTextFramePreview) {
          (window as any).__heldTextFramePreviews.push(() => {
            (window as any).__deliveredTextFramePreviews += 1;
            typeof listener === 'function' ? listener.call(this, event) : listener.handleEvent(event);
          });
        } else typeof listener === 'function' ? listener.call(this, event) : listener.handleEvent(event);
      };
      return nativeAdd.call(this, type, wrapped, options);
    } as typeof Worker.prototype.addEventListener;
  });
  const fixture = info.outputPath('source.pdf'); await makeFixture(fixture);
  const frame = await openFixture(page, fixture);
  await expect.poll(() => page.evaluate(() => (window as any).__heldTextFramePreviews.length)).toBeGreaterThan(0);
  let before = await revision(page);
  const box = await frame.boundingBox(); expect(box).not.toBeNull();
  await page.mouse.move(box!.x + box!.width / 2, box!.y + 10); await page.mouse.down();
  await page.mouse.move(box!.x + box!.width / 2 + 38, box!.y + 34, { steps: 4 }); await page.mouse.up();
  await waitRevision(page, before); expect(await revision(page)).toBe(before + 1);
  const applyAfterCommit = await page.evaluate(() => Number((window as any).__textFrameApplyRequests || 0));
  await page.evaluate(() => (window as any).__heldTextFramePreviews.shift()());
  await page.waitForTimeout(250);
  expect(await revision(page)).toBe(before + 1);
  expect(await page.evaluate(() => Number((window as any).__textFrameApplyRequests || 0))).toBe(applyAfterCommit);
  await expect(page.locator('.oo-pdf-drag-composition')).toHaveCount(0, { timeout: 30_000 });
  before += 1;
  const moved = await frame.boundingBox(); expect(moved).not.toBeNull();
  await page.mouse.move(moved!.x + moved!.width / 2, moved!.y + 10); await page.mouse.down();
  await page.mouse.move(moved!.x + moved!.width / 2 + 30, moved!.y + 28, { steps: 4 });
  const applyBeforeCancel = await page.evaluate(() => Number((window as any).__textFrameApplyRequests || 0));
  await page.keyboard.press('Escape'); await page.mouse.up();
  await page.evaluate(() => {
    (window as any).__holdTextFramePreview = false;
    for (const deliver of (window as any).__heldTextFramePreviews.splice(0)) deliver();
  });
  await page.waitForTimeout(250);
  expect(await revision(page)).toBe(before);
  expect(await page.evaluate(() => Number((window as any).__textFrameApplyRequests || 0))).toBe(applyBeforeCancel);
  await expect(page.locator('.oo-pdf-drag-composition')).toHaveCount(0);
});
