import { expect, test, type Locator, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { assertCompositionPngMatches, decodePng } from '../helpers/drag-composition-pixels';
import { clickAndDownload, clickZoom, openPdfTools, selectAllObjects, uploadPdf, saveWorkspaceFromSettings, workerArtifacts } from './util';

// A held raster's crop is immutable. B can leave it, and C must then pin the
// old shown generation while B's newer tiles prepare outside that crop.
const artifacts = workerArtifacts('drag-crop-pin');
const imageSource = { x: 72, y: 116, width: 94, height: 61 };
const pageSize = { width: 460, height: 330 };
const native = '.oo-pdf-drag-composition[data-preview-kind="native-composition"]';
let fixture: any;
let crossPageFixture: any;

test.beforeAll(() => {
  mkdirSync(artifacts, { recursive: true });
  execFileSync(process.execPath,
    ['test/helpers/create-drag-composition-fixture.mjs', artifacts,
      'image-over-raster,cross-page-image']);
  const cases = JSON.parse(readFileSync(path.join(artifacts, 'metadata.json'), 'utf8')).cases;
  fixture = cases['image-over-raster'];
  crossPageFixture = cases['cross-page-image'];
});

async function installGates(page: Page) {
  await page.evaluate(() => {
    const base = Number((window as any).__fernworkPdfSession?.revision || 0);
    const shownRow = () => [...document.querySelectorAll('.oo-pdf-page-surface')]
      .map(node => node.getAttribute('data-shown-revision'));
    const state = { base, commits: [] as any[], tiles: [] as any[], atomic: [] as any[],
      transactions: [] as any[], inspections: [] as any[],
      shownHistory: [shownRow()] as Array<Array<string | null>> };
    (window as any).__cropPinGates = state;
    const observer = new MutationObserver(() => {
      const next = shownRow();
      const previous = state.shownHistory.at(-1)!;
      if (next.some((value, index) => value !== previous[index])) state.shownHistory.push(next);
    });
    observer.observe(document.querySelector('.oo-pdf-shell') || document.documentElement,
      { subtree: true, attributes: true,
        attributeFilter: ['data-shown-revision'] });
    (window as any).__fernworkPdfDragCommitGate = (info: any) =>
      new Promise<void>((resolve, reject) => state.commits.push({ info, resolve, reject,
        settled: false }));
    (window as any).__fernworkPdfTileGate = (info: any) => {
      if (info.revision <= base) return;
      return new Promise<void>(resolve => state.tiles.push({ info, resolve, settled: false }));
    };
    const runtime = (window as any).__fernworkPdfDebugRuntime;
    const controller = runtime?.atomicGeneration;
    if (!controller) throw new Error('Missing atomic controller');
    const originalExecute = runtime.kernel.execute.bind(runtime.kernel);
    runtime.kernel.execute = (transaction: any, ...args: any[]) => {
      const commands = (transaction.commands || []).map((command: any) => ({
        type: command.type, targetId: command.targetId,
        pageId: command.payload?.pageId, pageIndex: command.payload?.pageIndex,
        matrix: command.payload?.matrix, sourceX: command.payload?.sourceX,
        sourceY: command.payload?.sourceY,
      }));
      const targetIds = new Set(commands.map((command: any) => command.targetId));
      const cachedObjects = [...(runtime.pageInspections || new Map()).entries()]
        .flatMap(([pageId, inspection]: [string, any]) =>
          (inspection?.objects || []).filter((object: any) =>
            targetIds.has(object.stableId)).map((object: any) => ({
            pageId, inspectionEpoch: inspection.pageEpoch,
            stableId: object.stableId, objectIndex: object.objectIndex,
            matrix: object.matrix, bounds: object.bounds,
          })));
      state.transactions.push({ revisionAtDispatch: Number((window as any)
        .__fernworkPdfSession?.revision || 0), commands, cachedObjects });
      return originalExecute(transaction, ...args);
    };
    const originalInspection = runtime.ensurePageInspection.bind(runtime);
    runtime.ensurePageInspection = async (...args: any[]) => {
      const page = args[0];
      const record = { pageId: page?.id, force: args[2]?.force === true,
        revisionAtRequest: Number((window as any).__fernworkPdfSession?.revision || 0) };
      state.inspections.push(record);
      const result = await originalInspection(...args);
      (record as any).epoch = result?.pageEpoch;
      return result;
    };
    const originalExport = runtime.engine.export.bind(runtime.engine);
    runtime.engine.export = async (...args: any[]) => {
      const result = await originalExport(...args);
      (window as any).__cropPinRawExport = {
        revision: result?.revision,
        bytes: new Uint8Array(result?.bytes || []).slice(),
      };
      return result;
    };
    for (const method of ['enterGesture', 'registerHold', 'canShowComposition'] as const) {
      const original = controller[method].bind(controller);
      controller[method] = (info: any) => {
        const result = original(info);
        state.atomic.push({ method, info, result: method === 'canShowComposition' ? result : null,
          at: performance.now() });
        return result;
      };
    }
  });
}

const revision = (page: Page) => page.evaluate(() =>
  Number((window as any).__fernworkPdfSession?.revision || 0));

async function releaseCommit(page: Page, index: number, reject = false) {
  await page.evaluate(async ({ index, reject }) => {
    const entry = (window as any).__cropPinGates.commits[index];
    if (!entry || entry.settled) throw new Error(`Commit gate ${index} unavailable`);
    entry.settled = true;
    if (reject) {
      const orchestratorUrl = '/packages/pdf-editor/src/pdf-editor/engine/session-orchestrator.js';
      const protocolUrl = '/packages/pdf-editor/src/pdf-editor/engine/protocol.js';
      const [{ PdfEngineError }, { EngineErrorCode }] = await Promise.all([
        import(orchestratorUrl), import(protocolUrl),
      ]);
      entry.reject(new PdfEngineError(EngineErrorCode.REVISION_CONFLICT,
        `Crop-pin test rejected commit ${index}`));
    } else entry.resolve();
  }, { index, reject });
}

async function releaseTilesThrough(page: Page, maximumRevision: number) {
  await page.evaluate(maximumRevision => {
    for (const entry of (window as any).__cropPinGates.tiles) {
      if (!entry.settled && entry.info.revision <= maximumRevision) {
        entry.settled = true;
        entry.resolve();
      }
    }
  }, maximumRevision);
}

// Tile requests for one revision can arrive after an earlier one-pass release
// (e.g. a later coverage pass). Keep releasing only gates at or below the
// target revision, bounded by the poll timeout, until the surface reports that
// exact revision prepared with every gate of that revision settled.
async function drainTilesUntilPrepared(page: Page, targetRevision: number) {
  await expect.poll(() => page.evaluate(async targetRevision => {
    const gates = (window as any).__cropPinGates.tiles;
    for (const entry of gates) {
      if (!entry.settled && entry.info.revision <= targetRevision) {
        entry.settled = true;
        entry.resolve();
      }
    }
    await new Promise<void>(resolve =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const target = gates.filter((entry: any) => entry.info.revision === targetRevision);
    return {
      prepared: document.querySelector('.oo-pdf-page-surface')
        ?.getAttribute('data-prepared-revision') ?? null,
      tileCount: target.length,
      allSettled: target.every((entry: any) => entry.settled),
    };
  }, targetRevision), { timeout: 30_000 }).toEqual({
    prepared: String(targetRevision), tileCount: expect.any(Number), allSettled: true,
  });
}

async function releaseAllTiles(page: Page) {
  await page.evaluate(() => {
    (window as any).__fernworkPdfTileGate = undefined;
    for (const entry of (window as any).__cropPinGates.tiles) if (!entry.settled) {
      entry.settled = true;
      entry.resolve();
    }
  });
}

async function imageAtNativeSource(surface: Locator) {
  const candidates = surface.locator('.oo-pdf-imagebox, .oo-pdf-native-object.type-image');
  const sheet = await surface.boundingBox();
  expect(sheet).toBeTruthy();
  const expected = {
    x: sheet!.x + (imageSource.x + imageSource.width / 2) * sheet!.width / pageSize.width,
    y: sheet!.y + (pageSize.height - imageSource.y - imageSource.height / 2) *
      sheet!.height / pageSize.height,
  };
  const boxes = await candidates.evaluateAll(nodes => nodes.map(node =>
    node.getBoundingClientRect().toJSON()));
  const index = boxes.map(box => Math.hypot(box.x + box.width / 2 - expected.x,
    box.y + box.height / 2 - expected.y)).indexOf(Math.min(...boxes.map(box =>
    Math.hypot(box.x + box.width / 2 - expected.x, box.y + box.height / 2 - expected.y))));
  expect(index).toBeGreaterThanOrEqual(0);
  return candidates.nth(index);
}

async function moveImage(page: Page, image: Locator, deltaPdfX: number, drop = true) {
  const box = await image.boundingBox();
  const surface = await page.locator('.oo-pdf-page-surface').first().boundingBox();
  expect(box && surface).toBeTruthy();
  const scale = surface!.width / pageSize.width;
  const start = { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 };
  const actualHit = await page.evaluate(start => (document.elementFromPoint(start.x, start.y)
    ?.closest('[data-source-id]') as HTMLElement | null)?.dataset.sourceId || '', start);
  expect(actualHit, 'pointer must hit the small native image, not the backdrop')
    .toBe(await image.getAttribute('data-source-id'));
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + deltaPdfX * scale, start.y, { steps: 8 });
  if (drop) await page.mouse.up();
}

async function positionImageForMotion(viewport: Locator, image: Locator, deltaCssX: number) {
  await image.scrollIntoViewIfNeeded();
  const view = await viewport.boundingBox(), box = await image.boundingBox();
  expect(view && box).toBeTruthy();
  const inspectorLeft = await viewport.evaluate(() => {
    const inspector = document.querySelector('.oo-pdf-inspector');
    if (!(inspector instanceof HTMLElement)) return Infinity;
    const style = getComputedStyle(inspector);
    const rect = inspector.getBoundingClientRect();
    return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0
      ? rect.left : Infinity;
  });
  const left = view!.x + 18;
  const right = Math.min(view!.x + view!.width, inspectorLeft) - 18;
  expect(Math.abs(deltaCssX), 'both pointer endpoints must fit in the visible PDF viewport')
    .toBeLessThan(right - left);
  const start = box!.x + box!.width / 2, end = start + deltaCssX;
  const minimum = Math.min(start, end), maximum = Math.max(start, end);
  const scrollDelta = minimum < left ? minimum - left : maximum > right ? maximum - right : 0;
  if (scrollDelta) await viewport.evaluate(async (node, amount) => {
    node.scrollLeft += amount;
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
  }, scrollDelta);
  const positioned = await image.boundingBox();
  expect(positioned).toBeTruthy();
  const positionedStart = positioned!.x + positioned!.width / 2;
  expect(Math.min(positionedStart, positionedStart + deltaCssX)).toBeGreaterThanOrEqual(left - 2);
  expect(Math.max(positionedStart, positionedStart + deltaCssX)).toBeLessThanOrEqual(right + 2);
}

async function diagnostic(page: Page, label: string) {
  const state = await page.evaluate(() => ({
    revision: Number((window as any).__fernworkPdfSession?.revision || 0),
    preview: (window as any).__fernworkPdfDragPreview,
    shown: document.querySelector('.oo-pdf-page-surface')?.getAttribute('data-shown-revision'),
    shownPages: [...document.querySelectorAll('.oo-pdf-page-surface')].map(node => ({
      pageId: node.closest('.oo-pdf-sheet')?.getAttribute('data-page-id'),
      shown: node.getAttribute('data-shown-revision'),
      prepared: node.getAttribute('data-prepared-revision'),
      rect: node.getBoundingClientRect().toJSON(),
    })),
    viewport: (() => {
      const node = document.querySelector('.oo-pdf-viewport');
      return node ? { scrollLeft: node.scrollLeft, scrollTop: node.scrollTop,
        rect: node.getBoundingClientRect().toJSON() } : null;
    })(),
    inspectorRect: (() => {
      const node = document.querySelector('.oo-pdf-inspector');
      if (!(node instanceof HTMLElement)) return null;
      const style = getComputedStyle(node);
      const rect = node.getBoundingClientRect();
      return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0
        ? rect.toJSON() : null;
    })(),
    surfaceRect: document.querySelector('.oo-pdf-page-surface')?.getBoundingClientRect().toJSON(),
    selectedImageRect: document.querySelector('.oo-pdf-imagebox.is-selected')?.getBoundingClientRect().toJSON(),
    overlays: [...document.querySelectorAll('.oo-pdf-drag-composition')].map(node => ({
      marker: node.getAttribute('data-crop-pin-original'),
      rect: node.getBoundingClientRect().toJSON(),
      destinationDisplay: getComputedStyle(node.querySelector('.is-destination') || node).display,
      spriteVisibility: getComputedStyle(node.querySelector('.is-sprite') || node).visibility,
      destinationClip: (() => {
        const rect = node.querySelector('clipPath rect:nth-child(2)');
        return { width: Number(rect?.getAttribute('width') || 0),
          height: Number(rect?.getAttribute('height') || 0) };
      })(),
    })),
    outlines: [...document.querySelectorAll('.oo-pdf-release-outline-frame')]
      .map(node => node.getBoundingClientRect().toJSON()),
    visibleOutlines: [...document.querySelectorAll('.oo-pdf-release-outline-frame')]
      .filter(node => { const style = getComputedStyle(node);
        return style.display !== 'none' && style.visibility !== 'hidden' &&
          node.getBoundingClientRect().width > 0; })
      .map(node => ({ pageId: node.closest('.oo-pdf-sheet')?.getAttribute('data-page-id'),
        rect: node.getBoundingClientRect().toJSON() })),
    visibleStatuses: [...document.querySelectorAll('.oo-pdf-drag-preview-status[role="status"]')]
      .filter(node => { const style = getComputedStyle(node);
        return style.display !== 'none' && style.visibility !== 'hidden' &&
          node.getBoundingClientRect().width > 0; })
      .map(node => node.textContent?.trim()),
    atomic: (window as any).__cropPinGates.atomic,
    shownHistory: (window as any).__cropPinGates.shownHistory,
    commits: (window as any).__cropPinGates.commits.map((entry: any) =>
      ({ info: entry.info, settled: entry.settled })),
    transactions: (window as any).__cropPinGates.transactions,
    inspections: (window as any).__cropPinGates.inspections,
    tiles: (window as any).__cropPinGates.tiles.map((entry: any) =>
      ({ info: entry.info, settled: entry.settled })),
  }));
  writeFileSync(path.join(artifacts, `${label}.json`), JSON.stringify(state, null, 2));
  writeFileSync(path.join(artifacts, `${label}.png`),
    await page.screenshot({ animations: 'disabled', scale: 'css' }));
  return state;
}

function assertParkedSprite(stage: any) {
  const inherited = stage.overlays.find((entry: any) => entry.marker === 'yes');
  expect(inherited, 'the original native overlay must remain mounted').toBeTruthy();
  expect(inherited.spriteVisibility, 'parked B must not paint a second sprite')
    .toBe('hidden');
  expect(inherited.destinationClip.width, 'parked destination clip must be empty').toBe(0);
  expect(inherited.destinationClip.height, 'parked destination clip must be empty').toBe(0);
}

function assertOneVisibleOutlineAt(stage: any, targetLeft: number, pageIndex = 0) {
  expect(stage.visibleOutlines, 'latest owner must have exactly one visible target outline')
    .toHaveLength(1);
  expect(stage.visibleStatuses.length, 'held ownership must not stack multiple statuses')
    .toBeLessThanOrEqual(1);
  const pageRect = stage.shownPages[pageIndex].rect;
  const scale = pageRect.width / pageSize.width;
  const expected = { x: pageRect.x + (targetLeft + imageSource.width / 2) * scale,
    y: pageRect.y + (pageSize.height - imageSource.y - imageSource.height / 2) * scale };
  const actual = stage.visibleOutlines[0];
  expect(actual.pageId).toBe(stage.shownPages[pageIndex].pageId);
  const center = { x: actual.rect.x + actual.rect.width / 2,
    y: actual.rect.y + actual.rect.height / 2 };
  expect(Math.hypot(center.x - expected.x, center.y - expected.y),
    'the one visible outline belongs to the latest gesture target').toBeLessThan(15);
}

function assertOneVisibleOutlineNear(stage: any, point: { x: number; y: number }) {
  expect(stage.visibleOutlines, 'moving cross-page target needs one visible outline')
    .toHaveLength(1);
  expect(stage.visibleStatuses.length).toBeLessThanOrEqual(1);
  const rect = stage.visibleOutlines[0].rect;
  expect(Math.hypot(rect.x + rect.width / 2 - point.x,
    rect.y + rect.height / 2 - point.y)).toBeLessThan(15);
}

// The pinned source starts at R0. A linked page the earlier commits did not touch may already show their revision
// (PDF-A15 step 3: it takes them without rendering, the same pixels); every frame is the starting row or all final.
async function assertDirectPublication(page: Page, finalRevision: number, pageCount = 1) {
  const rows = await page.evaluate(() => (window as any).__cropPinGates.shownHistory);
  const initial = rows[0].slice(0, pageCount), final = Array(pageCount).fill(String(finalRevision));
  expect(initial[0]).toBe('0');
  expect(initial.every((value: string | null) => Number(value) < finalRevision)).toBe(true);
  expect(rows.at(-1).slice(0, pageCount)).toEqual(final);
  expect(rows.every((row: Array<string | null>) => {
    const values = row.slice(0, pageCount);
    return values.every((value, index) => value === initial[index]) ||
      values.every(value => value === String(finalRevision));
  }), 'every published frame must be either the starting row or all final').toBe(true);
  return rows;
}

async function startRollbackFrameMonitor(page: Page, targetLeft: number,
  restoredLeft: number, bLeft = restoredLeft) {
  await page.evaluate(({ targetLeft, restoredLeft, bLeft, imageWidth, imageHeight, pdf }) => {
    const frames: any[] = [];
    const state = (window as any).__cropPinRollbackFrames = { frames, active: true };
    const sample = () => {
      if (!state.active || frames.length >= 120) return;
      const surface = document.querySelector('.oo-pdf-page-surface');
      const page = surface?.getBoundingClientRect();
      const scale = (page?.width || 0) / pdf.width;
      const imageSourceY = 116;
      const centerFor = (left: number) => ({
        x: (page?.x || 0) + (left + imageWidth / 2) * scale,
        y: (page?.y || 0) + (pdf.height - imageSourceY - imageHeight / 2) * scale,
      });
      const visibleOutlines = [...document.querySelectorAll('.oo-pdf-release-outline-frame')]
        .filter(node => { const css = getComputedStyle(node), rect = node.getBoundingClientRect();
          return css.display !== 'none' && css.visibility !== 'hidden' &&
            rect.width > 0 && rect.height > 0; })
        .map(node => node.getBoundingClientRect());
      const hasOutline = (left: number) => {
        const target = centerFor(left);
        return visibleOutlines.some(rect => Math.hypot(rect.x + rect.width / 2 - target.x,
          rect.y + rect.height / 2 - target.y) < 15);
      };
      const overlays = [...document.querySelectorAll('.oo-pdf-drag-composition')]
        .map(root => {
          const sprite = root.querySelector('.oo-pdf-drag-composition-layer.is-sprite');
          const clip = root.querySelector('clipPath rect:nth-child(2)');
          return { spriteVisible: !!sprite && getComputedStyle(sprite).visibility !== 'hidden',
            clipWidth: Number(clip?.getAttribute('width') || 0),
            clipHeight: Number(clip?.getAttribute('height') || 0) };
        });
      const canvases = [...(surface?.querySelectorAll('canvas[data-render-revision]') || [])]
        .filter(node => { const css = getComputedStyle(node);
          const rect = node.getBoundingClientRect();
          const viewport = document.querySelector('.oo-pdf-viewport')?.getBoundingClientRect();
          return css.display !== 'none' && css.visibility !== 'hidden' &&
            Number(css.opacity) > 0 && rect.width > 0 && !!viewport &&
            rect.right > viewport.left && rect.left < viewport.right &&
            rect.bottom > viewport.top && rect.top < viewport.bottom; }) as HTMLCanvasElement[];
      const overview = surface?.querySelector('canvas.oo-pdf-page-canvas') as
        HTMLCanvasElement | null;
      const context = overview?.getContext('2d', { willReadFrequently: true });
      const orangeRatio = (left: number, right: number) => {
        if (!context || !overview?.width || !overview.height) return null;
        let orange = 0, total = 0;
        for (let row = 0; row < 6; row++) for (let column = 0; column < 8; column++) {
          const xPdf = left + (column + 0.5) / 8 * (right - left);
          const yPdf = imageSourceY + 10 + (row + 0.5) / 6 * (imageHeight - 20);
          const x = Math.min(overview.width - 1,
            Math.max(0, Math.floor(xPdf / pdf.width * overview.width)));
          const y = Math.min(overview.height - 1,
            Math.max(0, Math.floor((pdf.height - yPdf) / pdf.height * overview.height)));
          const data = context.getImageData(x, y, 1, 1).data;
          if (data[0] > 130 && data[0] - data[1] > 25 && data[1] - data[2] > 30) orange++;
          total++;
        }
        return orange / total;
      };
      const model = surface?.querySelector('.oo-pdf-imagebox.is-selected')
        ?.getBoundingClientRect();
      const visibleStatusCount = [...document.querySelectorAll(
        '.oo-pdf-drag-preview-status[role="status"]')].filter(node => {
        const css = getComputedStyle(node), rect = node.getBoundingClientRect();
        return css.display !== 'none' && css.visibility !== 'hidden' && rect.width > 0;
      }).length;
      const visibleDomImages = [...(surface?.querySelectorAll('.oo-pdf-imagebox img') || [])]
        .filter(node => { const css = getComputedStyle(node), rect = node.getBoundingClientRect();
          return css.display !== 'none' && css.visibility !== 'hidden' &&
            Number(css.opacity) > 0 && rect.width > 0; }).length;
      frames.push({ at: performance.now(), targetOutline: hasOutline(targetLeft),
        restoredOutline: hasOutline(restoredLeft), visibleOutlineCount: visibleOutlines.length,
        overlays, shown: surface?.getAttribute('data-shown-revision'),
        visibleStatusCount, visibleDomImages,
        modelLeft: model && page ? (model.left - page.left) / scale : null,
        renderRevisions: canvases.map(canvas => canvas.dataset.renderRevision),
        ink: { c: orangeRatio(restoredLeft + 75, restoredLeft + 90),
          p0: orangeRatio(75, 89), staleA: orangeRatio(95, 107),
          b: orangeRatio(bLeft + 65, bLeft + 90),
          d: orangeRatio(targetLeft + 5, targetLeft + 35) },
      });
      requestAnimationFrame(sample);
    };
    sample();
  }, { targetLeft, restoredLeft, bLeft, imageWidth: imageSource.width,
    imageHeight: imageSource.height, pdf: pageSize });
}

async function assertFirstRestoredFrame(page: Page, label: string,
  requireVisibleSprite: boolean) {
  await expect.poll(() => page.evaluate(() =>
    (window as any).__cropPinRollbackFrames?.frames?.some((frame: any) =>
      !frame.targetOutline))).toBe(true);
  const frames = await page.evaluate(() => {
    const state = (window as any).__cropPinRollbackFrames;
    state.active = false;
    return state.frames;
  });
  writeFileSync(path.join(artifacts, `${label}-first-frames.json`),
    JSON.stringify(frames, null, 2));
  const first = frames.find((frame: any) => !frame.targetOutline);
  expect(frames.every((frame: any) => frame.visibleOutlineCount <= 1),
    'no sampled frame may show rejected and restored destinations together').toBe(true);
  expect(first?.restoredOutline && first.visibleOutlineCount === 1 && first.shown === '0',
    'the first frame without the rejected target must already restore one predecessor outline')
    .toBe(true);
  if (requireVisibleSprite) expect(first.overlays.some((entry: any) =>
    entry.spriteVisible && entry.clipWidth > 0 && entry.clipHeight > 0),
  'B’s clipped photo must paint in the same first frame that removes C')
    .toBe(true);
  else expect(first.overlays.every((entry: any) => !entry.spriteVisible ||
    entry.clipWidth === 0 || entry.clipHeight === 0),
  'rejected D must restore C’s outline without reviving B’s old sprite').toBe(true);
}

async function nestedDReadiness(page: Page, expectedPrepared: boolean, label: string) {
  const readiness = await page.evaluate(() => {
    const surface = document.querySelector('.oo-pdf-page-surface');
    const tiles = (window as any).__cropPinGates.tiles
      .filter((entry: any) => entry.info.revision === 3);
    return { shown: surface?.getAttribute('data-shown-revision') ?? null,
      prepared: surface?.getAttribute('data-prepared-revision') ?? null,
      tileCount: tiles.length, allSettled: tiles.every((entry: any) => entry.settled),
      anyUnsettled: tiles.some((entry: any) => !entry.settled),
    };
  });
  writeFileSync(path.join(artifacts, `${label}-pre-reject-readiness.json`),
    JSON.stringify(readiness, null, 2));
  expect(readiness.shown).toBe('0');
  expect(readiness.tileCount).toBeGreaterThan(0);
  if (expectedPrepared) {
    expect(readiness.prepared).toBe('3');
    expect(readiness.allSettled).toBe(true);
  } else {
    expect(readiness.prepared).not.toBe('3');
    expect(readiness.anyUnsettled).toBe(true);
  }
  return readiness;
}

async function assertNestedDRejectionFrames(page: Page, label: string,
  readiness: { prepared: string | null }, cLeft: number,
  discriminating: boolean) {
  await expect.poll(() => page.evaluate(() =>
    (window as any).__cropPinRollbackFrames?.frames?.some((frame: any) =>
      !frame.targetOutline))).toBe(true);
  const frames = await page.evaluate(() => {
    const state = (window as any).__cropPinRollbackFrames;
    state.active = false;
    return state.frames;
  });
  writeFileSync(path.join(artifacts, `${label}-first-frames.json`),
    JSON.stringify(frames, null, 2));
  expect(frames.every((frame: any) => frame.visibleOutlineCount <= 1 &&
    ['0', '3'].includes(frame.shown)),
  'every sampled frame must have one owner and only the pinned or C generation').toBe(true);
  expect(frames.every((frame: any) => frame.shown !== '0' ||
    !frame.overlays.length || frame.targetOutline || frame.restoredOutline),
  'parked source cleanup may not leave shown R0 with no D or C marker').toBe(true);
  const first = frames.find((frame: any) => !frame.targetOutline);
  expect(first, 'the D target must disappear after rejection').toBeTruthy();
  if (readiness.prepared === '3') {
    expect(first.shown, 'prepared C must publish directly when D is rejected').toBe('3');
    expect(first.visibleOutlineCount).toBe(0);
    expect(first.overlays).toHaveLength(0);
    expect(first.visibleStatusCount).toBe(0);
    expect(first.visibleDomImages).toBe(0);
    expect(first.renderRevisions.length,
      'at least one actually visible PDFium canvas must identify its raster').toBeGreaterThan(0);
    expect(first.renderRevisions.every((revision: string) => revision === '3'),
      'every visible canvas in the first post-reject frame must contain R3 ink').toBe(true);
    expect(Math.abs(first.modelLeft - cLeft),
      'the DOM image frame must describe C, not the rejected D target').toBeLessThan(0.5);
    expect(first.ink.c, 'the C target must contain native orange image pixels')
      .toBeGreaterThan(0.3);
    expect(first.ink.b, 'the old B target must have no image ghost').toBeLessThan(0.05);
    expect(first.ink.d, 'the rejected D target must have no image ghost').toBeLessThan(0.05);
    if (discriminating) {
      expect(first.ink.p0, 'distinct C must not show the original P0 image').toBeLessThan(0.05);
      expect(first.ink.staleA, 'distinct C must not show stale A image').toBeLessThan(0.05);
    }
  } else {
    expect(first.shown, 'unprepared C must retain the pinned R0 generation').toBe('0');
    expect(first.restoredOutline && first.visibleOutlineCount === 1,
      'the first frame without D must restore exactly one C outline').toBe(true);
    expect(first.overlays.every((entry: any) => !entry.spriteVisible ||
      entry.clipWidth === 0 || entry.clipHeight === 0),
    'the predecessor sprite must stay parked until C can publish').toBe(true);
    expect(first.ink.b).toBeLessThan(0.05);
    expect(first.ink.d).toBeLessThan(0.05);
  }
  writeFileSync(path.join(artifacts, `${label}-first-post-reject.png`),
    await page.screenshot({ animations: 'disabled', scale: 'css' }));
  return first;
}

function assertNoOldDestinationInk(label: string, stage: any, targetLeft: number,
  regionName = 'B', options: { inset?: number; minPixels?: number;
    minColors?: number; pageIndex?: number } = {}) {
  const screenshot = decodePng(path.join(artifacts, `${label}.png`));
  const pageRect = stage.shownPages[options.pageIndex ?? 0].rect;
  const scale = pageRect.width / pageSize.width;
  const inset = options.inset ?? 14;
  const bounds = {
    left: pageRect.x + targetLeft * scale,
    right: pageRect.x + (targetLeft + imageSource.width) * scale,
    top: pageRect.y +
      (pageSize.height - imageSource.y - imageSource.height) * scale,
    bottom: pageRect.y + (pageSize.height - imageSource.y) * scale,
  };
  // The inspector may cover the right-hand part of B. Compare only the PDF
  // pixels that the user can actually see, away from selection/outline edges.
  const x0 = Math.max(0, Math.ceil(bounds.left + inset));
  const x1 = Math.min(screenshot.width, Math.floor(bounds.right - inset),
    Math.floor((stage.inspectorRect?.left ?? Infinity) - 4));
  const y0 = Math.max(0, Math.ceil(bounds.top + inset));
  const y1 = Math.min(screenshot.height, Math.floor(bounds.bottom - inset));
  const colors = new Set<number>();
  let orangeInk = 0, greenBackdrop = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const i = (y * screenshot.width + x) * 4;
    const r = screenshot.rgba[i], g = screenshot.rgba[i + 1], b = screenshot.rgba[i + 2];
    if (r > 130 && r - g > 25 && g - b > 30) orangeInk++;
    if (g - r > 12 && g - b > 8) greenBackdrop++;
    colors.add((r << 16) | (g << 8) | b);
  }
  const visiblePixels = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  const evidence = { roi: { x0, y0, x1, y1 }, visiblePixels, orangeInk,
    greenBackdrop, distinctColors: colors.size };
  const suffix = regionName === 'B' ? '' : `-${regionName}`;
  writeFileSync(path.join(artifacts, `${label}${suffix}-visual.json`),
    JSON.stringify(evidence, null, 2));
  expect(visiblePixels, `a meaningful slice of ${regionName} must remain visible`)
    .toBeGreaterThan(options.minPixels ?? 5000);
  expect(orangeInk / visiblePixels, `${regionName} photo must not ghost while pinned`)
    .toBeLessThan(0.005);
  expect(greenBackdrop / visiblePixels, 'the zoomed page must retain its varied raster scene')
    .toBeGreaterThan(0.2);
  expect(colors.size, 'the visible PDF backdrop must not become a flat or blank fill')
    .toBeGreaterThan(options.minColors ?? 1000);
}

