import { expect, test, type Locator, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { BlendMode, PDFDocument, rgb } from 'pdf-lib';
import { assertCompositionPngMatches, decodePng } from '../helpers/drag-composition-pixels';
import { clickAndDownload, clickZoom, openPdfTools, selectAllObjects, uploadPdf, workerArtifacts } from './util';

// Status is a promise about the pixels on screen. The separate composition and
// release specs prove those pixels; these probes catch contradictory status in
// the very frame where native raster or a justified outline is shown.
const artifacts = workerArtifacts('drag-composition-status');
const statusSelector = '.oo-pdf-drag-preview-status[role="status"]';
const nativeSelector = '.oo-pdf-drag-composition[data-preview-kind="native-composition"]';
const outlineSelector = '.oo-pdf-release-outline';
const reasonText = {
  // A second drag of an object whose first drop still waits for its page.
  dependent: 'Complex PDF appearance is shown as an outline while moving.',
  upper: 'Overlapping PDF layers are shown as an outline while moving.',
  cross: 'Text crossing pages is shown as an outline while moving.',
} as const;
type CaseName = 'native' | 'image' | 'upper' | 'cross' | 'crossTwo' |
  'unmount' | 'frameCross';
const inputs = {} as Record<CaseName, string>;

test.beforeAll(async () => {
  mkdirSync(artifacts, { recursive: true });
  execFileSync(process.execPath, ['test/helpers/create-drag-composition-fixture.mjs',
    artifacts, 'text-over-raster,image-over-raster']);
  const metadata = JSON.parse(readFileSync(path.join(artifacts, 'metadata.json'), 'utf8'));
  inputs.native = metadata.cases['text-over-raster'].references.p0;
  inputs.image = metadata.cases['image-over-raster'].references.p0;
  const upper = await PDFDocument.load(readFileSync(inputs.native));
  upper.getPage(0).drawRectangle({ x: 230, y: 140, width: 75, height: 45,
    color: rgb(0.84, 0.18, 0.58), blendMode: BlendMode.Multiply });
  inputs.upper = path.join(artifacts, 'text-unproven-upper-multiply.pdf');
  writeFileSync(inputs.upper, await upper.save({ useObjectStreams: false }));

  const cross = await PDFDocument.load(readFileSync(inputs.native));
  cross.addPage([460, 330]);
  inputs.cross = path.join(artifacts, 'text-cross-page-cold.pdf');
  writeFileSync(inputs.cross, await cross.save({ useObjectStreams: false }));

  const crossTwo = await PDFDocument.create();
  const source = await PDFDocument.load(readFileSync(inputs.native));
  for (const copied of await crossTwo.copyPages(source, [0, 0])) crossTwo.addPage(copied);
  crossTwo.addPage([460, 330]);
  inputs.crossTwo = path.join(artifacts, 'two-text-cross-page-cold.pdf');
  writeFileSync(inputs.crossTwo, await crossTwo.save({ useObjectStreams: false }));

  for (let index = 1; index < 10; index += 1) upper.addPage([460, 330]);
  inputs.unmount = path.join(artifacts, 'text-outline-ten-pages.pdf');
  writeFileSync(inputs.unmount, await upper.save({ useObjectStreams: false }));

  const frameSource = path.join(artifacts, 'rich-native-frame-source.pdf');
  execFileSync(process.execPath,
    ['test/helpers/create-rich-overflow-drag-fixture.mjs', frameSource, 'visible']);
  const frameCross = await PDFDocument.load(readFileSync(frameSource));
  frameCross.addPage([612, 600]);
  inputs.frameCross = path.join(artifacts, 'rich-native-frame-cross-page.pdf');
  writeFileSync(inputs.frameCross, await frameCross.save({ useObjectStreams: false }));
});

async function openCase(page: Page, name: CaseName, cold = false) {
  await page.setViewportSize({ width: 1440,
    height: name === 'unmount' ? 900 : ['frameCross', 'crossTwo'].includes(name) ? 1600 : 1100 });
  await page.addInitScript(() => {
    (window as any).__fernworkPdfDebug = true;
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
  });
  await openPdfTools(page, 'document');
  await uploadPdf(page, inputs[name]);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  const first = page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-page-surface');
  await expect(first).toBeAttached();
  await expect(first.locator('canvas.oo-pdf-page-canvas'))
    .toHaveAttribute('data-render-revision', '0', { timeout: 30_000 });
  if (cold) await first.evaluate(node => {
    const surface = node as HTMLElement & { pdfDragCompositionLoader?: (...args: any[]) => any };
    if (typeof surface.pdfDragCompositionLoader !== 'function') {
      throw new Error('The native preparation seam is missing');
    }
    (window as any).__statusColdLoaderCalls = 0;
    surface.pdfDragCompositionLoader = () => {
      (window as any).__statusColdLoaderCalls += 1;
      return null;
    };
  });
  await selectAllObjects(page);
  let text: Locator;
  if (name === 'image') {
    const images = first.locator('.oo-pdf-imagebox');
    const boxes = await Promise.all(Array.from({ length: await images.count() }, (_, index) =>
      images.nth(index).boundingBox()));
    const index = boxes.findIndex(box => box && box.width > 75 && box.width < 115 &&
      box.height > 45 && box.height < 75);
    expect(index, 'the small native image must be distinct from the photo background')
      .toBeGreaterThanOrEqual(0);
    text = images.nth(index);
  } else {
    text = first.locator(name === 'frameCross'
      ? '.oo-pdf-textbox[data-source-text*="ALPHA BAND THREE"]'
      : '.oo-pdf-textbox[data-source-text*="MOVE TEXT"]').first();
  }
  await expect(text).toBeVisible();
  return { first, text };
}

async function selectText(page: Page, text: Locator, reason?: string) {
  const previousJobId = await page.evaluate(() =>
    String((window as any).__fernworkPdfDragPreview?.jobId || ''));
  await text.click();
  await expect(text).toHaveAttribute('aria-pressed', 'true');
  // A selected-object tap is eligible for the 450 ms hit cycle. Begin the
  // actual drag after that window rather than accidentally selecting a lower
  // background object at the same point.
  await page.waitForTimeout(500);
  const sourceId = await text.getAttribute('data-source-id');
  expect(sourceId).toBeTruthy();
  if (reason) await expect.poll(() => page.evaluate(({ id, prior }) => {
    const preview = (window as any).__fernworkPdfDragPreview;
    return preview?.sourceId === id && preview.jobId !== prior ? preview.reason || '' : '';
  }, { id: sourceId, prior: previousJobId }), { timeout: 30_000 }).toBe(reason);
  else await expect.poll(() => page.evaluate(({ id, prior }) => {
    const preview = (window as any).__fernworkPdfDragPreview;
    return preview?.sourceId === id && preview.ready === true &&
      preview.previewKind === 'raster' && preview.jobId !== prior;
  }, { id: sourceId, prior: previousJobId }), { timeout: 30_000 }).toBe(true);
}

async function startDrag(page: Page, text: Locator, dx = 80, dy = -5, hitFraction = 0.5) {
  const box = await text.boundingBox();
  expect(box).toBeTruthy();
  const start = { x: box!.x + box!.width * hitFraction, y: box!.y + box!.height / 2 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + dx, start.y + dy, { steps: 6 });
  return start;
}

async function startFrameMonitor(page: Page) {
  await page.evaluate(() => {
    const state = { phase: 'armed', frames: [] as any[], mutations: [] as any[],
      running: true, previousStatus: '', observer: null as MutationObserver | null };
    (window as any).__compositionStatusMonitor = state;
    const statusNode = () => document.querySelector<HTMLElement>(
      '.oo-pdf-drag-preview-status[role="status"]');
    const statusText = () => statusNode()?.textContent?.trim() || '';
    state.previousStatus = statusText();
    const withinStatus = (node: Node) => node instanceof Element
      ? !!node.closest('.oo-pdf-drag-preview-status')
      : !!node.parentElement?.closest('.oo-pdf-drag-preview-status');
    const containsStatus = (node: Node) => node instanceof Element &&
      (node.matches('.oo-pdf-drag-preview-status') ||
        !!node.querySelector('.oo-pdf-drag-preview-status'));
    state.observer = new MutationObserver(records => {
      if (!records.some(record => withinStatus(record.target) ||
        [...record.addedNodes, ...record.removedNodes].some(containsStatus))) return;
      const next = statusText();
      state.mutations.push({ at: performance.now(), phase: state.phase, text: next });
      state.previousStatus = next;
    });
    state.observer.observe(document.body, { childList: true, characterData: true, subtree: true });
    const sample = () => {
      if (!state.running) return;
      const root = document.querySelector<HTMLElement>(
        '.oo-pdf-drag-composition[data-preview-kind="native-composition"]');
      const destination = root?.querySelector<HTMLElement>(
        '.oo-pdf-drag-composition-window.is-destination');
      const sprite = root?.querySelector<HTMLCanvasElement>(
        'canvas.oo-pdf-drag-composition-layer.is-sprite');
      const bounds = destination?.getBoundingClientRect();
      // The destination window is an intentionally hidden geometry marker;
      // visible B/S/U paint is on the sibling canvases inside the root.
      const raster = !!root && !!destination && !!sprite?.width && !!sprite.height &&
        !!bounds?.width && !!bounds.height && getComputedStyle(root).visibility !== 'hidden' &&
        getComputedStyle(root).display !== 'none' &&
        getComputedStyle(destination).display !== 'none' &&
        getComputedStyle(sprite).visibility !== 'hidden';
      const status = statusNode();
      const statusVisible = !!status && getComputedStyle(status).visibility !== 'hidden' &&
        getComputedStyle(status).display !== 'none' && !!status.getBoundingClientRect().width;
      const outline = [...document.querySelectorAll<HTMLElement>('.oo-pdf-release-outline')]
        .some(node => getComputedStyle(node).visibility !== 'hidden' &&
          !!node.getBoundingClientRect().width);
      state.frames.push({ at: performance.now(), phase: state.phase, raster,
        status: statusText(), statusVisible, outline });
      if (state.frames.length < 6000) requestAnimationFrame(sample);
      else { state.running = false; state.observer?.disconnect(); }
    };
    requestAnimationFrame(sample);
  });
}

const setPhase = (page: Page, phase: string) => page.evaluate(value => {
  (window as any).__compositionStatusMonitor.phase = value;
}, phase);
async function stopFrameMonitor(page: Page, info: import('@playwright/test').TestInfo, name: string) {
  const record = await page.evaluate(() => {
    const state = (window as any).__compositionStatusMonitor;
    state.running = false;
    state.observer?.disconnect();
    return { frames: state.frames, mutations: state.mutations };
  });
  writeFileSync(info.outputPath(name + '-status-frames.json'), JSON.stringify(record, null, 2));
  return record as { frames: Array<{ phase: string; raster: boolean; status: string;
    statusVisible: boolean; outline: boolean }>; mutations: Array<{ phase: string; text: string }> };
}

async function installReleaseGates(page: Page) {
  await page.evaluate(() => {
    const baseline = Number((window as any).__fernworkPdfSession?.revision || 0);
    const state = { baseline, commits: [] as Array<{ resolve: () => void;
      reject: (error: Error) => void }>, tiles: [] as Array<() => void> };
    (window as any).__compositionStatusGates = state;
    (window as any).__fernworkPdfDragCommitGate = () => new Promise<void>((resolve, reject) =>
      state.commits.push({ resolve, reject }));
    (window as any).__fernworkPdfTileGate = (request: { revision: number }) => {
      if (request.revision <= baseline) return;
      return new Promise<void>(resolve => state.tiles.push(resolve));
    };
  });
}

async function releaseCommits(page: Page, reject = false) {
  await page.evaluate(async reject => {
    const gates = (window as any).__compositionStatusGates;
    let error: Error | undefined;
    if (reject) {
      const orchestratorUrl = '/packages/pdf-editor/src/pdf-editor/engine/session-orchestrator.js';
      const protocolUrl = '/packages/pdf-editor/src/pdf-editor/engine/protocol.js';
      const [{ PdfEngineError }, { EngineErrorCode }] = await Promise.all([
        import(orchestratorUrl), import(protocolUrl),
      ]);
      error = new PdfEngineError(EngineErrorCode.REVISION_CONFLICT, 'status test rejection');
    }
    for (const gate of gates.commits.splice(0)) error ? gate.reject(error) : gate.resolve();
    (window as any).__fernworkPdfDragCommitGate = undefined;
  }, reject);
}
async function releaseTiles(page: Page) {
  await page.evaluate(() => {
    (window as any).__fernworkPdfTileGate = undefined;
    for (const release of (window as any).__compositionStatusGates.tiles.splice(0)) release();
  });
}
const gateCount = (page: Page, key: 'commits' | 'tiles') => page.evaluate(name =>
  (window as any).__compositionStatusGates?.[name]?.length || 0, key);
const revision = (page: Page) => page.evaluate(() =>
  Number((window as any).__fernworkPdfSession?.revision || 0));

function assertNoRasterStatus(frames: Array<{ raster: boolean; status: string }>) {
  expect(frames.filter(frame => frame.raster && frame.status),
    'no sampled frame may claim outline while the native destination raster paints').toEqual([]);
}

function changedInteriorPixels(before: Buffer, after: Buffer,
  bounds: { x: number; y: number; width: number; height: number }, inset = 4) {
  const a = decodePng(before), b = decodePng(after);
  expect([a.width, a.height]).toEqual([b.width, b.height]);
  let changed = 0;
  const left = Math.max(0, Math.ceil(bounds.x + inset));
  const top = Math.max(0, Math.ceil(bounds.y + inset));
  const right = Math.min(a.width, Math.floor(bounds.x + bounds.width - inset));
  const bottom = Math.min(a.height, Math.floor(bounds.y + bounds.height - inset));
  for (let y = top; y < bottom; y += 1) for (let x = left; x < right; x += 1) {
    const index = (y * a.width + x) * 4;
    if ([0, 1, 2].some(channel => Math.abs(a.rgba[index + channel] -
      b.rgba[index + channel]) > 30)) changed += 1;
  }
  return changed;
}

async function saveColdDragDom(page: Page, info: import('@playwright/test').TestInfo, label: string) {
  const diagnostic = await page.evaluate(() => ({
    preview: (window as any).__fernworkPdfDragPreview,
    coldLoaderCalls: Number((window as any).__statusColdLoaderCalls || 0),
    status: document.querySelector('.oo-pdf-drag-preview-status')?.textContent,
    pages: [...document.querySelectorAll('.oo-pdf-sheet')].map(sheet => ({
      pageId: sheet.getAttribute('data-page-id'),
      surface: sheet.querySelector('.oo-pdf-page-surface')?.getBoundingClientRect().toJSON(),
      outlines: [...sheet.querySelectorAll('.oo-pdf-release-outline')].map(node => ({
        kind: (node as HTMLElement).dataset.previewKind,
        frames: [...node.querySelectorAll('.oo-pdf-release-outline-frame')]
          .map(frame => frame.getBoundingClientRect().toJSON()),
      })),
      text: [...sheet.querySelectorAll('.oo-pdf-textbox')].map(node => ({
        sourceId: node.getAttribute('data-source-id'),
        selected: node.getAttribute('aria-pressed'),
        rect: node.getBoundingClientRect().toJSON(),
      })),
    })),
  }));
  writeFileSync(info.outputPath(label + '-active-dom.json'), JSON.stringify(diagnostic, null, 2));
}

async function holdWorkerPreviewReplies(page: Page) {
  await page.addInitScript(() => {
    const nativeAdd = Worker.prototype.addEventListener;
    (window as any).__holdStatusPreviewReplies = true;
    (window as any).__heldStatusPreviewReplies = [] as Array<() => void>;
    Worker.prototype.addEventListener = function(this: Worker, type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | AddEventListenerOptions) {
      if (type !== 'message') return nativeAdd.call(this, type, listener, options);
      const wrapped: EventListener = raw => {
        const event = raw as MessageEvent;
        const result = event.data?.result;
        if (result?.jobId && ['raster', 'outline'].includes(result.previewKind) &&
          (window as any).__holdStatusPreviewReplies) {
          (window as any).__heldStatusPreviewReplies.push(() => {
            typeof listener === 'function' ? listener.call(this, event) : listener.handleEvent(event);
          });
        } else {
          typeof listener === 'function' ? listener.call(this, event) : listener.handleEvent(event);
        }
      };
      return nativeAdd.call(this, type, wrapped, options);
    } as typeof Worker.prototype.addEventListener;
  });
}

async function deliverWorkerPreviewReplies(page: Page) {
  await page.evaluate(() => {
    (window as any).__holdStatusPreviewReplies = false;
    for (const deliver of (window as any).__heldStatusPreviewReplies.splice(0)) deliver();
  });
}

function assertNoOutlineAnnouncementWithRaster(record: Awaited<ReturnType<typeof stopFrameMonitor>>) {
  expect(record.frames.length).toBeGreaterThan(2);
  expect(record.frames.some(frame => frame.raster), 'the test must actually observe native ink').toBe(true);
  assertNoRasterStatus(record.frames);
  expect(record.frames.filter(frame => frame.raster && frame.statusVisible),
    'native ink must never share a painted frame with an accessible outline announcement')
    .toEqual([]);
}

test.describe.configure({ timeout: 120_000 });

test('ordinary text has no outline status in any native drag or held-release frame', async ({ page }, info) => {
  const { first, text } = await openCase(page, 'native');
  await selectText(page, text);
  await installReleaseGates(page);
  await startFrameMonitor(page);
  await setPhase(page, 'native-drag');
  const start = await startDrag(page, text);
  await expect(first.locator(nativeSelector)).toBeVisible();
  await expect(page.locator(statusSelector)).toHaveCount(0);
  await expect(page.getByRole('status').filter({ hasText: /outline while moving/i }))
    .toHaveCount(0);

  const steadyMutationsBefore = await page.evaluate(() =>
    (window as any).__compositionStatusMonitor.mutations.length as number);
  await setPhase(page, 'steady-native-moves');
  for (const offset of [1, 2, 1, 0, -1, 0]) {
    await page.mouse.move(start.x + 80 + offset, start.y - 5, { steps: 2 });
  }
  await expect(first.locator(nativeSelector)).toBeVisible();
  const steadyMutationsAfter = await page.evaluate(() =>
    (window as any).__compositionStatusMonitor.mutations.length as number);
  expect(steadyMutationsAfter - steadyMutationsBefore,
    'steady moves must not keep publishing an unchanged status').toBe(0);

  await setPhase(page, 'held-commit');
  await page.mouse.up();
  await expect.poll(() => gateCount(page, 'commits')).toBeGreaterThan(0);
  await expect(first.locator(nativeSelector)).toBeVisible();
  await expect(page.locator(statusSelector)).toHaveCount(0);
  await releaseCommits(page);
  await expect.poll(() => revision(page)).toBe(1);
  await expect.poll(() => gateCount(page, 'tiles')).toBeGreaterThan(0);
  await setPhase(page, 'held-tiles');
  await expect(first.locator(nativeSelector)).toBeVisible();
  await expect(page.locator(statusSelector)).toHaveCount(0);
  // The monitor counts painted frames; released at once, this phase could end before its first one.
  await expect.poll(() => page.evaluate(() => (window as any).__compositionStatusMonitor.frames
    .filter((frame: any) => frame.phase === 'held-tiles').length as number)).toBeGreaterThan(1);
  await releaseTiles(page);
  await expect(first.locator(nativeSelector)).toHaveCount(0, { timeout: 30_000 });
  const record = await stopFrameMonitor(page, info, 'ordinary-native-held');
  assertNoOutlineAnnouncementWithRaster(record);
  expect(record.frames.some(frame => frame.phase === 'held-commit' && frame.raster)).toBe(true);
  expect(record.frames.some(frame => frame.phase === 'held-tiles' && frame.raster)).toBe(true);
});

test('returning from a crop outline removes its status in the first native raster frame', async ({ page }, info) => {
  const { first, text } = await openCase(page, 'native');
  // A crop that ends at the page edge never ends the preview: the page clips.
  // Only a page wider than the viewport has a crop that stops on the page.
  for (let i = 0; i < 16 && (await first.boundingBox())!.width < 1800; i++) await clickZoom(page, 'in');
  // Clear of the inspector and the toolbars, which would take the press. The
  // zoom restores its anchor late, so repeat until the position holds.
  const viewport = page.locator('.oo-pdf-viewport');
  const view = await viewport.boundingBox();
  await expect.poll(async () => {
    const box = await text.boundingBox();
    await viewport.evaluate((node, shift) => { node.scrollLeft += shift.x; node.scrollTop += shift.y; },
      { x: box!.x - view!.x - 240, y: box!.y - view!.y - 300 });
    await page.waitForTimeout(250);
    const held = await text.boundingBox();
    return Math.abs(held!.x - view!.x - 240) + Math.abs(held!.y - view!.y - 300);
  }).toBeLessThan(3);
  await selectText(page, text);
  await startFrameMonitor(page);
  const start = await startDrag(page, text);
  await expect(first.locator(nativeSelector)).toBeVisible();
  const crop = await first.locator(nativeSelector).boundingBox();
  const pageBox = await first.boundingBox();
  expect(crop!.x + crop!.width + 100, 'the crop must end inside the page')
    .toBeLessThan(pageBox!.x + pageBox!.width);
  await setPhase(page, 'outside-prepared-crop');
  await page.mouse.move(crop!.x + crop!.width + 45, start.y - 5, { steps: 8 });
  await expect(page.locator(statusSelector)).not.toBeEmpty();
  await expect(page.locator(statusSelector)).toBeVisible();
  await expect(first.locator(nativeSelector)
    .locator('.oo-pdf-drag-composition-window.is-destination')).toBeHidden();
  await setPhase(page, 'returned-to-raster');
  await page.mouse.move(start.x + 80, start.y - 5, { steps: 8 });
  await expect(first.locator(nativeSelector)).toBeVisible();
  await expect(page.locator(statusSelector)).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  const record = await stopFrameMonitor(page, info, 'crop-return');
  expect(record.frames.some(frame => frame.phase === 'outside-prepared-crop' && frame.status))
    .toBe(true);
  expect(record.frames.some(frame => frame.phase === 'returned-to-raster' && frame.raster))
    .toBe(true);
  assertNoOutlineAnnouncementWithRaster(record);
  await expect(page.locator(statusSelector)).toHaveCount(0);
});

test('a pending worker reply is silent and cannot flash an old outline status on raster upgrade', async ({ page }, info) => {
  await holdWorkerPreviewReplies(page);
  const { first, text } = await openCase(page, 'native');
  await text.click();
  await expect(text).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => page.evaluate(() =>
    (window as any).__heldStatusPreviewReplies.length as number)).toBeGreaterThan(0);
  await page.waitForTimeout(500);
  await startFrameMonitor(page);
  await setPhase(page, 'worker-pending');
  await startDrag(page, text);
  await expect(page.locator(statusSelector)).toHaveCount(0);
  await expect(first.locator(nativeSelector)).toHaveCount(0);
  await setPhase(page, 'worker-delivered');
  await deliverWorkerPreviewReplies(page);
  await expect(first.locator(nativeSelector)).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(statusSelector)).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  const record = await stopFrameMonitor(page, info, 'pending-to-native');
  expect(record.frames.some(frame => frame.phase === 'worker-pending' && !frame.status && !frame.raster))
    .toBe(true);
  expect(record.frames.some(frame => frame.phase === 'worker-delivered' && frame.raster)).toBe(true);
  assertNoOutlineAnnouncementWithRaster(record);
});

