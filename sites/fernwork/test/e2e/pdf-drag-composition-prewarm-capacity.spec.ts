import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { assertCompositionPngMatches } from '../helpers/drag-composition-pixels';
import { openPdfTools, selectAllObjects, uploadPdf, workerArtifacts } from './util';

// The image's worker reply is withheld at the transport listener, not by
// pausing the worker. Its CANCEL_RENDER acknowledgement can still arrive while
// the original response (and its 48 MiB UI reservation) remains pending.
test.describe.configure({ mode: 'serial' });
const artifacts = workerArtifacts('drag-composition-prewarm-capacity');
const nativeOverlay = '.oo-pdf-drag-composition[data-preview-kind="native-composition"]';
const outline = '.oo-pdf-release-outline[data-preview-kind="outline"] .oo-pdf-release-outline-frame';
let fixture: any;
let phases: any;

test.beforeAll(() => {
  mkdirSync(artifacts, { recursive: true });
  execFileSync(process.execPath,
    ['test/helpers/create-drag-composition-fixture.mjs', artifacts, 'path-under-translucent']);
  const metadata = JSON.parse(readFileSync(path.join(artifacts, 'metadata.json'), 'utf8'));
  fixture = metadata.cases['path-under-translucent'];
  phases = metadata.phases;
});

async function installWorkerReplyGate(page: Page) {
  await page.addInitScript(() => {
    (window as any).__fernworkPdfDebug = true;
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
    const state = {
      posts: [] as any[], replies: [] as any[], attempts: [] as any[], held: [] as any[],
      imageRequestId: '', holdImage: true, releasedImageReplies: 0,
    };
    const add = Worker.prototype.addEventListener;
    const remove = Worker.prototype.removeEventListener;
    const post = Worker.prototype.postMessage;
    const wrappedByWorker = new WeakMap<Worker, Map<any, any>>();
    const deliver = (listener: any, worker: Worker, event: MessageEvent) => {
      if (typeof listener === 'function') listener.call(worker, event);
      else listener?.handleEvent?.(event);
    };
    (Worker.prototype as any).addEventListener = function(
      this: Worker, type: string, listener: any, options?: any) {
      if (type !== 'message' || !listener) return add.call(this, type, listener, options);
      let listeners = wrappedByWorker.get(this);
      if (!listeners) { listeners = new Map(); wrappedByWorker.set(this, listeners); }
      const wrapped = (event: Event) => {
        const message = event as MessageEvent;
        if (state.holdImage && message.data?.requestId === state.imageRequestId) {
          state.held.push({ listener, worker: this, event: message });
          return;
        }
        deliver(listener, this, message);
      };
      listeners.set(listener, wrapped);
      return add.call(this, type, wrapped, options);
    };
    (Worker.prototype as any).removeEventListener = function(
      this: Worker, type: string, listener: any, options?: any) {
      return remove.call(this, type, wrappedByWorker.get(this)?.get(listener) || listener, options);
    };
    (Worker.prototype as any).postMessage = function(this: Worker, message: any, ...rest: any[]) {
      if (typeof message?.requestId === 'string' &&
          (message.type === 'renderDragComposition' || message.type === 'cancelRender')) {
        state.posts.push({ requestId: message.requestId, type: message.type,
          targetKind: message.payload?.targetKind || '', stableId: message.payload?.stableId || '',
          jobId: message.payload?.jobId || '', at: performance.now() });
        if (!state.imageRequestId && message.type === 'renderDragComposition' &&
            message.payload?.targetKind === 'image') state.imageRequestId = message.requestId;
      }
      return (post as any).call(this, message, ...rest);
    };
    (window as any).__prewarmCapacityGate = {
      attempts: state.attempts,
      snapshot: () => ({ posts: state.posts, replies: state.replies,
        attempts: state.attempts, imageRequestId: state.imageRequestId,
        heldReplyCount: state.held.length, releasedImageReplies: state.releasedImageReplies }),
      releaseImage: () => {
        state.holdImage = false;
        for (const held of state.held.splice(0)) {
          state.releasedImageReplies += 1;
          deliver(held.listener, held.worker, held.event);
        }
      },
      reset: () => {
        state.posts.length = 0;
        state.replies.length = 0;
        state.attempts.length = 0;
        state.imageRequestId = '';
      },
    };
    // A passive observer records the actual reply before the transport gate.
    const observed = new WeakSet<Worker>();
    const originalPost = Worker.prototype.postMessage;
    (Worker.prototype as any).postMessage = function(this: Worker, message: any, ...rest: any[]) {
      if (!observed.has(this)) {
        observed.add(this);
        add.call(this, 'message', (event: Event) => {
          const message = event as MessageEvent;
          const request = state.posts.find(posted => posted.requestId === message.data?.requestId);
          if (!request) return;
          state.replies.push({ requestId: request.requestId, type: request.type,
            targetKind: request.targetKind, ok: message.data?.ok !== false,
            previewKind: message.data?.result?.previewKind || '',
            reason: message.data?.result?.reason || message.data?.error?.message || '',
            at: performance.now() });
        });
      }
      return (originalPost as any).call(this, message, ...rest);
    };
  });
}

