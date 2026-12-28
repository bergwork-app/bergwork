import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { decodePng } from '../helpers/drag-composition-pixels';
import { clickZoom, openPdfTools, selectAllObjects, uploadPdf } from './util';

// A selected-object prewarm may be retriggered when visible R0 tile coverage
// settles. That must not replace an already armed native drag lease.
test.describe.configure({ mode: 'serial' });
const artifactRoot = path.resolve('test/artifacts/drag-tile-prewarm');
const tilePageSize = { width: 2000, height: 1300 };
let tilePagePdf = '';
const nativeOverlay = '.oo-pdf-drag-composition[data-preview-kind="native-composition"]';
let fixture: { page: { width: number; height: number }; cases: Record<string, {
  references: { p0: string }; sourceBounds: { x: number; y: number; width: number; height: number };
}> };

test.beforeAll(async ({}, info) => {
  const dir = path.join(artifactRoot, `worker-${info.workerIndex}`);
  mkdirSync(dir, { recursive: true });
  execFileSync(process.execPath,
    ['test/helpers/create-drag-composition-fixture.mjs', dir, 'image-over-raster']);
  fixture = JSON.parse(readFileSync(path.join(dir, 'metadata.json'), 'utf8'));
  const document = await PDFDocument.load(readFileSync(
    fixture.cases['image-over-raster'].references.p0));
  document.getPage(0).setMediaBox(0, 0, tilePageSize.width, tilePageSize.height);
  tilePagePdf = path.join(dir, 'image-over-raster-large-page.pdf');
  writeFileSync(tilePagePdf, await document.save({ useObjectStreams: false }));
});

async function installObservation(page: Page) {
  await page.addInitScript(() => {
    (window as any).__fernworkPdfDebug = true;
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
    const state = { phase: 'load', posts: [] as any[], heldTiles: [] as Array<{
      info: any; release: () => void }>, tileGateEnabled: false };
    const original = Worker.prototype.postMessage;
    (Worker.prototype as any).postMessage = function(this: Worker, message: any, ...rest: any[]) {
      if (typeof message?.requestId === 'string' &&
          ['render', 'renderDragComposition', 'cancelRender', 'applyTransaction'].includes(message.type)) {
        state.posts.push({ at: performance.now(), phase: state.phase,
          type: message.type, requestId: message.requestId,
          jobId: message.payload?.jobId || '', revision: Number(message.revision),
          targetKind: message.payload?.targetKind || '',
          sourceRect: message.payload?.edit && { x: message.payload.edit.x,
            y: message.payload.edit.y, w: message.payload.edit.w, h: message.payload.edit.h } });
      }
      return (original as any).call(this, message, ...rest);
    };
    (window as any).__tilePrewarmProof = state;
  });
}

async function mover(page: Page, pageSize = fixture.page): Promise<Locator> {
  const scenario = fixture.cases['image-over-raster'];
  const surface = page.locator('.oo-pdf-page-surface').first();
  const pageBox = await surface.boundingBox();
  expect(pageBox).toBeTruthy();
  const bounds = scenario.sourceBounds;
  const expected = { x: pageBox!.x + (bounds.x + bounds.width / 2) * pageBox!.width / pageSize.width,
    y: pageBox!.y + (pageSize.height - bounds.y - bounds.height / 2)
      * pageBox!.height / pageSize.height };
  const candidates = page.locator('.oo-pdf-imagebox,.oo-pdf-native-object.type-image');
  let best = -1, distance = Infinity;
  for (let index = 0; index < await candidates.count(); index += 1) {
    const box = await candidates.nth(index).boundingBox();
    if (!box) continue;
    const next = Math.hypot(box.x + box.width / 2 - expected.x,
      box.y + box.height / 2 - expected.y);
    if (next < distance) { best = index; distance = next; }
  }
  expect(best).toBeGreaterThanOrEqual(0);
  expect(distance).toBeLessThan(35);
  return candidates.nth(best);
}