for (const scenario of [
  { name: 'upper' as const, reason: 'unproven-upper-paint',
    status: reasonText.upper },
]) {
  test(`${scenario.name} fallback announces its determined outline reason without claiming raster`,
    async ({ page }, info) => {
      const { first, text } = await openCase(page, scenario.name);
      await selectText(page, text, scenario.reason);
      await installReleaseGates(page);
      await startFrameMonitor(page);
      await setPhase(page, `${scenario.name}-outline-drag`);
      const start = await startDrag(page, text);
      const status = page.locator(statusSelector);
      await expect(status).toHaveText(scenario.status);
      await expect(page.getByRole('status').filter({ hasText: scenario.status })).toBeVisible();
      await expect(first.locator(outlineSelector)).toBeVisible();
      await expect(first.locator(nativeSelector)).toHaveCount(0);
      const mutationsBefore = await page.evaluate(() =>
        (window as any).__compositionStatusMonitor.mutations.length as number);
      await setPhase(page, `${scenario.name}-steady-outline`);
      for (const offset of [1, 2, 1, 0]) {
        await page.mouse.move(start.x + 80 + offset, start.y - 5, { steps: 2 });
      }
      await expect(status).toHaveText(scenario.status);
      const mutationsAfter = await page.evaluate(() =>
        (window as any).__compositionStatusMonitor.mutations.length as number);
      expect(mutationsAfter - mutationsBefore,
        'an unchanged determined reason must not be reannounced on each move').toBe(0);
      await setPhase(page, `${scenario.name}-held`);
      await page.mouse.up();
      await expect.poll(() => gateCount(page, 'commits')).toBeGreaterThan(0);
      await expect(first.locator(outlineSelector)).toBeVisible();
      await expect(first.locator(nativeSelector)).toHaveCount(0);
      await expect(status).toHaveText(scenario.status);
      await releaseCommits(page);
      await expect.poll(() => revision(page)).toBe(1);
      await expect.poll(() => gateCount(page, 'tiles')).toBeGreaterThan(0);
      await expect(first.locator(outlineSelector)).toBeVisible();
      await releaseTiles(page);
      await expect(first.locator(outlineSelector)).toHaveCount(0, { timeout: 30_000 });
      await expect(status).toHaveCount(0);
      const record = await stopFrameMonitor(page, info, scenario.name + '-outline');
      expect(record.frames.some(frame => frame.phase === `${scenario.name}-outline-drag` &&
        frame.status === scenario.status && !frame.raster)).toBe(true);
      expect(record.frames.some(frame => frame.phase === `${scenario.name}-held` &&
        frame.outline && frame.status === scenario.status)).toBe(true);
      expect(record.frames.some(frame => frame.raster)).toBe(false);
    });
}

