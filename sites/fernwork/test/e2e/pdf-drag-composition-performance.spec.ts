import { expect, test, type Locator, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync, writeSync } from 'node:fs';
import { freemem, totalmem } from 'node:os';
import path from 'node:path';
import { PDFDocument, PDFHexString, PDFName } from 'pdf-lib';
import { openPdfTools, selectAllObjects, uploadPdf, MISSING_PRIVATE_PDF } from './util';
import { openRealPdf } from './real-pdf-util';
import { tempo } from '../support/tempo';

// Opt-in comparison harness. Run this same file against candidate and baseline
// servers through PW_BASE_URL. It exercises the real PDF text UI handlers.
test.skip(process.env.FERNWORK_DRAG_COMPOSITION_PERF !== '1',
  'Set FERNWORK_DRAG_COMPOSITION_PERF=1 for the drag performance audit.');
test.use({ trace: 'off', video: 'off', screenshot: 'off' });

const label = (process.env.FERNWORK_DRAG_PERF_LABEL || 'unlabelled').replace(/[^a-z0-9_-]/gi, '_');
const out = path.resolve('test/artifacts/drag-composition-performance', label);
const fixture = path.resolve('test/artifacts/drag-composition/text-over-raster-p0.pdf');
const commentFixture = path.resolve('test/artifacts/drag-composition/50-comments-p0.pdf');
const plan = process.env.FERNWORK_PLAN_PDF || '';
const word = process.env.FERNWORK_WORD_PDF || '';
const machineMemory = () => ({ freeBytes: freemem(), totalBytes: totalmem() });

type WorkerEvent = { at: number; type: string; requestId: string; phase: string; jobId?: string;
  ok?: boolean; previewKind?: string; reason?: string;
  timing?: unknown; width?: number; height?: number; scale?: number; bounds?: unknown;
  revision?: number; tile?: unknown; requestScale?: number; pageId?: string;
  pageIndex?: number; annotationMode?: string; rotation?: number;
  renderPriority?: number; renderOrder?: number };

async function instrument(page: Page) {
  await page.addInitScript(() => {
    (window as any).__fernworkPdfDebug = true;
    const state = { phase: 'load', posts: [] as WorkerEvent[], replies: [] as WorkerEvent[],
      schedules: [] as Array<{ at: number; phase: string; jobId: string; pageId: string;
        revision: number; priority: number; order: number; queued: number; running: number }>,
      keydowns: [] as Array<{ at: number; key: string; targetSourceId: string }>,
      longTasks: [] as Array<{ startTime: number; duration: number }>,
      canvasReads: [] as Array<{ at: number; duration: number; phase: string;
        x: number; y: number; width: number; height: number; canvasWidth: number;
        canvasHeight: number; canvasCssWidth: string; canvasCssHeight: string;
        canvasClass: string; willReadFrequently: boolean | null; stack: string }> };
    (window as any).__dragPerfWorker = state;
    const originalGetImageData = CanvasRenderingContext2D.prototype.getImageData;
    CanvasRenderingContext2D.prototype.getImageData = function(this: CanvasRenderingContext2D,
      sx: number, sy: number, sw: number, sh: number, settings?: ImageDataSettings) {
      if (!(window as any).__dragPerfCaptureCanvasReads) {
        return originalGetImageData.call(this, sx, sy, sw, sh, settings);
      }
      const at = performance.now();
      try {
        return originalGetImageData.call(this, sx, sy, sw, sh, settings);
      } finally {
        const duration = performance.now() - at;
        if (state.canvasReads.length < 256) state.canvasReads.push({
          at, duration, phase: state.phase, x: sx, y: sy, width: sw, height: sh,
          canvasWidth: this.canvas.width, canvasHeight: this.canvas.height,
          canvasCssWidth: this.canvas.style.width, canvasCssHeight: this.canvas.style.height,
          canvasClass: String(this.canvas.className || ''),
          willReadFrequently: this.getContextAttributes?.().willReadFrequently ?? null,
          stack: duration >= 10 || state.canvasReads.length < 8
            ? String(new Error().stack || '').split('\n').slice(1, 8).join('\n') : '',
        });
      }
    };
    document.addEventListener('keydown', event => state.keydowns.push({ at: performance.now(),
      key: event.key, targetSourceId: (event.target as HTMLElement)?.dataset?.sourceId || '' }), true);
    try {
      new PerformanceObserver(list => {
        for (const entry of list.getEntries()) state.longTasks.push({
          startTime: entry.startTime, duration: entry.duration });
      }).observe({ type: 'longtask', buffered: true });
    } catch { /* A browser without Long Tasks still reports rAF intervals. */ }
    const original = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, message: any, ...rest: any[]) {
      if (!(this as any).__dragPerfObserved) {
        (this as any).__dragPerfObserved = true;
        this.addEventListener('message', event => {
          const data = event.data;
          if (typeof data?.requestId !== 'string') return;
          const request = state.posts.find(entry => entry.requestId === data.requestId);
          state.replies.push({ at: performance.now(), type: request?.type || '',
            requestId: data.requestId, phase: state.phase, ok: data.ok !== false,
            previewKind: data.result?.previewKind || '', reason: data.result?.reason || data.error?.message || '',
            timing: data.result?.timing || null, width: data.result?.width,
            height: data.result?.height, scale: data.result?.scale,
            bounds: data.result?.bounds || null,
            revision: Number(data.revision ?? data.result?.revision) });
        });
      }
      if (typeof message?.requestId === 'string') {
        state.posts.push({ at: performance.now(), type: String(message.type || ''),
          requestId: message.requestId, phase: state.phase,
          jobId: typeof message.payload?.jobId === 'string' ? message.payload.jobId : undefined,
          revision: Number(message.revision), tile: message.payload?.tile || null,
          requestScale: Number(message.payload?.scale ?? NaN),
          pageId: String(message.payload?.pageId || ''),
          pageIndex: Number(message.payload?.pageIndex ?? NaN),
          annotationMode: String(message.payload?.annotationMode || ''),
          rotation: Number(message.payload?.rotation ?? NaN) });
      }
      return (original as any).call(this, message, ...rest);
    } as typeof Worker.prototype.postMessage;
  });
}

async function servedBuild(page: Page) {
  const hashes: Record<string, string> = {};
  for (const [name, url] of [
    ['ui', '/tools/vendor/pdf-tools/oo-pdf-tools.js'],
    ['worker', '/tools/vendor/pdf-tools/pdfium-worker.js'],
  ]) {
    const response = await page.request.get(url);
    hashes[name] = response.ok()
      ? createHash('sha256').update(await response.body()).digest('hex') : `HTTP ${response.status()}`;
    await response.dispose();
  }
  return { baseURL: new URL(page.url()).origin, sha256: hashes };
}

async function visibleTextTarget(page: Page, excludedSourceId = '') {
  const targets = page.locator('.oo-pdf-textbox[data-source-id]:not(.is-invisible-text)');
  const find = () => targets.evaluateAll((nodes, excluded) => {
    const viewport = document.querySelector('.oo-pdf-viewport')?.getBoundingClientRect();
    if (!viewport) return -1;
    const scored = nodes.map((node, index) => {
      const box = node.getBoundingClientRect();
      const x = box.left + box.width / 2, y = box.top + box.height / 2;
      const valid = (node as HTMLElement).dataset.sourceId !== excluded &&
        Boolean((node as HTMLElement).dataset.sourceText?.trim()) &&
        box.width > 5 && box.height > 3 &&
        x > viewport.left + 50 && x + 42 < viewport.right - 20 &&
        y > viewport.top + 20 && y + 4 < viewport.bottom - 20;
      return { index, score: valid ? Math.hypot(x - (viewport.left + viewport.width / 2),
        y - (viewport.top + viewport.height / 2)) : Infinity };
    }).sort((a, b) => a.score - b.score);
    return Number.isFinite(scored[0]?.score) ? scored[0].index : -1;
  }, excludedSourceId);
  let index = await find();
  if (index < 0 && await targets.count()) {
    await targets.first().scrollIntoViewIfNeeded();
    index = await find();
  }
  return index >= 0 ? targets.nth(index) : null;
}

async function visibleImageTarget(page: Page, excludedSourceIds: string[] = []) {
  const fixedBounds = (process.env.FERNWORK_PLAN_IMAGE_BOUNDS || '').split(',').map(Number);
  const fixedNativeSuffix = process.env.FERNWORK_PLAN_IMAGE_NATIVE_SUFFIX || '';
  const targets = page.locator('.oo-pdf-imagebox[data-source-id]');
  if (fixedBounds.length === 4 && fixedBounds.every(Number.isFinite) &&
      excludedSourceIds.length === 0) {
    const chosen = await targets.evaluateAll((nodes, expected) => nodes.map((node, index) => {
      const rect = node.getBoundingClientRect();
      const score = Math.abs(rect.x - expected[0]) + Math.abs(rect.y - expected[1]) +
        Math.abs(rect.width - expected[2]) + Math.abs(rect.height - expected[3]);
      return { index, score };
    }).sort((a, b) => a.score - b.score)[0] || null, fixedBounds);
    if (chosen && chosen.score < 20) return targets.nth(chosen.index);
    throw new Error(`Plan image bounds ${fixedBounds.join(',')} were not matched; closest score ${chosen?.score}`);
  }
  if (fixedNativeSuffix && excludedSourceIds.length === 0) {
    const fixed = page.locator(`.oo-pdf-imagebox[data-source-id$="${fixedNativeSuffix}"]`).first();
    if (await fixed.count()) {
      await fixed.scrollIntoViewIfNeeded();
      return fixed;
    }
    throw new Error(`Plan image target suffix ${fixedNativeSuffix} was not found`);
  }
  const find = () => targets.evaluateAll((nodes, excluded) => {
    const viewport = document.querySelector('.oo-pdf-viewport')?.getBoundingClientRect();
    if (!viewport) return -1;
    const scored = nodes.map((node, index) => {
      const box = node.getBoundingClientRect();
      const left = Math.max(box.left, viewport.left + 20);
      const right = Math.min(box.right, viewport.right - 60);
      const top = Math.max(box.top, viewport.top + 20);
      const bottom = Math.min(box.bottom, viewport.bottom - 20);
      const x = (left + right) / 2, y = (top + bottom) / 2;
      const valid = !excluded.includes((node as HTMLElement).dataset.sourceId || '') &&
        right - left > 12 && bottom - top > 12;
      return { index, score: valid ? Math.hypot(x - (viewport.left + viewport.width / 2),
        y - (viewport.top + viewport.height / 2)) : Infinity };
    }).sort((a, b) => a.score - b.score);
    return Number.isFinite(scored[0]?.score) ? scored[0].index : -1;
  }, excludedSourceIds);
  let index = await find();
  if (index < 0 && await targets.count()) {
    await targets.first().scrollIntoViewIfNeeded();
    index = await find();
  }
  return index >= 0 ? targets.nth(index) : null;
}

