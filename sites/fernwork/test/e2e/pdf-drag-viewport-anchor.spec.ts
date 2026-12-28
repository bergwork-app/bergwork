import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { decodePng } from '../helpers/drag-composition-pixels';
import { clickZoom, openPdfTools, selectAllObjects, uploadPdf, workerArtifacts } from './util';

type Rect = { x: number; y: number; width: number; height: number };
type NativeBounds = { left: number; bottom: number; right: number; top: number };
const artifacts = workerArtifacts('pdf-drag-viewport-anchor');
let fixture: { page: { width: number; height: number }; cases: Record<string, {
  references: { p0: string }; sourceBounds: Rect;
}> };

async function nativeMover(page: Page): Promise<NativeBounds> {
  const bounds = await page.evaluate(async () => {
    const engine = (window as any).__fernworkPdfDebugRuntime?.engine;
    if (!engine) throw new Error('PDFium debug runtime unavailable');
    const inspected = await engine.inspectPage({ pageIndex: 0 });
    return inspected.objects.map((object: any) => object.pageBounds || object.bounds)
      .filter((b: NativeBounds) => b && Math.abs(b.right - b.left - 94) < 1
        && Math.abs(b.top - b.bottom - 61) < 1);
  });
  expect(bounds, 'one native moving image distinct from background').toHaveLength(1);
  return bounds[0];
}

async function moverLocator(page: Page, source: Rect) {
  const surface = page.locator('.oo-pdf-page-surface').first();
  const pageBox = (await surface.boundingBox())!;
  const center = {
    x: pageBox.x + (source.x + source.width / 2) * pageBox.width / fixture.page.width,
    y: pageBox.y + (fixture.page.height - source.y - source.height / 2)
      * pageBox.height / fixture.page.height,
  };
  const candidates = page.locator('.oo-pdf-imagebox,.oo-pdf-native-object.type-image');
  let best = -1, distance = Infinity;
  for (let index = 0; index < await candidates.count(); index++) {
    const box = await candidates.nth(index).boundingBox();
    if (!box) continue;
    const next = Math.hypot(box.x + box.width / 2 - center.x, box.y + box.height / 2 - center.y);
    if (next < distance) { best = index; distance = next; }
  }
  expect(best).toBeGreaterThanOrEqual(0);
  expect(distance).toBeLessThan(35);
  return candidates.nth(best);
}

async function installGates(page: Page) {
  await page.evaluate(() => {
    const baseline = Number((window as any).__fernworkPdfSession?.revision || 0);
    const state = { commits: [] as Array<() => void>, tiles: [] as Array<() => void> };
    (window as any).__viewportAnchorGates = state;
    (window as any).__fernworkPdfDragCommitGate = () => new Promise<void>(resolve => state.commits.push(resolve));
    (window as any).__fernworkPdfTileGate = (info: { revision: number }) => {
      if (info.revision <= baseline) return;
      return new Promise<void>(resolve => state.tiles.push(resolve));
    };
  });
}

async function releaseGates(page: Page) {
  await page.evaluate(() => {
    const state = (window as any).__viewportAnchorGates;
    for (const resolve of state.commits) resolve();
    (window as any).__fernworkPdfDragCommitGate = undefined;
    for (const resolve of state.tiles) resolve();
    (window as any).__fernworkPdfTileGate = undefined;
  });
}

async function previewRect(page: Page, mover: import('@playwright/test').Locator) {
  // Composition windows are intentionally invisible geometry probes; the
  // clipped canvas stack supplies the pixels. Require a visible compositor
  // root and an in-crop destination, then prove its paint with the screenshot
  // ROI below instead of asking Playwright whether the probe is visible.
  const composition = page.locator('.oo-pdf-drag-composition[data-preview-kind="native-composition"]:visible');
  const destination = composition.locator('.oo-pdf-drag-composition-window.is-destination');
  if (await destination.count() && await destination.first().evaluate(node =>
    getComputedStyle(node).display !== 'none')) {
    return { kind: 'native', rect: await destination.first().boundingBox() };
  }
  const outline = page.locator('.oo-pdf-release-outline[data-preview-kind="outline"] '
    + '.oo-pdf-release-outline-frame:visible');
  if (await outline.count()) return { kind: 'outline', rect: await outline.first().boundingBox() };
  // The imagebox follows the active draft even when the compositor has not
  // attached. A screenshot ink probe below proves the box paints the moving
  // orange image rather than merely measuring an empty hit surface.
  return { kind: 'image-dom', rect: await mover.boundingBox() };
}

async function compositionState(page: Page) {
  return page.evaluate(() => {
    const preview = (window as any).__fernworkPdfDragPreview || null;
    const root = document.querySelector('.oo-pdf-drag-composition');
    const destination = root?.querySelector('.oo-pdf-drag-composition-window.is-destination');
    const destinationStyle = destination ? getComputedStyle(destination) : null;
    return { preview: preview && {
      sourceId: preview.sourceId, targetKind: preview.targetKind, jobId: preview.jobId,
      previewKind: preview.previewKind, reason: preview.reason, ready: preview.ready,
    }, rootCount: document.querySelectorAll('.oo-pdf-drag-composition').length,
    rootConnected: Boolean(root?.isConnected),
    destinationDisplay: destinationStyle?.display || null,
    destinationVisibility: destinationStyle?.visibility || null,
    destinationRect: destination?.getBoundingClientRect().toJSON() || null };
  });
}