test('a genuinely cold cross-page text move gives the crossing-pages outline status',
  async ({ page }, info) => {
    const { first, text } = await openCase(page, 'cross', true);
    const second = page.locator('.oo-pdf-sheet').nth(1).locator('.oo-pdf-page-surface');
    await expect(second).toBeVisible();
    await expect(second.locator('canvas.oo-pdf-page-canvas'))
      .toHaveAttribute('data-render-revision', '0', { timeout: 30_000 });
    await text.click();
    await expect(text).toHaveAttribute('aria-pressed', 'true');
    await page.waitForTimeout(500);
    const sourceP0 = await first.locator('canvas.oo-pdf-page-canvas').evaluate(node =>
      (node as HTMLCanvasElement).toDataURL());
    const destinationP0 = await second.locator('canvas.oo-pdf-page-canvas').evaluate(node =>
      (node as HTMLCanvasElement).toDataURL());
    await installReleaseGates(page);
    // Selection prewarm is deliberately unavailable; the real native commit
    // and two-page raster still run through the session after pointerup.
    await first.evaluate(node => {
      (node as any).pdfDragCompositionLoader = () => {
        (window as any).__statusColdLoaderCalls += 1;
        return null;
      };
    });
    await startFrameMonitor(page);
    await setPhase(page, 'cold-cross-drag');
    const source = await text.boundingBox(), destination = await second.boundingBox();
    expect(source && destination).toBeTruthy();
    await page.mouse.move(source!.x + source!.width / 2, source!.y + source!.height / 2);
    await page.mouse.down();
    await page.mouse.move(destination!.x + destination!.width / 2,
      destination!.y + destination!.height / 2, { steps: 16 });
    await expect.poll(() => page.evaluate(() =>
      Number((window as any).__statusColdLoaderCalls || 0))).toBeGreaterThan(0);
    // During motion the edit still belongs to page one; a generic prepared-
    // crop outline describes what is actually visible until drop assigns page two.
    await expect(page.locator(statusSelector)).toContainText('outline while moving');
    await expect(page.getByRole('status').filter({ hasText: 'outline while moving' }))
      .toBeVisible();
    await saveColdDragDom(page, info, 'ordinary-cross');
    await expect(first.locator(outlineSelector)).toBeVisible();
    await expect(page.locator(nativeSelector)).toHaveCount(0);
    await setPhase(page, 'cold-cross-held');
    await page.mouse.up();
    await expect.poll(() => gateCount(page, 'commits')).toBeGreaterThan(0);
    writeFileSync(info.outputPath('cold-cross-held-dom.json'), JSON.stringify(await page.evaluate(() => ({
      revision: (window as any).__fernworkPdfSession?.revision,
      preview: (window as any).__fernworkPdfDragPreview,
      status: document.querySelector('.oo-pdf-drag-preview-status')?.textContent,
      pages: [...document.querySelectorAll('.oo-pdf-sheet')].map((sheet, index) => ({
        index, pageId: sheet.getAttribute('data-page-id'),
        outlines: [...sheet.querySelectorAll('.oo-pdf-release-outline')].map(node => ({
          className: node.className, rect: node.getBoundingClientRect().toJSON(),
          parentPageId: node.closest('.oo-pdf-sheet')?.getAttribute('data-page-id'),
        })),
        text: [...sheet.querySelectorAll('.oo-pdf-textbox')].map(node => ({
          sourceId: node.getAttribute('data-source-id'), rect: node.getBoundingClientRect().toJSON(),
          text: node.getAttribute('data-source-text'),
        })),
      })),
    })), null, 2));
    await expect(second.locator(outlineSelector)).toBeVisible();
    const destinationTextInk = second.locator(
      '.oo-pdf-textbox[data-source-text*="MOVE TEXT"] :is(.oo-pdf-text-inline,.oo-pdf-text-snapshot)');
    await expect(destinationTextInk).toHaveCount(1);
    await expect.poll(() => destinationTextInk.evaluate(node =>
      getComputedStyle(node).visibility)).toBe('hidden');
    await expect(page.locator(nativeSelector)).toHaveCount(0);
    await expect(page.locator(statusSelector)).toHaveText(reasonText.cross);
    expect(await first.locator('canvas.oo-pdf-page-canvas').evaluate(node =>
      (node as HTMLCanvasElement).toDataURL()), 'cold hold must keep source P0 raster').toBe(sourceP0);
    expect(await second.locator('canvas.oo-pdf-page-canvas').evaluate(node =>
      (node as HTMLCanvasElement).toDataURL()), 'destination must remain P0 until joint paint')
      .toBe(destinationP0);
    await releaseCommits(page);
    await expect.poll(() => revision(page)).toBe(1);
    await expect.poll(() => gateCount(page, 'tiles')).toBeGreaterThan(0);
    await releaseTiles(page);
    await expect(second.locator(outlineSelector)).toHaveCount(0, { timeout: 30_000 });
    await expect(first).toHaveAttribute('data-shown-revision', '1');
    await expect(second).toHaveAttribute('data-shown-revision', '1');
    expect(await first.locator('canvas.oo-pdf-page-canvas').evaluate(node =>
      (node as HTMLCanvasElement).toDataURL()), 'source raster must switch away from P0').not.toBe(sourceP0);
    expect(await second.locator('canvas.oo-pdf-page-canvas').evaluate(node =>
      (node as HTMLCanvasElement).toDataURL()), 'destination raster must gain native moved ink')
      .not.toBe(destinationP0);
    await expect(page.locator(statusSelector)).toHaveCount(0);
    const record = await stopFrameMonitor(page, info, 'cold-cross');
    expect(record.frames.some(frame => frame.phase === 'cold-cross-drag' &&
      frame.status.includes('outline while moving') && !frame.raster)).toBe(true);
    expect(record.frames.some(frame => frame.phase === 'cold-cross-held' &&
      frame.outline && frame.status === reasonText.cross)).toBe(true);
    expect(record.frames.some(frame => frame.raster)).toBe(false);
  });