async function gesture(page: Page, target: Locator, caseName: string, warmTimeoutMs: number,
  targetKind = 'ordinary-pdfjs-text', targetSelector = '.oo-pdf-textbox') {
  await target.scrollIntoViewIfNeeded();
  return target.evaluate(async (element, settings) => {
    const node = element as HTMLElement;
    const state = (window as any).__dragPerfWorker as {
      phase: string; posts: WorkerEvent[]; replies: WorkerEvent[];
      longTasks: Array<{ startTime: number; duration: number }>;
      canvasReads: Array<{ at: number; duration: number; phase: string;
        x: number; y: number; width: number; height: number; canvasWidth: number;
        canvasHeight: number; canvasCssWidth: string; canvasCssHeight: string;
        canvasClass: string; willReadFrequently: boolean | null; stack: string }>;
      schedules: Array<{ at: number; phase: string; jobId: string; pageId: string;
        revision: number; priority: number; order: number; queued: number; running: number }> };
    const firstCanvasRead = state.canvasReads.length;
    (window as any).__dragPerfCaptureCanvasReads = settings.causalProfile;
    const sourceId = node.dataset.sourceId || '';
    const surface = node.closest('.oo-pdf-page-surface') as HTMLElement | null;
    const pageId = node.closest<HTMLElement>('.oo-pdf-sheet[data-page-id]')?.dataset.pageId || '';
    if (settings.causalProfile) {
      const scheduler = (window as any).__fernworkPdfDebugRuntime?.scheduler;
      if (scheduler && !scheduler.__dragPerfCausalWrapped) {
        const original = scheduler.schedule;
        scheduler.schedule = function(this: any, input: any) {
          state.schedules.push({ at: performance.now(), phase: state.phase,
            jobId: String(input.jobId || ''), pageId: String(input.pageId || ''),
            revision: Number(input.revision), priority: Number(input.priority),
            order: Number(input.order), queued: Number(this.queued), running: Number(this.running) });
          return original.call(this, input);
        };
        scheduler.__dragPerfCausalWrapped = true;
      }
    }
    const canvasMemory = () => {
      const canvases = [...document.querySelectorAll<HTMLCanvasElement>(
        '.oo-pdf-page-surface canvas.oo-pdf-page-tile,.oo-pdf-page-surface canvas.oo-pdf-page-canvas')];
      const entries = canvases.map(canvas => {
        const style = getComputedStyle(canvas);
        return { bytes: canvas.width * canvas.height * 4,
          visible: style.visibility !== 'hidden' && style.display !== 'none' &&
            canvas.getClientRects().length > 0,
          tile: canvas.classList.contains('oo-pdf-page-tile'),
          stage: canvas.classList.contains('is-stage'),
          targetPage: Boolean(surface?.contains(canvas)) };
      });
      const sum = (filter: (entry: typeof entries[number]) => boolean) =>
        entries.filter(filter).reduce((total, entry) => total + entry.bytes, 0);
      const runtime = (window as any).__fernworkPdfDebugRuntime;
      const detachedOverviewStageBytes = runtime?.atomicStagedOverviewBytes instanceof Map
        ? [...runtime.atomicStagedOverviewBytes.values()].reduce((total: number, bytes: unknown) =>
          total + (Number.isFinite(Number(bytes)) ? Number(bytes) : 0), 0) : null;
      const mountedCanvasBytes = sum(() => true);
      return { scope: 'all mounted PDF page canvases plus separately tracked detached overview stages',
        canvasCount: entries.length, totalCanvasBytes: sum(() => true),
        detachedOverviewStageBytes,
        knownCanvasBackingBytes: detachedOverviewStageBytes === null ? null :
          mountedCanvasBytes + detachedOverviewStageBytes,
        visibleCanvasBytes: sum(entry => entry.visible),
        hiddenCanvasBytes: sum(entry => !entry.visible),
        tileCanvasBytes: sum(entry => entry.tile),
        stagedTileCanvasBytes: sum(entry => entry.tile && entry.stage),
        targetPageCanvasBytes: sum(entry => entry.targetPage),
        otherPageCanvasBytes: sum(entry => !entry.targetPage),
        rasterCacheBytes: Number(runtime?.cache?.byteSize ?? NaN),
        previewRetainedBytes: Number(runtime?.compositionBytes ?? NaN) };
    };
    const canvasMemoryBeforePress = canvasMemory();
    const oldJobId = (window as any).__fernworkPdfDragPreview?.jobId || '';
    const firstPost = state.posts.length;
    const firstReply = state.replies.length;
    const revisionBefore = Number((window as any).__fernworkPdfSession?.revision || 0);
    const rect = node.getBoundingClientRect();
    const viewport = document.querySelector('.oo-pdf-viewport')?.getBoundingClientRect();
    const start = viewport ? {
      x: (Math.max(rect.left, viewport.left + 20) + Math.min(rect.right, viewport.right - 60)) / 2,
      y: (Math.max(rect.top, viewport.top + 20) + Math.min(rect.bottom, viewport.bottom - 20)) / 2,
    } : { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    const initialBounds = { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    const viewportBounds = viewport ? { x: viewport.x, y: viewport.y,
      width: viewport.width, height: viewport.height } : null;
    const sourceAndDestinationVisible = Boolean(viewport &&
      start.x >= viewport.left && start.x + 42 <= viewport.right &&
      start.y >= viewport.top && start.y + 4 <= viewport.bottom);
    const pointer = (kind: string, id: number, x: number, y: number, buttons: number) =>
      node.dispatchEvent(new PointerEvent(kind, { bubbles: true, cancelable: true,
        pointerId: id, pointerType: 'mouse', isPrimary: true, button: 0, buttons,
        clientX: x, clientY: y }));
    const nextFrame = () => new Promise<number>(resolve => requestAnimationFrame(resolve));
    const waitUntil = async (predicate: () => boolean, timeoutMs: number) => {
      const started = performance.now();
      while (!predicate() && performance.now() - started < timeoutMs) await nextFrame();
      return predicate();
    };
    const p95 = (values: number[]) => {
      const sorted = [...values].sort((a, b) => a - b);
      return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] || 0;
    };
    const visibleDecodedOverlay = () => {
      const root = node.closest('.oo-pdf-page-surface')
        ?.querySelector('.oo-pdf-drag-composition[data-preview-kind="native-composition"]');
      if (!(root instanceof HTMLElement)) return null;
      const style = getComputedStyle(root);
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return null;
      const destination = root.querySelector('.oo-pdf-drag-composition-window.is-destination');
      if (!(destination instanceof HTMLElement) || getComputedStyle(destination).display === 'none') return null;
      // The bitmap compositor paints one B/S/U canvas stack clipped to the
      // source/destination windows; the windows themselves are geometry probes.
      const layers = [...root.querySelectorAll('.oo-pdf-drag-composition-layer')];
      if (layers.length < 3 || layers.some(layer => layer instanceof HTMLImageElement
        ? !layer.complete || layer.naturalWidth === 0
        : !(layer instanceof HTMLCanvasElement && layer.width > 0 && layer.height > 0))) return null;
      const bounds = destination.getBoundingClientRect();
      if (bounds.width <= 0 || bounds.height <= 0) return null;
      return root;
    };

    if (typeof (window as any).__dragPerfProfileFullStart === 'function') {
      await (window as any).__dragPerfProfileFullStart();
    }
    state.phase = 'press';
    const pressedAt = performance.now();
    pointer('pointerdown', 7401, start.x, start.y, 1);
    const pressHandlerMs = performance.now() - pressedAt;
    const hasCompositionAPI = Boolean(node.closest('.oo-pdf-page-surface') &&
      (node.closest('.oo-pdf-page-surface') as any)?.pdfDragCompositionLoader);
    state.phase = 'cold-move';
    const coldFrameIntervals: number[] = [];
    const coldRafIntervals: number[] = [];
    const coldPointerHandlerDurations: number[] = [];
    let firstMovedFrame: Promise<number> | null = null;
    let coldPreviousRaf = await nextFrame();
    let coldPrevious = performance.now();
    let coldReadyAt = 0;
    let coldStopReason = 'timeout';
    const coldStartedAt = performance.now();
    for (let index = 1; performance.now() - coldStartedAt < settings.warmTimeoutMs; index += 1) {
      const rafNow = await nextFrame();
      coldRafIntervals.push(rafNow - coldPreviousRaf);
      coldPreviousRaf = rafNow;
      const now = performance.now();
      coldFrameIntervals.push(now - coldPrevious);
      coldPrevious = now;
      const progress = Math.min(1, index / 90);
      const handlerStartedAt = performance.now();
      pointer('pointermove', 7401, start.x + 12 + 12 * progress,
        start.y + progress, 1);
      coldPointerHandlerDurations.push(performance.now() - handlerStartedAt);
      if (index === 1) firstMovedFrame = nextFrame().then(() => performance.now());
      const diagnostic = (window as any).__fernworkPdfDragPreview;
      const current = diagnostic?.sourceId === sourceId && diagnostic?.jobId !== oldJobId
        ? diagnostic : null;
      const readyOverlay = visibleDecodedOverlay();
      if (current?.previewKind === 'outline' || (current?.previewKind === 'raster' && readyOverlay)) {
        coldReadyAt = performance.now();
        coldStopReason = current.previewKind === 'outline' ? 'outline' : 'native-overlay';
        break;
      }
      if (!hasCompositionAPI && index >= 15) {
        coldReadyAt = performance.now();
        coldStopReason = 'baseline-no-composition-api';
        break;
      }
    }
    const finalColdDispatchWallMs = performance.now() - coldPrevious;
    if (finalColdDispatchWallMs > 1) coldFrameIntervals.push(finalColdDispatchWallMs);
    const firstMovedFrameMs = firstMovedFrame ? (await firstMovedFrame) - pressedAt : null;
    const previewAtWarm = (window as any).__fernworkPdfDragPreview;
    const preview = previewAtWarm?.sourceId === sourceId && previewAtWarm?.jobId !== oldJobId
      ? { previewKind: previewAtWarm.previewKind, reason: previewAtWarm.reason || '',
        timing: previewAtWarm.timing || null, mapping: previewAtWarm.mapping || null } : null;
    const preparedAt = performance.now();
    const warmPhaseReady = coldStopReason !== 'timeout';
    const renderReply = state.replies.slice(firstReply)
      .find(entry => entry.type === 'renderDragComposition');
    const coldLongTasks = state.longTasks.filter(entry =>
      entry.startTime >= pressedAt && entry.startTime <= preparedAt);

    state.phase = 'move';
    const frameIntervals: number[] = [];
    const rafIntervals: number[] = [];
    const pointerHandlerDurations: number[] = [];
    let previousRaf = await nextFrame();
    let previousFrame = performance.now();
    for (let index = 1; warmPhaseReady && index <= 60; index += 1) {
      const rafNow = await nextFrame();
      rafIntervals.push(rafNow - previousRaf);
      previousRaf = rafNow;
      const now = performance.now();
      frameIntervals.push(now - previousFrame);
      previousFrame = now;
      const handlerStartedAt = performance.now();
      pointer('pointermove', 7401, start.x + 24 + 18 * index / 60,
        start.y + 1 + 3 * index / 60, 1);
      pointerHandlerDurations.push(performance.now() - handlerStartedAt);
    }
    const overlay = node.closest('.oo-pdf-page-surface')?.querySelector('.oo-pdf-drag-composition');
    const runtimeRetainedBytes = Number((window as any).__fernworkPdfDebugRuntime?.compositionBytes);
    const imageLayers = [...overlay?.querySelectorAll<HTMLImageElement>('img') || []];
    const canvasLayers = [...overlay?.querySelectorAll<HTMLCanvasElement>('canvas') || []];
    const uniqueImageUrls = [...new Set(imageLayers.map(img => img.src))];
    const uniqueCanvasDimensions = [...new Set(canvasLayers.map(canvas =>
      `${canvas.width}x${canvas.height}`))];
    const knownRawBytes = Number(preview?.timing?.rawBytes || 0);
    const layerPixelBytes = Number.isFinite(Number((window as any).__fernworkPdfDragPreview?.timing?.rawBytes))
      ? knownRawBytes : null;
    const dataUrlBytes = uniqueImageUrls.filter(url => url.startsWith('data:'))
      .reduce((sum, url) => sum + url.length * 2, 0);
    const retainedBytesEstimate = Number.isFinite(runtimeRetainedBytes)
      ? runtimeRetainedBytes : layerPixelBytes === null ? null : layerPixelBytes + dataUrlBytes;
    const totalRetainedAndTransferBytes = retainedBytesEstimate === null
      ? null : retainedBytesEstimate + knownRawBytes;
    const overlayDuringMove = Boolean(visibleDecodedOverlay());
    const canvasMemoryDuringHold = canvasMemory();
    const overlayDisplay = overlay instanceof HTMLElement ? getComputedStyle(overlay).display : null;
    const sourceFrame = overlay?.querySelector('.oo-pdf-drag-composition-window.is-source')
      ?.getBoundingClientRect();
    const destinationFrame = overlay?.querySelector('.oo-pdf-drag-composition-window.is-destination')
      ?.getBoundingClientRect();
    const targetBoundsAfterMove = node.getBoundingClientRect();
    const observedVisualMovePx = sourceFrame && destinationFrame
      ? destinationFrame.left - sourceFrame.left : targetBoundsAfterMove.left - rect.left;

    state.phase = 'release';
    if (typeof (window as any).__dragPerfProfileStart === 'function' &&
        typeof (window as any).__dragPerfProfileFullStart !== 'function') {
      await (window as any).__dragPerfProfileStart();
    }
    const releasedAt = performance.now();
    pointer('pointerup', 7401, start.x + 42, start.y + 4, 0);
    const releaseHandlerMs = performance.now() - releasedAt;
    // This runs alongside the immediate next-gesture probe. A page counts as
    // fully sharp only after the committed revision is shown AND its visible
    // tile coverage (or overview-only canvas) is complete. The candidate's
    // data-shown-revision records its joint switch; baseline uses the same
    // runtime coverage ledger plus lastShownRevision as context.
    const readinessPromise = (async () => {
      let preparedAt: number | null = null;
      const deadline = performance.now() + 20_000;
      let lastEvidence: unknown = null;
      while (performance.now() < deadline) {
        const revision = Number((window as any).__fernworkPdfSession?.revision || 0);
        const runtime = (window as any).__fernworkPdfDebugRuntime;
        const coverage = runtime?.visibleTileCoverageByPage?.get(pageId) || null;
        const shownAttribute = Number(surface?.dataset.shownRevision);
        const shownFromMap = [...(runtime?.lastShownRevision?.entries?.() || [])]
          .filter(([key]: [string, number]) => String(key).startsWith(`${pageId}:rotation-`))
          .reduce((highest: number, [, value]: [string, number]) => Math.max(highest, Number(value)), -1);
        const shown = surface?.dataset.shownRevision != null && Number.isSafeInteger(shownAttribute)
          ? shownAttribute : shownFromMap;
        if (preparedAt === null && revision > revisionBefore &&
            Number(surface?.dataset.preparedRevision) >= revision) preparedAt = performance.now();
        const hasOverview = Boolean(surface?.querySelector<HTMLCanvasElement>(
          'canvas.oo-pdf-page-canvas[width][height]'));
        const coverageReady = coverage != null && Number(coverage.revision) >= revision &&
          (coverage.required ? coverage.covered === true : hasOverview);
        const ready = revision > revisionBefore && shown >= revision && coverageReady;
        lastEvidence = { revision, shown, shownAttribute: surface?.dataset.shownRevision || null,
          preparedAttribute: surface?.dataset.preparedRevision || null,
          coverage, hasOverview };
        if (ready) return { status: 'ready', releaseToFullSharpMs: performance.now() - releasedAt,
          releaseToPreparedMs: preparedAt === null ? null : preparedAt - releasedAt,
          evidence: lastEvidence };
        await nextFrame();
      }
      const runtime = (window as any).__fernworkPdfDebugRuntime;
      const sheet = [...document.querySelectorAll<HTMLElement>('.oo-pdf-sheet[data-page-id]')]
        .find(item => item.dataset.pageId === pageId);
      const currentSurface = sheet?.querySelector<HTMLElement>('.oo-pdf-page-surface') || null;
      const viewportNode = document.querySelector<HTMLElement>('.oo-pdf-viewport');
      const tileCanvases = [...(sheet?.querySelectorAll<HTMLCanvasElement>(
        'canvas.oo-pdf-page-tile') || [])];
      const tileSnapshot = tileCanvases.map(canvas => ({
        x: canvas.dataset.tileX || null, y: canvas.dataset.tileY || null,
        w: canvas.dataset.tileW || null, h: canvas.dataset.tileH || null,
        priority: canvas.dataset.renderPriority || null,
        prepared: canvas.dataset.tilePrepared || null,
        renderRevision: canvas.dataset.renderRevision || null,
        classes: canvas.className, backingWidth: canvas.width, backingHeight: canvas.height,
        visibility: getComputedStyle(canvas).visibility,
      }));
      const strictVisibleTileKeys = [...new Set(tileSnapshot.filter(tile =>
        tile.priority === 'visible').map(tile => `${tile.x}:${tile.y}:${tile.w}:${tile.h}`))];
      let switchPlans: unknown = null;
      try { switchPlans = runtime?.atomicGeneration?.planSwitches?.() || []; }
      catch (error) { switchPlans = { error: String(error) }; }
      let offscreenPlans: unknown = null;
      try { offscreenPlans = runtime?.atomicGeneration?.planOffscreenHolds?.(
        Number(runtime?.engine?.revision)) || []; }
      catch (error) { offscreenPlans = { error: String(error) }; }
      const recentRenderPosts = state.posts.filter(entry =>
        entry.type === 'render' && entry.at >= releasedAt);
      const releaseRenderReplies = recentRenderPosts.map(post => {
        const reply = state.replies.find(entry => entry.requestId === post.requestId);
        return { requestId: post.requestId, revision: post.revision,
          tile: post.tile, sentAtMs: post.at - releasedAt,
          repliedAtMs: reply ? reply.at - releasedAt : null,
          replyRevision: reply?.revision ?? null, ok: reply?.ok ?? null };
      });
      const timeoutSnapshot = {
        sourceSurfaceConnected: Boolean(surface?.isConnected),
        currentSurfaceSameNode: currentSurface === surface,
        currentSurfaceConnected: Boolean(currentSurface?.isConnected),
        pageAttributes: { shownRevision: currentSurface?.dataset.shownRevision || null,
          preparedRevision: currentSurface?.dataset.preparedRevision || null,
          tileCovered: currentSurface?.querySelector<HTMLCanvasElement>(
            'canvas.oo-pdf-page-canvas')?.dataset.tileCovered || null },
        viewportScroll: { left: viewportNode?.scrollLeft ?? null,
          top: viewportNode?.scrollTop ?? null },
        strictVisibleTileCount: strictVisibleTileKeys.length, strictVisibleTileKeys,
        tileSnapshot, switchPlans, offscreenPlans,
        hasBarrier: Boolean(runtime?.atomicGeneration?.hasBarrier?.(pageId)),
        atomicHoldHandleIds: [...(runtime?.atomicHoldHandles?.keys?.() || [])],
        atomicHoldPages: [...(runtime?.atomicHoldPages?.entries?.() || [])],
        atomicPageParticipation: [...(runtime?.atomicPageParticipation?.entries?.() || [])],
        atomicShownCoverageKeys: [...(runtime?.atomicShownCoverageKeys?.entries?.() || [])],
        atomicFault: (window as any).__fernworkPdfAtomicFault || null,
        engineRevision: Number(runtime?.engine?.revision ?? NaN),
        releaseRenderReplies,
      };
      return { status: 'not-observed', releaseToFullSharpMs: null,
        releaseToPreparedMs: preparedAt === null ? null : preparedAt - releasedAt,
        evidence: { ...lastEvidence as object, timeoutSnapshot } };
    })();
    if (!settings.causalProfile && typeof (window as any).__dragPerfProfileStop === 'function') {
      await (window as any).__dragPerfProfileStop();
    }
    const secondNode = node.isConnected ? node : [...document.querySelectorAll<HTMLElement>(settings.targetSelector)]
      .find(item => item.dataset.sourceId === sourceId) || node;
    const secondRect = secondNode.getBoundingClientRect();
    const secondX = secondRect.left + secondRect.width / 2;
    const secondY = secondRect.top + secondRect.height / 2;
    const firstCommitPendingAtSecondPress = Number((window as any).__fernworkPdfSession?.revision || 0) === revisionBefore;
    state.phase = 'next-gesture';
    const nextStartedAt = performance.now();
    secondNode.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true,
      pointerId: 7402, pointerType: 'mouse', isPrimary: true, button: 0, buttons: 1,
      clientX: secondX, clientY: secondY }));
    secondNode.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, cancelable: true,
      pointerId: 7402, pointerType: 'mouse', isPrimary: true, button: 0, buttons: 1,
      clientX: secondX + 16, clientY: secondY }));
    const nextHandlerMs = performance.now() - nextStartedAt;
    await nextFrame();
    await nextFrame();
    const secondMovedX = secondNode.getBoundingClientRect().left;
    state.phase = 'next-cancel';
    const savedSecondNodeConnectedAtCancel = secondNode.isConnected;
    const replacement = savedSecondNodeConnectedAtCancel ? null :
      [...document.querySelectorAll<HTMLElement>(settings.targetSelector)]
        .find(item => item.isConnected && item.dataset.sourceId === sourceId) || null;
    const cancelTarget = savedSecondNodeConnectedAtCancel ? secondNode : replacement;
    const secondCancelTargetKind = savedSecondNodeConnectedAtCancel ? 'saved-node'
      : replacement ? 'connected-replacement' : 'missing-connected-target';
    const cancelEventDefaultAllowed = cancelTarget?.dispatchEvent(new PointerEvent('pointercancel',
      { bubbles: true, cancelable: true, pointerId: 7402, pointerType: 'mouse',
        isPrimary: true, button: 0, buttons: 0, clientX: secondX + 16, clientY: secondY })) ?? null;
    const runtimeAtSecondCancel = (window as any).__fernworkPdfDebugRuntime;
    const secondCancelState = { savedSecondNodeConnectedAtCancel, secondCancelTargetKind,
      cancelTargetConnected: Boolean(cancelTarget?.isConnected),
      cancelIssued: Boolean(cancelTarget), cancelEventDefaultAllowed,
      barrierAfterCancel: Boolean(runtimeAtSecondCancel?.atomicGeneration?.hasBarrier?.(pageId)),
      holdHandleCountAfterCancel: Number(runtimeAtSecondCancel?.atomicHoldHandles?.size ?? NaN) };
    state.phase = 'after-release';
    await waitUntil(() => Number((window as any).__fernworkPdfSession?.revision || 0) > revisionBefore,
      20_000);
    const readiness = await readinessPromise;
    if (settings.causalProfile && typeof (window as any).__dragPerfProfileStop === 'function') {
      await (window as any).__dragPerfProfileStop();
    }
    await nextFrame();
    await nextFrame();
    const gestureObservedThrough = performance.now();
    const gestureLongTasks = state.longTasks.filter(entry =>
      entry.startTime >= pressedAt && entry.startTime <= gestureObservedThrough);
    const canvasReads = state.canvasReads.slice(firstCanvasRead);
    (window as any).__dragPerfCaptureCanvasReads = false;
    const canvasMemoryAfterSwitch = canvasMemory();
    const posts = state.posts.slice(firstPost);
    const replies = state.replies.slice(firstReply);
    const admissionEvents = [...((window as any).__fernworkPdfDragAdmissionEvents || [])]
      .map((event: any) => ({ ...event, gesturePhase: event.at < pressedAt ? 'preselection'
        : event.at < preparedAt ? 'cold-move'
          : event.at < releasedAt ? 'move' : 'after-release' }));
    const gestureAdmissionEvents = admissionEvents.filter((event: any) =>
      Number.isFinite(Number(event?.at)) && Number(event.at) >= pressedAt &&
      Number(event.at) <= gestureObservedThrough);
    const postsWithCaller = posts.map(post => post.type === 'renderDragComposition'
      ? { ...post, admission: admissionEvents.find((event: any) => event.jobId === post.jobId) || null }
      : post);
    const firstApply = posts.find(entry => entry.type === 'applyTransaction' && entry.at >= releasedAt);
    const rendersDuringMove = posts.filter(entry => entry.phase === 'move' &&
      entry.type === 'renderDragComposition');
    return {
      caseName: settings.caseName, sourceId, revisionBefore,
      revisionAfter: Number((window as any).__fernworkPdfSession?.revision || 0),
      targetKind: settings.targetKind, initialBounds, viewportBounds,
      sourceAndDestinationVisible, observedVisualMovePx, overlayDisplay,
      hasCompositionAPI, preview, pressHandlerMs, firstMovedFrameMs,
      pressToPreviewMs: coldReadyAt ? coldReadyAt - pressedAt : null,
      pressToColdEndMs: preparedAt - pressedAt,
      coldStopReason, coldReadyAt: coldReadyAt || null,
      warmPhaseReady, previewReadyAtMs: coldReadyAt ? coldReadyAt - pressedAt : null,
      coldFrameCount: coldFrameIntervals.length, coldFrameP95Ms: p95(coldFrameIntervals),
      coldFrameMaxMs: Math.max(0, ...coldFrameIntervals),
      coldRafP95Ms: p95(coldRafIntervals), coldRafMaxMs: Math.max(0, ...coldRafIntervals),
      coldFramesOver20Ms: coldFrameIntervals.filter(ms => ms > 20).length,
      coldPointerHandlerMaxMs: Math.max(0, ...coldPointerHandlerDurations),
      workerReplyToReadyMs: renderReply && coldReadyAt ? coldReadyAt - renderReply.at : null,
      coldLongTaskCount: coldLongTasks.length,
      coldLongTaskMaxMs: Math.max(0, ...coldLongTasks.map(entry => entry.duration)),
      gestureLongTaskCount: gestureLongTasks.length,
      gestureLongTaskTotalMs: gestureLongTasks.reduce((sum, entry) => sum + entry.duration, 0),
      gestureLongTaskMaxMs: Math.max(0, ...gestureLongTasks.map(entry => entry.duration)),
      causalTiming: settings.causalProfile ? { pressedAt, releasedAt, nextStartedAt,
        gestureObservedThrough, longTasks: gestureLongTasks, canvasReads,
        schedules: state.schedules.filter(entry => entry.at >= pressedAt &&
          entry.at <= gestureObservedThrough) } : undefined,
      frameCount: frameIntervals.length, frameP95Ms: p95(frameIntervals),
      frameMaxMs: Math.max(0, ...frameIntervals), framesOver20Ms: frameIntervals.filter(ms => ms > 20).length,
      rafP95Ms: p95(rafIntervals), rafMaxMs: Math.max(0, ...rafIntervals),
      pointerHandlerMaxMs: Math.max(0, ...pointerHandlerDurations), releaseHandlerMs,
      overlayDuringMove, retainedBytesEstimate, runtimeRetainedBytes:
        Number.isFinite(runtimeRetainedBytes) ? runtimeRetainedBytes : null,
      knownRawBytes, totalRetainedAndTransferBytes,
      // Since PDF-F56 the budget follows the visible area in device pixels (64 MB at least on a desktop).
      compositionLimitBytes: Number((window as any).__fernworkPdfDebugRuntime?.compositionLimitBytes) || null,
      previewStage: (window as any).__fernworkPdfDragPreview?.stage || null,
      previewScale: (window as any).__fernworkPdfDragPreview?.scale ?? null,
      sharpTiming: (window as any).__fernworkPdfDragPreview?.sharpTiming || null,
      layerOwnership: { imageElements: imageLayers.length, uniqueImageUrls: uniqueImageUrls.length,
        canvasElements: canvasLayers.length, uniqueCanvasDimensions,
        dataUrlBytes, pixelBytesFromWorker: layerPixelBytes },
      workerPostsDuringMove: posts.filter(entry => entry.phase === 'move').length,
      renderPostsDuringMove: rendersDuringMove.length,
      workerPostsByPhase: Object.fromEntries([...new Set(posts.map(entry => entry.phase))]
        .map(phase => [phase, posts.filter(entry => entry.phase === phase)
          .reduce((types: Record<string, number>, entry) => {
            types[entry.type] = (types[entry.type] || 0) + 1; return types;
          }, {})])),
      firstCommitPendingAtSecondPress, nextHandlerMs,
      secondGestureMovedPx: secondMovedX - secondRect.left,
      secondCancelState,
      harnessInvalidity: secondCancelTargetKind === 'missing-connected-target'
        ? 'synthetic-second-gesture-cancel-target-disconnected' : null,
      releaseToApplySendMs: firstApply ? firstApply.at - releasedAt : null,
      releaseToJointSwitchOrFullSharpMs: readiness.releaseToFullSharpMs,
      releaseToPreparedCoverageMs: readiness.releaseToPreparedMs,
      readyStatus: readiness.status, readyEvidence: readiness.evidence,
      canvasMemory: { beforePress: canvasMemoryBeforePress,
        duringHold: canvasMemoryDuringHold, afterSwitch: canvasMemoryAfterSwitch },
      admissionEvents, gestureAdmissionEvents, posts: postsWithCaller, replies,
    };
  }, { caseName, warmTimeoutMs, targetKind, targetSelector,
    causalProfile: process.env.FERNWORK_DRAG_CAUSAL_PROFILE === '1' });
}