async function snapshot(page: Page) {
  return page.evaluate(() => (window as any).__prewarmCapacityGate?.snapshot());
}

async function instrumentLoader(surface: Locator) {
  await surface.evaluate(node => {
    const element = node as HTMLElement & { pdfDragCompositionLoader?: (...args: any[]) => any;
      pdfReleaseRuntime?: any };
    const loader = element.pdfDragCompositionLoader;
    if (typeof loader !== 'function') throw new Error('Native composition loader missing');
    element.pdfDragCompositionLoader = (...args: any[]) => {
      const runtime = element.pdfReleaseRuntime;
      const limit = (window.matchMedia?.('(max-width: 600px)')?.matches ? 24 : 48) * 1024 * 1024;
      const reserved = Number(runtime?.compositionReservedBytes || 0);
      const retained = Number(runtime?.compositionBytes || 0);
      const lease = loader(...args);
      (window as any).__prewarmCapacityGate.attempts.push({
        sourceId: String(args[0] || ''), targetKind: String(args[1] || ''),
        admitted: Boolean(lease), jobId: lease?.jobId || '',
        remainingBytes: limit - reserved - retained,
        revision: runtime?.engine?.revision ?? null,
        pageEpoch: runtime?.pageInspections?.get(element.closest<HTMLElement>(
          '.oo-pdf-sheet[data-page-id]')?.dataset.pageId || '')?.pageEpoch ?? null,
        at: performance.now(),
      });
      return lease;
    };
  });
}

async function nearestPath(surface: Locator, pageSize: { width: number; height: number },
  bounds: { x: number; y: number; width: number; height: number }) {
  const paths = surface.locator('.oo-pdf-native-object.type-path');
  const page = await surface.boundingBox();
  expect(page).toBeTruthy();
  const scale = page!.width / pageSize.width;
  const expected = { x: page!.x + bounds.x * scale,
    y: page!.y + (pageSize.height - bounds.y - bounds.height) * scale,
    width: bounds.width * scale, height: bounds.height * scale };
  let best = { index: -1, distance: Infinity };
  for (let index = 0; index < await paths.count(); index += 1) {
    const box = await paths.nth(index).boundingBox();
    if (!box) continue;
    const distance = Math.abs(box.x - expected.x) + Math.abs(box.y - expected.y) +
      Math.abs(box.width - expected.width) + Math.abs(box.height - expected.height);
    if (distance < best.distance) best = { index, distance };
  }
  expect(best.index).toBeGreaterThanOrEqual(0);
  expect(best.distance).toBeLessThan(20 * scale);
  return paths.nth(best.index);
}