async function setup(page: Page, { requireTiles = false } = {}) {
  await page.setViewportSize({ width: requireTiles ? 2400 : 900, height: 850 });
  // The tile cases gate a visible tile that is first rendered after the pan. Parallel render workers (K8) often have
  // the whole overscan ring ready before it, so nothing new is left to gate; these cases keep the serial topology.
  if (requireTiles) await page.addInitScript(() => localStorage.setItem('oo-pdf-render-workers', 'helpers'));
  await installObservation(page);
  await openPdfTools(page, 'document');
  await uploadPdf(page, requireTiles ? tilePagePdf : fixture.cases['image-over-raster'].references.p0);
  await expect(page.locator('.oo-pdf-viewport'))
    .toHaveAttribute('data-pdf-session-status', 'open');
  await selectAllObjects(page);
  const surface = page.locator('.oo-pdf-page-surface').first();
  await expect(surface.locator('canvas.oo-pdf-page-canvas'))
    .toHaveAttribute('data-render-revision', '0', { timeout: 30_000 });
  if (!requireTiles) for (let index = 0; index < 8; index += 1) await clickZoom(page, 'in');
  // A larger MediaBox preserves the same native image object and background
  // paint while entering the real tile regime at a moderate display scale.
  // Keep zoom fixed once selected, then expose new tiles by panning.
  if (requireTiles) {
    let tileSetup: { required: boolean; factor: number } | null = null;
    for (let index = 0; index < 32; index += 1) {
      await page.evaluate(() => new Promise<void>(resolve =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      tileSetup = await page.evaluate(pageWidth => {
        const runtime = (window as any).__fernworkPdfDebugRuntime;
        const pageId = document.querySelector<HTMLElement>('.oo-pdf-sheet[data-page-id]')?.dataset.pageId;
        const surface = document.querySelector<HTMLElement>('.oo-pdf-page-surface');
        return { required: runtime?.visibleTileCoverageByPage?.get(pageId)?.required === true,
          factor: Number(surface?.getBoundingClientRect().width || 0) / pageWidth };
      }, tilePageSize.width);
      if (tileSetup.required && tileSetup.factor >= 1.7) break;
      if (tileSetup.factor > 2.25) break;
      await clickZoom(page, 'in');
    }
    writeFileSync(test.info().outputPath('tile-setup-zoom.json'), JSON.stringify({
      pageSize: tilePageSize, tileSetup,
    }, null, 2));
    expect(tileSetup?.required, 'the selected page must actually require high-resolution tiles').toBe(true);
    expect(tileSetup?.factor, 'the large page must stay near the moderate 1.7–2.25 zoom regime')
      .toBeGreaterThanOrEqual(1.7);
    expect(tileSetup?.factor).toBeLessThanOrEqual(2.25);
    await expect(surface.locator('canvas.oo-pdf-page-canvas'))
      .toHaveAttribute('data-tile-covered', 'true', { timeout: 30_000 });
  }
  const image = await mover(page, requireTiles ? tilePageSize : fixture.page);
  await image.scrollIntoViewIfNeeded();
  if (requireTiles) {
    // Leave the original source visible after an 800px pan, while retaining
    // ample raster crop to the right of its dragged destination.
    await page.evaluate(sourceId => {
      const viewport = document.querySelector<HTMLElement>('.oo-pdf-viewport');
      const imageNode = [...document.querySelectorAll<HTMLElement>(
        '.oo-pdf-imagebox,.oo-pdf-native-object.type-image')].find(node =>
        node.dataset.sourceId === sourceId);
      if (!viewport || !imageNode) return;
      const viewportBox = viewport.getBoundingClientRect();
      const imageBox = imageNode.getBoundingClientRect();
      viewport.scrollLeft += imageBox.left + imageBox.width / 2 -
        (viewportBox.left + 1000);
    }, await image.getAttribute('data-source-id'));
    await expect(surface.locator('canvas.oo-pdf-page-canvas'))
      .toHaveAttribute('data-tile-covered', 'true', { timeout: 30_000 });
  }
  if (requireTiles) {
    const imageBox = await image.boundingBox();
    const viewportBox = await page.locator('.oo-pdf-viewport').boundingBox();
    expect(imageBox && viewportBox).toBeTruthy();
    const originalAfterPanLeft = imageBox!.x - 800;
    const originalAfterPanRight = imageBox!.x + imageBox!.width - 800;
    const visibleOriginalAfterPan = Math.min(originalAfterPanRight,
      viewportBox!.x + viewportBox!.width) - Math.max(originalAfterPanLeft, viewportBox!.x);
    writeFileSync(test.info().outputPath('tile-prepared-position.json'), JSON.stringify({
      imageBox, viewportBox, visibleOriginalAfterPan,
    }, null, 2));
    expect(visibleOriginalAfterPan,
      'the original source must remain in the viewport after the tile-revealing pan')
      .toBeGreaterThan(20);
    const left = Math.max(imageBox!.x + 4, viewportBox!.x + 4);
    const right = Math.min(imageBox!.x + imageBox!.width - 4,
      viewportBox!.x + viewportBox!.width - 4);
    expect(right - left).toBeGreaterThan(20);
    await page.mouse.click((left + right) / 2, imageBox!.y + imageBox!.height * 0.35);
  } else await image.click();
  await expect(image).toHaveAttribute('aria-pressed', 'true');
  if (requireTiles) {
    const layersButton = page.locator('[data-pdf-layers-trigger]');
    if (await layersButton.getAttribute('aria-pressed') === 'true')
      await layersButton.click();
    await expect(layersButton).toHaveAttribute('aria-pressed', 'false');
    await image.scrollIntoViewIfNeeded();
    await expect(image).toHaveAttribute('aria-pressed', 'true');
    await expect(surface.locator('canvas.oo-pdf-page-canvas'))
      .toHaveAttribute('data-tile-covered', 'true', { timeout: 30_000 });
  }
  const sourceId = await image.getAttribute('data-source-id');
  expect(sourceId).toBeTruthy();
  try {
    await expect.poll(() => page.evaluate(id => {
      const preview = (window as any).__fernworkPdfDragPreview;
      return preview?.sourceId === id && preview.previewKind === 'raster' && preview.ready === true;
    }, sourceId), { timeout: 30_000 }).toBe(true);
  } catch (error) {
    writeFileSync(test.info().outputPath('tile-setup-prewarm-failure.json'), JSON.stringify({
      sourceId,
      state: await page.evaluate(() => ({
        preview: (window as any).__fernworkPdfDragPreview || null,
        admissions: (window as any).__fernworkPdfDragAdmissionEvents || [],
        posts: (window as any).__tilePrewarmProof?.posts || [],
      })),
    }, null, 2));
    throw error;
  }
  const warm = await page.evaluate(id => ({
    preview: (window as any).__fernworkPdfDragPreview,
    admissions: [...((window as any).__fernworkPdfDragAdmissionEvents || [])]
      .filter((event: any) => event.sourceId === id),
  }), sourceId);
  const warmAdmission = [...warm.admissions].reverse().find((event: any) =>
    event.admitted && event.jobId === warm.preview.jobId);
  expect(warmAdmission?.sourceRect, 'the source geometry of the prepared raster').toBeTruthy();
  // A selected tap can cycle overlapping objects for 450 ms.
  await page.waitForTimeout(500);
  return { image, surface, sourceId: sourceId!, warmJobId: warm.preview.jobId,
    nativeSourceRect: warmAdmission.sourceRect };
}

async function gateNewVisibleTiles(page: Page) {
  await page.evaluate(() => {
    const state = (window as any).__tilePrewarmProof;
    state.tileGateEnabled = true;
    (window as any).__fernworkPdfTileGate = (info: any) => {
      if (!state.tileGateEnabled || Number(info.revision) !== 0 || !info.tile) return;
      return new Promise<void>(release => state.heldTiles.push({ info, release }));
    };
  });
}

async function releaseTiles(page: Page) {
  await page.evaluate(() => {
    const state = (window as any).__tilePrewarmProof;
    state.tileGateEnabled = false;
    (window as any).__fernworkPdfTileGate = undefined;
    for (const tile of state.heldTiles.splice(0)) tile.release();
  });
}

async function revealNewTilesDuringPointer(page: Page, image: Locator, info: TestInfo) {
  const pan = await page.evaluate(() => {
    const viewport = document.querySelector<HTMLElement>('.oo-pdf-viewport');
    if (!viewport) return null;
    const before = viewport.scrollLeft;
    viewport.scrollLeft = Math.min(viewport.scrollWidth - viewport.clientWidth, before + 800);
    return { before, after: viewport.scrollLeft, max: viewport.scrollWidth - viewport.clientWidth };
  });
  writeFileSync(info.outputPath('tile-pan-prerequisite.json'), JSON.stringify({ pan }, null, 2));
  expect(pan).toBeTruthy();
  expect(pan!.after - pan!.before, 'the active-pointer pan must expose a new viewport region')
    .toBeGreaterThan(700);
  try {
    await expect.poll(() => page.evaluate(() =>
      (window as any).__tilePrewarmProof.heldTiles.length),
    { timeout: 10_000 }).toBeGreaterThan(0);
  } catch (error) {
    writeFileSync(info.outputPath('tile-gate-no-held-tiles.json'), JSON.stringify({
      pan, state: await page.evaluate(() => ({
        heldTiles: (window as any).__tilePrewarmProof.heldTiles.map((entry: any) => entry.info),
        posts: (window as any).__tilePrewarmProof.posts,
        admissions: (window as any).__fernworkPdfDragAdmissionEvents || [],
      })),
    }, null, 2));
    throw error;
  }
  const probe = await page.evaluate(() => ({
    held: (window as any).__tilePrewarmProof.heldTiles.length,
    heldTiles: (window as any).__tilePrewarmProof.heldTiles.map((entry: any) => entry.info),
    recentPosts: (window as any).__tilePrewarmProof.posts.slice(-12),
    pageWidth: document.querySelector('.oo-pdf-page-surface')?.getBoundingClientRect().width,
  }));
  writeFileSync(info.outputPath('tile-gate-before-coverage-assert.json'), JSON.stringify({
    pan, probe,
  }, null, 2));
  expect(probe.held, `a new R0 visible tile must be gated: ${JSON.stringify(probe)}`)
    .toBeGreaterThan(0);
  await expect(image).toBeVisible();
  await expect(image).toHaveAttribute('aria-pressed', 'true');
  const coverage = () => page.evaluate(() => {
    const runtime = (window as any).__fernworkPdfDebugRuntime;
    const pageId = document.querySelector<HTMLElement>('.oo-pdf-sheet[data-page-id]')?.dataset.pageId;
    return runtime?.visibleTileCoverageByPage?.get(pageId) || null;
  });
  await expect.poll(async () => (await coverage())?.revision).toBe(0);
  await expect.poll(async () => (await coverage())?.required,
    { message: 'the page must stay in the actual tile-rendering regime' }).toBe(true);
  await expect.poll(async () => (await coverage())?.covered,
    { message: 'the gated R0 grid must not yet be fully covered' }).toBe(false);
  return { ...probe, pan };
}

async function releaseAndWaitForTileCoverage(page: Page) {
  await releaseTiles(page);
  await expect.poll(() => page.evaluate(() => {
    const runtime = (window as any).__fernworkPdfDebugRuntime;
    const pageId = document.querySelector<HTMLElement>('.oo-pdf-sheet[data-page-id]')?.dataset.pageId;
    const coverage = runtime?.visibleTileCoverageByPage?.get(pageId);
    return coverage?.revision === 0 && coverage?.covered === true;
  }), { timeout: 30_000 }).toBe(true);
}

function orangeInkAtCenter(png: Uint8Array, rect: { x: number; y: number; width: number; height: number }) {
  const decoded = decodePng(png);
  let orange = 0;
  for (let dy = -3; dy <= 3; dy += 1) for (let dx = -3; dx <= 3; dx += 1) {
    const x = Math.round(rect.x + rect.width / 2 + dx);
    const y = Math.round(rect.y + rect.height / 2 + dy);
    if (x < 0 || y < 0 || x >= decoded.width || y >= decoded.height) continue;
    const offset = (y * decoded.width + x) * 4;
    const [r, g, b, a] = decoded.rgba.subarray(offset, offset + 4);
    if (a > 200 && r > g + 20 && r > b + 35) orange += 1;
  }
  return orange;
}

async function compositionCropContainment(page: Page) {
  return page.locator(nativeOverlay).evaluate(root => {
    const crop = root.getBoundingClientRect();
    const target = root.querySelector<HTMLElement>('.oo-pdf-drag-composition-window.is-destination');
    const destination = target?.getBoundingClientRect();
    return { crop: crop.toJSON(), destination: destination?.toJSON() || null,
      destinationDisplay: target && getComputedStyle(target).display,
      contained: Boolean(destination && target && getComputedStyle(target).display !== 'none' &&
        destination.left >= crop.left - 2 && destination.top >= crop.top - 2 &&
        destination.right <= crop.right + 2 && destination.bottom <= crop.bottom + 2) };
  });
}

async function snapshot(page: Page) {
  return page.evaluate(() => {
    const runtime = (window as any).__fernworkPdfDebugRuntime;
    const pageId = document.querySelector<HTMLElement>('.oo-pdf-sheet[data-page-id]')?.dataset.pageId;
    const surface = document.querySelector<any>('.oo-pdf-page-surface');
    const viewport = document.querySelector<HTMLElement>('.oo-pdf-viewport');
    return {
      at: performance.now(),
      posts: [...(window as any).__tilePrewarmProof.posts],
      admissions: [...((window as any).__fernworkPdfDragAdmissionEvents || [])],
      pointerCount: Number(surface?.pdfActiveDragPointers?.size || 0),
      preview: (window as any).__fernworkPdfDragPreview || null,
      heldTiles: (window as any).__tilePrewarmProof.heldTiles.map((entry: any) => entry.info),
      coverage: runtime?.visibleTileCoverageByPage?.get(pageId) || null,
      atomicPlans: runtime?.atomicGeneration?.planSwitches?.() || [],
      atomicBarrier: runtime?.atomicGeneration?.hasBarrier?.(pageId) || false,
      shownRevision: surface?.dataset.shownRevision || null,
      preparedRevision: surface?.dataset.preparedRevision || null,
      tileCovered: surface?.querySelector('.oo-pdf-page-canvas')?.getAttribute('data-tile-covered'),
      overlayCount: document.querySelectorAll('.oo-pdf-drag-composition[data-preview-kind="native-composition"]').length,
      viewportScroll: viewport && { left: viewport.scrollLeft, top: viewport.scrollTop },
    };
  });
}

function sameRect(actual: any, expected: any) {
  return ['x', 'y', 'w', 'h'].every(key =>
    Number.isFinite(Number(actual?.[key])) &&
    Math.abs(Number(actual[key]) - Number(expected?.[key])) < 0.03);
}

for (const mode of ['escape', 'no-op', 'commit'] as const) {
  test(`tile coverage settling during ${mode} does not reprepare an active image drag`,
    async ({ page }, info) => {
      test.setTimeout(150_000);
      const { image, surface, sourceId, warmJobId, nativeSourceRect } = await setup(page,
        { requireTiles: true });
      await gateNewVisibleTiles(page);
      const box = await image.boundingBox();
      expect(box).toBeTruthy();
      const viewport = await page.locator('.oo-pdf-viewport').boundingBox();
      expect(viewport).toBeTruthy();
      const hitLeft = Math.max(box!.x + 3, viewport!.x + 3);
      const hitRight = Math.min(box!.x + box!.width - 3, viewport!.x + viewport!.width - 3);
      expect(hitRight - hitLeft, 'the image must remain a real visible pointer target').toBeGreaterThan(12);
      const start = { x: (hitLeft + hitRight) / 2, y: box!.y + box!.height * 0.3 };
      await page.mouse.move(start.x, start.y);
      const before = await snapshot(page);
      await page.mouse.down();
      if (mode !== 'no-op') await page.mouse.move(start.x + 52, start.y + 17, { steps: 12 });
      if (mode !== 'no-op') {
        try { await expect(page.locator(nativeOverlay)).toBeVisible(); }
        catch (error) {
          writeFileSync(info.outputPath(`${mode}-missing-native-overlay.json`),
            JSON.stringify({ sourceId, warmJobId, before, failed: await snapshot(page) }, null, 2));
          throw error;
        }
        await expect.poll(() => page.evaluate(id => {
          const preview = (window as any).__fernworkPdfDragPreview;
          return preview?.sourceId === id && preview.previewKind === 'raster' && preview.ready === true;
        }, sourceId), { timeout: 30_000 }).toBe(true);
        await expect.poll(() => surface.evaluate(node =>
          ((node as any).pdfActiveDragPointers as Set<number> | undefined)?.size || 0))
          .toBeGreaterThan(0);
      }
      const cropBeforePan = mode === 'no-op' ? null : await compositionCropContainment(page);
      writeFileSync(info.outputPath(`${mode}-crop-before-pan.json`), JSON.stringify({
        sourceId, warmJobId, cropBeforePan,
      }, null, 2));
      if (cropBeforePan) {
        expect(cropBeforePan.contained,
          'the warm destination must fit inside its native raster crop before panning').toBe(true);
        expect(cropBeforePan.crop.right - cropBeforePan.destination!.right,
          'the prepared raster must have enough rightward crop slack for the tile-revealing pan')
          .toBeGreaterThan(810);
      }
      const beforeRelease = await snapshot(page);
      const tileDuringPointer = await revealNewTilesDuringPointer(page, image, info);
      await releaseAndWaitForTileCoverage(page);
      const active = await snapshot(page);
      expect(active.posts.filter((post: any) => post.type === 'renderDragComposition' &&
        post.at >= beforeRelease.at && post.at <= active.at),
      'settled tile coverage must not start a new composition request during the active drag').toHaveLength(0);
      let visibleInk = 0;
      const cropAfterPan = mode === 'no-op' ? null : await compositionCropContainment(page);
      writeFileSync(info.outputPath(`${mode}-crop-after-pan.json`), JSON.stringify({
        sourceId, warmJobId, cropBeforePan, cropAfterPan,
        tileDuringPointer, beforeRelease, active,
      }, null, 2));
      if (cropAfterPan) expect(cropAfterPan.contained,
        'the destination must remain inside the retained raster crop after panning').toBe(true);
      if (mode !== 'no-op') {
        const overlay = page.locator(nativeOverlay);
        await expect(overlay).toBeVisible();
        const destination = await overlay.locator('.oo-pdf-drag-composition-window.is-destination')
          .boundingBox();
        expect(destination).toBeTruthy();
        visibleInk = orangeInkAtCenter(await page.screenshot({ scale: 'css' }), destination!);
        expect(visibleInk, 'decoded native orange image ink must remain visible').toBeGreaterThan(8);
      }
      writeFileSync(info.outputPath(`${mode}-active-tile-prewarm.json`), JSON.stringify({
        sourceId, warmJobId, tileDuringPointer, cropBeforePan, cropAfterPan,
        before, beforeRelease, active, visibleInk,
      }, null, 2));
      // A completed worker job can still receive a cancellation control when
      // zoom replaces the loader callback. The decoded bitmap stays owned by
      // the drag; its unchanged identity and painted pixels are the gate.
      if (mode !== 'no-op') {
        expect(active.preview?.jobId).toBe(beforeRelease.preview?.jobId);
        expect(active.preview?.previewKind).toBe('raster');
        expect(active.preview?.ready).toBe(true);
      }
      const idleAt = await page.evaluate(() => performance.now());
      if (mode === 'escape') await page.keyboard.press('Escape');
      await page.mouse.up();
      if (mode === 'commit') {
        await expect.poll(() => page.evaluate(() =>
          Number((window as any).__fernworkPdfSession?.revision || 0)),
        { timeout: 30_000 }).toBe(1);
        await expect(surface).toHaveAttribute('data-shown-revision', '1', { timeout: 30_000 });
        await expect.poll(() => page.evaluate(id => {
          const preview = (window as any).__fernworkPdfDragPreview;
          const admitted = ((window as any).__fernworkPdfDragAdmissionEvents || []).find((event: any) =>
            event.sourceId === id && event.revision === 1 &&
            event.caller === 'selection-prewarm' && event.admitted);
          return Boolean(admitted && preview?.jobId === admitted.jobId &&
            preview.sourceId === id && preview.previewKind === 'raster' && preview.ready === true);
        }, sourceId), { timeout: 30_000 }).toBe(true);
      } else {
        await expect.poll(() => surface.evaluate(node =>
          ((node as any).pdfActiveDragPointers as Set<number> | undefined)?.size || 0))
          .toBe(0);
        const idleSelection = async () => image.evaluate(node => {
          const box = node.getBoundingClientRect();
          const viewport = document.querySelector<HTMLElement>('.oo-pdf-viewport')?.getBoundingClientRect();
          return { connected: node.isConnected, selected: node.getAttribute('aria-pressed'),
            sourceRect: box.toJSON(), viewport: viewport?.toJSON() || null,
            visibleWidth: viewport ? Math.min(box.right, viewport.right) -
              Math.max(box.left, viewport.left) : null };
        });
        writeFileSync(info.outputPath(`${mode}-idle-selection-before-retry.json`), JSON.stringify({
          idleAt, selection: await idleSelection(), state: await snapshot(page),
        }, null, 2));
        if (mode === 'no-op') {
          try {
            await expect.poll(() => page.evaluate(({ at, id }) =>
              ((window as any).__fernworkPdfDragAdmissionEvents || []).filter((event: any) =>
                event.at >= at && event.caller === 'selection-prewarm' && event.sourceId === id).length,
            { at: idleAt, id: sourceId }), { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
          } catch (error) {
            writeFileSync(info.outputPath(`${mode}-idle-retry-failure.json`), JSON.stringify({
              idleAt, selection: await idleSelection(), state: await snapshot(page),
            }, null, 2));
            throw error;
          }
        } else {
          await expect(image).toHaveAttribute('aria-pressed', 'false');
        }
      }
      await page.evaluate(() => new Promise<void>(resolve =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      const after = await snapshot(page);
      const idleAttempts = after.admissions.filter((event: any) => event.at >= idleAt &&
        event.caller === 'selection-prewarm' && event.sourceId === sourceId);
      writeFileSync(info.outputPath(`${mode}-tile-prewarm.json`), JSON.stringify({
        sourceId, warmJobId, nativeSourceRect, before, active, after, idleAttempts,
      }, null, 2));
      if (mode === 'no-op') {
        // The idle recheck effect may run a second time once tile coverage
        // settles; the contract is one admitted Worker job, with that recheck
        // reusing the exact job, source, revision and native geometry instead
        // of preparing again. A recheck on every render would exceed two.
        expect(idleAttempts.length, 'at most one idle recheck after the admitted one')
          .toBeLessThanOrEqual(2);
        const admittedIdle = idleAttempts.filter((event: any) => event.admitted);
        expect(admittedIdle, 'one admitted current-source recheck after the pointer becomes idle')
          .toHaveLength(1);
        const idleJobId = admittedIdle[0].jobId;
        expect(idleJobId).toBeTruthy();
        for (const attempt of idleAttempts) {
          expect(attempt.admitted || attempt.reason === 'reused-existing',
            'a later idle recheck may only reuse the admitted job').toBe(true);
          expect(attempt.jobId).toBe(idleJobId);
          expect(attempt.revision).toBe(0);
          expect(attempt.pointerActive).toBe(false);
          expect(sameRect(attempt.sourceRect, nativeSourceRect),
            'idle retry must use native source geometry, not the translated draft').toBe(true);
        }
        const idlePosts = after.posts.filter((post: any) => post.type === 'renderDragComposition' &&
          post.at >= idleAt);
        expect(idlePosts.length).toBeLessThanOrEqual(1);
        expect(idlePosts.every((post: any) => post.jobId === idleJobId && post.revision === 0 &&
          sameRect(post.sourceRect, nativeSourceRect)),
        'the only idle Worker request must be the admitted job at native geometry').toBe(true);
      } else if (mode === 'escape') {
        expect(after.pointerCount).toBe(0);
        expect(after.overlayCount).toBe(0);
        expect(idleAttempts, 'Escape cleared selection, so no idle preparation is wanted').toHaveLength(0);
        expect(after.posts.filter((post: any) => post.type === 'renderDragComposition' &&
          post.at >= idleAt && post.revision === 0),
        'deselection must not prepare another R0 raster').toHaveLength(0);
      } else {
        expect(after.posts.filter((post: any) => post.type === 'renderDragComposition' &&
          post.at >= idleAt && post.revision === 0),
        'committed release must not create another R0 preparation').toHaveLength(0);
        expect(idleAttempts.filter((event: any) => event.revision === 0 && event.admitted),
          'idle recheck may not admit a stale R0 request after commit').toHaveLength(0);
        const r1Posts = after.posts.filter((post: any) => post.type === 'renderDragComposition' &&
          post.at >= idleAt && post.revision === 1);
        const r1Prewarm = idleAttempts.filter((event: any) => event.revision === 1 &&
          event.admitted && event.jobId === r1Posts[0]?.jobId);
        expect(r1Posts, 'one current-revision prewarm must follow committed paint').toHaveLength(1);
        expect(r1Prewarm, 'R1 request must be the selected-source idle prewarm').toHaveLength(1);
        expect(Math.abs(Number(r1Prewarm[0].sourceRect?.x) - Number(nativeSourceRect.x)),
          'R1 prewarm must use the moved native source position').toBeGreaterThan(2);
        const r1JobId = r1Posts[0].jobId;
        expect(after.preview?.jobId).toBe(r1JobId);
        const nextBox = await image.boundingBox();
        expect(nextBox).toBeTruthy();
        const nextStart = { x: nextBox!.x + nextBox!.width * 0.45,
          y: nextBox!.y + nextBox!.height * 0.35 };
        await page.mouse.move(nextStart.x, nextStart.y);
        await page.mouse.down();
        await page.mouse.move(nextStart.x + 19, nextStart.y + 10, { steps: 8 });
        await expect(page.locator(nativeOverlay)).toBeVisible();
        const reused = await snapshot(page);
        expect(reused.preview?.jobId, 'the next gesture must use the prepared R1 raster').toBe(r1JobId);
        expect(reused.posts.filter((post: any) => post.type === 'renderDragComposition' &&
          post.revision === 1), 'the next gesture may not prepare a duplicate R1 raster').toHaveLength(1);
        writeFileSync(info.outputPath('commit-next-gesture-reuse.json'), JSON.stringify({
          sourceId, r1JobId, r1Prewarm, after, reused,
        }, null, 2));
        await page.keyboard.press('Escape');
        await page.mouse.up();
      }
    });
}

test('a committed fixed-zoom image gets one R1 idle prewarm reused by the next gesture',
  async ({ page }, info) => {
    test.setTimeout(120_000);
    const { image, surface, sourceId, nativeSourceRect } = await setup(page);
    const box = await image.boundingBox();
    expect(box).toBeTruthy();
    const start = { x: box!.x + box!.width * 0.3,
      y: box!.y + box!.height * 0.35 };
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + 52, start.y + 17, { steps: 12 });
    await expect(page.locator(nativeOverlay)).toBeVisible();
    const beforeRelease = await snapshot(page);
    const releaseAt = await page.evaluate(() => performance.now());
    await page.mouse.up();
    await expect.poll(() => page.evaluate(() =>
      Number((window as any).__fernworkPdfSession?.revision || 0)),
    { timeout: 30_000 }).toBe(1);
    await expect(surface).toHaveAttribute('data-shown-revision', '1', { timeout: 30_000 });
    await expect.poll(() => page.evaluate(id => {
      const preview = (window as any).__fernworkPdfDragPreview;
      const admitted = ((window as any).__fernworkPdfDragAdmissionEvents || []).find((event: any) =>
        event.sourceId === id && event.revision === 1 &&
        event.caller === 'selection-prewarm' && event.admitted);
      return Boolean(admitted && preview?.jobId === admitted.jobId &&
        preview.sourceId === id && preview.previewKind === 'raster' && preview.ready === true);
    }, sourceId), { timeout: 30_000 }).toBe(true);
    const prepared = await snapshot(page);
    writeFileSync(info.outputPath('fixed-zoom-r1-prewarm.json'), JSON.stringify({
      sourceId, nativeSourceRect, beforeRelease, prepared,
    }, null, 2));
    const posts = prepared.posts.filter((post: any) => post.type === 'renderDragComposition' &&
      post.at >= releaseAt && post.revision === 1);
    const admissions = prepared.admissions.filter((event: any) => event.at >= releaseAt &&
      event.sourceId === sourceId && event.revision === 1 &&
      event.caller === 'selection-prewarm' && event.admitted);
    expect(posts, 'exactly one current-revision native preparation follows commit').toHaveLength(1);
    expect(admissions, 'the R1 job must belong to selected-source idle preparation').toHaveLength(1);
    expect(admissions[0].jobId).toBe(posts[0].jobId);
    expect(Math.abs(Number(admissions[0].sourceRect?.x) - Number(nativeSourceRect.x)),
      'R1 must prepare the moved source geometry').toBeGreaterThan(2);
    expect(prepared.preview?.jobId).toBe(posts[0].jobId);
    const nextBox = await image.boundingBox();
    expect(nextBox).toBeTruthy();
    const next = { x: nextBox!.x + nextBox!.width * 0.45,
      y: nextBox!.y + nextBox!.height * 0.35 };
    await page.mouse.move(next.x, next.y);
    await page.mouse.down();
    await page.mouse.move(next.x + 19, next.y + 10, { steps: 8 });
    await expect(page.locator(nativeOverlay)).toBeVisible();
    const reused = await snapshot(page);
    writeFileSync(info.outputPath('fixed-zoom-next-gesture.json'), JSON.stringify({
      sourceId, r1JobId: posts[0].jobId, reused,
    }, null, 2));
    expect(reused.preview?.jobId).toBe(posts[0].jobId);
    expect(reused.posts.filter((post: any) => post.type === 'renderDragComposition' &&
      post.revision === 1), 'next gesture must not start another R1 composition').toHaveLength(1);
    await page.keyboard.press('Escape');
    await page.mouse.up();
  });