async function measurePlanCancellation(page: Page, excludedSourceId: string) {
  const count = await page.locator('.oo-pdf-imagebox[data-source-id]').count();
  const target = await visibleImageTarget(page, [excludedSourceId]);
  if (!target) return { status: 'not-applicable', candidateCount: count };
  return target.evaluate(async element => {
    const node = element as HTMLElement;
    const state = (window as any).__dragPerfWorker as {
      phase: string; posts: WorkerEvent[]; replies: WorkerEvent[] };
    const firstPost = state.posts.length, firstReply = state.replies.length;
    const rect = node.getBoundingClientRect();
    const viewport = document.querySelector('.oo-pdf-viewport')?.getBoundingClientRect();
    const x = viewport ? (Math.max(rect.left, viewport.left + 20) +
      Math.min(rect.right, viewport.right - 60)) / 2 : rect.left + rect.width / 2;
    const y = viewport ? (Math.max(rect.top, viewport.top + 20) +
      Math.min(rect.bottom, viewport.bottom - 20)) / 2 : rect.top + rect.height / 2;
    const send = (type: string, buttons: number, px: number) => node.dispatchEvent(new PointerEvent(type,
      { bubbles: true, cancelable: true, pointerId: 7403, pointerType: 'mouse', isPrimary: true,
        button: 0, buttons, clientX: px, clientY: y }));
    state.phase = 'plan-cancel-press';
    const pressedAt = performance.now();
    send('pointerdown', 1, x);
    send('pointermove', 1, x + 16);
    const waitForRenderStartedAt = performance.now();
    while (!state.posts.slice(firstPost).some(entry => entry.type === 'renderDragComposition') &&
      performance.now() - waitForRenderStartedAt < 1_500) {
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    }
    const renderAtCancel = state.posts.slice(firstPost).find(entry => entry.type === 'renderDragComposition');
    const prepPendingAtCancel = Boolean(renderAtCancel && !state.replies.slice(firstReply)
      .some(entry => entry.requestId === renderAtCancel.requestId));
    state.phase = 'plan-cancel';
    const cancelledAt = performance.now();
    send('pointercancel', 0, x + 16);
    const started = performance.now();
    while (performance.now() - started < 15_000) {
      const posts = state.posts.slice(firstPost);
      const render = posts.find(entry => entry.type === 'renderDragComposition');
      const cancel = posts.find(entry => entry.type === 'cancelRender' && render?.jobId &&
        entry.jobId === render.jobId);
      if (!render || state.replies.slice(firstReply).some(entry => entry.requestId === render.requestId)) break;
      if (cancel && state.replies.slice(firstReply).some(entry => entry.requestId === cancel.requestId)) break;
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    }
    const posts = state.posts.slice(firstPost), replies = state.replies.slice(firstReply);
    const render = posts.find(entry => entry.type === 'renderDragComposition');
    const cancel = posts.find(entry => entry.type === 'cancelRender' && render?.jobId &&
      entry.jobId === render.jobId);
    const cancelReply = replies.find(entry => entry.requestId === cancel?.requestId);
    const renderReply = replies.find(entry => entry.requestId === render?.requestId);
    return {
      status: render ? cancel ? cancelReply ? 'cancel-measured' : 'cancel-no-reply'
        : renderReply ? 'render-completed-before-cancel' : 'cancel-not-sent' : 'render-not-sent',
      sourceId: node.dataset.sourceId || '', pressedAt, cancelledAt,
      prepPendingAtCancel,
      pressToCancelMs: cancelledAt - pressedAt,
      cancelPostDelayMs: cancel ? cancel.at - cancelledAt : null,
      cancelRoundtripMs: cancel && cancelReply ? cancelReply.at - cancel.at : null,
      renderReplyAfterCancelMs: renderReply ? renderReply.at - cancelledAt : null,
      posts, replies,
    };
  });
}

