import { expect, test, type Locator, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { comparePhaseAwareCompositionRegistration, compareScaleAwareCompositionPng,
  decodePng, type Rect } from '../helpers/drag-composition-pixels';
import { clickAndDownload, openLayers, openPdfTools, selectAllObjects, uploadPdf, pickFromStack, workerArtifacts } from './util';

// The ordinary path and image Poppler composition gates live in
// pdf-drag-composition.spec.ts. These additional cases measure their actual
// fractional backing phase against a fresh export, using the same native
// renderer with only the moved target hidden for the ink/backdrop separation.
const artifacts = workerArtifacts('drag-nontext-phase');
const cases = ['path-under-translucent', 'image-over-raster'] as const;
type CaseName = (typeof cases)[number];
type NativeBounds = { left: number; bottom: number; right: number; top: number };
type NativeObject = { stableId: string; type?: number; bounds?: NativeBounds; pageBounds?: NativeBounds };
type Fixture = { page: { width: number; height: number }; cases: Record<CaseName, {
  references: { p0: string }; sourceBounds: Rect;
}> };
let fixture: Fixture;

test.setTimeout(120_000);
test.beforeAll(() => {
  mkdirSync(artifacts, { recursive: true });
  execFileSync(process.execPath, ['test/helpers/create-drag-composition-fixture.mjs',
    artifacts, cases.join(',')]);
  fixture = JSON.parse(readFileSync(path.join(artifacts, 'metadata.json'), 'utf8'));
});

function boundsOf(object: NativeObject) { return object.bounds || object.pageBounds; }
function nearestNative(objects: NativeObject[], expected: Rect) {
  const rated = objects.map(object => {
    const b = boundsOf(object);
    const score = b ? Math.abs(b.left - expected.x) + Math.abs(b.bottom - expected.y) +
      Math.abs(b.right - b.left - expected.width) + Math.abs(b.top - b.bottom - expected.height) : Infinity;
    return { object, score };
  }).sort((a, b) => a.score - b.score);
  expect(rated[0]?.score, 'native target bounds must be identifiable').toBeLessThan(20);
  expect(rated[0].object.stableId).toBeTruthy();
  return rated[0].object;
}

async function inspectObjects(page: Page) {
  return page.evaluate(async () => {
    const engine = (window as any).__fernworkPdfDebugRuntime?.engine;
    if (!engine?.inspectPage) throw new Error('PDFium debug runtime unavailable');
    const result = await engine.inspectPage({ pageIndex: 0 });
    return result.objects.map((object: NativeObject) => ({
      stableId: object.stableId, type: object.type,
      bounds: object.bounds, pageBounds: object.pageBounds,
    }));
  }) as Promise<NativeObject[]>;
}

async function selectedTarget(page: Page, surface: Locator, kind: CaseName, expected: Rect) {
  const elements = kind === 'image-over-raster'
    ? page.locator('.oo-pdf-imagebox,.oo-pdf-native-object.type-image')
    : page.locator('.oo-pdf-native-object.type-path');
  const pageBox = (await surface.boundingBox())!;
  const zoomX = pageBox.width / fixture.page.width, zoomY = pageBox.height / fixture.page.height;
  const desired = { x: pageBox.x + expected.x * zoomX,
    y: pageBox.y + (fixture.page.height - expected.y - expected.height) * zoomY,
    width: expected.width * zoomX, height: expected.height * zoomY };
  let best = -1, distance = Infinity;
  for (let index = 0; index < await elements.count(); index++) {
    const box = await elements.nth(index).boundingBox();
    if (!box) continue;
    const value = Math.abs(box.x - desired.x) + Math.abs(box.y - desired.y) +
      Math.abs(box.width - desired.width) + Math.abs(box.height - desired.height);
    if (value < distance) { best = index; distance = value; }
  }
  expect(best).toBeGreaterThanOrEqual(0);
  expect(distance).toBeLessThan(30 * zoomX);
  const target = elements.nth(best);
  const box = (await target.boundingBox())!;
  const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.click(center.x, center.y);
  for (let attempt = 0; attempt < 5 && await target.getAttribute('aria-pressed') !== 'true'; attempt++) {
    // Objects stacked at the point: pick the target from the stack chip's list (PDF-A17).
    if (!await pickFromStack(page, target)) break;
  }
  await expect(target).toHaveAttribute('aria-pressed', 'true');
  return { target, center, zoomX, zoomY };
}

async function drag(page: Page, center: { x: number; y: number },
  delta: { x: number; y: number }, zoomX: number, zoomY: number, release: boolean) {
  await page.mouse.move(center.x, center.y);
  await page.mouse.down();
  await page.mouse.move(center.x + delta.x * zoomX, center.y - delta.y * zoomY, { steps: 9 });
  if (release) await page.mouse.up();
}

async function nativeCanvasPng(surface: Locator) {
  const base64 = await surface.locator('canvas.oo-pdf-page-canvas').evaluate(canvas => {
    const source = canvas as HTMLCanvasElement;
    const bounds = source.getBoundingClientRect();
    const output = document.createElement('canvas');
    output.width = Math.round(bounds.width); output.height = Math.round(bounds.height);
    output.getContext('2d')!.drawImage(source, 0, 0, output.width, output.height);
    return output.toDataURL('image/png').split(',')[1];
  });
  return Buffer.from(base64, 'base64');
}

async function hiddenNativePng(page: Page, stableId: string) {
  const base64 = await page.evaluate(async id => {
    const engine = (window as any).__fernworkPdfDebugRuntime?.engine;
    const canvas = document.querySelector('canvas.oo-pdf-page-canvas') as HTMLCanvasElement | null;
    if (!engine?.render || !canvas) throw new Error('Current PDFium canvas/render missing');
    const inspected = await engine.inspectPage({ pageIndex: 0 });
    const controller = new AbortController();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const render = engine.render({ pageId: inspected.pageId, pageIndex: 0,
      scale: Number(canvas.dataset.renderScale), rotation: 0,
      annotationMode: 'semantic-overlays', hiddenNativeStableIds: [id],
      hiddenAnnotationObjectNumbers: [], byteOrder: 'RGBA', priority: 0,
      signal: controller.signal, jobId: `nontext-phase-hidden-${crypto.randomUUID()}` });
    const raster = await Promise.race([render, new Promise<never>((_, reject) => {
      timeout = setTimeout(() => { controller.abort(); reject(new Error('Target-hidden render timed out')); }, 20_000);
    })]).finally(() => { if (timeout) clearTimeout(timeout); });
    if (raster.format !== 'RGBA' || raster.width !== canvas.width ||
        raster.height !== canvas.height || raster.stride !== raster.width * 4) {
      throw new Error('Target-hidden raster differs from the committed native canvas');
    }
    const raw = raster.pixels instanceof Uint8Array ? raster.pixels : new Uint8Array(raster.pixels);
    const backing = document.createElement('canvas');
    backing.width = raster.width; backing.height = raster.height;
    backing.getContext('2d')!.putImageData(new ImageData(
      new Uint8ClampedArray(raw.buffer, raw.byteOffset, raw.byteLength), raster.width, raster.height), 0, 0);
    const displayed = document.createElement('canvas');
    const box = canvas.getBoundingClientRect();
    displayed.width = Math.round(box.width); displayed.height = Math.round(box.height);
    displayed.getContext('2d')!.drawImage(backing, 0, 0, displayed.width, displayed.height);
    return displayed.toDataURL('image/png').split(',')[1];
  }, stableId);
  return Buffer.from(base64, 'base64');
}

async function exportedReference(page: Page, pdf: string) {
  const browser = page.context().browser();
  expect(browser).toBeTruthy();
  const context = await browser!.newContext({ baseURL: new URL(page.url()).origin,
    viewport: page.viewportSize() || { width: 1440, height: 1000 },
    deviceScaleFactor: await page.evaluate(() => devicePixelRatio) });
  const reference = await context.newPage();
  await reference.addInitScript(() => { (window as any).__fernworkPdfDebug = true; });
  try {
    await openPdfTools(reference, 'document');
    await uploadPdf(reference, pdf);
    const surface = reference.locator('.oo-pdf-page-surface').first();
    await expect(reference.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
    await expect(surface.locator('canvas.oo-pdf-page-canvas')).toHaveAttribute('data-render-revision', '0');
    const native = await inspectObjects(reference);
    const pixels = await nativeCanvasPng(surface);
    return { reference, context, native, pixels };
  } catch (error) { await context.close(); throw error; }
}

function targetPixels(bounds: NativeBounds, pageSize: { width: number; height: number }) {
  const margin = 4;
  const x = Math.max(0, bounds.left - margin), y = Math.max(0, pageSize.height - bounds.top - margin);
  return { x, y, width: Math.min(pageSize.width - x, bounds.right - bounds.left + 2 * margin),
    height: Math.min(pageSize.height - y, bounds.top - bounds.bottom + 2 * margin) };
}

for (const name of cases) {
  test(`${name}: non-text ink stays within half a backing pixel at fractional phase`, async ({ page }, info) => {
    await page.addInitScript(() => { (window as any).__fernworkPdfDebug = true; });
    await page.setViewportSize({ width: 1440, height: 1000 });
    const scenario = fixture.cases[name];
    const delta = { x: 80.375, y: 5.375 };
    await openPdfTools(page, 'document');
    await uploadPdf(page, scenario.references.p0);
    await selectAllObjects(page);
    const surface = page.locator('.oo-pdf-page-surface').first();
    const sourceNative = nearestNative(await inspectObjects(page), scenario.sourceBounds);
    const selected = await selectedTarget(page, surface, name, scenario.sourceBounds);
    const initialRevision = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
    await drag(page, selected.center, delta, selected.zoomX, selected.zoomY, true);
    await expect.poll(() => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)),
      { timeout: 30_000 }).toBeGreaterThan(initialRevision);
    const committedNative = nearestNative(await inspectObjects(page), {
      ...scenario.sourceBounds, x: scenario.sourceBounds.x + delta.x, y: scenario.sourceBounds.y + delta.y,
    });
    const exportResult = await clickAndDownload(page,
      () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), `${name}-phase-committed`);
    const exported = exportResult.path;
    const fresh = await exportedReference(page, exported);
    let referenceP1: Buffer, withoutTarget: Buffer, freshTarget: NativeObject;
    try {
      freshTarget = nearestNative(fresh.native, {
        ...scenario.sourceBounds, x: scenario.sourceBounds.x + delta.x, y: scenario.sourceBounds.y + delta.y,
      });
      referenceP1 = fresh.pixels;
      withoutTarget = await hiddenNativePng(fresh.reference, freshTarget.stableId);
    } finally { await fresh.context.close(); }
    expect(Math.abs(boundsOf(committedNative)!.left - boundsOf(freshTarget!)!.left)).toBeLessThan(0.05);
    expect(Math.abs(boundsOf(committedNative)!.bottom - boundsOf(freshTarget!)!.bottom)).toBeLessThan(0.05);
    const undoRevision = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect.poll(() => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)),
      { timeout: 30_000 }).toBeGreaterThan(undoRevision);
    const restoredRevision = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
    await expect(surface.locator('canvas.oo-pdf-page-canvas')).toHaveAttribute(
      'data-render-revision', String(restoredRevision), { timeout: 30_000 });
    const restored = await selectedTarget(page, surface, name, scenario.sourceBounds);
    await drag(page, restored.center, delta, restored.zoomX, restored.zoomY, false);
    await expect(page.locator('.oo-pdf-drag-composition[data-preview-kind="native-composition"]'))
      .toBeVisible({ timeout: 20_000 });
    const previewIdentity = await page.evaluate(() => (window as any).__fernworkPdfDragPreview);
    expect(previewIdentity?.previewKind).toBe('raster');
    const nativeBefore = boundsOf(sourceNative)!, nativeAfter = boundsOf(freshTarget!)!;
    const nativeDelta = { x: nativeAfter.left - nativeBefore.left,
      y: nativeAfter.bottom - nativeBefore.bottom };
    const geometry = await surface.evaluate(node => {
      const pageCanvas = node.querySelector('canvas.oo-pdf-page-canvas') as HTMLCanvasElement;
      const sprite = node.querySelector('canvas.oo-pdf-drag-composition-layer.is-sprite') as HTMLCanvasElement;
      const pageRect = pageCanvas.getBoundingClientRect(), spriteRect = sprite.getBoundingClientRect();
      const transform = new DOMMatrixReadOnly(getComputedStyle(sprite).transform);
      return { surface: node.getBoundingClientRect().toJSON(),
        previewTransform: { x: transform.m41, y: transform.m42 },
        pageBackingPixelsPerCss: { x: pageCanvas.width / pageRect.width,
          y: pageCanvas.height / pageRect.height },
        previewBackingPixelsPerCss: { x: sprite.width / spriteRect.width,
          y: sprite.height / spriteRect.height } };
    });
    const expectedCssDelta = { x: nativeDelta.x * geometry.surface.width / fixture.page.width,
      y: -nativeDelta.y * geometry.surface.height / fixture.page.height };
    expect(Math.abs(geometry.previewTransform.x - expectedCssDelta.x), 'native non-text G5 X').toBeLessThan(0.1);
    expect(Math.abs(geometry.previewTransform.y - expectedCssDelta.y), 'native non-text G5 Y').toBeLessThan(0.1);
    const pageBackingY = expectedCssDelta.y * geometry.pageBackingPixelsPerCss.y;
    const phaseFraction = Math.abs(pageBackingY - Math.round(pageBackingY));
    expect(phaseFraction, 'measured native Y translation must cross fractional backing phase').toBeGreaterThan(0.05);
    // Preserve the live editor surface before suppressing selection chrome for
    // the exported-PDF paint comparison. The SVG hit stroke and edit chip are
    // interaction affordances; neither is part of the native PDF raster.
    if (name === 'path-under-translucent') {
      writeFileSync(path.join(artifacts, `${name}-fractional-editor-chrome.png`),
        await surface.screenshot({ scale: 'css' }));
    }
    await page.addStyleTag({ content: `
      .oo-pdf-page-surface :is(.oo-pdf-native-object,.oo-pdf-imagebox) {
        border-color: transparent !important; outline: none !important; box-shadow: none !important;
      }
      .oo-pdf-page-surface [data-selection-key].is-overlap-candidate { outline: none !important; }
      .oo-pdf-page-surface :is(.oo-pdf-resize,.oo-pdf-rotate-handle,.oo-pdf-native-object-label) {
        visibility: hidden !important;
      }
      .oo-pdf-page-surface .oo-pdf-native-path-hit path {
        stroke: transparent !important; fill: transparent !important;
      }
      .oo-pdf-sheet .oo-pdf-path-edit-trigger { visibility: hidden !important; }
      /* The selected path's outline with its halo (7bba892c0) is selection chrome too, hidden as in the sister specs. */
      .oo-pdf-page-surface .oo-pdf-native-path-outline { visibility: hidden !important; }
    ` });
    const actual = await surface.screenshot({ scale: 'css' });
    const image = decodePng(actual);
    expect(decodePng(referenceP1!).width).toBe(image.width);
    expect(decodePng(referenceP1!).height).toBe(image.height);
    const box = targetPixels(nativeAfter, fixture.page);
    const registration = comparePhaseAwareCompositionRegistration({ actual,
      expected: referenceP1!, expectedWithoutTarget: withoutTarget!,
      targetPixelBounds: box, linePixelBounds: [], nonTextPixelBounds: [box],
      pixelGeometry: { screenshotPixelsPerCss: { x: image.width / geometry.surface.width,
          y: image.height / geometry.surface.height },
        pageBackingPixelsPerCss: geometry.pageBackingPixelsPerCss,
        previewBackingPixelsPerCss: geometry.previewBackingPixelsPerCss },
      phase: 'fractional',
    });
    const content = compareScaleAwareCompositionPng(actual, referenceP1!);
    writeFileSync(path.join(artifacts, `${name}-fractional-actual.png`), actual);
    writeFileSync(path.join(artifacts, `${name}-fractional-exported-p1.png`), referenceP1!);
    writeFileSync(path.join(artifacts, `${name}-fractional-target-hidden.png`), withoutTarget!);
    writeFileSync(path.join(artifacts, `${name}-fractional-evidence.json`), JSON.stringify({
      sourceNative, committedNative, freshTarget, nativeDelta, geometry, phaseFraction,
      targetPixelBounds: box, registration, content,
    }, null, 2));
    expect(content.pass, 'independently exported non-text paint and occlusion').toBe(true);
    expect(registration.pass, 'non-text native ink <=0.5 backing px; RGB backdrop stable').toBe(true);
    await page.mouse.up();
  });
}