function assertRestoredClippedB(beforeLabel: string, afterLabel: string,
  before: any, after: any, bLeft: number, cropRight: number) {
  const expected = decodePng(path.join(artifacts, `${beforeLabel}.png`));
  const actual = decodePng(path.join(artifacts, `${afterLabel}.png`));
  const a = before.surfaceRect, b = after.surfaceRect;
  expect(Math.abs(a.x - b.x) + Math.abs(a.y - b.y) +
    Math.abs(a.width - b.width), 'rollback visual oracle needs identical viewport geometry')
    .toBeLessThan(1);
  const scale = a.width / pageSize.width;
  const x0 = Math.ceil(a.x + (bLeft + 2) * scale);
  const x1 = Math.floor(a.x + (cropRight - 2) * scale);
  const y0 = Math.ceil(a.y + (pageSize.height - imageSource.y - imageSource.height + 4) * scale);
  const y1 = Math.floor(a.y + (pageSize.height - imageSource.y - 4) * scale);
  let compared = 0, bad = 0, orange = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const i = (y * expected.width + x) * 4;
    const er = expected.rgba[i], eg = expected.rgba[i + 1], eb = expected.rgba[i + 2];
    const ar = actual.rgba[i], ag = actual.rgba[i + 1], ab = actual.rgba[i + 2];
    if (er > 130 && er - eg > 25 && eg - eb > 30) orange++;
    if (Math.max(Math.abs(er - ar), Math.abs(eg - ag), Math.abs(eb - ab)) > 12) bad++;
    compared++;
  }
  const evidence = { roi: { x0, y0, x1, y1 }, compared, bad, orange };
  writeFileSync(path.join(artifacts, `${afterLabel}-restored-b-visual.json`),
    JSON.stringify(evidence, null, 2));
  expect(compared).toBeGreaterThan(5000);
  expect(orange / compared, 'predecessor must have a real clipped photo before C')
    .toBeGreaterThan(0.2);
  expect(bad / compared, 'C rejection must restore the same B photo in its fixed crop')
    .toBeLessThan(0.02);
}