async function setupHeldImage(page: Page, precedingCancel?: 'mouse' | 'touch') {
  await installWorkerReplyGate(page);
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture.references.p0);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  await selectAllObjects(page);
  const surface = page.locator('.oo-pdf-page-surface').first();
  await expect(surface.locator('canvas.oo-pdf-page-canvas')).toHaveAttribute('data-render-revision', '0');
  const pageSize = { width: 460, height: 330 };
  const red = await nearestPath(surface, pageSize, fixture.sourceBounds);
  const upper = await nearestPath(surface, pageSize,
    { x: 143, y: 105, width: 218, height: 108 });
  await instrumentLoader(surface);
  if (precedingCancel) {
    await red.focus();
    await expect(red).toHaveAttribute('aria-pressed', 'true');
    if (precedingCancel === 'mouse') {
      await dragPath(page, red, pageSize, false);
    } else {
      const box = await red.boundingBox();
      expect(box).toBeTruthy();
      const x = box!.x + box!.width / 2, y = box!.y + box!.height / 2;
      await red.dispatchEvent('pointerdown', { pointerId: 71, pointerType: 'touch',
        isPrimary: true, button: 0, buttons: 1, clientX: x, clientY: y });
      await red.dispatchEvent('pointermove', { pointerId: 71, pointerType: 'touch',
        isPrimary: true, button: 0, buttons: 1, clientX: x + 40, clientY: y });
    }
    await expect.poll(() => surface.evaluate(node =>
      ((node as any).pdfActiveDragPointers as Set<number> | undefined)?.size || 0))
      .toBeGreaterThan(0);
    await page.keyboard.press('Escape');
    if (precedingCancel === 'mouse') await page.mouse.up();
    else await red.dispatchEvent('pointerup', { pointerId: 71, pointerType: 'touch',
      isPrimary: true, button: 0, buttons: 0 });
    await expect(surface.locator(outline)).toHaveCount(0);
    await expect.poll(() => surface.evaluate(node =>
      ((node as any).pdfActiveDragPointers as Set<number> | undefined)?.size || 0))
      .toBe(0);
    await expect.poll(() => page.evaluate(() => {
      const runtime = (window as any).__fernworkPdfDebugRuntime;
      return Number(runtime?.compositionBytes || 0) +
        Number(runtime?.compositionReservedBytes || 0);
    })).toBe(0);
    await page.evaluate(() => (window as any).__prewarmCapacityGate.reset());
  }
  // Select the underlying native image away from both paths.
  const box = await surface.boundingBox();
  expect(box).toBeTruthy();
  const scale = box!.width / pageSize.width;
  await page.mouse.click(box!.x + 400 * scale, box!.y + (pageSize.height - 250) * scale);
  await expect.poll(async () => (await snapshot(page)).imageRequestId).not.toBe('');
  await expect.poll(async () => (await snapshot(page)).heldReplyCount, { timeout: 30_000 })
    .toBeGreaterThan(0);
  return { surface, red, upper, pageSize };
}

async function selectRefusedPath(page: Page, red: Locator) {
  await red.focus();
  await expect(red).toHaveAttribute('aria-pressed', 'true');
  // The control request may complete even though the original image response
  // remains withheld from the session transport.
  await expect.poll(async () => (await snapshot(page)).replies.some((reply: any) =>
    reply.type === 'cancelRender')).toBe(true);
  const sourceId = await red.getAttribute('data-source-id');
  expect(sourceId).toBeTruthy();
  await expect.poll(async () => (await snapshot(page)).attempts.some((attempt: any) =>
    attempt.sourceId === sourceId && attempt.targetKind === 'path' &&
    attempt.admitted === false && attempt.remainingBytes < 2 * 1024 * 1024)).toBe(true);
  expect((await snapshot(page)).posts.filter((post: any) =>
    post.type === 'renderDragComposition' && post.targetKind === 'path')).toHaveLength(0);
  return sourceId!;
}

async function releaseImageReply(page: Page) {
  await page.evaluate(() => (window as any).__prewarmCapacityGate.releaseImage());
  // The path may reserve the freed bytes in the same task. Waiting for the
  // global reservation to reach zero would reject the successful retry.
  await expect.poll(async () => (await snapshot(page)).releasedImageReplies)
    .toBeGreaterThan(0);
}

