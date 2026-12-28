import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { PDFDocument, rgb } from 'pdf-lib';
import { clickZoom, openPdfTools, selectAllObjects, uploadPdf, workerArtifacts } from './util';

// Native pointer-anchor regression at the 8 CSS px editable hitbox floor.
// The oracle uses the native P0 bounds and the actual start/end pointer
// positions, not the fixture's nominal P1 position or the DOM hitbox height.
const artifacts = workerArtifacts('pdf-drag-low-zoom-known-defect');
type Bounds = { left: number; bottom: number; right: number; top: number };
type NativeObject = { stableId?: string; type?: number; kind?: string; pageBounds?: Bounds; bounds?: Bounds };
type Fixture = { page: { width: number; height: number }; cases: Record<string, {
  references: { p0: string }; sourceBounds: { x: number; y: number; width: number; height: number };
  destinationBounds: { x: number; y: number; width: number; height: number };
}> };
let fixture: Fixture;

function nativeImage(objects: NativeObject[], expected: { x: number; y: number; width: number; height: number }) {
  const matches = objects.filter(({ pageBounds: b }) => b &&
    Math.abs(b.left - expected.x) < 35 && Math.abs(b.bottom - expected.y) < 35 &&
    Math.abs(b.right - b.left - expected.width) < 1 &&
    Math.abs(b.top - b.bottom - expected.height) < 1);
  expect(matches, 'one native moving image, distinct from the background photograph').toHaveLength(1);
  return matches[0].pageBounds!;
}

// `__fernworkPdfDebugRuntime` is the runtime that was last ready; the shell closes a runtime it replaces, and until the
// next one is ready the pointer names a closed engine ("PDF engine session is not open (closed)", 1 of 3 runs on
// wave15/transform, TODO Inbox 2026-11-14, no transform code involved). The read is harmless to repeat: wait for the
// viewport to be open again and read once more, and say so in the report (an annotation) so that a session swap after
// "open" stays visible as an app question instead of disappearing into a retry.
async function inspectNativeObjects(page: import('@playwright/test').Page, pageIndex: number) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await page.evaluate(async index => {
        const engine = (window as any).__fernworkPdfDebugRuntime?.engine;
        if (!engine) throw new Error('PDFium debug runtime is required for the native geometry oracle');
        const result = await engine.inspectPage({ pageIndex: index });
        return result.objects.map((object: NativeObject) => ({
          stableId: object.stableId, type: object.type, kind: object.kind,
          pageBounds: object.pageBounds || object.bounds,
        }));
      }, pageIndex) as NativeObject[];
    } catch (error) {
      if (attempt >= 5 || !/PDF engine session is not open/.test(String(error))) throw error;
      test.info().annotations.push({ type: 'engine-session-swapped', description: `read ${attempt + 1} of page ${pageIndex}: ${String(error).split('\n')[0]}` });
      await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
      await page.waitForTimeout(1000);
    }
  }
}

test.beforeAll(() => {
  mkdirSync(artifacts, { recursive: true });
  execFileSync(process.execPath, [
    'test/helpers/create-drag-composition-fixture.mjs', artifacts, 'cross-page-image-spaced',
  ]);
  fixture = JSON.parse(readFileSync(path.join(artifacts, 'metadata.json'), 'utf8'));
});