function orangeRatioInPdfRect(input: string, left: number) {
  const png = decodePng(input);
  expect(png.width).toBe(pageSize.width);
  expect(png.height).toBe(pageSize.height);
  const x0 = Math.ceil(left + 5), x1 = Math.floor(left + imageSource.width - 5);
  const y0 = pageSize.height - imageSource.y - imageSource.height + 5;
  const y1 = pageSize.height - imageSource.y - 5;
  let orange = 0, pixels = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const i = (y * png.width + x) * 4;
    const r = png.rgba[i], g = png.rgba[i + 1], b = png.rgba[i + 2];
    if (r > 130 && r - g > 25 && g - b > 30) orange++;
    pixels++;
  }
  return orange / pixels;
}

function orangeRatioInPdfStrip(input: string, left: number, right: number) {
  const png = decodePng(input);
  expect(png.width).toBe(pageSize.width);
  expect(png.height).toBe(pageSize.height);
  const x0 = Math.ceil(left), x1 = Math.floor(right);
  const y0 = pageSize.height - imageSource.y - imageSource.height + 10;
  const y1 = pageSize.height - imageSource.y - 10;
  let orange = 0, pixels = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const i = (y * png.width + x) * 4;
    const r = png.rgba[i], g = png.rgba[i + 1], b = png.rgba[i + 2];
    if (r > 130 && r - g > 25 && g - b > 30) orange++;
    pixels++;
  }
  expect(pixels).toBeGreaterThan(400);
  return orange / pixels;
}