async function expectReady(page: Page, sourceId: string) {
  await expect.poll(() => page.evaluate(id => {
    const preview = (window as any).__fernworkPdfDragPreview;
    return preview?.sourceId === id && preview.previewKind === 'raster' &&
      preview.ready === true && typeof preview.jobId === 'string' && preview.jobId.length > 0;
  }, sourceId), { timeout: 30_000 }).toBe(true);
}

async function dragPath(page: Page, red: Locator, pageSize: { width: number }, drop = true) {
  const box = await red.boundingBox();
  const surface = await page.locator('.oo-pdf-page-surface').first().boundingBox();
  expect(box && surface).toBeTruthy();
  const scale = surface!.width / pageSize.width;
  const x = box!.x + box!.width / 2, y = box!.y + box!.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + phases.p1.x * scale,
    y - phases.p1.y * scale, { steps: 6 });
  if (drop) await page.mouse.up();
}

async function comparePaint(page: Page, surface: Locator, expectedPdf: string,
  phase: 'p0' | 'p1', testInfo: TestInfo) {
  await page.addStyleTag({ content: `
    .oo-pdf-textbox,.oo-pdf-native-object,.oo-pdf-imagebox { border-color: transparent !important; outline: none !important; box-shadow: none !important; }
    .oo-pdf-resize,.oo-pdf-rotate-handle,.oo-pdf-mini-stat,.oo-pdf-native-object-label,.oo-pdf-path-edit-trigger,.oo-pdf-release-outline { visibility: hidden !important; }
    /* The selected path's hit stroke and its outline with halo (7bba892c0) are selection chrome, hidden as in the
       sister specs; left visible they frame the moved path white-dark-white and fail the target zone. */
    .oo-pdf-native-path-hit path { stroke: transparent !important; fill: transparent !important; }
    .oo-pdf-native-path-outline { visibility: hidden !important; }
  ` });
  const box = await surface.boundingBox();
  expect(box).toBeTruthy();
  const actualPath = testInfo.outputPath(`${phase}-actual.png`);
  writeFileSync(actualPath, await surface.screenshot());
  const referencePrefix = testInfo.outputPath(`${phase}-reference`);
  execFileSync('pdftoppm', ['-f', '1', '-singlefile', '-scale-to-x', String(Math.round(box!.width)),
    '-scale-to-y', String(Math.round(box!.height)), '-png', expectedPdf, referencePrefix]);
  // Use the moved target's zone even for P0: that is the negative control
  // proving a cold drag did not paint native ink at the destination.
  const zones = fixture.zones.p1;
  assertCompositionPngMatches({ actual: readFileSync(actualPath),
    expected: readFileSync(`${referencePrefix}.png`), page: { width: 460, height: 330 },
    regions: [{ name: 'source', bounds: zones.source }, { name: 'target', bounds: zones.target }],
    channelTolerance: 50, neighborhoodRadius: 1, maxRegionBadPixelRatio: 0.05,
    maxTileBadPixelRatio: 0.22 });
}

test.afterEach(async ({ page }, testInfo) => {
  if (page.isClosed()) return;
  try {
    const data = await snapshot(page);
    writeFileSync(testInfo.outputPath('prewarm-capacity-events.json'),
      `${JSON.stringify(data, null, 2)}\n`);
  } catch { /* A failed navigation can remove the diagnostic context. */ }
});