function orangeInkAtCenter(png: Uint8Array, rect: Rect) {
  const image = decodePng(png);
  let orange = 0;
  for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
    const x = Math.round(rect.x + rect.width / 2 + dx);
    const y = Math.round(rect.y + rect.height / 2 + dy);
    if (x < 0 || y < 0 || x >= image.width || y >= image.height) continue;
    const offset = (y * image.width + x) * 4;
    const [r, g, b, a] = image.rgba.subarray(offset, offset + 4);
    if (a > 200 && r > g + 20 && r > b + 35) orange++;
  }
  return orange;
}

test.beforeAll(() => {
  mkdirSync(artifacts, { recursive: true });
  execFileSync(process.execPath, [
    'test/helpers/create-drag-composition-fixture.mjs', artifacts, 'image-over-raster',
  ]);
  fixture = JSON.parse(readFileSync(path.join(artifacts, 'metadata.json'), 'utf8'));
});

for (const change of ['scroll', 'wheel-scroll', 'wheel-zoom'] as const) {
  test(`native image stays under its off-center pointer anchor when the viewport ${change}s during a held drag`,
    async ({ page }, testInfo) => {
      test.setTimeout(120_000);
      await page.setViewportSize({ width: 1120, height: 850 });
      await page.addInitScript((wheelMode) => {
        (window as any).__fernworkPdfDebug = true;
        localStorage.setItem('oo-cookie-dismissed-v1', '1');
        localStorage.setItem('oo-pdf-wheel-mode', wheelMode);
      }, change === 'wheel-scroll' ? 'scroll' : 'zoom');
      const scenario = fixture.cases['image-over-raster'];
      await openPdfTools(page, 'document');
      await uploadPdf(page, scenario.references.p0);
      await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
      await expect(page.getByText('Opened 1 document.', { exact: true })).toBeHidden({ timeout: 12_000 });
      await selectAllObjects(page);
      const surface = page.locator('.oo-pdf-page-surface').first();
      const viewport = page.locator('.oo-pdf-viewport');
      for (let i = 0; i < 8; i++) await clickZoom(page, 'in');
      const mover = await moverLocator(page, scenario.sourceBounds);
      await mover.scrollIntoViewIfNeeded();
      await mover.click();
      const moverSourceId = await mover.getAttribute('data-source-id');
      expect(moverSourceId, 'native image has a stable source identity').toBeTruthy();
      await expect.poll(() => page.evaluate(sourceId => {
        const preview = (window as any).__fernworkPdfDragPreview;
        return preview?.sourceId === sourceId && preview?.targetKind === 'image' &&
          preview?.previewKind === 'raster' && preview?.ready === true;
      }, moverSourceId), { timeout: 30_000 }).toBe(true);
      const warmComposition = await compositionState(page);
      const nativeBefore = await nativeMover(page);
      const originalPage = (await surface.boundingBox())!;
      const originalScaleX = originalPage.width / fixture.page.width;
      const originalScaleY = originalPage.height / fixture.page.height;
      const nativeTopLeft = {
        x: originalPage.x + nativeBefore.left * originalScaleX,
        y: originalPage.y + (fixture.page.height - nativeBefore.top) * originalScaleY,
      };
      const start = {
        x: nativeTopLeft.x + 0.25 * (nativeBefore.right - nativeBefore.left) * originalScaleX,
        y: nativeTopLeft.y + 0.3 * (nativeBefore.top - nativeBefore.bottom) * originalScaleY,
      };
      const initialHit = await page.evaluate(point => {
        const element = document.elementFromPoint(point.x, point.y);
        return element?.closest('.oo-pdf-imagebox,.oo-pdf-native-object.type-image')
          ?.getAttribute('data-source-id') || null;
      }, start);
      expect(initialHit, 'real pointerdown must hit the native image').toBe(await mover.getAttribute('data-source-id'));
      const anchor = { x: (start.x - nativeTopLeft.x) / originalScaleX,
        y: (start.y - nativeTopLeft.y) / originalScaleY };
      const pointer = { x: start.x + 52, y: start.y + 17 };
      await installGates(page);
      await page.mouse.move(start.x, start.y);
      await page.mouse.down();
      await page.mouse.move(pointer.x, pointer.y, { steps: 16 });
      const armedComposition = await compositionState(page);
      const beforeChange = { mover: await mover.boundingBox(), preview: await previewRect(page, mover),
        sheet: await surface.boundingBox() };
      if (change === 'scroll') {
        const scrollBefore = await viewport.evaluate(node => (node as HTMLElement).scrollLeft);
        await viewport.evaluate(node => { (node as HTMLElement).scrollLeft += 85; });
        await expect.poll(() => viewport.evaluate(node => (node as HTMLElement).scrollLeft))
          .toBeGreaterThan(scrollBefore + 50);
      } else if (change === 'wheel-scroll') {
        const scrollBefore = await viewport.evaluate(node => (node as HTMLElement).scrollTop);
        await page.mouse.wheel(0, 180);
        await expect.poll(() => viewport.evaluate(node => (node as HTMLElement).scrollTop))
          .toBeGreaterThan(scrollBefore + 50);
      } else {
        const widthBefore = (await surface.boundingBox())!.width;
        await page.mouse.wheel(0, -180);
        await expect.poll(async () => (await surface.boundingBox())!.width)
          .toBeGreaterThan(widthBefore + 5);
      }
      await page.evaluate(() => new Promise<void>(resolve =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      const currentPage = (await surface.boundingBox())!;
      const scaleX = currentPage.width / fixture.page.width;
      const scaleY = currentPage.height / fixture.page.height;
      const expectedVisual = { x: pointer.x - anchor.x * scaleX,
        y: pointer.y - anchor.y * scaleY };
      const heldMover = (await mover.boundingBox())!;
      const heldPreview = await previewRect(page, mover);
      const report = { change, moverSourceId, warmComposition, armedComposition,
        heldComposition: await compositionState(page), nativeBefore, start, pointer, anchor,
        beforeChange, currentPage, expectedVisual, heldMover, heldPreview };
      writeFileSync(testInfo.outputPath(`${change}-held-anchor.json`), JSON.stringify(report, null, 2));
      const heldPng = await page.screenshot({ path: testInfo.outputPath(`${change}-held.png`), scale: 'css' });
      expect(heldPreview.kind, 'warmed eligible native image must show actual composition ink').toBe('native');
      expect(orangeInkAtCenter(heldPng, heldPreview.rect!),
        'moving image preview must paint orange fixture ink, not just an empty hitbox').toBeGreaterThan(8);
      // The compositor's hidden geometry window intentionally includes equal
      // AA padding around the native source; compare its inner ink bounds to
      // the unpadded image geometry, while the screenshot checks actual paint.
      const previewPadding = { x: (heldPreview.rect!.width - heldMover.width) / 2,
        y: (heldPreview.rect!.height - heldMover.height) / 2 };
      expect(Math.abs(heldPreview.rect!.x + previewPadding.x - expectedVisual.x),
        'visible held target must keep its off-center X grab point under the stationary cursor')
        .toBeLessThan(2);
      expect(Math.abs(heldPreview.rect!.y + previewPadding.y - expectedVisual.y),
        'visible held target must keep its off-center Y grab point under the stationary cursor')
        .toBeLessThan(2);
      await page.mouse.up();
      await expect.poll(() => page.evaluate(() => (window as any).__viewportAnchorGates.commits.length))
        .toBeGreaterThan(0);
      const heldAfterRelease = await previewRect(page, mover);
      expect(heldAfterRelease.kind, 'release must retain the native image composition').toBe('native');
      expect(heldAfterRelease.rect).toBeTruthy();
      expect(Math.abs(heldAfterRelease.rect!.x + previewPadding.x - expectedVisual.x),
        'release target X stays at the same stationary-pointer anchor').toBeLessThan(2);
      expect(Math.abs(heldAfterRelease.rect!.y + previewPadding.y - expectedVisual.y),
        'release target Y stays at the same stationary-pointer anchor').toBeLessThan(2);
      await releaseGates(page);
      await expect.poll(() => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)),
        { timeout: 30_000 }).toBeGreaterThan(0);
      const live = await nativeMover(page);
      const expectedLeft = (pointer.x - currentPage.x) / scaleX - anchor.x;
      const expectedTop = fixture.page.height - ((pointer.y - currentPage.y) / scaleY - anchor.y);
      const expectedBottom = expectedTop - (nativeBefore.top - nativeBefore.bottom);
      const download = page.waitForEvent('download');
      await page.getByRole('button', { name: 'Save PDF', exact: true }).click();
      const exported = testInfo.outputPath(`${change}-committed.pdf`);
      await (await download).saveAs(exported);
      const reopened = await page.context().newPage();
      await reopened.addInitScript(() => { (window as any).__fernworkPdfDebug = true; });
      await openPdfTools(reopened, 'document');
      await uploadPdf(reopened, exported);
      await expect(reopened.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
      const persisted = await nativeMover(reopened);
      writeFileSync(testInfo.outputPath(`${change}-native-geometry.json`), JSON.stringify({
        expected: { left: expectedLeft, bottom: expectedBottom }, live, persisted,
        originalPage, currentPage, anchor, start, pointer,
      }, null, 2));
      expect(Math.abs(live.left - persisted.left)).toBeLessThan(0.05);
      expect(Math.abs(live.bottom - persisted.bottom)).toBeLessThan(0.05);
      expect(Math.abs(persisted.left - expectedLeft)).toBeLessThan(1);
      expect(Math.abs(persisted.bottom - expectedBottom)).toBeLessThan(1);
      await reopened.close();
    });
}