async function inspectExportedNativeImage(page: Page, pdfPath: string,
  pageIndex: number, expectedLeft: number | null, expectedBottom = imageSource.y) {
  const browser = page.context().browser();
  if (!browser) throw new Error('An isolated browser context is required for native PDF inspection');
  const context = await browser.newContext({
    baseURL: new URL(page.url()).origin, acceptDownloads: true,
  });
  const reopened = await context.newPage();
  try {
    await reopened.addInitScript(() => {
      (window as any).__fernworkPdfDebug = true;
      localStorage.setItem('oo-cookie-dismissed-v1', '1');
    });
    await openPdfTools(reopened, 'document');
    const previousDocumentId = await reopened.evaluate(() =>
      String((window as any).__fernworkPdfSession?.documentId || ''));
    await uploadPdf(reopened, pdfPath);
    await reopened.waitForFunction(previousId => {
      const session = (window as any).__fernworkPdfSession;
      const runtime = (window as any).__fernworkPdfDebugRuntime;
      const pageId = document.querySelector('.oo-pdf-sheet[data-page-id]')
        ?.getAttribute('data-page-id');
      return Boolean(session?.documentId && session.documentId !== previousId &&
        runtime?.documentId === session.documentId && runtime.ready &&
        runtime.engine?.inspectPage && pageId);
    }, previousDocumentId, { timeout: 30_000 });
    await expect(reopened.locator('.oo-pdf-viewport'))
      .toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
    const inspected = await reopened.evaluate(async pageIndex => {
      const engine = (window as any).__fernworkPdfDebugRuntime?.engine;
      if (!engine?.inspectPage) throw new Error('Fresh PDFium image inspection unavailable');
      const result = await engine.inspectPage({ pageIndex });
      return { session: {
        documentId: (window as any).__fernworkPdfSession?.documentId,
        revision: (window as any).__fernworkPdfSession?.revision,
        runtimeDocumentId: (window as any).__fernworkPdfDebugRuntime?.documentId,
        pageId: document.querySelector('.oo-pdf-sheet[data-page-id]')
          ?.getAttribute('data-page-id'),
        filename: document.querySelector('.oo-pdf-doc-menu-title')?.textContent?.trim(),
      }, objects: (result.objects || []).map((object: any) => ({ stableId: object.stableId,
        bounds: object.bounds || object.pageBounds })) };
    }, pageIndex);
    const objects = inspected.objects;
    const candidates = objects.filter((object: any) => object.bounds &&
      Math.abs(object.bounds.right - object.bounds.left - imageSource.width) < 1 &&
      Math.abs(object.bounds.top - object.bounds.bottom - imageSource.height) < 1);
    expect(candidates, 'freshly reopened PDF must retain exactly one movable native image')
      .toHaveLength(1);
    const bounds = candidates[0].bounds;
    if (expectedLeft !== null) {
      expect(Math.abs(bounds.left - expectedLeft)).toBeLessThan(0.5);
      expect(Math.abs(bounds.bottom - expectedBottom)).toBeLessThan(0.5);
    }
    return { stableId: candidates[0].stableId, bounds, session: inspected.session };
  } finally {
    await context.close();
  }
}