// PDF-A12: the new page shows the moved glyphs (a copy of the prepared sprite) instead of an outline, and no
// outline status is announced.
test('a warmed cross-page text hold retains proven source cleanup, shows the moved glyphs on the new page and masks destination DOM ink',
  async ({ page }, info) => {
    const { first, text } = await openCase(page, 'cross');
    const second = page.locator('.oo-pdf-sheet').nth(1).locator('.oo-pdf-page-surface');
    await expect(second).toBeVisible();
    await expect(second.locator('canvas.oo-pdf-page-canvas'))
      .toHaveAttribute('data-render-revision', '0', { timeout: 30_000 });
    await selectText(page, text);
    await installReleaseGates(page);
    await startFrameMonitor(page);
    const source = await text.boundingBox(), target = await second.boundingBox();
    expect(source && target).toBeTruthy();
    await page.mouse.move(source!.x + source!.width / 2, source!.y + source!.height / 2);
    await page.mouse.down();
    await setPhase(page, 'warm-cross-drag');
    await page.mouse.move(target!.x + target!.width / 2,
      target!.y + target!.height / 2, { steps: 16 });
    await expect(first.locator(nativeSelector)).toBeVisible();
    await setPhase(page, 'warm-cross-held');
    await page.mouse.up();
    await expect.poll(() => gateCount(page, 'commits')).toBeGreaterThan(0);
    await expect(second.locator('.oo-pdf-drag-composition-elsewhere')).toBeVisible();
    await expect(page.locator(outlineSelector)).toHaveCount(0);
    const destinationDomInk = second.locator(
      '.oo-pdf-textbox[data-source-text*="MOVE TEXT"] :is(.oo-pdf-text-inline,.oo-pdf-text-snapshot)');
    await expect(destinationDomInk).toHaveCount(1);
    const visibility = await destinationDomInk.evaluate(node => getComputedStyle(node).visibility);
    writeFileSync(info.outputPath('warm-cross-held-dom.json'), JSON.stringify(await page.evaluate(() => ({
      status: document.querySelector('.oo-pdf-drag-preview-status')?.textContent,
      pages: [...document.querySelectorAll('.oo-pdf-sheet')].map(sheet => ({
        pageId: sheet.getAttribute('data-page-id'),
        outlines: sheet.querySelectorAll('.oo-pdf-release-outline-frame').length,
        text: [...sheet.querySelectorAll('.oo-pdf-textbox')].map(node => ({
          sourceId: node.getAttribute('data-source-id'),
          className: node.className,
          selectionKey: node.getAttribute('data-selection-key'),
          liveStableId: node.getAttribute('data-live-stable-id'),
          rect: node.getBoundingClientRect().toJSON(),
          inkVisibility: [...node.querySelectorAll('.oo-pdf-text-inline,.oo-pdf-text-snapshot')]
            .map(child => getComputedStyle(child).visibility),
        })),
        composition: [...sheet.querySelectorAll('.oo-pdf-drag-composition')]
          .map(node => ({ kind: (node as HTMLElement).dataset.previewKind,
            destinationDisplay: getComputedStyle(node.querySelector(
              '.oo-pdf-drag-composition-window.is-destination') as Element).display })),
      })),
    })), null, 2));
    await page.screenshot({ path: info.outputPath('warm-cross-held.png') });
    expect(visibility, 'optimistic destination DOM ink must not show alongside source B/U cleanup')
      .toBe('hidden');
    await expect(page.locator(statusSelector)).toHaveCount(0);
    await releaseCommits(page);
    await expect.poll(() => revision(page)).toBe(1);
    await expect.poll(() => gateCount(page, 'tiles')).toBeGreaterThan(0);
    await releaseTiles(page);
    await expect(first).toHaveAttribute('data-shown-revision', '1');
    await expect(second).toHaveAttribute('data-shown-revision', '1');
    await expect(second.locator(outlineSelector)).toHaveCount(0);
    await expect(second.locator('.oo-pdf-drag-composition-elsewhere')).toHaveCount(0);
    await expect(page.locator(statusSelector)).toHaveCount(0);
    const record = await stopFrameMonitor(page, info, 'warm-cross');
    assertNoRasterStatus(record.frames);
  });

test('a transferred cold cross-page hold exposes only one live announcement',
  async ({ page }, info) => {
    const { text } = await openCase(page, 'cross', true);
    const destination = page.locator('.oo-pdf-sheet').nth(1).locator('.oo-pdf-page-surface');
    await text.click();
    await expect(text).toHaveAttribute('aria-pressed', 'true');
    await page.waitForTimeout(500);
    await installReleaseGates(page);
    await startFrameMonitor(page);
    const origin = await text.boundingBox(), target = await destination.boundingBox();
    expect(origin && target).toBeTruthy();
    await page.mouse.move(origin!.x + origin!.width / 2, origin!.y + origin!.height / 2);
    await page.mouse.down();
    await page.mouse.move(target!.x + target!.width / 2,
      target!.y + target!.height / 2, { steps: 16 });
    await page.mouse.up();
    await expect.poll(() => gateCount(page, 'commits')).toBe(1);
    await expect(destination.locator(outlineSelector)).toBeVisible();
    await expect(page.locator(statusSelector)).toHaveText(reasonText.cross);
    const successor = destination.locator('.oo-pdf-textbox[data-source-text*="MOVE TEXT"]');
    await expect(successor).toBeVisible();
    await page.waitForTimeout(500);
    const visibleFrame = destination.locator('.oo-pdf-release-outline-frame:visible');
    await expect(visibleFrame, 'only the current transferred outline may be visible').toHaveCount(1);
    const before = await visibleFrame.boundingBox();
    expect(before).toBeTruthy();
    await setPhase(page, 'dependent-cross-page');
    await startDrag(page, successor, 24, -4);
    await expect(visibleFrame, 'a parked predecessor must not produce another visible outline')
      .toHaveCount(1);
    const after = await visibleFrame.boundingBox();
    expect(after).toBeTruthy();
    expect(Math.hypot(after!.x - before!.x, after!.y - before!.y),
      'the successor must actually move the transferred outline').toBeGreaterThan(5);
    const announcements = await page.evaluate(() => [...document.querySelectorAll(
      '.oo-pdf-drag-preview-status[role="status"]')].map(node => ({
      text: node.textContent?.trim(), visible: getComputedStyle(node).visibility !== 'hidden' &&
        getComputedStyle(node).display !== 'none' && node.getBoundingClientRect().width > 0,
      rect: node.getBoundingClientRect().toJSON(),
    })));
    writeFileSync(info.outputPath('transferred-cross-page-announcements.json'),
      JSON.stringify(announcements, null, 2));
    expect(announcements.filter(entry => entry.visible),
      'the held predecessor and active successor must not announce over each other')
      .toHaveLength(1);
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await expect(page.locator(statusSelector)).toHaveText(reasonText.cross);
    await releaseCommits(page);
    await expect.poll(() => revision(page)).toBe(1);
    await releaseTiles(page);
    await expect(page.locator(statusSelector)).toHaveCount(0);
    const record = await stopFrameMonitor(page, info, 'transferred-cross-page');
    assertNoRasterStatus(record.frames);
  });