async function measurePlanNudgeDuringPrep(page: Page, excludedSourceIds: string[]) {
  const target = await visibleImageTarget(page, excludedSourceIds);
  if (!target) return { status: 'not-applicable', reason: 'no-third-visible-image' };
  await target.focus();
  return target.evaluate(async element => {
    const node = element as HTMLElement;
    const state = (window as any).__dragPerfWorker as {
      phase: string; posts: WorkerEvent[]; replies: WorkerEvent[] };
    const firstPost = state.posts.length, firstReply = state.replies.length;
    const revisionBefore = Number((window as any).__fernworkPdfSession?.revision || 0);
    const rect = node.getBoundingClientRect();
    const viewport = document.querySelector('.oo-pdf-viewport')?.getBoundingClientRect();
    const x = viewport ? (Math.max(rect.left, viewport.left + 20) +
      Math.min(rect.right, viewport.right - 60)) / 2 : rect.left + rect.width / 2;
    const y = viewport ? (Math.max(rect.top, viewport.top + 20) +
      Math.min(rect.bottom, viewport.bottom - 20)) / 2 : rect.top + rect.height / 2;
    const pointer = (type: string, buttons: number) => node.dispatchEvent(new PointerEvent(type,
      { bubbles: true, cancelable: true, pointerId: 7404, pointerType: 'mouse', isPrimary: true,
        button: 0, buttons, clientX: x, clientY: y }));
    const waitUntil = async (predicate: () => boolean, timeoutMs: number) => {
      const started = performance.now();
      while (!predicate() && performance.now() - started < timeoutMs) {
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      }
      return predicate();
    };
    state.phase = 'nudge-prep-press';
    pointer('pointerdown', 1);
    await waitUntil(() => state.posts.slice(firstPost).some(entry =>
      entry.type === 'renderDragComposition'), 1_000);
    const prep = state.posts.slice(firstPost).find(entry => entry.type === 'renderDragComposition');
    const prepPendingAtKey = Boolean(prep && !state.replies.slice(firstReply)
      .some(entry => entry.requestId === prep.requestId));
    state.phase = 'nudge-key';
    const keyAt = performance.now();
    node.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true,
      key: 'ArrowRight', code: 'ArrowRight' }));
    node.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, cancelable: true,
      key: 'ArrowRight', code: 'ArrowRight' }));
    const keyHandlerMs = performance.now() - keyAt;
    state.phase = 'nudge-release';
    pointer('pointerup', 0);
    await waitUntil(() => state.posts.slice(firstPost).some(entry =>
      entry.type === 'applyTransaction'), 15_000);
    const apply = state.posts.slice(firstPost).find(entry => entry.type === 'applyTransaction');
    if (apply) await waitUntil(() => state.replies.slice(firstReply).some(entry =>
      entry.requestId === apply.requestId), 15_000);
    const posts = state.posts.slice(firstPost), replies = state.replies.slice(firstReply);
    const prepReply = replies.find(entry => entry.requestId === prep?.requestId);
    const applyReply = replies.find(entry => entry.requestId === apply?.requestId);
    return {
      status: apply ? prepPendingAtKey ? 'measured-pending-prep' : 'prep-already-finished'
        : 'no-apply-transaction',
      sourceId: node.dataset.sourceId || '', revisionBefore,
      revisionAfter: Number((window as any).__fernworkPdfSession?.revision || 0),
      prepPendingAtKey, keyHandlerMs,
      keyToApplySendMs: apply ? apply.at - keyAt : null,
      prepReplyAfterKeyMs: prepReply ? prepReply.at - keyAt : null,
      applyReplyAfterKeyMs: applyReply ? applyReply.at - keyAt : null,
      applyOk: applyReply?.ok ?? null,
      posts, replies,
    };
  });
}