function compareCrossPageExport(pdfPath: string, referencePath: string, label: string) {
  for (const pageNumber of [1, 2]) {
    const actualPrefix = path.join(artifacts, `${label}-page${pageNumber}`);
    const expectedPrefix = path.join(artifacts, `${label}-reference-page${pageNumber}`);
    for (const [pdf, prefix] of [[pdfPath, actualPrefix],
      [referencePath, expectedPrefix]] as const) {
      execFileSync('pdftoppm', ['-f', String(pageNumber), '-l', String(pageNumber),
        '-r', '72', '-png', '-singlefile', pdf, prefix]);
    }
    const result = assertCompositionPngMatches({
      actual: `${actualPrefix}.png`, expected: `${expectedPrefix}.png`, page: pageSize,
      regions: [
        { name: 'source', bounds: crossPageFixture.sourceZone },
        { name: 'target', bounds: crossPageFixture.targetZone },
      ],
    });
    writeFileSync(path.join(artifacts, `${label}-page${pageNumber}-oracle.json`),
      JSON.stringify(result, null, 2));
  }
}

async function setupCropExceededB(page: Page, label: string, caseFixture = fixture) {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.addInitScript(() => {
    (window as any).__fernworkPdfDebug = true;
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
  });
  await openPdfTools(page, 'document');
  await uploadPdf(page, caseFixture.references.p0);
  const surface = page.locator('.oo-pdf-page-surface').first();
  const viewport = page.locator('.oo-pdf-viewport');
  await expect(surface.locator('canvas.oo-pdf-page-canvas'))
    .toHaveAttribute('data-render-revision', '0', { timeout: 30_000 });
  await selectAllObjects(page);
  for (let i = 0; i < 16 && (await surface.boundingBox())!.width < pageSize.width * 3.95; i++) {
    await clickZoom(page, 'in');
  }
  await expect.poll(async () => (await surface.boundingBox())!.width / pageSize.width)
    .toBeGreaterThanOrEqual(3.95);
  const inspector = page.locator('.oo-pdf-inspector');
  if (!await inspector.isVisible()) {
    await page.getByRole('button', { name: 'Properties', exact: true }).click();
    await expect(inspector).toBeVisible();
  }
  const image = await imageAtNativeSource(surface);
  await viewport.evaluate(node => { node.scrollLeft = 0; node.scrollTop = 300; });
  const aDelta = 20;
  // Establish the final viewport crop before selecting. Repositioning after
  // the source-bound prewarm can cancel its lease while leaving a stale global
  // ready diagnostic, so the first armed gesture must use this same viewport.
  await positionImageForMotion(viewport, image,
    aDelta * (await surface.boundingBox())!.width / pageSize.width);
  await image.click();
  await expect(image).toHaveAttribute('aria-pressed', 'true');
  const sourceId = await image.getAttribute('data-source-id');
  await expect.poll(() => page.evaluate(id => {
    const preview = (window as any).__fernworkPdfDragPreview;
    return preview?.sourceId === id && preview.ready && preview.previewKind === 'raster';
  }, sourceId), { timeout: 30_000 }).toBe(true);
  await installGates(page);

  // A is safely within the fixed source crop. Its native transaction advances
  // to R1, while all R1 tiles remain withheld.
  await moveImage(page, image, aDelta);
  await expect(page.locator(native)).toHaveCount(1);
  const overlay = page.locator(native).first();
  await overlay.evaluate(node => node.setAttribute('data-crop-pin-original', 'yes'));
  const crop = await overlay.evaluate((node, width) => {
    const surface = node.closest('.oo-pdf-page-surface')!;
    const factor = (surface as HTMLElement).clientWidth / width;
    const cropRect = node.getBoundingClientRect();
    const sourceRect = node.querySelector('.oo-pdf-drag-composition-window.is-source')!
      .getBoundingClientRect();
    const pageRect = surface.getBoundingClientRect();
    return { left: (cropRect.left - pageRect.left) / factor,
      right: (cropRect.right - pageRect.left) / factor,
      sourceRight: (sourceRect.right - pageRect.left) / factor };
  }, pageSize.width);
  writeFileSync(path.join(artifacts, 'measured-crop.json'), JSON.stringify(crop, null, 2));
  expect(crop.sourceRight + aDelta,
    'A destination must be fully proved inside the native crop').toBeLessThan(crop.right - 1);
  await expect.poll(() => page.evaluate(() => (window as any).__cropPinGates.commits.length))
    .toBe(1);
  await releaseCommit(page, 0);
  await expect.poll(() => revision(page)).toBe(1);
  await expect.poll(() => page.evaluate(() => (window as any).__cropPinGates.tiles.some(
    (entry: any) => entry.info.revision === 1))).toBe(true);

  // Scroll the viewport only to keep the pointer on the object. The retained
  // A overlay keeps its original worker crop and job identity.
  const bLeft = Math.max(imageSource.x + aDelta + 60, crop.right - 15);
  const bDelta = bLeft - imageSource.x - aDelta;
  expect(crop.sourceRight + aDelta + bDelta,
    'B superseded destination must exceed the actual returned crop')
    .toBeGreaterThan(crop.right + 10);
  await positionImageForMotion(viewport, image,
    bDelta * (await surface.boundingBox())!.width / pageSize.width);
  await diagnostic(page, `${label}-before-b`);
  await moveImage(page, image, bDelta);
  await expect(page.locator('[data-crop-pin-original="yes"]')).toHaveCount(1);
  await expect.poll(() => page.evaluate(() => (window as any).__cropPinGates.commits.length))
    .toBe(2);
  return { surface, viewport, image, bLeft, sourceId, crop, aDelta };
}

async function armCropExceedingSuccessor(page: Page, label: string,
  cLeft = imageSource.x) {
  const context = await setupCropExceededB(page, label);
  const { surface, viewport, image, bLeft, sourceId, crop, aDelta } = context;
  // B's cropped appearance is an outline-kind composite with raster source
  // cleanup. C parks that predecessor when addStale cannot cover B's old
  // target, then pins the shown revision rather than publishing prepared R2.
  const cDelta = cLeft - bLeft;
  await positionImageForMotion(viewport, image,
    cDelta * (await surface.boundingBox())!.width / pageSize.width);
  const beforeC = await diagnostic(page, `${label}-before-c`);
  const cAdmissionStart = beforeC.atomic.length;
  await moveImage(page, image, cDelta, false);
  const armed = await diagnostic(page, `${label}-c-armed`);
  assertNoOldDestinationInk(`${label}-c-armed`, armed, bLeft);
  assertNoOldDestinationInk(`${label}-c-armed`, armed, imageSource.x, 'source-P0');
  assertNoOldDestinationInk(`${label}-c-armed`, armed, imageSource.x + aDelta, 'stale-A');
  expect(armed.atomic.slice(cAdmissionStart).some((entry: any) =>
    entry.method === 'canShowComposition' && entry.result === false &&
    entry.info.targetId?.includes(sourceId)),
  'C must not be refused by an unrelated foreign-edit admission gate').toBe(false);
  expect(armed.atomic.slice(cAdmissionStart).some((entry: any) =>
    entry.method === 'enterGesture' &&
    Object.keys(entry.info.pinRevisions || {}).length > 0),
  'real crop-exceeding addStale must pin C before it exits the gesture').toBe(true);
  assertParkedSprite(armed);
  assertOneVisibleOutlineAt(armed, cLeft);
  return { surface, viewport, image, bLeft, cLeft, sourceId, crop, beforeC };
}

test('crop-exceeding inherited B/S/U pins the old page until C paints', async ({ page }) => {
  test.setTimeout(180_000);
  const { surface, viewport, bLeft } = await armCropExceedingSuccessor(page, 'crop-pin');
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => (window as any).__cropPinGates.atomic.some(
    (entry: any) => entry.method === 'registerHold' &&
      Object.keys(entry.info.pinRevisions || {}).length > 0))).toBe(true);
  await releaseCommit(page, 1);
  await expect.poll(() => revision(page)).toBe(2);
  await expect.poll(() => page.evaluate(() => (window as any).__cropPinGates.commits.length))
    .toBe(3);

  // A changed viewport zoom must not turn the crop into permission to publish
  // B's older destination. Prepare its tiles and still retain the pin.
  await clickZoom(page, 'in');
  // Zooming keeps an arbitrary scroll offset, which can leave all of B under
  // the inspector so its ink check has no visible pixels. Put B's left part
  // just left of the inspector; P0 and stale A stay visible further left.
  const zoomedBox = (await surface.boundingBox())!;
  const bCssLeft = zoomedBox.x + bLeft * zoomedBox.width / pageSize.width;
  const visibleRight = await viewport.evaluate(node => {
    const inspector = document.querySelector('.oo-pdf-inspector');
    const rect = inspector instanceof HTMLElement && getComputedStyle(inspector).display !== 'none'
      ? inspector.getBoundingClientRect() : null;
    return rect && rect.width > 0 ? rect.left : node.getBoundingClientRect().right;
  });
  await viewport.evaluate(async (node, amount) => {
    node.scrollLeft += amount;
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
  }, bCssLeft - (visibleRight - 120));
  await releaseTilesThrough(page, 2);
  await page.evaluate(() => new Promise<void>(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const staged = await diagnostic(page, 'crop-pin-r2-staged-after-zoom');
  assertNoOldDestinationInk('crop-pin-r2-staged-after-zoom', staged, bLeft);
  assertNoOldDestinationInk('crop-pin-r2-staged-after-zoom', staged,
    imageSource.x, 'source-P0');
  assertNoOldDestinationInk('crop-pin-r2-staged-after-zoom', staged,
    imageSource.x + 20, 'stale-A');
  expect(Number(staged.shown), 'R2 must remain unpublished while C is pending').toBe(0);
  assertParkedSprite(staged);
  assertOneVisibleOutlineAt(staged, imageSource.x);

  await releaseCommit(page, 2);
  await expect.poll(() => revision(page)).toBe(3);
  await releaseAllTiles(page);
  await expect(surface).toHaveAttribute('data-shown-revision', '3', { timeout: 30_000 });
  await assertDirectPublication(page, 3);
  await expect(page.locator('.oo-pdf-release-outline')).toHaveCount(0);
  await expect(page.locator(native)).toHaveCount(0);
  await diagnostic(page, 'crop-pin-final');

  const exported = await clickAndDownload(page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'crop-pin-final');
  const actualPrefix = path.join(artifacts, 'crop-pin-exported');
  const expectedPrefix = path.join(artifacts, 'crop-pin-original');
  execFileSync('pdftoppm', ['-f', '1', '-l', '1', '-r', '72', '-png', '-singlefile',
    exported.path, actualPrefix]);
  execFileSync('pdftoppm', ['-f', '1', '-l', '1', '-r', '72', '-png', '-singlefile',
    fixture.references.p0, expectedPrefix]);
  const result = assertCompositionPngMatches({
    actual: `${actualPrefix}.png`, expected: `${expectedPrefix}.png`, page: pageSize,
    regions: [
      { name: 'source', bounds: { x: 65, y: 109, width: 108, height: 75 } },
      { name: 'target', bounds: { x: bLeft - 7, y: 109, width: 108, height: 75 } },
    ],
  });
  writeFileSync(path.join(artifacts, 'crop-pin-export-oracle.json'),
    JSON.stringify(result, null, 2));
});