test('two concurrent cold cross-page holds expose one accessible announcement',
  async ({ page }, info) => {
    const { first, text: firstText } = await openCase(page, 'crossTwo', true);
    const second = page.locator('.oo-pdf-sheet').nth(1).locator('.oo-pdf-page-surface');
    const destination = page.locator('.oo-pdf-sheet').nth(2).locator('.oo-pdf-page-surface');
    await expect(second.locator('canvas.oo-pdf-page-canvas'))
      .toHaveAttribute('data-render-revision', '0');
    await expect(destination.locator('canvas.oo-pdf-page-canvas'))
      .toHaveAttribute('data-render-revision', '0');
    await second.evaluate(node => { (node as any).pdfDragCompositionLoader = () => null; });
    await firstText.click();
    await expect(firstText).toHaveAttribute('aria-pressed', 'true');
    await page.waitForTimeout(500);
    await installReleaseGates(page);
    await startFrameMonitor(page);
    const target = await destination.boundingBox(), firstBox = await firstText.boundingBox();
    expect(target && firstBox).toBeTruthy();
    await page.mouse.move(firstBox!.x + firstBox!.width / 2,
      firstBox!.y + firstBox!.height / 2);
    await page.mouse.down();
    await page.mouse.move(target!.x + target!.width / 2,
      target!.y + target!.height / 2, { steps: 14 });
    await page.mouse.up();
    await expect.poll(() => gateCount(page, 'commits')).toBe(1);
    await expect(destination.locator(outlineSelector)).toBeVisible();
    const secondText = second.locator('.oo-pdf-textbox[data-source-text*="MOVE TEXT"]');
    await secondText.click();
    await expect(secondText).toHaveAttribute('aria-pressed', 'true');
    await page.waitForTimeout(500);
    const secondBox = await secondText.boundingBox();
    expect(secondBox).toBeTruthy();
    await page.mouse.move(secondBox!.x + secondBox!.width / 2,
      secondBox!.y + secondBox!.height / 2);
    await page.mouse.down();
    await page.mouse.move(target!.x + target!.width * 0.7,
      target!.y + target!.height * 0.6, { steps: 14 });
    await page.mouse.up();
    await expect.poll(() => destination.locator('.oo-pdf-release-outline-frame').count())
      .toBeGreaterThanOrEqual(2);
    const state = await page.evaluate(() => ({
      outlines: [...document.querySelectorAll('.oo-pdf-release-outline-frame')]
        .map(node => ({ pageId: node.closest('.oo-pdf-sheet')?.getAttribute('data-page-id'),
          rect: node.getBoundingClientRect().toJSON() })),
      statuses: [...document.querySelectorAll('.oo-pdf-drag-preview-status[role="status"]')]
        .map(node => ({ text: node.textContent?.trim(),
          visible: getComputedStyle(node).visibility !== 'hidden' &&
            getComputedStyle(node).display !== 'none' && node.getBoundingClientRect().width > 0 })),
    }));
    writeFileSync(info.outputPath('concurrent-cross-page-announcements.json'),
      JSON.stringify(state, null, 2));
    expect(state.statuses.filter(status => status.visible),
      'two pending holds may not stack announcements for sighted or assistive users')
      .toHaveLength(1);
    await releaseCommits(page);
    await releaseTiles(page);
    const record = await stopFrameMonitor(page, info, 'concurrent-cross-page');
    assertNoRasterStatus(record.frames);
    expect(first).toBeAttached();
  });

test('rejecting a successor restores the predecessor hold and its status',
  async ({ page }, info) => {
    const { text } = await openCase(page, 'cross', true);
    const destination = page.locator('.oo-pdf-sheet').nth(1).locator('.oo-pdf-page-surface');
    await text.click();
    await expect(text).toHaveAttribute('aria-pressed', 'true');
    await page.waitForTimeout(500);
    await installReleaseGates(page);
    const source = await text.boundingBox(), target = await destination.boundingBox();
    expect(source && target).toBeTruthy();
    await page.mouse.move(source!.x + source!.width / 2, source!.y + source!.height / 2);
    await page.mouse.down();
    await page.mouse.move(target!.x + target!.width / 2,
      target!.y + target!.height / 2, { steps: 16 });
    await page.mouse.up();
    await expect.poll(() => gateCount(page, 'commits')).toBe(1);
    // ACK A, but keep every R1 tile withheld so its release outline remains
    // visible while B begins and then gets a typed dispatch rejection.
    await page.evaluate(() => (window as any).__compositionStatusGates.commits.shift().resolve());
    await expect.poll(() => revision(page)).toBe(1);
    await expect.poll(() => gateCount(page, 'tiles')).toBeGreaterThan(0);
    await expect(page.locator(statusSelector)).toHaveText(reasonText.cross);
    const visibleFrame = destination.locator('.oo-pdf-release-outline-frame:visible');
    await expect(visibleFrame).toHaveCount(1);
    const firstFrame = await visibleFrame.boundingBox();
    expect(firstFrame).toBeTruthy();
    const successor = destination.locator('.oo-pdf-textbox[data-source-text*="MOVE TEXT"]');
    await expect(successor).toBeVisible();
    await page.waitForTimeout(500);
    await startDrag(page, successor, 22, -4);
    await expect(visibleFrame).toHaveCount(1);
    const secondFrame = await visibleFrame.boundingBox();
    expect(secondFrame).toBeTruthy();
    expect(Math.hypot(secondFrame!.x - firstFrame!.x,
      secondFrame!.y - firstFrame!.y)).toBeGreaterThan(5);
    await page.mouse.up();
    await expect.poll(() => gateCount(page, 'commits')).toBe(1);
    await releaseCommits(page, true);
    await expect.poll(() => revision(page)).toBe(1);
    await expect(page.locator(statusSelector)).toHaveText(reasonText.cross);
    await expect(visibleFrame, 'rollback must leave exactly one visible predecessor outline')
      .toHaveCount(1);
    const restored = await visibleFrame.boundingBox();
    expect(restored).toBeTruthy();
    expect(Math.hypot(restored!.x - firstFrame!.x, restored!.y - firstFrame!.y),
      'B rollback must restore A’s hold geometry rather than leave B’s draft')
      .toBeLessThan(2);
    writeFileSync(info.outputPath('rejected-successor-restore.json'), JSON.stringify({
      firstFrame, secondFrame, restored, revision: await revision(page),
      status: await page.locator(statusSelector).allTextContents(),
    }, null, 2));
    await releaseTiles(page);
    await expect(destination).toHaveAttribute('data-shown-revision', '1');
    await expect(page.locator(statusSelector)).toHaveCount(0);
  });

for (const kind of ['native', 'image'] as const) {
  test(`${kind} with no live runtime keeps P0 ink and a moving frame without composition chrome`,
    async ({ page }, info) => {
      const { first, text: target } = await openCase(page, kind);
      const runtime = await first.evaluate(node => {
        const surface = node as any;
        const previous = surface.pdfReleaseRuntime;
        if (!previous?.engine) throw new Error('Expected a live runtime before the negative control');
        (window as any).__statusSavedRuntime = previous;
        (window as any).__statusSavedLoader = surface.pdfDragCompositionLoader;
        surface.pdfReleaseRuntime = null;
        // A failed runtime leaves a loader function installed on the surface,
        // but it cannot produce a composition lease.
        surface.pdfDragCompositionLoader = () => null;
        return Boolean(surface.pdfDragCompositionLoader);
      });
      expect(runtime, 'keep the loader present so the absent-runtime gate is tested').toBe(true);
      await target.click();
      await expect(target).toHaveAttribute('aria-pressed', 'true');
      await page.waitForTimeout(500);
      // The overlap hit-cycle hint follows the pointer and covered real image
      // pixels in the P0 screenshot. Move to neutral page chrome before taking
      // both pixel oracles; the later drag still uses the selected real target.
      await page.mouse.move(100, 500);
      await expect(page.locator('.oo-pdf-hit-cycle-hint')).toBeHidden();
      const before = await target.boundingBox();
      expect(before).toBeTruthy();
      const beforeCanvas = await first.locator('canvas.oo-pdf-page-canvas').evaluate(node =>
        (node as HTMLCanvasElement).toDataURL());
      const beforePixels = await page.screenshot({ scale: 'css' });
      await startFrameMonitor(page);
      await setPhase(page, 'runtime-absent-move');
      // Separate the old and new ink regions so moving selection chrome cannot
      // cross the source ROI and masquerade as a native source-pixel change.
      await startDrag(page, target, 160, -8);
      const after = await target.boundingBox();
      expect(after).toBeTruthy();
      expect(Math.hypot(after!.x - before!.x, after!.y - before!.y),
        'the semantic DOM draft must still follow the pointer').toBeGreaterThan(25);
      const duringCanvas = await first.locator('canvas.oo-pdf-page-canvas').evaluate(node =>
        (node as HTMLCanvasElement).toDataURL());
      expect(duringCanvas, 'the canvas-owned original ink must remain at P0').toBe(beforeCanvas);
      const duringPixels = await page.screenshot({ scale: 'css' });
      writeFileSync(info.outputPath('non-live-before.png'), beforePixels);
      writeFileSync(info.outputPath('non-live-during.png'), duringPixels);
      const sourceChanged = changedInteriorPixels(beforePixels, duringPixels, before!, 8);
      const destinationChanged = changedInteriorPixels(beforePixels, duringPixels, after!, 8);
      writeFileSync(info.outputPath('non-live-interior-pixels.json'),
        JSON.stringify({ sourceChanged, destinationChanged, before, after }, null, 2));
      expect(sourceChanged,
        'the original source ink must remain visible when no native runtime exists')
        .toBeLessThan(15);
      expect(destinationChanged,
        'the moving hit frame must not invent native glyph/image pixels at the destination')
        .toBeLessThan(15);
      if (kind === 'native') await expect(first.locator(
        `.oo-pdf-text-cover[data-source-id="${await target.getAttribute('data-source-id')}"]`))
        .toHaveCount(0);
      const state = await page.evaluate(() => ({
        outlines: document.querySelectorAll('.oo-pdf-release-outline').length,
        native: document.querySelectorAll('.oo-pdf-drag-composition').length,
        statuses: [...document.querySelectorAll('.oo-pdf-drag-preview-status')]
          .map(node => node.textContent?.trim()),
      }));
      writeFileSync(info.outputPath('non-live-drag-state.json'), JSON.stringify(state, null, 2));
      expect(state.outlines).toBe(0);
      expect(state.native).toBe(0);
      expect(state.statuses).toEqual([]);
      await page.keyboard.press('Escape');
      await page.mouse.up();
      await first.evaluate(node => { (node as any).pdfReleaseRuntime =
        (window as any).__statusSavedRuntime;
        (node as any).pdfDragCompositionLoader = (window as any).__statusSavedLoader; });
      const record = await stopFrameMonitor(page, info, `non-live-${kind}`);
      expect(record.frames.filter(frame => frame.phase === 'runtime-absent-move' &&
        (frame.status || frame.outline || frame.raster))).toEqual([]);
    });
}