test.beforeAll(async () => {
  mkdirSync(out, { recursive: true });
  if (!existsSync(fixture)) {
    execFileSync(process.execPath, ['test/helpers/create-drag-composition-fixture.mjs',
      path.dirname(fixture), 'text-over-raster']);
  }
  if (!existsSync(commentFixture)) {
    mkdirSync(path.dirname(commentFixture), { recursive: true });
    const pdf = await PDFDocument.create();
    const page = pdf.addPage([820, 620]);
    const notes: Array<ReturnType<typeof pdf.context.register>> = [];
    for (let row = 0; row < 5; row += 1) for (let column = 0; column < 10; column += 1) {
      const left = 48 + column * 70;
      const bottom = 500 - row * 80;
      notes.push(pdf.context.register(pdf.context.obj({
        Type: 'Annot', Subtype: 'Text', Rect: [left, bottom, left + 24, bottom + 24],
        Contents: PDFHexString.fromText(`Performance note ${row * 10 + column + 1}`),
        T: PDFHexString.fromText('Fernwork'), C: [1, 0.78, 0], F: 4,
      })));
    }
    page.node.set(PDFName.of('Annots'), pdf.context.obj(notes));
    writeFileSync(commentFixture, await pdf.save({ useObjectStreams: false }));
  }
});

test('text over raster: rAF drag and release handoff', async ({ page }) => {
  test.setTimeout(180_000);
  const memoryBefore = machineMemory();
  await instrument(page);
  if (process.env.FERNWORK_DRAG_PERF_CPU_PROFILE === '1') {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Profiler.enable');
    await page.exposeFunction('__dragPerfProfileStart', () => cdp.send('Profiler.start'));
    await page.exposeFunction('__dragPerfProfileStop', async () => {
      const { profile } = await cdp.send('Profiler.stop');
      writeFileSync(path.join(out, 'text-over-raster-pointerup.cpuprofile'), JSON.stringify(profile));
    });
  }
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);
  await selectAllObjects(page);
  const target = page.locator('.oo-pdf-textbox[data-source-text*="MOVE TEXT"]').first();
  await expect(target).toBeVisible();
  const messung = tempo.start();
  const result = await gesture(page, target, 'text-over-raster', 20_000);
  const report = { build: await servedBuild(page), machineMemory: { before: memoryBefore,
    after: machineMemory() }, ...result };
  writeFileSync(path.join(out, 'text-over-raster.json'), `${JSON.stringify(report, null, 2)}\n`);
  console.log(`DRAG_PERF_JSON=${JSON.stringify(report)}`);
  if (result.hasCompositionAPI) expect.soft(result.coldStopReason).not.toBe('timeout');
  messung.unter('cold frame p95', result.coldFrameP95Ms, 20);
  messung.unter('frame p95', result.frameP95Ms, 20);
  expect.soft(result.sourceAndDestinationVisible).toBe(true);
  expect.soft(result.observedVisualMovePx).toBeGreaterThan(5);
  // The page can finish independent background tiles during a gesture; only
  // per-pointer composition requests would violate the no-RPC move path.
  expect.soft(result.renderPostsDuringMove).toBe(0);
  if (result.preview?.previewKind === 'raster') {
    expect.soft(result.overlayDisplay).not.toBe('none');
    expect.soft(result.preview.timing?.rawBytes || 0).toBeLessThanOrEqual(result.compositionLimitBytes ?? 48 * 1024 * 1024);
    expect.soft(result.totalRetainedAndTransferBytes ?? Infinity).toBeLessThanOrEqual(result.compositionLimitBytes ?? 48 * 1024 * 1024);
  }
});