test('low-zoom native image cross-page placement preserves the true pointer grab anchor',
  async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    await page.addInitScript(() => {
      (window as any).__fernworkPdfDebug = true;
      localStorage.setItem('oo-cookie-dismissed-v1', '1');
    });
    const scenario = fixture.cases['cross-page-image-spaced'];
    await openPdfTools(page, 'document');
    await uploadPdf(page, scenario.references.p0);
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
    await expect(page.getByText('Opened 1 document.', { exact: true })).toBeHidden({ timeout: 12_000 });
    await selectAllObjects(page);

    const source = page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-page-surface');
    const destination = page.locator('.oo-pdf-sheet').nth(9).locator('.oo-pdf-page-surface');
    const viewport = page.locator('.oo-pdf-viewport');
    for (let attempt = 0; attempt < 20; attempt++) {
      const sheet = await page.locator('.oo-pdf-sheet').nth(9).boundingBox();
      const view = await viewport.boundingBox();
      if (sheet && view && sheet.y + sheet.height < view.y + view.height - 8) break;
      await clickZoom(page, 'out');
    }
    await expect(destination).toBeAttached();
    const sourceObjects = await inspectNativeObjects(page, 0);
    const nativeBefore = nativeImage(sourceObjects, scenario.sourceBounds);
    const sourceSurface = (await source.boundingBox())!;
    const pageHeight = fixture.page.height;
    const nativeCenter = {
      x: sourceSurface.x + (nativeBefore.left + (nativeBefore.right - nativeBefore.left) / 2)
        * sourceSurface.width / fixture.page.width,
      y: sourceSurface.y + (pageHeight - nativeBefore.top + (nativeBefore.top - nativeBefore.bottom) / 2)
        * sourceSurface.height / pageHeight,
    };
    const candidates = page.locator('.oo-pdf-imagebox,.oo-pdf-native-object.type-image');
    let selected = -1;
    let distance = Infinity;
    for (let index = 0; index < await candidates.count(); index++) {
      const box = await candidates.nth(index).boundingBox();
      if (!box) continue;
      const current = Math.hypot(box.x + box.width / 2 - nativeCenter.x,
        box.y + box.height / 2 - nativeCenter.y);
      if (current < distance) { selected = index; distance = current; }
    }
    expect(selected).toBeGreaterThanOrEqual(0);
    expect(distance, 'the native moving image must have a visible hitbox').toBeLessThan(35);
    let destinationSurface = (await destination.boundingBox())!;
    let view = (await viewport.boundingBox())!;
    const nominal = scenario.destinationBounds;
    const endFor = () => ({
      x: destinationSurface.x + (nominal.x + nominal.width / 2)
        * destinationSurface.width / fixture.page.width,
      y: destinationSurface.y + (pageHeight - nominal.y - nominal.height / 2)
        * destinationSurface.height / pageHeight,
    });
    let end = endFor();
    if (end.y >= view.y + view.height - 8) {
      await viewport.evaluate((node, amount) => { node.scrollTop += amount; },
        Math.ceil(end.y - (view.y + view.height - 40)));
      destinationSurface = (await destination.boundingBox())!;
      view = (await viewport.boundingBox())!;
      end = endFor();
    }
    const currentSourceSurface = (await source.boundingBox())!;
    // Scrolling to reveal page 10 moves page 1 as well. Read the hitbox only
    // after the last scroll so the pointer and native anchor share a frame.
    const hitbox = (await candidates.nth(selected).boundingBox())!;
    const start = { x: hitbox.x + hitbox.width / 2, y: hitbox.y + hitbox.height / 2 };
    for (const [label, point] of [['start', start], ['end', end]] as const) {
      expect(point.x, `${label} is inside the viewport`).toBeGreaterThanOrEqual(view.x);
      expect(point.x, `${label} is inside the viewport`).toBeLessThan(view.x + view.width);
      expect(point.y, `${label} is inside the viewport`).toBeGreaterThanOrEqual(view.y);
      expect(point.y, `${label} is inside the viewport`).toBeLessThan(view.y + view.height);
    }
    expect(start.x).toBeGreaterThanOrEqual(hitbox.x);
    expect(start.x).toBeLessThanOrEqual(hitbox.x + hitbox.width);
    expect(start.y).toBeGreaterThanOrEqual(hitbox.y);
    expect(start.y).toBeLessThanOrEqual(hitbox.y + hitbox.height);
    const sourceScaleX = currentSourceSurface.width / fixture.page.width;
    const sourceScaleY = currentSourceSurface.height / pageHeight;
    const destinationScaleX = destinationSurface.width / fixture.page.width;
    const destinationScaleY = destinationSurface.height / pageHeight;
    const nativeTopLeft = {
      x: currentSourceSurface.x + nativeBefore.left * sourceScaleX,
      y: currentSourceSurface.y + (pageHeight - nativeBefore.top) * sourceScaleY,
    };
    const pointerAnchor = { x: start.x - nativeTopLeft.x, y: start.y - nativeTopLeft.y };
    const expectedLeft = (end.x - pointerAnchor.x - destinationSurface.x) / destinationScaleX;
    const expectedTop = pageHeight - (end.y - pointerAnchor.y - destinationSurface.y) / destinationScaleY;
    const expectedBottom = expectedTop - (nativeBefore.top - nativeBefore.bottom);
    expect(hitbox.height, 'the 8 px minimum hitbox must actually be active').toBeGreaterThan(
      (nativeBefore.top - nativeBefore.bottom) * sourceScaleY + 1);

    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(end.x, end.y, { steps: 24 });
    await page.mouse.up();
    await expect.poll(() => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)),
      { timeout: 30_000 }).toBeGreaterThan(0);
    const liveAfter = nativeImage(await inspectNativeObjects(page, 9), {
      x: nominal.x, y: nominal.y, width: nominal.width, height: nominal.height,
    });
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Save PDF', exact: true }).click();
    const exported = testInfo.outputPath('low-zoom-committed.pdf');
    await (await download).saveAs(exported);
    await page.close();
    const reopened = await page.context().newPage();
    await reopened.addInitScript(() => { (window as any).__fernworkPdfDebug = true; });
    await openPdfTools(reopened, 'document');
    await uploadPdf(reopened, exported);
    await expect(reopened.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
    const persistedAfter = nativeImage(await inspectNativeObjects(reopened, 9), {
      x: nominal.x, y: nominal.y, width: nominal.width, height: nominal.height,
    });
    await reopened.close();
    const report = { start, end, hitbox, nativeBefore, nativeCenter, nativeTopLeft,
      pointerAnchor, sourceSurface: currentSourceSurface, destinationSurface,
      sourceScaleX, sourceScaleY, destinationScaleX, destinationScaleY,
      expected: { left: expectedLeft, bottom: expectedBottom }, liveAfter, persistedAfter };
    writeFileSync(testInfo.outputPath('low-zoom-native-geometry.json'), JSON.stringify(report, null, 2));
    expect(Math.abs(liveAfter.bottom - persistedAfter.bottom), 'export must preserve the committed native Y')
      .toBeLessThan(0.05);
    expect(Math.abs(liveAfter.left - persistedAfter.left), 'export must preserve the committed native X')
      .toBeLessThan(0.05);
    expect(Math.abs(persistedAfter.left - expectedLeft),
      'native exported X must match the pointer anchor').toBeLessThan(1);

    expect(Math.abs(persistedAfter.bottom - expectedBottom),
      'native exported Y must match the pointer delta and true P0 object bounds').toBeLessThan(1);
  });