test('rejecting crop-pinned C restores B until its own generation becomes visible',
  async ({ page }) => {
    test.setTimeout(180_000);
    const label = 'crop-reject';
    const { surface, bLeft, crop, beforeC } = await armCropExceedingSuccessor(page, label);
    await page.mouse.up();
    await expect.poll(() => page.evaluate(() => (window as any).__cropPinGates.atomic.some(
      (entry: any) => entry.method === 'registerHold' &&
        Object.keys(entry.info.pinRevisions || {}).length > 0))).toBe(true);
    await releaseCommit(page, 1);
    await expect.poll(() => revision(page)).toBe(2);
    await expect(surface).toHaveAttribute('data-shown-revision', '0');
    await expect.poll(() => page.evaluate(() => (window as any).__cropPinGates.commits.length))
      .toBe(3);
    await startRollbackFrameMonitor(page, imageSource.x, bLeft);
    await releaseCommit(page, 2, true);
    await assertFirstRestoredFrame(page, label, true);
    // R1/R2 tiles are still gated. B's clipped photo/cleanup must return as
    // the visible held predecessor, rather than exposing C or a blank page.
    await expect.poll(() => page.locator(native).count()).toBe(1);
    const restored = await diagnostic(page, `${label}-after-rejection`);
    expect(Number(restored.shown)).toBe(0);
    assertRestoredClippedB(`${label}-before-c`, `${label}-after-rejection`,
      beforeC, restored, bLeft, crop.right);
    assertNoOldDestinationInk(`${label}-after-rejection`, restored,
      imageSource.x, 'source-P0');
    assertNoOldDestinationInk(`${label}-after-rejection`, restored,
      imageSource.x + 20, 'stale-A');
    assertOneVisibleOutlineAt(restored, bLeft);
    await releaseAllTiles(page);
    await expect(surface).toHaveAttribute('data-shown-revision', '2', { timeout: 30_000 });
    await assertDirectPublication(page, 2);
    await expect(page.locator(native)).toHaveCount(0);

    const exported = await clickAndDownload(page,
      () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), label);
    const prefix = path.join(artifacts, `${label}-exported`);
    execFileSync('pdftoppm', ['-f', '1', '-l', '1', '-r', '72', '-png', '-singlefile',
      exported.path, prefix]);
    const ratios = {
      sourceP0: orangeRatioInPdfRect(`${prefix}.png`, imageSource.x),
      acceptedB: orangeRatioInPdfRect(`${prefix}.png`, bLeft),
    };
    writeFileSync(path.join(artifacts, `${label}-export-oracle.json`),
      JSON.stringify(ratios, null, 2));
    const nativeBounds = await inspectExportedNativeImage(page, exported.path, 0, bLeft);
    writeFileSync(path.join(artifacts, `${label}-reopened-native-image.json`),
      JSON.stringify(nativeBounds, null, 2));
    expect(ratios.sourceP0, 'rejected C must not bring P0 ink into B export')
      .toBeLessThan(0.01);
    expect(ratios.acceptedB, 'native PDF export must retain B at its accepted location')
      .toBeGreaterThan(0.3);
  });

async function armNestedD(page: Page, label: string, options: {
  cLeft?: number; prepareR3?: boolean } = {}) {
  const context = await armCropExceedingSuccessor(page, label,
    options.cLeft ?? imageSource.x);
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => (window as any).__cropPinGates.atomic.some(
    (entry: any) => entry.method === 'registerHold' &&
      Object.keys(entry.info.pinRevisions || {}).length > 0))).toBe(true);
  await releaseCommit(page, 1);
  await expect.poll(() => revision(page)).toBe(2);
  const dDelta = 95;
  await positionImageForMotion(context.viewport, context.image,
    dDelta * (await context.surface.boundingBox())!.width / pageSize.width);
  const beforeD = await diagnostic(page, `${label}-before-d`);
  await moveImage(page, context.image, dDelta, false);
  const armed = await diagnostic(page, `${label}-d-armed`);
  assertNoOldDestinationInk(`${label}-d-armed`, armed, context.bLeft);
  assertNoOldDestinationInk(`${label}-d-armed`, armed, imageSource.x, 'source-P0');
  assertNoOldDestinationInk(`${label}-d-armed`, armed, context.cLeft + dDelta,
    'D-target');
  expect(armed.atomic.slice(beforeD.atomic.length).some((entry: any) =>
    entry.method === 'enterGesture' &&
    Object.values(entry.info.pinRevisions || {}).includes(0)),
  'D must inherit C’s old-generation pin before its own commit').toBe(true);
  assertParkedSprite(armed);
  assertOneVisibleOutlineAt(armed, context.cLeft + dDelta);
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => (window as any).__cropPinGates.atomic.filter(
    (entry: any) => entry.method === 'registerHold' &&
      Object.keys(entry.info.pinRevisions || {}).length > 0).length)).toBeGreaterThanOrEqual(2);
  await releaseCommit(page, 2);
  await expect.poll(() => revision(page)).toBe(3);
  await expect.poll(() => page.evaluate(() => (window as any).__cropPinGates.tiles.some(
    (entry: any) => entry.info.revision === 3))).toBe(true);
  if (options.prepareR3 !== false) {
    await drainTilesUntilPrepared(page, 3);
  } else {
    await expect.poll(() => page.evaluate(() => (window as any).__cropPinGates.tiles
      .some((entry: any) => entry.info.revision === 3 && !entry.settled))).toBe(true);
  }
  await page.evaluate(() => new Promise<void>(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const staged = await diagnostic(page, `${label}-r3-staged`);
  expect(Number(staged.shown), 'C’s R3 tiles cannot bypass D’s inherited R0 pin').toBe(0);
  assertNoOldDestinationInk(`${label}-r3-staged`, staged, context.bLeft);
  assertParkedSprite(staged);
  assertOneVisibleOutlineAt(staged, context.cLeft + dDelta);
  await expect.poll(() => page.evaluate(() => (window as any).__cropPinGates.commits.length))
    .toBe(4);
  // A late R3 coverage gate may be requested after the staged snapshot; the
  // prepared scenario needs every R3 gate settled before D is decided.
  if (options.prepareR3 !== false) await drainTilesUntilPrepared(page, 3);
  return { ...context, dLeft: context.cLeft + dDelta };
}

async function exportImageInkRatios(page: Page, label: string,
  positions: Record<string, number>, expectedNativeLeft: number) {
  const exported = await clickAndDownload(page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), label);
  const prefix = path.join(artifacts, `${label}-exported`);
  execFileSync('pdftoppm', ['-f', '1', '-l', '1', '-r', '72', '-png', '-singlefile',
    exported.path, prefix]);
  const ratios = Object.fromEntries(Object.entries(positions).map(([name, left]) =>
    [name, orangeRatioInPdfRect(`${prefix}.png`, left)]));
  writeFileSync(path.join(artifacts, `${label}-export-oracle.json`),
    JSON.stringify(ratios, null, 2));
  const nativeBounds = await inspectExportedNativeImage(page, exported.path, 0,
    expectedNativeLeft);
  writeFileSync(path.join(artifacts, `${label}-reopened-native-image.json`),
    JSON.stringify(nativeBounds, null, 2));
  return ratios;
}