test('50 imported comments: live multi-drag and release handoff', async ({ page }) => {
  test.setTimeout(120_000);
  const memoryBefore = machineMemory();
  await instrument(page);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document');
  await uploadPdf(page, commentFixture);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  await selectAllObjects(page);
  const comments = page.locator('.oo-pdf-object.type-comment');
  await expect(comments).toHaveCount(50);
  // Comment focus opens its editor popover, so Ctrl+A would target a textarea.
  // Focus the page surface to exercise its real select-all handler.
  await page.locator('.oo-pdf-page-surface').first().evaluate(node => {
    (node as HTMLElement).tabIndex = -1;
    (node as HTMLElement).focus();
  });
  await page.keyboard.press('Control+a');
  const selection = page.locator('.oo-pdf-multi-selection');
  await expect(selection).toBeVisible();
  await expect(page.locator('.oo-pdf-object.type-comment.is-selected')).toHaveCount(50);
  const start = await selection.evaluate(element => {
    const rect = element.getBoundingClientRect();
    const viewport = document.querySelector('.oo-pdf-viewport')?.getBoundingClientRect();
    for (const yf of [0.5, 0.2, 0.8, 0.05, 0.95])
      for (const xf of [0.5, 0.2, 0.8, 0.05, 0.95]) {
      const x = rect.left + rect.width * xf, y = rect.top + rect.height * yf;
      if (!viewport || x < viewport.left + 12 || x + 70 > viewport.right - 12 ||
          y - 22 < viewport.top + 12 || y > viewport.bottom - 12) continue;
      const hit = document.elementFromPoint(x, y);
      if ((hit?.closest('.oo-pdf-multi-selection') || hit?.closest('.oo-pdf-object.is-selected')) &&
          !hit.closest('.oo-pdf-selection-actions,.oo-pdf-resize,button,input,textarea')) {
        return { x, y };
      }
    }
    return null;
  });
  expect(start, 'A visible, pointer-reachable part of the 50-member group').not.toBeNull();
  await page.evaluate(() => {
    (window as any).__multiPerfPointerDown = null;
    document.addEventListener('pointerdown', event => {
      (window as any).__multiPerfPointerDown = { id: event.pointerId, at: performance.now() };
    }, { capture: true, once: true });
  });
  if (process.env.FERNWORK_DRAG_CAUSAL_PROFILE === '1') {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Profiler.enable');
    await page.exposeFunction('__multiCausalStart', async () => {
      await cdp.send('Profiler.start');
      await cdp.send('Tracing.start', { categories: 'devtools.timeline,v8,blink.user_timing',
        options: 'record-as-much-as-possible', transferMode: 'ReturnAsStream' });
    });
    await page.exposeFunction('__multiCausalStop', async () => {
      const { profile } = await cdp.send('Profiler.stop');
      writeFileSync(path.join(out, 'multi-50-first-frame.cpuprofile'), JSON.stringify(profile));
      const complete = new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('multi trace timeout')), 30_000);
        cdp.once('Tracing.tracingComplete', (event: { stream?: string }) => {
          clearTimeout(timer);
          event.stream ? resolve(event.stream) : reject(new Error('multi trace missing stream'));
        });
      });
      await cdp.send('Tracing.end');
      const handle = await complete;
      const fd = openSync(path.join(out, 'multi-50-first-frame.trace.json'), 'w');
      try {
        for (;;) {
          const chunk = await cdp.send('IO.read', { handle, size: 1 << 20 });
          writeSync(fd, Buffer.from(chunk.data || '', chunk.base64Encoded ? 'base64' : 'utf8'));
          if (chunk.eof) break;
        }
      } finally { closeSync(fd); await cdp.send('IO.close', { handle }); }
    });
  }
  const messung = tempo.start();
  await page.mouse.move(start!.x, start!.y);
  if (process.env.FERNWORK_DRAG_CAUSAL_PROFILE === '1') {
    await page.evaluate(() => (window as any).__multiCausalStart());
  }
  await page.mouse.down();
  const moved = await selection.evaluate(async (element, point) => {
    const group = element as HTMLElement;
    const state = (window as any).__dragPerfWorker as { phase: string;
      posts: WorkerEvent[] };
    const pressed = (window as any).__multiPerfPointerDown as { id: number; at: number } | null;
    if (!pressed) throw new Error('The real pointerdown was not observed');
    const surface = group.closest('.oo-pdf-page-surface') as HTMLElement | null;
    const pageId = group.closest<HTMLElement>('.oo-pdf-sheet[data-page-id]')?.dataset.pageId || '';
    const revisionBefore = Number((window as any).__fernworkPdfSession?.revision || 0);
    const firstPost = state.posts.length;
    const viewport = document.querySelector('.oo-pdf-viewport')?.getBoundingClientRect();
    const initialGroup = group.getBoundingClientRect();
    const readMembers = () => [...document.querySelectorAll<HTMLElement>(
      '.oo-pdf-object.type-comment.is-selected[data-annotation-id]')].map(node => {
        const rect = node.getBoundingClientRect();
        const marker = node.querySelector<HTMLElement>('.oo-pdf-comment-marker');
        const style = marker ? getComputedStyle(marker) : null;
        return { id: node.dataset.annotationId || '', x: rect.x, y: rect.y,
          painted: Boolean(marker && marker.getClientRects().length &&
            style?.display !== 'none' && style?.visibility !== 'hidden' &&
            style?.backgroundColor !== 'rgba(0, 0, 0, 0)') };
      });
    const before = readMembers();
    const nextFrame = () => new Promise<number>(resolve => requestAnimationFrame(resolve));
    const p95 = (values: number[]) => {
      const sorted = [...values].sort((a, b) => a - b);
      return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] || 0;
    };
    const move = (dx: number, dy: number) => group.dispatchEvent(new PointerEvent('pointermove', {
      bubbles: true, cancelable: true, pointerId: pressed.id, pointerType: 'mouse',
      isPrimary: true, button: 0, buttons: 1, clientX: point.x + dx, clientY: point.y + dy,
    }));
    let firstMovedFrameMs: number | null = null;
    let firstMoveHandlerMs: number | null = null;
    const coldIntervals: number[] = [], warmIntervals: number[] = [];
    let previous = await nextFrame();
    state.phase = 'multi-cold-move';
    for (let index = 1; index <= 20; index += 1) {
      const now = await nextFrame();
      coldIntervals.push(now - previous);
      previous = now;
      const moveStarted = performance.now();
      move(12 + index, -index * 0.35);
      if (index === 1) firstMoveHandlerMs = performance.now() - moveStarted;
      if (index === 1) {
        const firstPaint = await nextFrame();
        firstMovedFrameMs = firstPaint - pressed.at;
        previous = firstPaint;
        if (typeof (window as any).__multiCausalStop === 'function')
          await (window as any).__multiCausalStop();
      }
    }
    state.phase = 'multi-move';
    previous = await nextFrame();
    for (let index = 1; index <= 60; index += 1) {
      const now = await nextFrame();
      warmIntervals.push(now - previous);
      previous = now;
      move(32 + index * 38 / 60, -7 - index * 15 / 60);
    }
    const after = readMembers();
    const beforeById = new Map(before.map(member => [member.id, member]));
    const movement = after.map(member => ({ member, previous: beforeById.get(member.id) }))
      .filter(entry => entry.previous);
    const movedMemberCount = movement.filter(entry =>
      Math.hypot(entry.member.x - entry.previous!.x, entry.member.y - entry.previous!.y) > 5).length;
    const paintedMemberCount = after.filter(member => member.painted).length;
    const observedVisualMovePx = movement.length
      ? movement.reduce((sum, entry) => sum + entry.member.x - entry.previous!.x, 0) / movement.length : 0;
    const destination = group.getBoundingClientRect();
    const sourceAndDestinationVisible = Boolean(viewport &&
      initialGroup.left >= viewport.left && initialGroup.right <= viewport.right &&
      initialGroup.top >= viewport.top && initialGroup.bottom <= viewport.bottom &&
      destination.left >= viewport.left && destination.right <= viewport.right &&
      destination.top >= viewport.top && destination.bottom <= viewport.bottom);
    state.phase = 'multi-release';
    const releasedAt = performance.now();
    group.dispatchEvent(new PointerEvent('pointerup', {
      bubbles: true, cancelable: true, pointerId: pressed.id, pointerType: 'mouse',
      isPrimary: true, button: 0, buttons: 0, clientX: point.x + 70, clientY: point.y - 22,
    }));
    const releaseHandlerMs = performance.now() - releasedAt;
    const posts = state.posts.slice(firstPost);
    return { pageId, revisionBefore, pressedAt: pressed.at, releasedAt, firstMovedFrameMs,
      firstMoveHandlerMs,
      coldFrameP95Ms: p95(coldIntervals), frameP95Ms: p95(warmIntervals),
      coldFrameCount: coldIntervals.length, frameCount: warmIntervals.length,
      releaseHandlerMs, selectedMemberCount: before.length, paintedMemberCount,
      movedMemberCount, observedVisualMovePx, sourceAndDestinationVisible,
      renderPostsDuringMove: posts.filter(entry =>
        (entry.phase === 'multi-cold-move' || entry.phase === 'multi-move') &&
        entry.type === 'renderDragComposition').length,
      surfaceConnected: Boolean(surface?.isConnected) };
  }, start!);
  await page.mouse.up();
  const readiness = await page.evaluate(async ({ pageId, revisionBefore, releasedAt }) => {
    const started = performance.now();
    let last: { revision: number; shown: number; coverage: unknown; overview: boolean } | null = null;
    while (performance.now() - started < 20_000) {
      const runtime = (window as any).__fernworkPdfDebugRuntime;
      const revision = Number((window as any).__fernworkPdfSession?.revision || 0);
      const surface = [...document.querySelectorAll<HTMLElement>('.oo-pdf-sheet[data-page-id]')]
        .find(sheet => sheet.dataset.pageId === pageId)
        ?.querySelector<HTMLElement>('.oo-pdf-page-surface');
      const coverage = runtime?.visibleTileCoverageByPage?.get(pageId);
      const shownFromMap = [...(runtime?.lastShownRevision?.entries?.() || [])]
        .filter(([key]: [string, number]) => String(key).startsWith(`${pageId}:rotation-`))
        .reduce((max: number, [, value]: [string, number]) => Math.max(max, Number(value)), -1);
      const shown = surface?.dataset.shownRevision == null ? shownFromMap : Number(surface.dataset.shownRevision);
      const overview = surface?.querySelector<HTMLCanvasElement>('canvas.oo-pdf-page-canvas');
      const covered = coverage && Number(coverage.revision) >= revision &&
        (coverage.required ? coverage.covered === true : Boolean(overview?.width && overview.height));
      last = { revision, shown, coverage: coverage || null, overview: Boolean(overview?.width && overview.height) };
      if (revision > revisionBefore && shown >= revision && covered) {
        return { readyStatus: 'ready', releaseToJointSwitchOrFullSharpMs: performance.now() - releasedAt,
          readyEvidence: last };
      }
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    }
    return { readyStatus: 'not-observed', releaseToJointSwitchOrFullSharpMs: null, readyEvidence: last };
  }, moved);
  const report = { build: await servedBuild(page),
    fixtureSha256: createHash('sha256').update(readFileSync(commentFixture)).digest('hex'),
    machineMemory: { before: memoryBefore, after: machineMemory() },
    ...moved, ...readiness };
  writeFileSync(path.join(out, 'multi-50-comments.json'), `${JSON.stringify(report, null, 2)}\n`);
  console.log(`DRAG_PERF_JSON=${JSON.stringify(report)}`);
  expect.soft(report.selectedMemberCount).toBe(50);
  expect.soft(report.paintedMemberCount).toBe(50);
  expect.soft(report.movedMemberCount).toBe(50);
  expect.soft(report.sourceAndDestinationVisible).toBe(true);
  expect.soft(report.observedVisualMovePx).toBeGreaterThan(5);
  expect.soft(report.renderPostsDuringMove).toBe(0);
  expect.soft(report.readyStatus).toBe('ready');
  messung.unter('cold frame p95', report.coldFrameP95Ms, 20);
  messung.unter('frame p95', report.frameP95Ms, 20);
});