test('low-zoom native image same-page placement preserves the true pointer grab anchor',
  async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    await page.addInitScript(() => {
      (window as any).__fernworkPdfDebug = true;
      localStorage.setItem('oo-cookie-dismissed-v1', '1');
    });
    const scenario = fixture.cases['cross-page-image-spaced'];
    await openPdfTools(page, 'document');
    await uploadPdf(page, scenario.references.p0);
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
    await expect(page.getByText('Opened 1 document.', { exact: true })).toBeHidden({ timeout: 12_000 });
    await selectAllObjects(page);
    const surface = page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-page-surface');
    const viewport = page.locator('.oo-pdf-viewport');
    for (let attempt = 0; attempt < 30; attempt++) {
      const box = await surface.boundingBox();
      if (box && (scenario.sourceBounds.height * box.height / fixture.page.height) < 6.5) break;
      await clickZoom(page, 'out');
    }
    const nativeBefore = nativeImage(await inspectNativeObjects(page, 0), scenario.sourceBounds);
    const sourceBox = (await surface.boundingBox())!;
    const scaleX = sourceBox.width / fixture.page.width;
    const scaleY = sourceBox.height / fixture.page.height;
    const nativeCenter = {
      x: sourceBox.x + (nativeBefore.left + nativeBefore.right) / 2 * scaleX,
      y: sourceBox.y + (fixture.page.height - (nativeBefore.top + nativeBefore.bottom) / 2) * scaleY,
    };
    const candidates = page.locator('.oo-pdf-imagebox,.oo-pdf-native-object.type-image');
    let selected = -1;
    let nearest = Infinity;
    for (let index = 0; index < await candidates.count(); index++) {
      const box = await candidates.nth(index).boundingBox();
      if (!box) continue;
      const distance = Math.hypot(box.x + box.width / 2 - nativeCenter.x,
        box.y + box.height / 2 - nativeCenter.y);
      if (distance < nearest) { nearest = distance; selected = index; }
    }
    expect(selected).toBeGreaterThanOrEqual(0);
    expect(nearest).toBeLessThan(35);
    const hitbox = (await candidates.nth(selected).boundingBox())!;
    const start = { x: hitbox.x + hitbox.width / 2, y: hitbox.y + hitbox.height / 2 };
    const end = { x: start.x + 13, y: start.y + 2 };
    const view = (await viewport.boundingBox())!;
    for (const point of [start, end]) {
      expect(point.x).toBeGreaterThan(view.x);
      expect(point.x).toBeLessThan(view.x + view.width);
      expect(point.y).toBeGreaterThan(view.y);
      expect(point.y).toBeLessThan(view.y + view.height);
    }
    expect(hitbox.height, 'the DOM minimum hitbox must be active').toBeGreaterThan(
      (nativeBefore.top - nativeBefore.bottom) * scaleY + 1);
    const nativeTopLeft = {
      x: sourceBox.x + nativeBefore.left * scaleX,
      y: sourceBox.y + (fixture.page.height - nativeBefore.top) * scaleY,
    };
    const anchor = { x: start.x - nativeTopLeft.x, y: start.y - nativeTopLeft.y };
    const expectedLeft = (end.x - anchor.x - sourceBox.x) / scaleX;
    const expectedTop = fixture.page.height - (end.y - anchor.y - sourceBox.y) / scaleY;
    const expectedBottom = expectedTop - (nativeBefore.top - nativeBefore.bottom);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(end.x, end.y, { steps: 24 });
    await page.mouse.up();
    await expect.poll(() => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)),
      { timeout: 30_000 }).toBeGreaterThan(0);
    const matching = (await inspectNativeObjects(page, 0)).filter(object => {
      const b = object.pageBounds;
      return b && Math.abs(b.right - b.left - 94) < 1 && Math.abs(b.top - b.bottom - 61) < 1;
    });
    expect(matching, 'one native moving image after same-page commit').toHaveLength(1);
    const liveAfter = matching[0].pageBounds!;
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Save PDF', exact: true }).click();
    const exported = testInfo.outputPath('low-zoom-same-page-committed.pdf');
    await (await download).saveAs(exported);
    const reopened = await page.context().newPage();
    await reopened.addInitScript(() => { (window as any).__fernworkPdfDebug = true; });
    await openPdfTools(reopened, 'document');
    await uploadPdf(reopened, exported);
    await expect(reopened.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
    const persisted = (await inspectNativeObjects(reopened, 0)).filter(object => {
      const b = object.pageBounds;
      return b && Math.abs(b.right - b.left - 94) < 1 && Math.abs(b.top - b.bottom - 61) < 1;
    });
    expect(persisted).toHaveLength(1);
    const persistedAfter = persisted[0].pageBounds!;
    writeFileSync(testInfo.outputPath('low-zoom-same-page-geometry.json'), JSON.stringify({
      nativeBefore, hitbox, start, end, anchor, sourceBox, scaleX, scaleY,
      expected: { left: expectedLeft, bottom: expectedBottom }, liveAfter, persistedAfter,
    }, null, 2));
    expect(Math.abs(liveAfter.left - persistedAfter.left)).toBeLessThan(0.05);
    expect(Math.abs(liveAfter.bottom - persistedAfter.bottom)).toBeLessThan(0.05);
    expect(Math.abs(persistedAfter.left - expectedLeft),
      'same-page native exported X must match pointer anchor').toBeLessThan(1);
    expect(Math.abs(persistedAfter.bottom - expectedBottom),
      'same-page native exported Y must match pointer anchor').toBeLessThan(1);
    await reopened.close();
  });