test('cancelled image reservation retries only the selected path after worker settlement',
  async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const { surface, red, pageSize } = await setupHeldImage(page);
    const sourceId = await selectRefusedPath(page, red);
    await expect.poll(async () => (await snapshot(page)).posts.some((post: any) =>
      post.type === 'cancelRender')).toBe(true);
    await releaseImageReply(page);
    await expect.poll(async () => (await snapshot(page)).posts.filter((post: any) =>
      post.type === 'renderDragComposition' && post.targetKind === 'path').length).toBe(1);
    await expectReady(page, sourceId);
    const pathPostsBeforeMove = (await snapshot(page)).posts.filter((post: any) =>
      post.type === 'renderDragComposition' && post.targetKind === 'path').length;
    await dragPath(page, red, pageSize, false);
    await expect(page.locator(nativeOverlay)).toBeVisible();
    expect((await snapshot(page)).posts.filter((post: any) =>
      post.type === 'renderDragComposition' && post.targetKind === 'path')).toHaveLength(pathPostsBeforeMove);
    await comparePaint(page, surface, fixture.references.p1, 'p1', testInfo);
    await page.mouse.up();
  });

test('capacity return prepares the current third selection, never the refused predecessor',
  async ({ page }) => {
    test.setTimeout(120_000);
    const { red, upper } = await setupHeldImage(page);
    const redId = await selectRefusedPath(page, red);
    await expect(upper).toHaveAttribute('data-object-type', 'path');
    await upper.focus();
    await expect(upper).toHaveAttribute('aria-pressed', 'true');
    const upperId = await upper.getAttribute('data-source-id');
    expect(upperId).toBeTruthy();
    await expect.poll(async () => (await snapshot(page)).attempts.some((attempt: any) =>
      attempt.sourceId === upperId && attempt.admitted === false)).toBe(true);
    await releaseImageReply(page);
    await expect.poll(async () => (await snapshot(page)).attempts.some((attempt: any) =>
      attempt.sourceId === upperId && attempt.admitted === true)).toBe(true);
    const events = await snapshot(page);
    expect(events.attempts.filter((attempt: any) => attempt.sourceId === redId &&
      attempt.admitted === true)).toHaveLength(0);
    expect(events.posts.filter((post: any) => post.type === 'renderDragComposition' &&
      post.targetKind === 'path')).toHaveLength(1);
  });

test('a cold active path drag stays an honest outline and the next gesture is native',
  async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const { surface, red, pageSize } = await setupHeldImage(page);
    const sourceId = await selectRefusedPath(page, red);
    await dragPath(page, red, pageSize, false);
    await expect(surface.locator(outline)).toBeVisible();
    await expect(page.locator(nativeOverlay)).toHaveCount(0);
    await releaseImageReply(page);
    expect((await snapshot(page)).posts.filter((post: any) =>
      post.type === 'renderDragComposition' && post.targetKind === 'path')).toHaveLength(0);
    await comparePaint(page, surface, fixture.references.p0, 'p0', testInfo);
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await expect(surface.locator(outline)).toHaveCount(0);
    // Escape cancels the gesture and clears selection. The next native
    // preparation belongs to an explicit new selection, not to the old drag.
    await page.getByRole('button', { name: 'Edit PDF', exact: true }).focus();
    await red.focus();
    await expect(red).toHaveAttribute('aria-pressed', 'true');
    await expectReady(page, sourceId);
    await expect.poll(async () => (await snapshot(page)).posts.filter((post: any) =>
      post.type === 'renderDragComposition' && post.targetKind === 'path').length).toBe(1);
    await page.evaluate(() => document.querySelectorAll('style').forEach(node => {
      if (node.textContent?.includes('.oo-pdf-release-outline { visibility: hidden')) node.remove();
    }));
    await dragPath(page, red, pageSize, false);
    await expect(page.locator(nativeOverlay)).toBeVisible();
    await page.mouse.up();
  });

for (const pointerType of ['mouse', 'touch'] as const) {
  test(`cancelled ${pointerType} pointer cannot strand a later capacity retry`,
    async ({ page }) => {
      test.setTimeout(120_000);
      const { red } = await setupHeldImage(page, pointerType);
      const sourceId = await selectRefusedPath(page, red);
      await releaseImageReply(page);
      await expect.poll(async () => (await snapshot(page)).posts.filter((post: any) =>
        post.type === 'renderDragComposition' && post.targetKind === 'path').length)
        .toBe(1);
      await expectReady(page, sourceId);
    });
}