for (const outcome of ['accepted', 'rejected'] as const) {
  test(`nested D ${outcome} over crop-pinned C preserves one authoritative image`,
    async ({ page }) => {
      test.setTimeout(180_000);
      const label = `crop-d-${outcome}`;
      const cLeft = outcome === 'rejected' ? imageSource.x + 40 : imageSource.x;
      const { surface, bLeft, dLeft } = await armNestedD(page, label, { cLeft });
      const readiness = outcome === 'rejected'
        ? await nestedDReadiness(page, true, label) : null;
      if (outcome === 'rejected') await startRollbackFrameMonitor(page, dLeft,
        cLeft, bLeft);
      await releaseCommit(page, 3, outcome === 'rejected');
      if (outcome === 'rejected') await assertNestedDRejectionFrames(page, label,
        readiness!, cLeft, true);
      if (outcome === 'accepted') await expect.poll(() => revision(page)).toBe(4);
      else await expect.poll(() => revision(page)).toBe(3);
      if (outcome === 'rejected') {
        const restored = await diagnostic(page, `${label}-first-restored`);
        expect(Number(restored.shown)).toBe(3);
        expect(restored.visibleOutlines).toHaveLength(0);
        expect(restored.overlays).toHaveLength(0);
      }
      await releaseAllTiles(page);
      await expect(surface).toHaveAttribute('data-shown-revision',
        outcome === 'accepted' ? '4' : '3', { timeout: 30_000 });
      await assertDirectPublication(page, outcome === 'accepted' ? 4 : 3);
      await expect(page.locator('.oo-pdf-release-outline')).toHaveCount(0);
      await expect(page.locator(native)).toHaveCount(0);
      const ratios = await exportImageInkRatios(page, label,
        { originalP0: imageSource.x, acceptedB: bLeft, acceptedD: dLeft },
        outcome === 'accepted' ? dLeft : cLeft);
      const exportedPng = path.join(artifacts, `${label}-exported.png`);
      if (outcome === 'accepted') {
        expect(ratios.originalP0).toBeLessThan(0.01);
        expect(ratios.acceptedD).toBeGreaterThan(0.3);
        // B sits at the measured crop edge (crop.right - 15, about 207 at 1280x900), so the accepted
        // D (C + 95 = 167..261) covers B's left half and B's whole rectangle reads D's own ink (0.41).
        // A stale B can only show where D does not reach: judge B on that strip.
        const bOnly = orangeRatioInPdfStrip(exportedPng,
          Math.max(bLeft + 5, dLeft + imageSource.width + 5), bLeft + imageSource.width - 5);
        writeFileSync(path.join(artifacts, `${label}-b-only-export-ink.json`),
          JSON.stringify({ bLeft, dLeft, bOnly }, null, 2));
        expect(bOnly, 'B must not retain exported image ink outside D').toBeLessThan(0.01);
      } else {
        expect(ratios.acceptedB).toBeLessThan(0.01);
        expect(ratios.acceptedD).toBeLessThan(0.01);
        const exclusiveInk = {
          c: orangeRatioInPdfStrip(exportedPng, cLeft + 75, cLeft + 90),
          p0: orangeRatioInPdfStrip(exportedPng, 75, 89),
          staleA: orangeRatioInPdfStrip(exportedPng, 95, 107),
          b: orangeRatioInPdfStrip(exportedPng, bLeft + 65, bLeft + 90),
          d: orangeRatioInPdfStrip(exportedPng, dLeft + 5, dLeft + 35),
        };
        writeFileSync(path.join(artifacts, `${label}-exclusive-export-ink.json`),
          JSON.stringify(exclusiveInk, null, 2));
        expect(exclusiveInk.c).toBeGreaterThan(0.3);
        for (const key of ['p0', 'staleA', 'b', 'd'] as const) {
          expect(exclusiveInk[key], `${key} must not retain exported image ink`)
            .toBeLessThan(0.05);
        }
      }
    });
}

test('nested D rejection restores C outline while C raster tiles remain gated',
  async ({ page }) => {
    test.setTimeout(180_000);
    const label = 'crop-d-rejected-r3-gated';
    const { surface, bLeft, cLeft, dLeft } = await armNestedD(page, label,
      { prepareR3: false });
    const readiness = await nestedDReadiness(page, false, label);
    await startRollbackFrameMonitor(page, dLeft, cLeft, bLeft);
    await releaseCommit(page, 3, true);
    await assertNestedDRejectionFrames(page, label, readiness, cLeft, false);
    const restored = await diagnostic(page, `${label}-restored`);
    expect(restored.shown).toBe('0');
    assertOneVisibleOutlineAt(restored, cLeft);
    assertParkedSprite(restored);
    assertNoOldDestinationInk(`${label}-restored`, restored, bLeft);
    assertNoOldDestinationInk(`${label}-restored`, restored, dLeft, 'rejected-D');
    await releaseAllTiles(page);
    await expect(surface).toHaveAttribute('data-shown-revision', '3', { timeout: 30_000 });
    await assertDirectPublication(page, 3);
    await expect(page.locator('.oo-pdf-release-outline')).toHaveCount(0);
    await expect(page.locator(native)).toHaveCount(0);
    const ratios = await exportImageInkRatios(page, label,
      { originalP0: imageSource.x, acceptedB: bLeft, rejectedD: dLeft }, cLeft);
    expect(ratios.originalP0).toBeGreaterThan(0.3);
    expect(ratios.acceptedB).toBeLessThan(0.01);
    expect(ratios.rejectedD).toBeLessThan(0.01);
  });

