import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { assertDragArtwork, staticPagePixels } from './support/drag-artwork';
import { openLayers, openPdfTools, uploadPdf, selectAllObjects, pickFromStack } from './util';

const artifactRoot = path.resolve('test/artifacts/drag-composition');
let artifacts = artifactRoot;
type Fixture = { page: { width: number; height: number }; phases: Record<string, { x: number; y: number }>;
  cases: Record<string, { sourceText: string; targetKind: string;
    sourceBounds: { x: number; y: number; width: number; height: number };
    references: Record<string, string>;
    zones: Record<string, { source: { x: number; y: number; width: number; height: number };
      target: { x: number; y: number; width: number; height: number } }> }> };
let fixture: Fixture;

test.beforeAll(({}, info) => {
  // Repeat workers generate the same PDFs. Give each worker its own fixture
  // files so neither a PDF read nor a PNG read can catch a partial write.
  artifacts = path.join(artifactRoot, `worker-${info.workerIndex}`);
  mkdirSync(artifacts, { recursive: true });
  execFileSync(process.execPath, ['test/helpers/create-drag-composition-fixture.mjs', artifacts]);
  fixture = JSON.parse(readFileSync(path.join(artifacts, 'metadata.json'), 'utf8'));
});

for (const name of ['text-over-raster', 'text-under-raster', 'path-under-translucent', 'image-over-raster']) {
  test(`${name}: held preview matches native moved page in source and target zones`, async ({ page }, testInfo) => {
    const scenario = fixture.cases[name];
    const movedPixels = await staticPagePixels(page, scenario.references.p1);
    const empty = name === 'text-over-raster'
      ? await staticPagePixels(page, fixture.cases['image-over-raster-empty'].references.p1) : null;
    if (name === 'path-under-translucent') await page.addInitScript(() => {
      (window as any).__fernworkPdfDebug = true;
      const state = { posts: [] as Array<Record<string, unknown>>,
        replies: [] as Array<Record<string, unknown>>,
        leases: [] as Array<Record<string, unknown>> };
      (window as any).__pathCompositionDiagnostic = state;
      const original = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (this: Worker, message: any, ...rest: any[]) {
        if (!(this as any).__pathCompositionObserved) {
          (this as any).__pathCompositionObserved = true;
          this.addEventListener('message', event => {
            const data = event.data;
            if (typeof data?.requestId !== 'string') return;
            const request = state.posts.find(entry => entry.requestId === data.requestId);
            if (request?.type !== 'renderDragComposition' && request?.type !== 'cancelRender') return;
            state.replies.push({ at: performance.now(), requestId: data.requestId,
              type: request.type, ok: data.ok !== false,
              previewKind: data.result?.previewKind || '',
              reason: data.result?.reason || data.error?.message || '',
              timing: data.result?.timing || null });
          });
        }
        if (typeof message?.requestId === 'string' &&
            ['renderDragComposition', 'cancelRender'].includes(message.type)) {
          state.posts.push({ at: performance.now(), requestId: message.requestId,
            type: message.type, jobId: message.payload?.jobId || '',
            sourceId: message.payload?.sourceId || '', targetKind: message.payload?.targetKind || '',
            pageIndex: message.payload?.pageIndex, crop: message.payload?.crop || null });
        }
        return (original as any).call(this, message, ...rest);
      } as typeof Worker.prototype.postMessage;
    });
    await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
    await openPdfTools(page, 'document');
    await uploadPdf(page, scenario.references.p0);
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
    await selectAllObjects(page);
    let target = page.locator('.oo-pdf-textbox[data-source-text*="MOVE TEXT"]').first();
    if (scenario.targetKind !== 'ordinary-text') {
      const paths = scenario.targetKind === 'native-image'
        ? page.locator('.oo-pdf-imagebox,.oo-pdf-native-object.type-image')
        : page.locator('.oo-pdf-native-object.type-path');
      const surfaceRect = await page.locator('.oo-pdf-page-surface').first().boundingBox();
      expect(surfaceRect).toBeTruthy();
      const pageZoom = surfaceRect!.width / fixture.page.width;
      let closest = Infinity;
      for (let index = 0; index < await paths.count(); index += 1) {
        const box = await paths.nth(index).boundingBox();
        if (!box) continue;
        const expectedX = surfaceRect!.x + scenario.sourceBounds.x * pageZoom;
        const expectedY = surfaceRect!.y + (fixture.page.height - scenario.sourceBounds.y - scenario.sourceBounds.height) * pageZoom;
        const distance = Math.abs(box.x - expectedX) + Math.abs(box.y - expectedY) +
          Math.abs(box.width - scenario.sourceBounds.width * pageZoom) +
          Math.abs(box.height - scenario.sourceBounds.height * pageZoom);
        if (distance < closest) { closest = distance; target = paths.nth(index); }
      }
      expect(closest).toBeLessThan(20 * pageZoom);
    }
    await expect(target).toBeVisible();
    const surface = page.locator('.oo-pdf-page-surface').first();
    const surfaceBox = await surface.boundingBox();
    const targetBox = await target.boundingBox();
    expect(surfaceBox && targetBox).toBeTruthy();
    const zoom = surfaceBox!.width / fixture.page.width;
    const startX = targetBox!.x + targetBox!.width / 2;
    const startY = targetBox!.y + targetBox!.height / 2;
    // Every kind, ordinary text included, is selected by a real click (cycling
    // the hit stack when a raster lies above it) before the drag: the native
    // compositor is prepared for the selected source only.
    await expect(target).not.toHaveAttribute('aria-pressed', 'true');
    await page.mouse.click(startX, startY);
    for (let attempt = 0; attempt < 5 && await target.getAttribute('aria-pressed') !== 'true'; attempt += 1) {
      // Objects stacked at the point: pick the target from the stack chip's list (PDF-A17).
      if (!await pickFromStack(page, target)) break;
    }
    await expect(target).toHaveAttribute('aria-pressed', 'true');
    const selectedSourceId = await target.getAttribute('data-source-id');
    expect(selectedSourceId).toBeTruthy();
    // This pixel oracle exercises a prepared native compositor. A ready
    // preview for an earlier hit-tested object cannot satisfy that condition.
    await expect.poll(() => page.evaluate(sourceId => {
      const preview = (window as any).__fernworkPdfDragPreview;
      return preview?.sourceId === sourceId && preview.previewKind === 'raster' &&
        preview.ready === true && typeof preview.jobId === 'string' && preview.jobId.length > 0;
    }, selectedSourceId), { timeout: 30_000 }).toBe(true);
    const preparedJobId = await page.evaluate(sourceId => {
      const preview = (window as any).__fernworkPdfDragPreview;
      return preview?.sourceId === sourceId ? preview.jobId : '';
    }, selectedSourceId);
    if (name === 'path-under-translucent') await surface.evaluate(node => {
      const surface = node as HTMLElement & { pdfDragCompositionLoader?: (...args: any[]) => any };
      const original = surface.pdfDragCompositionLoader;
      if (typeof original !== 'function') return;
      surface.pdfDragCompositionLoader = (...args: any[]) => {
        const runtime = (surface as any).pdfReleaseRuntime;
        const pageId = surface.closest<HTMLElement>('.oo-pdf-sheet[data-page-id]')?.dataset.pageId || '';
        const engine = runtime?.engine;
        const targetKind = String(args[1] || '');
        const sourceId = String(args[0] || '');
        const edit = args[2] || {};
        const mobile = window.matchMedia?.('(max-width: 600px)')?.matches === true;
        const limit = (mobile ? 24 : 48) * 1024 * 1024;
        const compositionBytes = Number(runtime?.compositionBytes || 0);
        const reservedBytes = Number(runtime?.compositionReservedBytes || 0);
        let atomicCanShow: boolean | string | null = null;
        try {
          const prefix = targetKind === 'text' ? 'text' : targetKind === 'image' ? 'image' : 'object';
          atomicCanShow = runtime?.atomicGeneration?.canShowComposition({ pages: [pageId],
            baseRevision: Number(engine?.revision), targetId: `${prefix}:${sourceId}`, kind: 'move' }) ?? null;
        } catch (error) { atomicCanShow = `error:${String(error)}`; }
        const lease = original(...args);
        const state = (window as any).__pathCompositionDiagnostic;
        const item: Record<string, unknown> = { at: performance.now(),
          sourceId, targetKind, admitted: Boolean(lease),
          jobId: lease?.jobId || '', cancelledAtStart: lease?.cancelled === true,
          prerequisites: { pageId, surfaceConnected: surface.isConnected,
            sessionId: engine?.sessionId || '', revision: engine?.revision ?? null,
            pageEpoch: runtime?.pageInspections?.get(pageId)?.pageEpoch ?? null,
            edit: { x: edit.x, y: edit.y, w: edit.w, h: edit.h },
            heldKeys: [...((surface as any).pdfHeldDragOverlays?.keys?.() || [])],
            compositionBytes, reservedBytes, remainingBytes: limit - compositionBytes - reservedBytes,
            atomicCanShow } };
        state.leases.push(item);
        lease?.promise?.then((preview: any) => {
          item.resolvedAt = performance.now();
          item.previewKind = preview?.previewKind || '';
          item.reason = preview?.reason || '';
          item.cancelledAtEnd = lease.cancelled === true;
        }, (error: any) => { item.rejectedAt = performance.now(); item.reason = String(error); });
        return lease;
      };
    });
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX + fixture.phases.p1.x * zoom, startY - fixture.phases.p1.y * zoom, { steps: 6 });
    try {
      await expect(page.locator('.oo-pdf-drag-composition[data-preview-kind="native-composition"]')).toBeVisible({ timeout: 15_000 });
    } catch (error) {
      if (name === 'path-under-translucent') {
        const diagnostic = await page.evaluate(({ x, y }) => {
          const selected = [...document.querySelectorAll<HTMLElement>('.oo-pdf-native-object.is-selected')]
            .map(node => ({ sourceId: node.dataset.sourceId || '',
              className: node.className, draft: node.dataset.interactionDraft || '',
              bounds: node.getBoundingClientRect().toJSON() }));
          const runtime = (window as any).__fernworkPdfDebugRuntime;
          const surface = document.querySelector<HTMLElement>('.oo-pdf-page-surface') as any;
          return { preview: (window as any).__fernworkPdfDragPreview || null,
            selected, hit: document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-source-id]')?.dataset.sourceId || '',
            loaderPresent: typeof surface?.pdfDragCompositionLoader === 'function',
            session: { state: runtime?.engine?.state || '', revision: runtime?.engine?.revision ?? null,
              compositionBytes: runtime?.compositionBytes ?? null,
              compositionReservedBytes: runtime?.compositionReservedBytes ?? null },
            worker: (window as any).__pathCompositionDiagnostic || null };
        }, { x: startX, y: startY });
        writeFileSync(testInfo.outputPath(`${name}-missing-native-preview.json`),
          `${JSON.stringify(diagnostic, null, 2)}\n`);
      }
      throw error;
    }
    if (name === 'path-under-translucent') {
      const reusedPreparedJob = await page.evaluate(({ sourceId, jobId }) =>
        (window as any).__pathCompositionDiagnostic?.leases?.some((entry: any) =>
          entry.sourceId === sourceId && entry.admitted === true && entry.jobId === jobId) === true,
      { sourceId: selectedSourceId, jobId: preparedJobId });
      expect(reusedPreparedJob, 'the held raster must use the selected source\'s ready preparation').toBe(true);
    }
    // The selection chrome, hidden: since the two-tone frames (selection-frame-white-on-page-in-dark-theme, 2026-12-01)
    // a selected line's light hem is the ::before of its text box or of its oriented hit surface.
    await page.addStyleTag({ content: `
      .oo-pdf-textbox,.oo-pdf-native-object,.oo-pdf-imagebox,.oo-pdf-textbox::before,.oo-pdf-oriented-hit-surface::before { border-color: transparent !important; outline: none !important; box-shadow: none !important; }
      .oo-pdf-native-path-outline,.oo-pdf-shape-frame,.oo-pdf-resize,.oo-pdf-rotate-handle,.oo-pdf-mini-stat,.oo-pdf-native-object-label,.oo-pdf-path-edit-trigger { visibility: hidden !important; }
    ` });
    const actual = await surface.screenshot();
    writeFileSync(testInfo.outputPath(`${name}-held-actual.png`), actual);
    const referencePrefix = testInfo.outputPath(`${name}-p1-reference`);
    execFileSync('pdftoppm', ['-f', '1', '-singlefile', '-scale-to-x', String(Math.round(surfaceBox!.width)),
      '-scale-to-y', String(Math.round(surfaceBox!.height)), '-png', scenario.references.p1, referencePrefix]);
    const reference = readFileSync(`${referencePrefix}.png`);
    const zones = scenario.zones.p1;
    assertDragArtwork({ actual, expected: reference, page: fixture.page,
      regions: [{ name: 'source', bounds: zones.source }, { name: 'target', bounds: zones.target }],
      channelTolerance: name === 'path-under-translucent' ? 50 : 24,
      neighborhoodRadius: 1, maxRegionBadPixelRatio: name === 'path-under-translucent' ? 0.05 : 0.08,
      maxTileBadPixelRatio: name === 'path-under-translucent' ? 0.22 : undefined }, movedPixels, empty);
    await page.mouse.up();
  });
}