test('CAD plan: rAF drag and native preparation cancellation', async ({ page }) => {
  test.setTimeout(300_000);
  test.skip(!plan || !existsSync(plan), MISSING_PRIVATE_PDF);
  const memoryBefore = machineMemory();
  await instrument(page);
  const cpuProfile = process.env.FERNWORK_DRAG_PERF_CPU_PROFILE === '1';
  const timelineTrace = process.env.FERNWORK_DRAG_PERF_TRACE === '1';
  if (cpuProfile || timelineTrace) {
    const cdp = await page.context().newCDPSession(page);
    if (cpuProfile) await cdp.send('Profiler.enable');
    await page.exposeFunction('__dragPerfProfileFullStart', async () => {
      if (cpuProfile) await cdp.send('Profiler.start');
      if (timelineTrace) await cdp.send('Tracing.start', {
        categories: 'devtools.timeline,v8,blink.user_timing,disabled-by-default-devtools.timeline',
        options: 'record-as-much-as-possible', transferMode: 'ReturnAsStream',
      });
    });
    await page.exposeFunction('__dragPerfProfileStop', async () => {
      if (cpuProfile) {
        const { profile } = await cdp.send('Profiler.stop');
        writeFileSync(path.join(out, 'cad-plan-first-drag.cpuprofile'), JSON.stringify(profile));
      }
      if (timelineTrace) {
        const complete = new Promise<string>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('CDP trace completion timed out')), 30_000);
          cdp.once('Tracing.tracingComplete', (event: { stream?: string }) => {
            clearTimeout(timer);
            if (event.stream) resolve(event.stream);
            else reject(new Error('CDP trace returned no stream'));
          });
        });
        await cdp.send('Tracing.end');
        const handle = await complete;
        const cap = 64 * 1024 * 1024;
        let bytesWritten = 0;
        let truncated = false;
        const fd = openSync(path.join(out, 'cad-plan-first-drag.trace.json'), 'w');
        try {
          for (;;) {
            const chunk = await cdp.send('IO.read', { handle, size: 1 << 20 });
            const data = Buffer.from(chunk.data || '', chunk.base64Encoded ? 'base64' : 'utf8');
            if (bytesWritten + data.length <= cap) {
              writeSync(fd, data);
              bytesWritten += data.length;
            } else truncated = true;
            if (chunk.eof) break;
          }
        } finally {
          closeSync(fd);
          await cdp.send('IO.close', { handle });
        }
        writeFileSync(path.join(out, 'cad-plan-first-drag.trace-meta.json'),
          `${JSON.stringify({ bytesWritten, cap, truncated }, null, 2)}\n`);
      }
    });
  }
  await openRealPdf(page, plan);
  await expect.poll(() => page.locator('.oo-pdf-imagebox[data-source-id]').count(),
    { timeout: 30_000 }).toBeGreaterThan(1);
  const target = await visibleImageTarget(page);
  expect(target, 'A visibly intersecting PDF image target with room for the drag').not.toBeNull();
  const messung = tempo.start();
  const result = await gesture(page, target!, 'cad-plan-image', 20_000,
    'pdf-image', '.oo-pdf-imagebox');
  const cancellation = await measurePlanCancellation(page, result.sourceId);
  const nudge = await measurePlanNudgeDuringPrep(page, [result.sourceId,
    String((cancellation as any).sourceId || '')]);
  const report = { build: await servedBuild(page), machineMemory: { before: memoryBefore,
    after: machineMemory() }, ...result, cancellation, nudge };
  writeFileSync(path.join(out, 'cad-plan.json'), `${JSON.stringify(report, null, 2)}\n`);
  console.log(`DRAG_PERF_JSON=${JSON.stringify(report)}`);
  if (result.hasCompositionAPI) expect.soft(result.coldStopReason).not.toBe('timeout');
  messung.unter('cold frame p95', result.coldFrameP95Ms, 20);
  messung.unter('frame p95', result.frameP95Ms, 20);
  expect.soft(result.sourceAndDestinationVisible).toBe(true);
  expect.soft(result.observedVisualMovePx).toBeGreaterThan(5);
  // Preserve the generic Worker post count in JSON to diagnose background work.
  expect.soft(result.renderPostsDuringMove).toBe(0);
  if (result.preview?.previewKind === 'raster') {
    expect.soft(result.overlayDisplay).not.toBe('none');
    messung.unter('longest preview band', result.preview.timing?.maxBandMs || 0, 50);
    expect.soft(result.preview.timing?.rawBytes || 0).toBeLessThanOrEqual(result.compositionLimitBytes ?? 48 * 1024 * 1024);
    expect.soft(result.totalRetainedAndTransferBytes ?? Infinity).toBeLessThanOrEqual(result.compositionLimitBytes ?? 48 * 1024 * 1024);
  }
});

test('CAD plan: real mouse successor Escape cannot strand atomic paint', async ({ page }) => {
  test.setTimeout(120_000);
  test.skip(!plan || !existsSync(plan), MISSING_PRIVATE_PDF);
  await instrument(page);
  await openRealPdf(page, plan);
  await expect.poll(() => page.locator('.oo-pdf-imagebox[data-source-id]').count(),
    { timeout: 30_000 }).toBeGreaterThan(1);
  const target = await visibleImageTarget(page);
  expect(target, 'A viewport-visible plan image for the real mouse gesture').not.toBeNull();
  const sourceId = await target!.getAttribute('data-source-id');
  const pageId = await target!.evaluate(element =>
    element.closest<HTMLElement>('.oo-pdf-sheet[data-page-id]')?.dataset.pageId || '');
  const firstBox = await target!.boundingBox();
  expect(firstBox).not.toBeNull();
  const startX = firstBox!.x + firstBox!.width / 2;
  const startY = firstBox!.y + firstBox!.height / 2;
  const revisionBefore = await page.evaluate(() =>
    Number((window as any).__fernworkPdfSession?.revision || 0));
  const firstGestureAt = await page.evaluate(() => performance.now());
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + 24, startY + 2, { steps: 3 });
  await page.mouse.move(startX + 42, startY + 4);
  await page.mouse.up();

  // Source IDs are generated per upload but stable through this page edit.
  const secondBox = await page.evaluate(id => {
    const node = [...document.querySelectorAll<HTMLElement>('.oo-pdf-imagebox[data-source-id]')]
      .find(item => item.dataset.sourceId === id);
    const rect = node?.getBoundingClientRect();
    return rect ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height,
      connected: node?.isConnected } : null;
  }, sourceId);
  expect(secondBox, 'The committed image remains connected for the successor gesture').not.toBeNull();
  const revisionAtSecondDown = await page.evaluate(() =>
    Number((window as any).__fernworkPdfSession?.revision || 0));
  const secondX = secondBox!.x + secondBox!.width / 2;
  const secondY = secondBox!.y + secondBox!.height / 2;
  await page.mouse.move(secondX, secondY);
  await page.mouse.down();
  await page.mouse.move(secondX + 16, secondY + 1, { steps: 2 });
  await page.keyboard.press('Escape');
  await page.mouse.up();

  const result = await page.evaluate(async ({ pageId, revisionBefore }) => {
    const startedAt = performance.now();
    let last: any = null;
    const sample = () => {
      const runtime = (window as any).__fernworkPdfDebugRuntime;
      const revision = Number((window as any).__fernworkPdfSession?.revision || 0);
      const sheet = [...document.querySelectorAll<HTMLElement>('.oo-pdf-sheet[data-page-id]')]
        .find(item => item.dataset.pageId === pageId);
      const surface = sheet?.querySelector<HTMLElement>('.oo-pdf-page-surface') || null;
      const coverage = runtime?.visibleTileCoverageByPage?.get(pageId) || null;
      const shown = Number(surface?.dataset.shownRevision ??
        runtime?.lastShownRevision?.get(`${pageId}:rotation-0`) ?? -1);
      const tiles = [...(sheet?.querySelectorAll<HTMLCanvasElement>('canvas.oo-pdf-page-tile') || [])]
        .map(tile => ({ key: `${tile.dataset.tileX}:${tile.dataset.tileY}:${tile.dataset.tileW}:${tile.dataset.tileH}`,
          priority: tile.dataset.renderPriority || null,
          prepared: tile.dataset.tilePrepared || null, classes: tile.className,
          width: tile.width, height: tile.height }));
      let plans: unknown = null;
      try { plans = runtime?.atomicGeneration?.planSwitches?.() || []; }
      catch (error) { plans = { error: String(error) }; }
      return { revision, shown, coverage,
        preparedRevision: surface?.dataset.preparedRevision || null,
        surfaceConnected: Boolean(surface?.isConnected),
        surfaceClasses: surface?.className || null,
        surfaceIsAtomicWithheld: Boolean(surface?.classList.contains('is-atomic-withheld')),
        surfaceIsPreviewPending: Boolean(surface?.classList.contains('is-preview-pending')),
        withheldReason: surface?.dataset.atomicWithheldReason || null,
        atomicWithheld: Boolean(runtime?.atomicWithheldPages?.has(pageId)),
        atomicParticipation: runtime?.atomicPageParticipation?.get(pageId) ?? null,
        atomicPageViewMounted: Boolean(runtime?.atomicPageViews?.has(pageId)),
        urgentOverview: Boolean(runtime?.atomicUrgentOverviewPages?.has(pageId)),
        schedulerQueued: Number(runtime?.scheduler?.queued ?? NaN),
        schedulerRunning: Number(runtime?.scheduler?.running ?? NaN),
        viewportScroll: { left: document.querySelector<HTMLElement>('.oo-pdf-viewport')?.scrollLeft ?? null,
          top: document.querySelector<HTMLElement>('.oo-pdf-viewport')?.scrollTop ?? null },
        barrier: Boolean(runtime?.atomicGeneration?.hasBarrier?.(pageId)),
        holdHandleIds: [...(runtime?.atomicHoldHandles?.keys?.() || [])],
        plans, tiles,
        atomicFault: (window as any).__fernworkPdfAtomicFault || null };
    };
    while (performance.now() - startedAt < 20_000) {
      last = sample();
      if (last.revision > revisionBefore && last.shown >= last.revision &&
          last.coverage?.revision >= last.revision &&
          (last.coverage.required ? last.coverage.covered === true : true)) {
        return { status: 'ready', elapsedMs: performance.now() - startedAt, evidence: last };
      }
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    }
    return { status: 'not-observed', elapsedMs: performance.now() - startedAt,
      evidence: sample() };
  }, { pageId, revisionBefore });
  const workerEvents = await page.evaluate(startAt => {
    const state = (window as any).__dragPerfWorker;
    const posts = (state?.posts || []).filter((entry: WorkerEvent) => entry.at >= startAt)
      .map((entry: WorkerEvent) => ({ type: entry.type, requestId: entry.requestId,
        at: entry.at - startAt, revision: entry.revision, tile: entry.tile, jobId: entry.jobId }));
    const replies = (state?.replies || []).filter((entry: WorkerEvent) =>
      posts.some((post: WorkerEvent) => post.requestId === entry.requestId))
      .map((entry: WorkerEvent) => ({ type: entry.type, requestId: entry.requestId,
        at: entry.at - startAt, revision: entry.revision, ok: entry.ok, reason: entry.reason }));
    return { posts, replies };
  }, firstGestureAt);
  const report = { build: await servedBuild(page), caseName: 'plan-real-mouse-successor-escape',
    sourceId, pageId, firstBounds: firstBox, secondBounds: secondBox,
    revisionBefore, revisionAtSecondDown, ...result, workerEvents };
  writeFileSync(path.join(out, 'cad-plan-real-mouse-liveness.json'),
    `${JSON.stringify(report, null, 2)}\n`);
  console.log(`DRAG_REAL_POINTER_JSON=${JSON.stringify(report)}`);
  expect(result.status, `Real pointer/Escape publication evidence: ${JSON.stringify(result.evidence)}`)
    .toBe('ready');
});