test('low-zoom native selection prewarm uses the native object bounds rather than the padded hitbox',
  async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    await page.addInitScript(() => {
      (window as any).__fernworkPdfDebug = true;
      localStorage.setItem('oo-cookie-dismissed-v1', '1');
    });
    const scenario = fixture.cases['cross-page-image-spaced'];
    await openPdfTools(page, 'document');
    await uploadPdf(page, scenario.references.p0);
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
    await expect(page.getByText('Opened 1 document.', { exact: true })).toBeHidden({ timeout: 12_000 });
    await selectAllObjects(page);
    const surface = page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-page-surface');
    for (let attempt = 0; attempt < 30; attempt++) {
      const box = await surface.boundingBox();
      if (box && scenario.sourceBounds.height * box.height / fixture.page.height < 7) break;
      await clickZoom(page, 'out');
    }
    const nativeBefore = nativeImage(await inspectNativeObjects(page, 0), scenario.sourceBounds);
    const surfaceBox = (await surface.boundingBox())!;
    const nativeCenter = {
      x: surfaceBox.x + (nativeBefore.left + nativeBefore.right) / 2
        * surfaceBox.width / fixture.page.width,
      y: surfaceBox.y + (fixture.page.height - (nativeBefore.top + nativeBefore.bottom) / 2)
        * surfaceBox.height / fixture.page.height,
    };
    const candidates = page.locator('.oo-pdf-imagebox,.oo-pdf-native-object.type-image');
    let selected = -1;
    let nearest = Infinity;
    for (let index = 0; index < await candidates.count(); index++) {
      const box = await candidates.nth(index).boundingBox();
      if (!box) continue;
      const distance = Math.hypot(box.x + box.width / 2 - nativeCenter.x,
        box.y + box.height / 2 - nativeCenter.y);
      if (distance < nearest) { nearest = distance; selected = index; }
    }
    expect(selected).toBeGreaterThanOrEqual(0);
    expect(nearest).toBeLessThan(35);
    const mover = candidates.nth(selected);
    const hitbox = (await mover.boundingBox())!;
    expect(hitbox.height).toBeGreaterThan(
      (nativeBefore.top - nativeBefore.bottom) * surfaceBox.height / fixture.page.height + 0.2);
    await surface.evaluate(node => {
      const host = node as any;
      const original = host.pdfDragCompositionLoader;
      if (typeof original !== 'function') throw new Error('native prewarm loader missing');
      (window as any).__lowZoomPrewarmRequests = [];
      host.pdfDragCompositionLoader = (sourceId: string, kind: string, edit: any) => {
        (window as any).__lowZoomPrewarmRequests.push({ sourceId, kind, edit: {
          x: edit?.x, y: edit?.y, w: edit?.w, h: edit?.h,
          targetSourceX: edit?.targetSourceX, targetSourceY: edit?.targetSourceY,
        } });
        return original(sourceId, kind, edit);
      };
    });
    await mover.click();
    await expect(mover).toHaveClass(/is-selected/);
    await expect.poll(() => page.evaluate(() => (window as any).__lowZoomPrewarmRequests?.length || 0),
      { timeout: 15_000 }).toBeGreaterThan(0);
    const requests = await page.evaluate(() => (window as any).__lowZoomPrewarmRequests);
    const request = requests.find((entry: any) => entry.kind === 'image');
    expect(request, 'selection must prewarm the native image').toBeTruthy();
    writeFileSync(testInfo.outputPath('low-zoom-prewarm.json'), JSON.stringify({
      nativeBefore, hitbox, surfaceBox, requests,
      preview: await page.evaluate(() => (window as any).__fernworkPdfDragPreview),
    }, null, 2));
    expect(Math.abs(request.edit.w - (nativeBefore.right - nativeBefore.left)),
      'prewarm width must be native width').toBeLessThan(0.25);
    expect(Math.abs(request.edit.h - (nativeBefore.top - nativeBefore.bottom)),
      'prewarm height must be native height, not 8px hitbox divided by zoom').toBeLessThan(0.25);
  });