test('backdrop-dependent blend stays an honest outline over the unchanged source', async ({ page }) => {
  const scenario = fixture.cases['multiply-blend-outline'];
  const startPixels = await staticPagePixels(page, scenario.references.p0);
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document');
  await uploadPdf(page, scenario.references.p0);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  await selectAllObjects(page);
  const surface = page.locator('.oo-pdf-page-surface').first();
  const surfaceBox = await surface.boundingBox();
  expect(surfaceBox).toBeTruthy();
  const zoom = surfaceBox!.width / fixture.page.width;
  const paths = page.locator('.oo-pdf-native-object.type-path');
  const expectedX = surfaceBox!.x + scenario.sourceBounds.x * zoom;
  const expectedY = surfaceBox!.y +
    (fixture.page.height - scenario.sourceBounds.y - scenario.sourceBounds.height) * zoom;
  let target = paths.first(), closest = Infinity;
  for (let index = 0; index < await paths.count(); index += 1) {
    const box = await paths.nth(index).boundingBox();
    if (!box) continue;
    const distance = Math.abs(box.x - expectedX) + Math.abs(box.y - expectedY) +
      Math.abs(box.width - scenario.sourceBounds.width * zoom) +
      Math.abs(box.height - scenario.sourceBounds.height * zoom);
    if (distance < closest) { target = paths.nth(index); closest = distance; }
  }
  expect(closest).toBeLessThan(20 * zoom);
  const box = await target.boundingBox();
  expect(box).toBeTruthy();
  const startX = box!.x + box!.width / 2, startY = box!.y + box!.height / 2;
  await page.mouse.click(startX, startY);
  for (let attempt = 0; attempt < 5 && await target.getAttribute('aria-pressed') !== 'true'; attempt += 1) {
    // Objects stacked at the point: pick the target from the stack chip's list (PDF-A17).
    if (!await pickFromStack(page, target)) break;
  }
  await expect(target).toHaveAttribute('aria-pressed', 'true');
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + fixture.phases.p1.x * zoom,
    startY - fixture.phases.p1.y * zoom, { steps: 6 });
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfDragPreview?.reason || ''))
    .toMatch(/backdrop-dependent|unproven-upper-paint/);
  await expect(page.locator('.oo-pdf-drag-composition')).toHaveCount(0);
  await page.addStyleTag({ content: `
    .oo-pdf-native-object { border-color: transparent !important; outline: none !important; box-shadow: none !important; }
    .oo-pdf-native-path-outline,.oo-pdf-shape-frame,.oo-pdf-resize,.oo-pdf-rotate-handle,.oo-pdf-native-object-label,.oo-pdf-path-edit-trigger,.oo-pdf-hit-cycle-hint { visibility: hidden !important; }
  ` });
  const actual = await surface.screenshot();
  writeFileSync(path.join(artifacts, 'multiply-blend-outline-held-actual.png'), actual);
  const referencePrefix = path.join(artifacts, 'multiply-blend-outline-p0-reference');
  execFileSync('pdftoppm', ['-f', '1', '-singlefile', '-scale-to-x', String(Math.round(surfaceBox!.width)),
    '-scale-to-y', String(Math.round(surfaceBox!.height)), '-png', scenario.references.p0, referencePrefix]);
  assertDragArtwork({ actual, expected: readFileSync(`${referencePrefix}.png`),
    page: fixture.page,
    regions: [{ name: 'source', bounds: scenario.zones.p0.source },
      { name: 'target', bounds: scenario.zones.p0.target }],
    channelTolerance: 42, neighborhoodRadius: 1 }, startPixels);
  await page.mouse.up();
});