test('crop-pinned source and cross-page successor publish together', async ({ page }) => {
  test.setTimeout(300_000);
  const label = 'crop-cross-page';
  const { surface: sourceSurface, viewport, image, bLeft, crop } =
    await setupCropExceededB(page, label, crossPageFixture);
  const destinationSurface = page.locator('.oo-pdf-page-surface').nth(1);
  await expect(destinationSurface).toBeVisible();
  // Preserve A's original high-zoom native crop, then fit both pages so one
  // real pointer gesture can leave page 1 for page 2 without test injection.
  for (let i = 0; i < 20 &&
    (await sourceSurface.boundingBox())!.width > pageSize.width * 0.72; i++) {
    await clickZoom(page, 'out');
  }
  await expect.poll(async () => (await sourceSurface.boundingBox())!.width / pageSize.width)
    .toBeLessThanOrEqual(0.72);
  await expect(page.locator('[data-crop-pin-original="yes"]')).toHaveCount(1);
  await image.scrollIntoViewIfNeeded();
  const sourceBox = await image.boundingBox();
  const destinationBox = await destinationSurface.boundingBox();
  const view = await viewport.boundingBox();
  expect(sourceBox && destinationBox && view).toBeTruthy();
  const target = crossPageFixture.destinationBounds;
  const targetScale = destinationBox!.width / pageSize.width;
  const end = {
    x: destinationBox!.x + (target.x + target.width / 2) * targetScale,
    y: destinationBox!.y + (pageSize.height - target.y - target.height / 2) * targetScale,
  };
  const start = { x: sourceBox!.x + sourceBox!.width / 2,
    y: sourceBox!.y + sourceBox!.height / 2 };
  expect(start.y).toBeGreaterThan(view!.y + 10);
  expect(start.y).toBeLessThan(view!.y + view!.height - 10);
  expect(end.y, 'the real destination point must be visible before the drag')
    .toBeGreaterThan(view!.y + 10);
  expect(end.y).toBeLessThan(view!.y + view!.height - 10);
  expect(end.x).toBeGreaterThan(view!.x + 10);
  expect(end.x).toBeLessThan(view!.x + view!.width - 10);
  await page.evaluate(() => {
    (window as any).__cropPinGates.shownHistory = [
      [...document.querySelectorAll('.oo-pdf-page-surface')]
        .slice(0, 2).map(node => node.getAttribute('data-shown-revision')),
    ];
  });
  const sourceId = await image.getAttribute('data-source-id');
  const hit = await page.evaluate(start => (document.elementFromPoint(start.x, start.y)
    ?.closest('[data-source-id]') as HTMLElement | null)?.dataset.sourceId || '', start);
  expect(hit).toBe(sourceId);
  const beforeC = await diagnostic(page, `${label}-before-c`);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 18 });
  const armed = await diagnostic(page, `${label}-c-armed`);
  assertNoOldDestinationInk(`${label}-c-armed`, armed, bLeft, 'B',
    { inset: 4, minPixels: 600, minColors: 150 });
  assertNoOldDestinationInk(`${label}-c-armed`, armed, imageSource.x, 'source-P0',
    { inset: 4, minPixels: 600, minColors: 150 });
  assertNoOldDestinationInk(`${label}-c-armed`, armed, imageSource.x + 20, 'stale-A',
    { inset: 4, minPixels: 600, minColors: 150 });
  assertNoOldDestinationInk(`${label}-c-armed`, armed,
    crossPageFixture.destinationBounds.x, 'page2-target',
    { inset: 4, minPixels: 600, minColors: 150, pageIndex: 1 });
  expect(armed.atomic.slice(beforeC.atomic.length).some((entry: any) =>
    entry.method === 'enterGesture' &&
    Object.values(entry.info.pinRevisions || {}).includes(0)),
  'cross-page C must inherit the source revision pin from B’s uncovered crop').toBe(true);
  assertParkedSprite(armed);
  assertOneVisibleOutlineNear(armed, end);
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => (window as any).__cropPinGates.atomic.some(
    (entry: any) => entry.method === 'registerHold' &&
      Object.values(entry.info.pinRevisions || {}).includes(0)))).toBe(true);
  await expect(destinationSurface.locator('.oo-pdf-release-outline')).toBeVisible();
  await releaseCommit(page, 1);
  await expect.poll(() => revision(page)).toBe(2);
  await releaseTilesThrough(page, 2);
  await page.evaluate(() => new Promise<void>(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const staged = await diagnostic(page, `${label}-r2-staged`);
  assertNoOldDestinationInk(`${label}-r2-staged`, staged, bLeft, 'B',
    { inset: 4, minPixels: 600, minColors: 150 });
  assertNoOldDestinationInk(`${label}-r2-staged`, staged, imageSource.x, 'source-P0',
    { inset: 4, minPixels: 600, minColors: 150 });
  assertNoOldDestinationInk(`${label}-r2-staged`, staged, imageSource.x + 20, 'stale-A',
    { inset: 4, minPixels: 600, minColors: 150 });
  assertNoOldDestinationInk(`${label}-r2-staged`, staged,
    crossPageFixture.destinationBounds.x, 'page2-target',
    { inset: 4, minPixels: 600, minColors: 150, pageIndex: 1 });
  // Page 2 is untouched by A and B: since PDF-A15 step 3 it takes their revisions without rendering (the same
  // pixels). The pinned source and C's destination still publish together (revision 3 below).
  const [sourceShown, destinationShown] = staged.shownPages.slice(0, 2).map((entry: any) => Number(entry.shown));
  expect(sourceShown).toBe(0);
  expect(destinationShown).toBeLessThan(3);
  expect(staged.atomic.some((entry: any) => entry.method === 'registerHold' &&
    Object.keys(entry.info.pinRevisions || {}).length > 0)).toBe(true);
  assertParkedSprite(staged);
  assertOneVisibleOutlineAt(staged, crossPageFixture.destinationBounds.x, 1);
  expect(crop.right).toBeLessThan(bLeft + imageSource.width - 10);
  await expect.poll(() => page.evaluate(() => (window as any).__cropPinGates.commits.length))
    .toBe(3);
  await releaseCommit(page, 2);
  await expect.poll(() => revision(page)).toBe(3);
  await releaseAllTiles(page);
  await expect(sourceSurface).toHaveAttribute('data-shown-revision', '3', { timeout: 30_000 });
  await expect(destinationSurface).toHaveAttribute('data-shown-revision', '3', { timeout: 30_000 });
  await assertDirectPublication(page, 3, 2);
  await expect(page.locator('.oo-pdf-release-outline')).toHaveCount(0);

  const liveNative = await page.evaluate(async () => {
    const runtime = (window as any).__fernworkPdfDebugRuntime;
    const pageId = document.querySelectorAll('.oo-pdf-sheet[data-page-id]')[1]
      ?.getAttribute('data-page-id');
    const result = await runtime.engine.inspectPage({ pageId, pageIndex: 1 });
    return { revision: Number((window as any).__fernworkPdfSession?.revision || 0),
      objects: (result.objects || []).filter((object: any) =>
        object.typeName === 'image' || object.type === 'image').map((object: any) => ({
        stableId: object.stableId, objectIndex: object.objectIndex,
        bounds: object.bounds || object.pageBounds, matrix: object.matrix,
      })) };
  });
  writeFileSync(path.join(artifacts, `${label}-live-native-before-export.json`),
    JSON.stringify(liveNative, null, 2));
  const liveCandidates = liveNative.objects.filter((object: any) => object.bounds &&
    Math.abs(object.bounds.right - object.bounds.left - imageSource.width) < 1 &&
    Math.abs(object.bounds.top - object.bounds.bottom - imageSource.height) < 1);
  expect(liveCandidates, 'R3 must contain exactly one destination native image').toHaveLength(1);
  expect(Math.abs(liveCandidates[0].bounds.left - crossPageFixture.destinationBounds.x),
    'the live R3 matrix must use the absolute C target, not B plus a stale A delta')
    .toBeLessThan(0.5);
  expect(Math.abs(liveCandidates[0].bounds.left -
    (crossPageFixture.destinationBounds.x + bLeft - imageSource.x - 20)))
    .toBeGreaterThan(100);

  const exported = await clickAndDownload(page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), label);
  const rawExport = await page.evaluate(() => {
    const captured = (window as any).__cropPinRawExport;
    if (!captured?.bytes?.length) throw new Error('Raw engine export was not captured');
    let binary = '';
    for (let offset = 0; offset < captured.bytes.length; offset += 32768) {
      binary += String.fromCharCode(...captured.bytes.subarray(offset, offset + 32768));
    }
    return { revision: captured.revision, base64: btoa(binary) };
  });
  writeFileSync(path.join(artifacts, `${label}-raw-engine-export.pdf`),
    Buffer.from(rawExport.base64, 'base64'));
  writeFileSync(path.join(artifacts, `${label}-raw-engine-export.json`),
    JSON.stringify({ revision: rawExport.revision }, null, 2));
  const rawNative = await inspectExportedNativeImage(page,
    path.join(artifacts, `${label}-raw-engine-export.pdf`), 1,
    crossPageFixture.destinationBounds.x, crossPageFixture.destinationBounds.y);
  writeFileSync(path.join(artifacts, `${label}-raw-engine-native-image.json`),
    JSON.stringify(rawNative, null, 2));
  copyFileSync(exported.path, path.join(artifacts, `${label}-exported.pdf`));
  await diagnostic(page, `${label}-after-export`);
  const nativeBounds = await inspectExportedNativeImage(page, exported.path, 1,
    crossPageFixture.destinationBounds.x, crossPageFixture.destinationBounds.y);
  writeFileSync(path.join(artifacts, `${label}-reopened-native-image.json`),
    JSON.stringify(nativeBounds, null, 2));
  compareCrossPageExport(exported.path, crossPageFixture.references.p1,
    `${label}-export`);

  const settledDragGates = await page.evaluate(() => {
    const state = (window as any).__cropPinGates;
    const commits = state.commits.map((entry: any) => ({
      info: entry.info, settled: entry.settled,
    }));
    if (commits.length !== 3 || commits.some((entry: any) => !entry.settled)) {
      throw new Error('All three drag transactions must settle before history begins');
    }
    (window as any).__fernworkPdfDragCommitGate = undefined;
    return commits;
  });
  writeFileSync(path.join(artifacts, `${label}-settled-drag-gates.json`),
    JSON.stringify(settledDragGates, null, 2));
  const undoRevision = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  try {
    await expect.poll(() => revision(page)).toBe(undoRevision + 1);
  } catch (error) {
    const state = await page.evaluate(() => ({
      revision: (window as any).__fernworkPdfSession?.revision,
      commits: (window as any).__cropPinGates?.commits?.map((entry: any) => ({
        info: entry.info, settled: entry.settled,
      })),
      transactionLog: (window as any).__fernworkPdfSession?.transactionLog,
      historyButtons: [...document.querySelectorAll('button[aria-label="Undo"], button[aria-label="Redo"]')]
        .map(button => ({ label: button.getAttribute('aria-label'),
          disabled: (button as HTMLButtonElement).disabled })),
    }));
    writeFileSync(path.join(artifacts, `${label}-undo-failure.json`),
      JSON.stringify(state, null, 2));
    throw error;
  }
  await expect(sourceSurface).toHaveAttribute('data-shown-revision',
    String(undoRevision + 1), { timeout: 30_000 });
  const undone = await clickAndDownload(page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    `${label}-undo`);
  await inspectExportedNativeImage(page, undone.path, 0, bLeft);
  const undoPage1Prefix = path.join(artifacts, `${label}-undo-page1`);
  const undoPage2Prefix = path.join(artifacts, `${label}-undo-page2`);
  for (const pageNumber of [1, 2]) {
    execFileSync('pdftoppm', ['-f', String(pageNumber), '-l', String(pageNumber),
      '-r', '72', '-png', '-singlefile', undone.path,
      pageNumber === 1 ? undoPage1Prefix : undoPage2Prefix]);
  }
  const undoInk = {
    oldSource: orangeRatioInPdfRect(`${undoPage1Prefix}.png`, imageSource.x),
    acceptedB: orangeRatioInPdfRect(`${undoPage1Prefix}.png`, bLeft),
    destinationC: orangeRatioInPdfRect(`${undoPage2Prefix}.png`,
      crossPageFixture.destinationBounds.x),
  };
  writeFileSync(path.join(artifacts, `${label}-undo-ink.json`),
    JSON.stringify(undoInk, null, 2));
  expect(undoInk.oldSource).toBeLessThan(0.01);
  expect(undoInk.acceptedB).toBeGreaterThan(0.3);
  expect(undoInk.destinationC).toBeLessThan(0.01);

  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect.poll(() => revision(page)).toBe(undoRevision + 2);
  await expect(destinationSurface).toHaveAttribute('data-shown-revision',
    String(undoRevision + 2), { timeout: 30_000 });
  const redone = await clickAndDownload(page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    `${label}-redo`);
  await inspectExportedNativeImage(page, redone.path, 1,
    crossPageFixture.destinationBounds.x, crossPageFixture.destinationBounds.y);
  compareCrossPageExport(redone.path, crossPageFixture.references.p1,
    `${label}-redo`);

  const project = await clickAndDownload(page,
    () => saveWorkspaceFromSettings(page),
    `${label}-project`);
  expect(project.name, 'the roundtrip must import the current project format')
    .toMatch(/\.bwpdf$/i);
  const browser = page.context().browser();
  if (!browser) throw new Error('Project persistence requires an isolated browser context');
  const context = await browser.newContext({
    baseURL: new URL(page.url()).origin, acceptDownloads: true,
  });
  try {
    const reopened = await context.newPage();
    await reopened.addInitScript(() => {
      (window as any).__fernworkPdfDebug = true;
      localStorage.setItem('oo-cookie-dismissed-v1', '1');
    });
    await openPdfTools(reopened, 'document');
    await reopened.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]')
      .first().setInputFiles({
        name: project.name,
        mimeType: 'application/vnd.fernwork.pdf-project+json',
        buffer: project.bytes,
      });
    await reopened.waitForFunction(() => {
      const session = (window as any).__fernworkPdfSession;
      const runtime = (window as any).__fernworkPdfDebugRuntime;
      return Boolean(session?.documentId && runtime?.documentId === session.documentId &&
        runtime.ready && document.querySelector('.oo-pdf-viewport')
          ?.getAttribute('data-pdf-session-status') === 'open');
    }, undefined, { timeout: 30_000 });
    const imported = await clickAndDownload(reopened,
      () => reopened.getByRole('button', { name: 'Save PDF', exact: true }).click(),
      `${label}-project-reopen`);
    await inspectExportedNativeImage(reopened, imported.path, 1,
      crossPageFixture.destinationBounds.x, crossPageFixture.destinationBounds.y);
    compareCrossPageExport(imported.path, crossPageFixture.references.p1,
      `${label}-project-reopen`);
  } finally {
    await context.close();
  }
});