test('non-live edited source text keeps its actual DOM glyphs and source cover',
  async ({ page }, info) => {
    // A page without a live PDFium runtime edits in the DOM editor: PDFium's own preview of the edited line
    // (PDF-F1, the default since 727933d3e) needs that runtime, the same one this test removes below. With the
    // PDFium preview the held glyphs are PDFium's overlay, never this DOM ink, so the test pins the DOM editor
    // to reach the branch it checks: no native composition, the uncommitted edit owns its glyphs in the DOM.
    await page.addInitScript(() => localStorage.setItem('oo-pdf-text-edit-renderer', 'dom'));
    const { first, text } = await openCase(page, 'native');
    const sourceId = await text.getAttribute('data-source-id');
    expect(sourceId).toBeTruthy();
    await installReleaseGates(page);
    await text.dblclick();
    const editor = text.locator('textarea');
    await expect(editor).toBeVisible();
    await editor.fill('EDITED MOVE TEXT');
    await editor.press('ControlOrMeta+Enter');
    await expect(text).toHaveAttribute('data-current-text', 'EDITED MOVE TEXT');
    await expect.poll(() => gateCount(page, 'commits')).toBe(1);
    const ownership = await text.evaluate(node => ({
      className: node.className,
      currentText: node.getAttribute('data-current-text'),
      liveStableId: node.getAttribute('data-live-stable-id'),
      glyph: node.querySelector('.oo-pdf-text-inline,.oo-pdf-text-snapshot')?.textContent,
    }));
    writeFileSync(info.outputPath('edited-text-pending-ownership.json'),
      JSON.stringify(ownership, null, 2));
    await first.evaluate(node => {
      const surface = node as any;
      (window as any).__statusSavedRuntime = surface.pdfReleaseRuntime;
      (window as any).__statusSavedLoader = surface.pdfDragCompositionLoader;
      surface.pdfReleaseRuntime = null;
      surface.pdfDragCompositionLoader = () => null;
    });
    const before = await text.boundingBox();
    expect(before).toBeTruthy();
    const beforePixels = await page.screenshot({ scale: 'css' });
    await startDrag(page, text, 45, -8);
    const after = await text.boundingBox();
    expect(after).toBeTruthy();
    expect(Math.hypot(after!.x - before!.x, after!.y - before!.y)).toBeGreaterThan(30);
    const content = await text.evaluate(node => [...node.querySelectorAll(
      '.oo-pdf-text-inline,.oo-pdf-text-snapshot')].map(ink => ({
      text: ink.textContent?.trim(), visible: getComputedStyle(ink).visibility !== 'hidden' &&
        Number(getComputedStyle(ink).opacity) > 0 && ink.getBoundingClientRect().width > 0,
    })));
    writeFileSync(info.outputPath('edited-text-moving-ink.json'), JSON.stringify(content, null, 2));
    expect(content.some(ink => ink.visible),
      'the edited glyphs, not merely the textbox hit frame, must remain visible').toBe(true);
    await expect(first.locator(`.oo-pdf-text-cover[data-source-id="${sourceId}"]`))
      .toBeVisible();
    const duringPixels = await page.screenshot({ scale: 'css' });
    writeFileSync(info.outputPath('edited-text-before.png'), beforePixels);
    writeFileSync(info.outputPath('edited-text-during.png'), duringPixels);
    expect(changedInteriorPixels(beforePixels, duringPixels, after!),
      'moving edited glyphs must change real interior screenshot pixels')
      .toBeGreaterThan(30);
    await expect(page.locator(outlineSelector)).toHaveCount(0);
    await expect(page.locator(statusSelector)).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await first.evaluate(node => {
      (node as any).pdfReleaseRuntime = (window as any).__statusSavedRuntime;
      (node as any).pdfDragCompositionLoader = (window as any).__statusSavedLoader;
    });
    await releaseCommits(page);
    await releaseTiles(page);
  });

for (const interruption of ['unarmed tap', 'Escape', 'pointercancel'] as const) {
  test(`an image hold survives ${interruption} and cannot poison the next drag`,
    async ({ page }, info) => {
    const { first, text: image } = await openCase(page, 'image');
    const initial = await image.boundingBox();
    expect(initial).toBeTruthy();
    await image.click();
    await expect(image).toHaveAttribute('aria-pressed', 'true');
    await page.waitForTimeout(500);
    await installReleaseGates(page);
    await startDrag(page, image, 80, -5);
    await page.mouse.up();
    await expect.poll(() => gateCount(page, 'commits')).toBe(1);
    await expect(first.locator(nativeSelector)).toBeVisible();
    const moved = await image.boundingBox();
    expect(moved).toBeTruthy();
    expect(Math.abs(moved!.x - initial!.x - 80)).toBeLessThan(2);
    const hit = { x: moved!.x + moved!.width / 2, y: moved!.y + moved!.height / 2 };
    expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)
      ?.closest('.oo-pdf-imagebox')?.getAttribute('data-source-id'), hit))
      .toBe(await image.getAttribute('data-source-id'));
    await image.evaluate(node => node.addEventListener('pointerdown', event => {
      (window as any).__statusImagePointerId = (event as PointerEvent).pointerId;
    }, { once: true }));
    await page.mouse.move(hit.x, hit.y);
    await page.mouse.down();
    if (interruption !== 'unarmed tap') {
      await page.mouse.move(hit.x + 24, hit.y - 4, { steps: 5 });
      const active = await image.boundingBox();
      expect(active).toBeTruthy();
      expect(active!.x - moved!.x,
        'B must be an armed gesture before the cancellation control')
        .toBeGreaterThan(15);
      if (interruption === 'Escape') await page.keyboard.press('Escape');
      else await image.evaluate(node => {
        const pointerId = (window as any).__statusImagePointerId;
        if (!Number.isInteger(pointerId)) throw new Error('Missing real pointer ID');
        node.dispatchEvent(new PointerEvent('pointercancel', {
          bubbles: true, pointerId, pointerType: 'mouse', isPrimary: true,
        }));
      });
      await page.mouse.up();
      await expect(first.locator(nativeSelector)).toBeVisible();
    }
    // In the tap case A settles while B still owns the pointer. In the
    // cancellation cases A's predecessor hold must survive the B dismissal.
    await releaseCommits(page);
    await expect.poll(() => revision(page)).toBe(1);
    await releaseTiles(page);
    await expect(first).toHaveAttribute('data-shown-revision', '1');
    await expect(first.locator(nativeSelector)).toHaveCount(0);
    if (interruption === 'unarmed tap') await page.mouse.up();
    expect(await revision(page), 'B cancellation/tap must not commit').toBe(1);
    if (await image.getAttribute('aria-pressed') !== 'true') {
      await image.click();
      await expect(image).toHaveAttribute('aria-pressed', 'true');
    }
    await page.waitForTimeout(500);
    const afterTap = await image.boundingBox();
    expect(afterTap).toBeTruthy();
    expect(Math.abs(afterTap!.x - initial!.x - 80),
      'settling A while B is pressed must retain the committed P1 image geometry')
      .toBeLessThan(2);
    await startDrag(page, image, 90, 37);
    const cPreview = await image.boundingBox();
    expect(cPreview).toBeTruthy();
    expect(Math.abs(cPreview!.x - initial!.x - 170),
      'C must preview the cumulative P2 position without stale A/B draft').toBeLessThan(2);
    await page.mouse.up();
    await expect.poll(() => revision(page)).toBe(2);
    await expect(first).toHaveAttribute('data-shown-revision', '2');
    const exported = await clickAndDownload(page,
      () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
      'image-tap-held-p2');
    const metadata = JSON.parse(readFileSync(path.join(artifacts, 'metadata.json'), 'utf8'));
    const expectedPdf = metadata.cases['image-over-raster'].references.p2 as string;
    const actualPrefix = info.outputPath('committed-p2');
    const expectedPrefix = info.outputPath('independent-p2');
    execFileSync('pdftoppm', ['-f', '1', '-l', '1', '-r', '72', '-png', '-singlefile',
      exported.path, actualPrefix]);
    execFileSync('pdftoppm', ['-f', '1', '-l', '1', '-r', '72', '-png', '-singlefile',
      expectedPdf, expectedPrefix]);
    const score = assertCompositionPngMatches({
      actual: readFileSync(`${actualPrefix}.png`), expected: readFileSync(`${expectedPrefix}.png`),
      page: metadata.page,
      regions: Object.entries(metadata.cases['image-over-raster'].zones.p2)
        .map(([name, bounds]) => ({ name, bounds: bounds as { x: number; y: number;
          width: number; height: number } })),
      channelTolerance: 8, neighborhoodRadius: 0,
      maxPageBadPixelRatio: 0.005, maxRegionBadPixelRatio: 0.02,
      maxTileBadPixelRatio: 0.15,
    });
    writeFileSync(info.outputPath('image-tap-p2-pixels.json'), JSON.stringify(score, null, 2));
  });
}