test.describe('CAD plan at DPR 2', () => {
  test.use({ deviceScaleFactor: 2 });
  test('dual tile-slot memory and release to full sharpness', async ({ page }) => {
    test.setTimeout(300_000);
    test.skip(!plan || !existsSync(plan), MISSING_PRIVATE_PDF);
    const memoryBefore = machineMemory();
    await instrument(page);
    await openRealPdf(page, plan);
    await expect.poll(() => page.locator('.oo-pdf-imagebox[data-source-id]').count(),
      { timeout: 30_000 }).toBeGreaterThan(1);
    const target = await visibleImageTarget(page);
    expect(target, 'A visibly intersecting PDF image target with room for the drag').not.toBeNull();
    const result = await gesture(page, target!, 'cad-plan-image-dpr2', 20_000,
      'pdf-image', '.oo-pdf-imagebox');
    const report = { build: await servedBuild(page), deviceScaleFactor: 2,
      machineMemory: { before: memoryBefore, after: machineMemory() }, ...result };
    writeFileSync(path.join(out, 'cad-plan-dpr2.json'), `${JSON.stringify(report, null, 2)}\n`);
    console.log(`DRAG_PERF_DPR2_JSON=${JSON.stringify({ build: report.build,
      sourceId: report.sourceId, canvasMemory: report.canvasMemory,
      releaseToJointSwitchOrFullSharpMs: report.releaseToJointSwitchOrFullSharpMs,
      readyStatus: report.readyStatus, readyEvidence: report.readyEvidence,
      preview: report.preview, totalRetainedAndTransferBytes: report.totalRetainedAndTransferBytes })}`);
    expect.soft(result.sourceAndDestinationVisible).toBe(true);
    expect.soft(result.observedVisualMovePx).toBeGreaterThan(5);
    expect.soft(result.renderPostsDuringMove).toBe(0);
  });
});

test('Word paragraph: nudge while native drag preparation is pending', async ({ page }) => {
  test.setTimeout(180_000);
  test.skip(!word || !existsSync(word), MISSING_PRIVATE_PDF);
  const memoryBefore = machineMemory();
  await instrument(page);
  await openRealPdf(page, word);
  await selectAllObjects(page);
  // Page 2 / ordinal 39 is one of the fixed, mapped samples from the UI audit.
  // Its upper-paint proof took 341.6 ms in the cap-corrected mapping run.
  const items = page.locator('.oo-pdf-page-surface').nth(1)
    .locator('.oo-pdf-textbox[data-source-id]:not(.is-invisible-text)');
  await expect.poll(() => items.count(), { timeout: 30_000 }).toBeGreaterThan(39);
  const target = items.nth(39);
  await target.scrollIntoViewIfNeeded();
  await expect(target).toBeVisible();
  const sourceId = await target.getAttribute('data-source-id');
  const start = await page.evaluate(() => {
    const state = (window as any).__dragPerfWorker;
    return { firstPost: state.posts.length, firstReply: state.replies.length,
      revision: Number((window as any).__fernworkPdfSession?.revision || 0) };
  });
  await target.click();
  const beforeKey = await target.evaluate((element, { firstPost, firstReply }) => {
    (element as HTMLElement).focus();
    const state = (window as any).__dragPerfWorker;
    const prep = state.posts.slice(firstPost).find((entry: WorkerEvent) =>
      entry.type === 'renderDragComposition');
    return { keyAt: performance.now(), prep,
      prepPendingAtKey: Boolean(prep && !state.replies.slice(firstReply)
        .some((entry: WorkerEvent) => entry.requestId === prep.requestId)),
      focusedSourceId: (document.activeElement as HTMLElement)?.dataset?.sourceId || '' };
  }, start);
  await page.keyboard.press('ArrowRight');
  const result = await page.evaluate(async ({ firstPost, firstReply, keyAt, prep }) => {
    const state = (window as any).__dragPerfWorker as {
      posts: WorkerEvent[]; replies: WorkerEvent[]; phase: string;
      keydowns: Array<{ at: number; key: string; targetSourceId: string }> };
    const actualKeydown = state.keydowns.find(entry => entry.key === 'ArrowRight' && entry.at >= keyAt);
    const actualKeyAt = actualKeydown?.at ?? keyAt;
    const started = performance.now();
    while (!state.posts.slice(firstPost).some(entry => entry.type === 'applyTransaction' && entry.at >= keyAt) &&
      performance.now() - started < 15_000) {
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    }
    const posts = state.posts.slice(firstPost), replies = state.replies.slice(firstReply);
    const apply = posts.find(entry => entry.type === 'applyTransaction' && entry.at >= actualKeyAt);
    if (apply) {
      const wait = performance.now();
      while (!state.replies.slice(firstReply).some(entry => entry.requestId === apply.requestId) &&
        performance.now() - wait < 15_000) {
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      }
    }
    const cancel = posts.find(entry => entry.type === 'cancelRender' && prep?.jobId &&
      entry.jobId === prep.jobId);
    const prepReply = replies.find(entry => entry.requestId === prep?.requestId);
    const applyReply = replies.find(entry => entry.requestId === apply?.requestId);
    const cancelReply = replies.find(entry => entry.requestId === cancel?.requestId);
    return { status: !prep ? 'no-preparation-post-before-nudge'
        : apply ? 'apply-measured' : 'no-apply-transaction',
      preKeyRpcToActualMs: actualKeydown ? actualKeyAt - keyAt : null,
      actualKeyTargetSourceId: actualKeydown?.targetSourceId || '',
      prepPendingAtActualKey: Boolean(prep && !state.replies.some(entry =>
        entry.requestId === prep.requestId && entry.at <= actualKeyAt)),
      keyToApplySendMs: apply ? apply.at - actualKeyAt : null,
      keyToApplyReplyMs: applyReply ? applyReply.at - actualKeyAt : null,
      keyToCancelSendMs: cancel ? cancel.at - actualKeyAt : null,
      cancelRoundtripMs: cancel && cancelReply ? cancelReply.at - cancel.at : null,
      prepReplyAfterKeyMs: prepReply ? prepReply.at - actualKeyAt : null,
      applyOk: applyReply?.ok ?? null, posts, replies };
  }, { ...start, ...beforeKey });
  const report = { build: await servedBuild(page), machineMemory: { before: memoryBefore,
    after: machineMemory() }, caseName: 'word-page-2-ordinal-39', sourceId,
    revisionBefore: start.revision, revisionAfter: await page.evaluate(() =>
      Number((window as any).__fernworkPdfSession?.revision || 0)),
    prepPendingAtKey: beforeKey.prepPendingAtKey,
    focusedSourceId: beforeKey.focusedSourceId, ...result };
  writeFileSync(path.join(out, 'word-nudge-pending-preparation.json'), `${JSON.stringify(report, null, 2)}\n`);
  console.log(`DRAG_PERF_WORD_JSON=${JSON.stringify({ ...report,
    posts: report.posts.map(({ type, phase, at, jobId }) => ({ type, phase, at, jobId })),
    replies: report.replies.map(({ type, phase, at, ok }) => ({ type, phase, at, ok })) })}`);
});