test('a native image under 8 CSS px high reuses its selected raster for a real move',
  async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    const pdf = await PDFDocument.create();
    const source = pdf.addPage([1200, 330]);
    source.drawRectangle({ x: 0, y: 0, width: 1200, height: 330,
      color: rgb(0.96, 0.95, 0.92) });
    const bitmap = await pdf.embedPng(readFileSync('test/fixtures/images/img-blue.png'));
    source.drawImage(bitmap, { x: 80, y: 120, width: 900, height: 61 });
    const input = testInfo.outputPath('wide-shallow-native-image.pdf');
    writeFileSync(input, await pdf.save({ useObjectStreams: false }));
    await page.addInitScript(() => {
      (window as any).__fernworkPdfDebug = true;
      localStorage.setItem('oo-cookie-dismissed-v1', '1');
      (window as any).__tinyCompositionPosts = 0;
      const original = (Worker.prototype as any).postMessage;
      (Worker.prototype as any).postMessage = function(this: Worker, ...args: any[]) {
        if (args[0]?.type === 'renderDragComposition')
          (window as any).__tinyCompositionPosts++;
        return original.apply(this, args);
      };
    });
    await openPdfTools(page, 'document');
    await uploadPdf(page, input);
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
    await selectAllObjects(page);
    const surface = page.locator('.oo-pdf-page-surface').first();
    for (let attempt = 0; attempt < 30; attempt++) {
      const box = await surface.boundingBox();
      if (box && 61 * box.height / 330 < 7) break;
      await clickZoom(page, 'out');
    }
    await expect(surface.locator('canvas.oo-pdf-page-canvas'))
      .toHaveAttribute('data-render-revision', '0');
    const pageBox = (await surface.boundingBox())!;
    const projectedHeight = 61 * pageBox.height / 330;
    expect(projectedHeight, 'native image ink must be smaller than the 8px hitbox')
      .toBeLessThan(8);
    const nativeBefore = nativeImage(await inspectNativeObjects(page, 0),
      { x: 80, y: 120, width: 900, height: 61 });
    const mover = page.locator('.oo-pdf-imagebox').first();
    await expect(mover).toBeVisible();
    await mover.click();
    await expect(mover).toHaveClass(/is-selected/);
    // Selection opens the inspector and can shift this very wide page under
    // it. Close the inspector through the ordinary UI, then position the page
    // before choosing a real unobstructed image hit.
    const layersButton = page.locator('[data-pdf-layers-trigger]');
    if (await layersButton.getAttribute('aria-pressed') === 'true')
      await layersButton.click();
    await expect(layersButton).toHaveAttribute('aria-pressed', 'false');
    await mover.scrollIntoViewIfNeeded();
    await page.evaluate(() => new Promise<void>(resolve =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    await expect(mover).toHaveClass(/is-selected/);
    const sourceId = await mover.getAttribute('data-source-id');
    expect(sourceId).toBeTruthy();
    // At this zoom the 44px rotation control covers the center of a narrow
    // image. The wide fixture leaves a real, unobstructed image hit region.
    const hitProbe = await mover.evaluate(node => {
      const rect = node.getBoundingClientRect();
      const samples = [] as Array<{ x: number; y: number; hit: string;
        controls: boolean; ownsImage: boolean }>;
      for (const fraction of [0.18, 0.2, 0.22, 0.78, 0.8, 0.82]) {
        const x = rect.x + rect.width * fraction;
        const y = rect.y + rect.height / 2;
        const hit = document.elementFromPoint(x, y);
        const controls = !!hit?.closest('.oo-pdf-resize,.oo-pdf-rotate-handle');
        const ownsImage = hit?.closest('.oo-pdf-imagebox') === node;
        samples.push({ x, y, hit: hit?.className?.toString() || hit?.tagName || '',
          controls, ownsImage });
        if (!controls && ownsImage) return { point: { x, y, tag: hit!.tagName },
          rect: rect.toJSON(), samples };
      }
      return { point: null, rect: rect.toJSON(), samples };
    });
    writeFileSync(testInfo.outputPath('tiny-native-hit-probe.json'),
      JSON.stringify(hitProbe, null, 2));
    const moveHit = hitProbe.point;
    expect(moveHit, 'tiny image must offer an actual MOVE hit outside selection controls')
      .toBeTruthy();
    await expect.poll(() => page.evaluate(id => {
      const preview = (window as any).__fernworkPdfDragPreview;
      return preview?.sourceId === id && preview?.targetKind === 'image' &&
        preview?.previewKind === 'raster' && preview?.ready === true;
    }, sourceId), { timeout: 30_000 }).toBe(true);
    const prepared = await page.evaluate(id => ({
      sourceId: id,
      jobId: String((window as any).__fernworkPdfDragPreview?.jobId || ''),
      posts: Number((window as any).__tinyCompositionPosts || 0),
      selection: ((window as any).__fernworkPdfDragAdmissionEvents || [])
        .filter((event: any) => event.sourceId === id && event.targetKind === 'image' &&
          event.caller === 'selection-prewarm'),
    }), sourceId);
    expect(prepared.jobId).not.toBe('');
    expect(prepared.posts).toBeGreaterThan(0);
    expect(prepared.selection.some((event: any) => event.jobId === prepared.jobId &&
      ['render-requested', 'reused-existing'].includes(event.reason))).toBe(true);
    await page.waitForTimeout(500); // Avoid the app's 450ms selected-object hit cycle.
    await page.mouse.move(moveHit!.x, moveHit!.y);
    await page.mouse.down();
    const moveCssX = 9;
    await page.mouse.move(moveHit!.x + moveCssX, moveHit!.y, { steps: 8 });
    await expect(page.locator('.oo-pdf-drag-composition[data-preview-kind="native-composition"]'))
      .toHaveCount(1);
    const reuse = await page.evaluate(id => ({
      posts: Number((window as any).__tinyCompositionPosts || 0),
      previewJobId: String((window as any).__fernworkPdfDragPreview?.jobId || ''),
      gesture: ((window as any).__fernworkPdfDragAdmissionEvents || [])
        .filter((event: any) => event.sourceId === id && event.targetKind === 'image' &&
          event.caller === 'gesture'),
    }), sourceId);
    writeFileSync(testInfo.outputPath('tiny-native-warm-reuse.json'), JSON.stringify({
      nativeBefore, pageBox, projectedHeight, moveHit, prepared, reuse,
    }, null, 2));
    expect(reuse.gesture.some((event: any) => event.reason === 'reused-existing' &&
      event.jobId === prepared.jobId)).toBe(true);
    expect(reuse.previewJobId).toBe(prepared.jobId);
    expect(reuse.posts, 'tiny native MOVE must not issue a second composition RPC')
      .toBe(prepared.posts);
    await page.mouse.up();
    await expect.poll(() => page.evaluate(() =>
      Number((window as any).__fernworkPdfSession?.revision || 0)), { timeout: 30_000 })
      .toBe(1);
    const expectedLeft = nativeBefore.left + moveCssX * 1200 / pageBox.width;
    const liveAfter = nativeImage(await inspectNativeObjects(page, 0),
      { x: expectedLeft, y: 120, width: 900, height: 61 });
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Save PDF', exact: true }).click();
    const exported = testInfo.outputPath('tiny-native-warm-reuse-committed.pdf');
    await (await download).saveAs(exported);
    const reopened = await page.context().newPage();
    await reopened.addInitScript(() => { (window as any).__fernworkPdfDebug = true; });
    await openPdfTools(reopened, 'document');
    await uploadPdf(reopened, exported);
    await expect(reopened.locator('.oo-pdf-viewport'))
      .toHaveAttribute('data-pdf-session-status', 'open');
    const persistedAfter = nativeImage(await inspectNativeObjects(reopened, 0),
      { x: expectedLeft, y: 120, width: 900, height: 61 });
    await reopened.close();
    writeFileSync(testInfo.outputPath('tiny-native-warm-reuse-geometry.json'), JSON.stringify({
      nativeBefore, liveAfter, persistedAfter, expectedLeft, moveCssX, pageBox,
    }, null, 2));
    expect(Math.abs(liveAfter.left - expectedLeft),
      'native MOVE must follow the real pointer delta at tiny zoom').toBeLessThan(1);
    expect(Math.abs(liveAfter.bottom - nativeBefore.bottom),
      'horizontal tiny MOVE must keep its native Y').toBeLessThan(1);
    expect(Math.abs(persistedAfter.left - liveAfter.left),
      'export must persist the reused tiny native MOVE').toBeLessThan(0.05);
    expect(Math.abs(persistedAfter.bottom - liveAfter.bottom)).toBeLessThan(0.05);
  });