test('a cold text drag returned to its origin leaves no mask, outline, status or commit',
  async ({ page }, info) => {
    const { first, text } = await openCase(page, 'native', true);
    await text.click();
    await expect(text).toHaveAttribute('aria-pressed', 'true');
    await page.waitForTimeout(500);
    await first.evaluate(node => {
      (node as any).pdfDragCompositionLoader = () => {
        (window as any).__statusColdLoaderCalls += 1;
        return null;
      };
    });
    const p0Canvas = await first.locator('canvas.oo-pdf-page-canvas').evaluate(node =>
      (node as HTMLCanvasElement).toDataURL());
    await startFrameMonitor(page);
    const box = await text.boundingBox();
    expect(box).toBeTruthy();
    const start = { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 };
    const initialRevision = await revision(page);
    const initialSheet = await first.boundingBox();
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await setPhase(page, 'cold-moved');
    await page.mouse.move(start.x + 80, start.y - 5, { steps: 8 });
    await saveColdDragDom(page, info, 'return-origin-before-return');
    await expect(first.locator(outlineSelector)).toBeVisible();
    await expect(page.locator(statusSelector)).toContainText('outline while moving');
    await setPhase(page, 'back-at-origin');
    await page.mouse.move(start.x, start.y, { steps: 8 });
    const returnedBox = await text.boundingBox();
    const returnedSheet = await first.boundingBox();
    await page.mouse.up();
    const settledBox = await text.boundingBox();
    const finalRevision = await revision(page);
    writeFileSync(info.outputPath('return-origin-geometry.json'), JSON.stringify({
      start, initialRevision, finalRevision, initialBox: box, initialSheet,
      returnedBox, returnedSheet, settledBox,
    }, null, 2));
    await expect(first.locator(outlineSelector)).toHaveCount(0);
    await expect(page.locator(statusSelector)).toHaveCount(0);
    await expect(page.locator(nativeSelector)).toHaveCount(0);
    expect(finalRevision, 'a zero-delta cold gesture must not commit').toBe(initialRevision);
    expect(await first.locator('canvas.oo-pdf-page-canvas').evaluate(node =>
      (node as HTMLCanvasElement).toDataURL())).toBe(p0Canvas);
    const leakedMasks = await first.evaluate(node => [...node.querySelectorAll('style')]
      .filter(style => style.textContent?.includes('.oo-pdf-textbox[data-source-id='))
      .map(style => style.textContent));
    expect(leakedMasks, 'a no-op drag must leave no cold destination mask').toEqual([]);
    const record = await stopFrameMonitor(page, info, 'cold-return-origin');
    expect(record.frames.some(frame => frame.phase === 'cold-moved' && frame.status)).toBe(true);
    expect(record.frames.at(-1)?.status).toBe('');
  });

test('a cold verified native Form crossing pages keeps source ink and masks destination DOM until joint paint',
  async ({ page }, info) => {
    const { first, text } = await openCase(page, 'frameCross');
    const second = page.locator('.oo-pdf-sheet').nth(1).locator('.oo-pdf-page-surface');
    await expect(second).toBeVisible();
    await expect(second.locator('canvas.oo-pdf-page-canvas'))
      .toHaveAttribute('data-render-revision', '0', { timeout: 30_000 });
    await text.click();
    await expect(text).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => page.evaluate(() =>
      (window as any).__fernworkPdfDragPreview?.targetKind)).toBe('form');
    await page.waitForTimeout(500);
    await first.evaluate(node => {
      (window as any).__statusColdLoaderCalls = 0;
      (node as any).pdfDragCompositionLoader = () => {
        (window as any).__statusColdLoaderCalls += 1;
        return null;
      };
    });
    const sourceP0 = await first.locator('canvas.oo-pdf-page-canvas').evaluate(node =>
      (node as HTMLCanvasElement).toDataURL());
    const destinationP0 = await second.locator('canvas.oo-pdf-page-canvas').evaluate(node =>
      (node as HTMLCanvasElement).toDataURL());
    await installReleaseGates(page);
    await startFrameMonitor(page);
    const frame = await text.boundingBox(), target = await second.boundingBox();
    expect(frame && target).toBeTruthy();
    await page.mouse.move(frame!.x + frame!.width / 2, frame!.y + 10);
    await page.mouse.down();
    await setPhase(page, 'native-form-cross-drag');
    await page.mouse.move(target!.x + target!.width / 2,
      target!.y + target!.height / 2, { steps: 18 });
    await saveColdDragDom(page, info, 'native-form-cross');
    await expect(first.locator(outlineSelector)).toBeVisible();
    await expect(page.locator(nativeSelector)).toHaveCount(0);
    await expect(page.locator(statusSelector)).toContainText('outline while moving');
    await setPhase(page, 'native-form-cross-held');
    await page.mouse.up();
    await expect.poll(() => gateCount(page, 'commits')).toBeGreaterThan(0);
    await expect(second.locator(outlineSelector)).toBeVisible();
    await expect(page.locator(statusSelector)).toHaveText(reasonText.cross);
    const formDomInk = second.locator(
      '.oo-pdf-textbox[data-source-text*="ALPHA BAND THREE"] :is(.oo-pdf-text-inline,.oo-pdf-text-snapshot)');
    await expect(formDomInk).toHaveCount(1);
    await expect.poll(() => formDomInk.evaluate(node => getComputedStyle(node).visibility))
      .toBe('hidden');
    expect(await first.locator('canvas.oo-pdf-page-canvas').evaluate(node =>
      (node as HTMLCanvasElement).toDataURL())).toBe(sourceP0);
    expect(await second.locator('canvas.oo-pdf-page-canvas').evaluate(node =>
      (node as HTMLCanvasElement).toDataURL())).toBe(destinationP0);
    await page.screenshot({ path: info.outputPath('native-form-cross-held.png') });
    await releaseCommits(page);
    await expect.poll(() => revision(page)).toBe(1);
    await expect.poll(() => gateCount(page, 'tiles')).toBeGreaterThan(0);
    await releaseTiles(page);
    await expect(first).toHaveAttribute('data-shown-revision', '1');
    await expect(second).toHaveAttribute('data-shown-revision', '1');
    await expect(second.locator(outlineSelector)).toHaveCount(0);
    await expect(page.locator(statusSelector)).toHaveCount(0);
    expect(await first.locator('canvas.oo-pdf-page-canvas').evaluate(node =>
      (node as HTMLCanvasElement).toDataURL())).not.toBe(sourceP0);
    expect(await second.locator('canvas.oo-pdf-page-canvas').evaluate(node =>
      (node as HTMLCanvasElement).toDataURL())).not.toBe(destinationP0);
    const nativeFormOwners = await page.evaluate(async () => {
      const engine = (window as any).__fernworkPdfDebugRuntime.engine;
      return Promise.all([0, 1].map(async pageIndex => {
        const inspected = await engine.inspectPage({ pageIndex });
        return inspected.objects.filter((object: any) => object.textFrame === true &&
          String(object.text || '').includes('ALPHA BAND THREE')).length;
      }));
    });
    expect(nativeFormOwners, 'native Form must move from page one to page two').toEqual([0, 1]);
    await page.screenshot({ path: info.outputPath('native-form-cross-painted.png') });
    const record = await stopFrameMonitor(page, info, 'native-form-cross');
    expect(record.frames.some(item => item.phase === 'native-form-cross-held' &&
      item.outline && item.status === reasonText.cross)).toBe(true);
    expect(record.frames.some(item => item.raster)).toBe(false);
  });

test('Escape and a late preview reply leave the next native gesture without stale status',
  async ({ page }, info) => {
    await holdWorkerPreviewReplies(page);
    const { text } = await openCase(page, 'native');
    await text.click();
    await expect.poll(() => page.evaluate(() =>
      (window as any).__heldStatusPreviewReplies.length as number)).toBeGreaterThan(0);
    await page.waitForTimeout(500);
    await startFrameMonitor(page);
    await setPhase(page, 'pending-before-escape');
    await startDrag(page, text);
    await expect(page.locator(statusSelector)).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await setPhase(page, 'late-cancelled-reply');
    await deliverWorkerPreviewReplies(page);
    await page.evaluate(() => new Promise<void>(resolve =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    await expect(page.locator(statusSelector)).toHaveCount(0);
    await expect(page.locator(nativeSelector)).toHaveCount(0);

    // A fresh document gives a new lease and stable source identity. A stale
    // result from the cancelled lease must not announce itself into this drag.
    const oldPageId = await page.locator('.oo-pdf-sheet').first()
      .getAttribute('data-page-id');
    await uploadPdf(page, inputs.native);
    const freshSurface = page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-page-surface');
    await expect.poll(() => page.locator('.oo-pdf-sheet').first().getAttribute('data-page-id'))
      .not.toBe(oldPageId);
    await expect(freshSurface.locator('canvas.oo-pdf-page-canvas'))
      .toHaveAttribute('data-render-revision', '0', { timeout: 30_000 });
    await selectAllObjects(page);
    const fresh = freshSurface.locator('.oo-pdf-textbox[data-source-text*="MOVE TEXT"]').first();
    await expect(fresh).toBeVisible();
    try {
      await selectText(page, fresh);
    } catch (error) {
      writeFileSync(info.outputPath('escape-next-prewarm-failure.json'),
        JSON.stringify(await page.evaluate(() => {
          const surface = document.querySelector<HTMLElement>('.oo-pdf-page-surface');
          const text = surface?.querySelector<HTMLElement>(
            '.oo-pdf-textbox[data-source-text*="MOVE TEXT"]');
          const canvas = surface?.querySelector<HTMLCanvasElement>(
            'canvas.oo-pdf-page-canvas');
          return {
            pageId: surface?.dataset.pageId, pageEpoch: surface?.dataset.pageEpoch,
            renderRevision: canvas?.dataset.renderRevision,
            sourceId: text?.dataset.sourceId, pressed: text?.getAttribute('aria-pressed'),
            loaderAvailable: typeof (surface as any)?.pdfDragCompositionLoader === 'function',
            preview: (window as any).__fernworkPdfDragPreview,
            heldReplies: (window as any).__heldStatusPreviewReplies?.length,
            holdingReplies: (window as any).__holdStatusPreviewReplies,
          };
        }), null, 2));
      throw error;
    }
    await setPhase(page, 'next-native-gesture');
    await startDrag(page, fresh);
    await expect(page.locator(nativeSelector)).toBeVisible();
    await expect(page.locator(statusSelector)).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.mouse.up();
    const record = await stopFrameMonitor(page, info, 'escape-late-reply-next-gesture');
    expect(record.frames.filter(frame => frame.phase === 'late-cancelled-reply' && frame.status))
      .toEqual([]);
    assertNoOutlineAnnouncementWithRaster(record);
    await expect(page.locator(statusSelector)).toHaveCount(0);
  });

test('typed rejection cancels a dependent outline gesture and clears its later announcement',
  async ({ page }, info) => {
    await page.addInitScript(() => {
      const traffic: any[] = [];
      (window as any).__statusPreviewTraffic = traffic;
      const original = Worker.prototype.postMessage;
      const observed = new WeakSet<Worker>();
      Worker.prototype.postMessage = function(this: Worker, ...args: any[]) {
        if (!observed.has(this)) {
          observed.add(this);
          this.addEventListener('message', event => {
            const reply = event.data;
            if (traffic.length < 200) traffic.push({ direction: 'reply',
              type: reply?.type, jobId: reply?.jobId, reason: reply?.reason,
              at: performance.now() });
          });
        }
        const request = args[0];
        if (request?.type === 'renderDragComposition' && traffic.length < 200) {
          traffic.push({ direction: 'post', type: request.type,
            jobId: request.jobId, pageId: request.pageId, at: performance.now() });
        }
        return (original as any).apply(this, args);
      };
    });
    const { text } = await openCase(page, 'upper');
    await selectText(page, text, 'unproven-upper-paint');
    await installReleaseGates(page);
    await startFrameMonitor(page);
    await setPhase(page, 'first-outline');
    await startDrag(page, text);
    await expect(page.locator(statusSelector)).toHaveText(reasonText.upper);
    await page.mouse.up();
    await expect.poll(() => gateCount(page, 'commits')).toBe(1);
    await expect(page.locator(outlineSelector)).toBeVisible();
    const visibleFrame = page.locator('.oo-pdf-release-outline-frame:visible');
    await expect(visibleFrame).toHaveCount(1);
    const heldFrameBefore = await visibleFrame.boundingBox();
    expect(heldFrameBefore).toBeTruthy();
    // The shape above overlaps the moved text near its center. Hit exposed text
    // ink rather than making the successor a test of selecting that shape.
    await page.waitForTimeout(500);
    const movedBox = await text.boundingBox();
    expect(movedBox).toBeTruthy();
    const sourceId = await text.getAttribute('data-source-id');
    const hitSourceId = await page.evaluate(({ x, y }) =>
      document.elementFromPoint(x, y)?.closest('.oo-pdf-textbox')?.getAttribute('data-source-id'),
    { x: movedBox!.x + movedBox!.width * 0.2,
      y: movedBox!.y + movedBox!.height / 2 });
    expect(hitSourceId, 'the dependent gesture must begin on the same text object').toBe(sourceId);
    await setPhase(page, 'dependent-outline');
    await startDrag(page, text, 20, -4, 0.2);
    const heldFrameAfter = await visibleFrame.boundingBox();
    expect(heldFrameAfter).toBeTruthy();
    writeFileSync(info.outputPath('dependent-outline-frame-motion.json'),
      JSON.stringify({ before: heldFrameBefore, after: heldFrameAfter,
        outlines: await page.locator('.oo-pdf-release-outline-frame').count(),
        visibleOutlines: await visibleFrame.count() }, null, 2));
    expect(Math.hypot(heldFrameAfter!.x - heldFrameBefore!.x,
      heldFrameAfter!.y - heldFrameBefore!.y),
      'the dependent gesture must move the actual fallback frame').toBeGreaterThan(5);
    writeFileSync(info.outputPath('dependent-before-rejection-dom.json'),
      JSON.stringify(await page.evaluate(() => ({
        revision: (window as any).__fernworkPdfSession?.revision,
        preview: (window as any).__fernworkPdfDragPreview,
        status: document.querySelector('.oo-pdf-drag-preview-status')?.textContent,
        outlined: [...document.querySelectorAll('.oo-pdf-release-outline')].map(node => ({
          rect: node.getBoundingClientRect().toJSON(),
          previewKind: (node as HTMLElement).dataset.previewKind,
          frames: [...node.querySelectorAll('.oo-pdf-release-outline-frame')]
            .map(frame => frame.getBoundingClientRect().toJSON()),
          pageId: node.closest('.oo-pdf-sheet')?.getAttribute('data-page-id'),
        })),
        nativeCompositions: document.querySelectorAll('.oo-pdf-drag-composition').length,
        selectedText: [...document.querySelectorAll('.oo-pdf-textbox[aria-pressed="true"]')]
          .map(node => ({ sourceId: node.getAttribute('data-source-id'),
            rect: node.getBoundingClientRect().toJSON() })),
      })), null, 2));
    await expect(page.locator(statusSelector)).toHaveText(reasonText.dependent);
    // This injects a typed REVISION_CONFLICT at the real dispatch gate. The
    // worker cannot acknowledge A, so B must be cancelled rather than reuse
    // A's stale outline/status after rollback.
    await releaseCommits(page, true);
    await expect.poll(() => revision(page)).toBe(0);
    await expect(page.locator(statusSelector)).toHaveCount(0, { timeout: 30_000 });
    await expect(page.locator(outlineSelector)).toHaveCount(0);
    await page.mouse.up();
    await expect(page.locator(statusSelector)).toHaveCount(0);
    const record = await stopFrameMonitor(page, info, 'dependent-typed-rejection');
    expect(record.frames.some(frame => frame.phase === 'dependent-outline' &&
      frame.status === reasonText.dependent)).toBe(true);
    expect(record.frames.at(-1)?.status).toBe('');

    const oldPageId = await page.locator('.oo-pdf-sheet').first()
      .getAttribute('data-page-id');
    await uploadPdf(page, inputs.native);
    const freshSurface = page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-page-surface');
    await expect.poll(() => page.locator('.oo-pdf-sheet').first().getAttribute('data-page-id'))
      .not.toBe(oldPageId);
    await expect(freshSurface.locator('canvas.oo-pdf-page-canvas'))
      .toHaveAttribute('data-render-revision', '0', { timeout: 30_000 });
    await selectAllObjects(page);
    const fresh = freshSurface.locator('.oo-pdf-textbox[data-source-text*="MOVE TEXT"]').first();
    await expect(fresh).toBeVisible();
    const captureFresh = async (phase: string) => {
      const snapshot = await page.evaluate(() => {
        const surface = document.querySelector<HTMLElement>('.oo-pdf-page-surface');
        const text = surface?.querySelector<HTMLElement>(
          '.oo-pdf-textbox[data-source-text*="MOVE TEXT"]');
        const canvas = surface?.querySelector<HTMLCanvasElement>('canvas.oo-pdf-page-canvas');
        return {
          sourceId: text?.dataset.sourceId, pressed: text?.getAttribute('aria-pressed'),
          pageId: surface?.dataset.pageId, pageEpoch: surface?.dataset.pageEpoch,
          renderRevision: canvas?.dataset.renderRevision,
          loaderAvailable: typeof (surface as any)?.pdfDragCompositionLoader === 'function',
          preview: (window as any).__fernworkPdfDragPreview,
          traffic: (window as any).__statusPreviewTraffic || [],
        };
      });
      writeFileSync(info.outputPath(`fresh-document-${phase}.json`),
        JSON.stringify(snapshot, null, 2));
    };
    await captureFresh('before-select');
    try {
      await selectText(page, fresh);
    } catch (error) {
      await captureFresh('selection-failed');
      throw error;
    }
    await captureFresh('selected');
    await startDrag(page, fresh);
    await expect(page.locator(nativeSelector)).toBeVisible();
    await expect(page.locator(statusSelector)).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.mouse.up();
  });

test('virtualizing an active outline owner removes its status before a later gesture',
  async ({ page }, info) => {
    const { first, text } = await openCase(page, 'unmount');
    await selectText(page, text, 'unproven-upper-paint');
    await startFrameMonitor(page);
    await setPhase(page, 'before-owner-unmount');
    await startDrag(page, text);
    await expect(page.locator(statusSelector)).toHaveText(reasonText.upper);
    const viewport = page.locator('.oo-pdf-viewport');
    await viewport.evaluate(node => { node.scrollTop = node.scrollHeight; });
    await expect(first, 'the owner must actually unmount, not merely leave the viewport')
      .toHaveCount(0, { timeout: 30_000 });
    await setPhase(page, 'after-owner-unmount');
    await expect(page.locator(statusSelector)).toHaveCount(0);
    await page.mouse.up();
    const record = await stopFrameMonitor(page, info, 'owner-unmount');
    expect(record.frames.some(frame => frame.phase === 'before-owner-unmount' &&
      frame.status === reasonText.upper)).toBe(true);
    expect(record.frames.filter(frame => frame.phase === 'after-owner-unmount' && frame.status))
      .toEqual([]);

    await uploadPdf(page, inputs.native);
    await selectAllObjects(page);
    const fresh = page.locator('.oo-pdf-sheet').first()
      .locator('.oo-pdf-textbox[data-source-text*="MOVE TEXT"]').first();
    await expect(fresh).toBeVisible();
    await selectText(page, fresh);
    await startDrag(page, fresh);
    await expect(page.locator(nativeSelector)).toBeVisible();
    await expect(page.locator(statusSelector)).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.mouse.up();
  });
