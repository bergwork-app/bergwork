import { expect, test, type Locator, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { freemem } from 'node:os';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { assertCompositionPngMatches, compareCompositionPng,
  compareCompositionRegistration, comparePhaseAwareCompositionRegistration, compareScaleAwareCompositionPng,
  decodePng, type Rect } from '../helpers/drag-composition-pixels';
import { ARTIFACTS, clickAndDownload, clickZoom, openPdfTools, selectAllObjects, selectPdfTool, uploadPdf } from './util';
import { SHAPE_FRAME_OFF } from './support/selection-chrome';

type Zones = { source: Rect; target: Rect };
type Case = { targetKind: string; sourceBounds: Rect; destinationBounds?: Rect; pageCount?: number;
  destinationPageNumber?: number; references: Record<string, string>;
  zones: Record<string, Zones>; movements?: Record<string, { text: { x: number; y: number }; image: { x: number; y: number } }> };
type Fixture = { page: { width: number; height: number }; phases: Record<string, { x: number; y: number }>;
  cases: Record<string, Case> };
// One folder per parallel worker: fixture PDFs, reference PNGs and pixel dumps are named per test and per worker
// serial, so two workers on this file (--repeat-each, a restart after a red test) overwrote each other's files while
// the other read them (cloud: "Truncated PNG chunk" / "Not a PNG" in 12 red results since 20.11.).
const artifactsRoot = path.resolve('test/artifacts/drag-release-handoff');
let artifacts = artifactsRoot;
const overlay = '.oo-pdf-drag-composition[data-preview-kind="native-composition"]';
const fallbackOutline = '.oo-pdf-release-outline[data-preview-kind="outline"] .oo-pdf-release-outline-frame';
let fixture: Fixture;
let screenshotSerial = 0;

test.setTimeout(120_000);
test.beforeAll(({}, workerInfo) => {
  artifacts = path.join(artifactsRoot, `worker-${workerInfo.parallelIndex}`);
  mkdirSync(artifacts, { recursive: true });
  execFileSync(process.execPath, ['test/helpers/create-drag-composition-fixture.mjs', artifacts,
    'text-over-raster,image-over-raster,image-over-raster-empty,path-under-translucent,multiply-blend-outline,multi-text-image-over-raster,independent-text-image-leases,cross-page-image,cross-page-image-spaced']);
  fixture = JSON.parse(readFileSync(path.join(artifacts, 'metadata.json'), 'utf8'));
});
test.beforeEach(async ({}, info) => {
  if (/unmounted source|image crop exit without|verified native text frame/.test(info.title)) {
    appendFileSync(path.join(artifacts, 'focused-case-host-memory.jsonl'),
      `${JSON.stringify({ test: info.title, at: new Date().toISOString(), freeBytes: freemem() })}\n`);
  }
});

// Removes only selection chrome. Page paint, preview layers and hit targets stay intact.
const quietSelectionCss = `
  ${SHAPE_FRAME_OFF}
  .oo-pdf-page-surface :is(.oo-pdf-textbox,.oo-pdf-imagebox,.oo-pdf-native-object):is(:hover,.is-selected,.is-dragging) {
    border-color: transparent !important; box-shadow: none !important;
  }
  /* The selected textbox tint is editor chrome; exported native text has no fill. */
  .oo-pdf-page-surface .oo-pdf-textbox:is(:hover,.is-selected,.is-dragging) {
    background-color: transparent !important;
  }
  .oo-pdf-page-surface .oo-pdf-textbox.is-preview-backed {
    border-color: transparent !important; box-shadow: none !important;
  }
  .oo-pdf-page-surface .oo-pdf-oriented-hit-surface {
    border-color: transparent !important; box-shadow: none !important; outline: none !important;
  }
  .oo-pdf-page-surface .oo-pdf-imagebox { border-color: transparent !important; outline: none !important; }
  .oo-pdf-page-surface .oo-pdf-multi-selection,
  .oo-pdf-page-surface .oo-pdf-object:is(:hover,.is-selected,.is-dragging) {
    border-color: transparent !important; box-shadow: none !important; outline: none !important;
  }
  .oo-pdf-page-surface :is(.oo-pdf-resize,.oo-pdf-rotate-handle,.oo-pdf-native-object-label,.oo-pdf-selection-actions) {
    visibility: hidden !important;
  }
  .oo-pdf-page-surface:has(.oo-pdf-drag-composition[data-preview-kind="native-composition"])
    .oo-pdf-native-path-hit path { stroke: transparent !important; fill: transparent !important; }
  .oo-pdf-sheet .oo-pdf-hit-cycle-hint { visibility: hidden !important; }
  /* Selection chrome of PDF-A16/A17 (wave 3b), not page paint: the stack chip, a path's own accent outline, the turned
     shape frame and the hover/stack-preview outlines. */
  .oo-pdf-stack-chip { visibility: hidden !important; }
  .oo-pdf-page-surface :is(.oo-pdf-native-path-outline,.oo-pdf-shape-frame) { visibility: hidden !important; }
  .oo-pdf-page-surface [data-selection-key]:is(.is-hover-target,.is-stack-preview) { outline: none !important; box-shadow: none !important; }
  .oo-pdf-sheet .oo-pdf-path-edit-trigger { visibility: hidden !important; }
  /* The frames' light hem (selection-frame-white-on-page-in-dark-theme) is a box shadow on the text box's and the turned
     surface's ::before, which the element rules above do not reach. */
  .oo-pdf-page-surface :is(.oo-pdf-textbox,.oo-pdf-oriented-hit-surface)::before { box-shadow: none !important; }
`;

async function openPdf(page: Page, pdf: string) {
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document');
  await uploadPdf(page, pdf);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  await expect(page.getByText('Opened 1 document.', { exact: true })).toBeHidden({ timeout: 12_000 });
  await selectAllObjects(page);
  await page.addStyleTag({ content: quietSelectionCss });
  const surface = page.locator('.oo-pdf-page-surface').first();
  await expect(surface).toBeVisible();
  const openedRevision = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
  await expect(page.locator('.oo-pdf-page-canvas').first()).toHaveAttribute(
    'data-render-revision', String(openedRevision), { timeout: 30_000 });
  return surface;
}
async function openCase(page: Page, name: string) {
  return openPdf(page, fixture.cases[name].references.p0);
}

async function targetFor(page: Page, surface: Locator, scenario: Case): Promise<Locator> {
  if (scenario.targetKind === 'ordinary-text') {
    const text = page.locator('.oo-pdf-textbox[data-source-text*="MOVE TEXT"]').first();
    await expect(text).toBeVisible();
    return text;
  }
  const candidates = scenario.targetKind === 'native-path'
    ? page.locator('.oo-pdf-native-object.type-path')
    : page.locator('.oo-pdf-imagebox, .oo-pdf-native-object.type-image');
  await expect(candidates.first()).toBeAttached();
  const surfaceBox = await surface.boundingBox();
  expect(surfaceBox).toBeTruthy();
  const expectedX = surfaceBox!.x + (scenario.sourceBounds.x + scenario.sourceBounds.width / 2)
    / fixture.page.width * surfaceBox!.width;
  const expectedY = surfaceBox!.y + (fixture.page.height - scenario.sourceBounds.y - scenario.sourceBounds.height / 2)
    / fixture.page.height * surfaceBox!.height;
  let best = -1, bestDistance = Infinity;
  for (let i = 0; i < await candidates.count(); i++) {
    const box = await candidates.nth(i).boundingBox();
    if (!box) continue;
    const distance = Math.hypot(box.x + box.width / 2 - expectedX, box.y + box.height / 2 - expectedY);
    if (distance < bestDistance) { best = i; bestDistance = distance; }
  }
  expect(best).toBeGreaterThanOrEqual(0);
  expect(bestDistance).toBeLessThan(35);
  return candidates.nth(best);
}

async function installGates(page: Page) {
  const baselineRevision = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
  await page.evaluate((baselineRevision) => {
    const state = { commits: [] as Array<{ info: unknown; resolve: () => void; reject: (error: Error) => void }>,
      tiles: [] as Array<{ info: unknown; resolve: () => void; reject: (error: Error) => void }>,
      autoReleaseThroughRevision: baselineRevision };
    (window as any).__dragReleaseGateState = state;
    (window as any).__fernworkPdfDragCommitGate = (info: unknown) => new Promise<void>((resolve, reject) => {
      state.commits.push({ info, resolve, reject });
    });
    (window as any).__fernworkPdfTileGate = (info: { revision: number }) => {
      if (info.revision <= state.autoReleaseThroughRevision) return undefined;
      return new Promise<void>((resolve, reject) => { state.tiles.push({ info, resolve, reject }); });
    };
  }, baselineRevision);
}

// The editor's own render warnings ("[pdf] page render failed", "tile render failed") and the page surface's hold
// state, written next to a red expectation: they name the render error that kept a held release on screen.
function recordPdfWarnings(page: Page) {
  const warnings: string[] = [];
  page.on('console', message => {
    if (/^\[pdf\]/.test(message.text())) warnings.push(`${new Date().toISOString()} ${message.type()} ${message.text()}`.slice(0, 600));
  });
  return warnings;
}
async function holdState(page: Page) {
  return page.evaluate(() => {
    const surface = document.querySelector('.oo-pdf-page-surface') as HTMLElement | null;
    const gates = (window as any).__dragReleaseGateState;
    return { revision: Number((window as any).__fernworkPdfSession?.revision || 0),
      surface: surface ? Object.fromEntries([...surface.attributes].filter(a => a.name.startsWith('data-') || a.name === 'class')
        .map(a => [a.name, a.value])) : null,
      overlays: document.querySelectorAll('.oo-pdf-drag-composition').length,
      commits: gates?.commits?.length ?? null,
      tiles: (gates?.tiles || []).map((entry: any) => ({ revision: entry.info.revision, tile: entry.info.tile || 'overview',
        released: !!entry.released })) };
  });
}
async function expectOrDump(page: Page, label: string, warnings: string[], check: () => Promise<unknown>) {
  try {
    await check();
  } catch (error) {
    // In the test's output folder: the cloud run brings that back with the red test.
    writeFileSync(test.info().outputPath(`${label}-failure.json`),
      JSON.stringify({ state: await holdState(page).catch(e => String(e)), warnings }, null, 2));
    throw error;
  }
}

async function gateCount(page: Page, kind: 'commits' | 'tiles') {
  return page.evaluate(kind => (window as any).__dragReleaseGateState[kind].length, kind);
}
async function tileRevisionCount(page: Page) {
  return page.evaluate(() => new Set((window as any).__dragReleaseGateState.tiles
    .map((entry: { info: { revision: number } }) => entry.info.revision)).size);
}
async function heldTilePageIds(page: Page): Promise<string[]> {
  return page.evaluate(() => [...new Set((window as any).__dragReleaseGateState.tiles
    .map((entry: { info: { pageId: string } }) => String(entry.info.pageId)))] as string[]);
}
async function releaseGate(page: Page, kind: 'commits' | 'tiles', index: number, reject = false) {
  await page.evaluate(({ kind, index, reject }) => {
    const gate = (window as any).__dragReleaseGateState[kind][index];
    if (!gate) throw new Error(`Missing ${kind}[${index}]`);
    if (reject) gate.reject(new Error('deterministic drag commit rejection'));
    else gate.resolve();
  }, { kind, index, reject });
}
async function awaitCommittedRevision(page: Page, previousRevision: number): Promise<number> {
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBeGreaterThan(previousRevision);
  return revision(page);
}
async function releaseAllTiles(page: Page) {
  await page.evaluate(() => {
    const state = (window as any).__dragReleaseGateState;
    for (const tile of state.tiles) tile.resolve();
    (window as any).__fernworkPdfTileGate = undefined;
  });
}
async function releaseTilesThroughRevision(page: Page, revision: number) {
  await page.evaluate(revision => {
    const state = (window as any).__dragReleaseGateState;
    state.autoReleaseThroughRevision = Math.max(state.autoReleaseThroughRevision, revision);
    for (const entry of state.tiles) {
      if (entry.info.revision <= revision) entry.resolve();
    }
  }, revision);
}
async function releaseTilesForPage(page: Page, pageId: string) {
  await page.evaluate((pageId) => {
    for (const tile of (window as any).__dragReleaseGateState.tiles) {
      if (String(tile.info.pageId) === pageId) tile.resolve();
    }
  }, pageId);
}
// Releases the current and all future tile gates of one page at exactly one
// revision (other pages and revisions stay held) until that page shows it.
// A one-pass release misses gates requested later for the same revision.
async function releasePageRevisionUntilShown(page: Page, surface: Locator, pageId: string,
  atRevision: number, label: string) {
  await page.evaluate(({ pageId, atRevision }) => {
    const state = (window as any).__dragReleaseGateState;
    const matches = (info: any) => String(info.pageId) === pageId && info.revision === atRevision;
    state.pageRevisionReleases = [] as any[];
    for (const entry of state.tiles) {
      if (matches(entry.info) && !entry.released) {
        entry.released = true;
        state.pageRevisionReleases.push({ ...entry.info, source: 'held' });
        entry.resolve();
      }
    }
    const original = (window as any).__fernworkPdfTileGate;
    (window as any).__fernworkPdfTileGate = (info: any) => {
      if (matches(info)) {
        state.pageRevisionReleases.push({ ...info, source: 'future' });
        return undefined;
      }
      return original?.(info);
    };
  }, { pageId, atRevision });
  try {
    await expect(surface).toHaveAttribute('data-shown-revision', String(atRevision), { timeout: 30_000 });
  } catch (error) {
    const state = await page.evaluate(pageId => {
      const gates = (window as any).__dragReleaseGateState;
      const runtime = (window as any).__fernworkPdfDebugRuntime;
      const surface = [...document.querySelectorAll('.oo-pdf-sheet')]
        .find(node => node.getAttribute('data-page-id') === pageId)
        ?.querySelector<HTMLElement>('.oo-pdf-page-surface');
      return {
        tiles: gates.tiles.map((entry: any) => ({ ...entry.info, released: entry.released === true })),
        pageRevisionReleases: gates.pageRevisionReleases,
        shown: surface?.getAttribute('data-shown-revision') ?? null,
        prepared: surface?.getAttribute('data-prepared-revision') ?? null,
        surfaceClass: surface?.className ?? null,
        coverage: runtime?.visibleTileCoverageByPage?.get(pageId) ?? null,
        atomicPlans: runtime?.atomicGeneration?.planSwitches?.() ?? null,
        atomicBarrier: runtime?.atomicGeneration?.hasBarrier?.(pageId) ?? null,
      };
    }, pageId);
    writeFileSync(path.join(artifacts, `${label}-page-release-failure.json`),
      JSON.stringify(state, null, 2));
    throw error;
  }
}

async function rejectOverviewForPage(page: Page, pageId: string, atRevision: number,
  releasedDestinationPageId?: string) {
  return page.evaluate(({ pageId, atRevision, releasedDestinationPageId }) => {
    const state = (window as any).__dragReleaseGateState;
    const matches = (info: any) => String(info.pageId) === pageId
      && info.revision === atRevision && info.tile == null;
    const existing = state.tiles.filter((entry: any) => matches(entry.info) && !entry.released);
    if (!existing.length) throw new Error(`Missing held overview for ${pageId} at ${atRevision}`);
    const original = (window as any).__fernworkPdfTileGate;
    state.failedOverviews = existing.map((entry: any) => ({ ...entry.info, source: 'held' }));
    state.autoReleasedDestination = [];
    (window as any).__fernworkPdfTileGate = (info: any) => {
      if (matches(info)) {
        state.failedOverviews.push({ ...info, source: 'future' });
        return Promise.reject(new Error('test overview failure'));
      }
      if (releasedDestinationPageId && String(info.pageId) === releasedDestinationPageId
        && info.revision === atRevision) {
        state.autoReleasedDestination.push(info);
        return undefined;
      }
      return original(info);
    };
    state.restoreOverviewGate = () => { (window as any).__fernworkPdfTileGate = original; };
    for (const entry of state.tiles) {
      if (releasedDestinationPageId && String(entry.info.pageId) === releasedDestinationPageId
        && entry.info.revision === atRevision && !entry.released) {
        entry.released = true;
        entry.resolve();
      }
    }
    for (const entry of existing) {
      entry.released = true;
      entry.reject(new Error('test overview failure'));
    }
    return state.failedOverviews;
  }, { pageId, atRevision, releasedDestinationPageId });
}
async function releaseOneOverlappingTile(page: Page, revision: number, bounds: Rect,
  pageHeight: number) {
  return page.evaluate(({ revision, bounds, pageHeight }) => {
    const top = pageHeight - bounds.y - bounds.height, bottom = pageHeight - bounds.y;
    const gates = (window as any).__dragReleaseGateState.tiles as Array<{
      info: { revision: number; pageId: string; tile: { x: number; y: number; width: number; height: number } };
      resolve: () => void; released?: boolean;
    }>;
    const gate = gates.find(entry => {
      const tile = entry.info.tile;
      return entry.info.revision === revision && tile && tile.x < bounds.x + bounds.width
        && tile.x + tile.width > bounds.x && tile.y < bottom && tile.y + tile.height > top;
    });
    if (!gate) throw new Error(`No held revision ${revision} tile overlaps the competing target`);
    gate.released = true;
    gate.resolve();
    return gate.info;
  }, { revision, bounds, pageHeight });
}
async function waitTilePreparedButHidden(page: Page, tile: { x: number; y: number }) {
  await expect.poll(() => page.evaluate(({ x, y }) => [...document.querySelectorAll(
    '.oo-pdf-page-tile.is-stage[data-tile-prepared="true"]')].some(node => {
    const canvas = node as HTMLElement;
    return Math.abs(Number(canvas.dataset.tileX) - x) < 0.01
      && Math.abs(Number(canvas.dataset.tileY) - y) < 0.01;
  }), tile), { timeout: 30_000 }).toBe(true);
}

async function startOverlayMonitor(page: Page, selector = overlay) {
  await page.evaluate(selector => {
    const state = (window as any).__dragReleaseGateState;
    if (state.monitoring) return;
    state.frames = [];
    state.monitoring = true;
    const tick = () => {
      if (!state.monitoring) return;
      const nodes = [...document.querySelectorAll(selector)] as HTMLElement[];
      const node = nodes[0] || null;
      const visible = !!node && getComputedStyle(node).display !== 'none'
        && getComputedStyle(node).visibility !== 'hidden' && node.getBoundingClientRect().width > 0;
      const count = nodes.filter(candidate => getComputedStyle(candidate).display !== 'none'
        && getComputedStyle(candidate).visibility !== 'hidden'
        && candidate.getBoundingClientRect().width > 0).length;
      // Pixel-oracle captures briefly hide the fallback outline so the PDF
      // raster can be compared; those intentional capture frames are not a
      // release-handoff visibility sample.
      if (!state.captureHidden) state.frames.push({ at: performance.now(), visible, count });
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, selector);
}
async function assertNoHeldFrameGap(page: Page) {
  await expect.poll(() => page.evaluate(() => (window as any).__dragReleaseGateState.frames?.length || 0)).toBeGreaterThan(2);
  const frames = await page.evaluate(() => (window as any).__dragReleaseGateState.frames as Array<{ visible: boolean }>);
  if (frames.some(frame => !frame.visible)) writeFileSync(path.join(artifacts, 'held-frame-gap-diagnostic.json'),
    JSON.stringify({ frames, overlay: await page.locator('.oo-pdf-release-outline, .oo-pdf-drag-composition').evaluateAll(
      nodes => nodes.map(node => ({ classes: node.className, bounds: node.getBoundingClientRect().toJSON() }))) }, null, 2));
  expect(frames.every(frame => frame.visible), 'held release visual must exist on every sampled animation frame').toBe(true);
}
async function frameMarker(page: Page) {
  return page.evaluate(() => (window as any).__dragReleaseGateState.frames?.length || 0);
}
async function assertTwoHeldOverlaysSince(page: Page, marker: number) {
  await expect.poll(() => frameMarker(page)).toBeGreaterThan(marker + 2);
  const frames = await page.evaluate(marker => (window as any).__dragReleaseGateState.frames
    .slice(marker) as Array<{ count: number }>, marker);
  expect(frames.every(frame => frame.count === 2), 'A and B overlays must coexist on every sampled held frame').toBe(true);
}

async function performDrag(page: Page, surface: Locator, target: Locator, delta: { x: number; y: number },
  pageSize = fixture.page, expectComposition = true, startPoint?: { x: number; y: number }) {
  const surfaceBox = await surface.boundingBox();
  const box = await target.boundingBox();
  expect(surfaceBox && box).toBeTruthy();
  const zoom = surfaceBox!.width / pageSize.width;
  const pathHit = await target.getAttribute('data-object-type') === 'path';
  const x = startPoint?.x ?? box!.x + (pathHit ? Math.min(4, box!.width / 2) : box!.width / 2);
  const y = startPoint?.y ?? box!.y + box!.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + delta.x * zoom, y - delta.y * zoom, { steps: 8 });
  if (expectComposition) {
    try { await expect(page.locator(overlay).last()).toBeVisible({ timeout: 20_000 }); }
    catch (error) {
      const diagnostic = await page.evaluate(() => ({
        preview: (window as any).__fernworkPdfDragPreview,
        sessionRevision: (window as any).__fernworkPdfSession?.revision,
        tileCanvases: document.querySelectorAll('.oo-pdf-page-tile').length,
        sourceOverlays: document.querySelectorAll('.oo-pdf-drag-composition').length,
        fallbackOutlines: document.querySelectorAll('.oo-pdf-release-outline').length,
        toast: [...document.querySelectorAll('[role="status"]')].map(node => node.textContent),
      }));
      writeFileSync(path.join(artifacts, `composition-overlay-missing-${++screenshotSerial}.json`),
        JSON.stringify(diagnostic, null, 2));
      throw error;
    }
    await startOverlayMonitor(page);
  }
  await page.mouse.up();
  if (expectComposition) await expect.poll(() => gateCount(page, 'commits')).toBeGreaterThan(0);
}
const dragBy = performDrag;
async function exposedTextFramePoint(target: Locator, label: string) {
  const probe = await target.evaluate(node => {
    const rect = node.getBoundingClientRect();
    const candidates: Array<{ x: number; y: number }> = [];
    const stacks: Array<{ x: number; y: number; hits: string[] }> = [];
    for (let fy = 0.15; fy <= 0.85; fy += 0.1) for (let fx = 0.1; fx <= 0.9; fx += 0.1) {
      const x = rect.left + rect.width * fx, y = rect.top + rect.height * fy;
      const hits = document.elementsFromPoint(x, y).map(element => {
        const hit = element.closest('.oo-pdf-textbox,.oo-pdf-native-path-hit,.oo-pdf-imagebox,.oo-pdf-object');
        return hit ? `${hit.className}:${(hit as HTMLElement).dataset.sourceId || ''}` : '';
      }).filter(Boolean);
      stacks.push({ x, y, hits: hits.slice(0, 4) });
      const first = document.elementsFromPoint(x, y)
        .map(element => element.closest('.oo-pdf-textbox,.oo-pdf-native-path-hit,.oo-pdf-imagebox,.oo-pdf-object'))
        .find(Boolean);
      if (first === node) candidates.push({ x, y });
    }
    const point = candidates[Math.floor(candidates.length / 2)] || null;
    return { point, candidateCount: candidates.length, sourceId: (node as HTMLElement).dataset.sourceId,
      bounds: rect.toJSON(), stacks };
  });
  writeFileSync(path.join(artifacts, `${label}-frame-hit-probe.json`), JSON.stringify(probe, null, 2));
  expect(probe.point, 'native frame must have a real exposed pointer hit').toBeTruthy();
  return probe.point!;
}
async function waitNativePrewarm(page: Page, surface: Locator, label: string) {
  try {
    await expect(surface.locator('.oo-pdf-page-canvas')).toHaveAttribute('data-tile-covered', 'true',
      { timeout: 30_000 });
    await expect.poll(() => page.evaluate(() => ({
      kind: (window as any).__fernworkPdfDragPreview?.previewKind,
      ready: (window as any).__fernworkPdfDragPreview?.ready,
    })), { timeout: 30_000 }).toMatchObject({ kind: 'raster', ready: true });
  } catch (error) {
    const diagnostic = await page.evaluate(() => ({
      preview: (window as any).__fernworkPdfDragPreview,
      tileCovered: document.querySelector('.oo-pdf-page-canvas')?.getAttribute('data-tile-covered'),
      shownRevision: document.querySelector('.oo-pdf-page-surface')?.getAttribute('data-shown-revision'),
      tileCanvases: document.querySelectorAll('.oo-pdf-page-tile').length,
      gates: (window as any).__dragReleaseGateState?.tiles?.map((entry: any) => entry.info),
    }));
    writeFileSync(path.join(artifacts, `${label}-prewarm-failure.json`), JSON.stringify(diagnostic, null, 2));
    throw error;
  }
}

async function beginDrag(page: Page, surface: Locator, target: Locator, delta: { x: number; y: number },
  pageSize = fixture.page) {
  const sheet = await surface.boundingBox(), box = await target.boundingBox();
  expect(sheet && box).toBeTruthy();
  const zoom = sheet!.width / pageSize.width;
  const x = box!.x + box!.width / 2, y = box!.y + box!.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + delta.x * zoom, y - delta.y * zoom, { steps: 8 });
  await expect(page.locator(overlay).last()).toBeVisible({ timeout: 20_000 });
}

// A held raster that the zoom only scaled (no new raster yet, 100 -> 112 %): its glyph edges are resampled, so the
// gate is the scale-aware one (content and paint order, one device pixel of resampling at real edges, never missing
// interior paint), as for the fractional backing phase of the verified native text frame below. The strict 12 pt tile
// result is written as evidence (PDF-F26: PC hottest tile 18.34 % against 18 % with the reference at CSS size, 13.78 %
// with it at the screenshot's size; the cloud renderer passed the CSS-size comparison too).
async function assertScaledHeldReference(surface: Locator, name: string, phase: 'p1') {
  const scenario = fixture.cases[name], zones = scenario.zones[phase];
  const label = `${name}-${phase}-zoomed-held`;
  const actual = await artworkScreenshot(surface, label);
  // The reference at the screenshot's own pixel size (the scale-aware comparison needs equal dimensions).
  const { width, height } = decodePng(actual);
  const prefix = path.join(artifacts, `${label}-${++screenshotSerial}-${width}x${height}`);
  execFileSync('pdftoppm', ['-f', '1', '-l', '1', '-singlefile', '-scale-to-x', String(width),
    '-scale-to-y', String(height), '-png', scenario.references[phase], prefix]);
  writeFileSync(`${prefix}-actual.png`, actual);
  const expected = readFileSync(`${prefix}.png`);
  const content = compareScaleAwareCompositionPng(actual, expected);
  const strict = compareCompositionPng({ actual, expected, page: fixture.page,
    regions: [{ name: 'source', bounds: zones.source }, { name: 'target', bounds: zones.target }] });
  writeFileSync(`${prefix}-evidence.json`, JSON.stringify({ content, strict: { pass: strict.pass,
    regions: [strict.page, ...strict.regions].map(region => ({ name: region.name, badPixelRatio: region.badPixelRatio,
      maxTileBadPixelRatio: region.maxTileBadPixelRatio, pass: region.pass })) } }, null, 2));
  expect(content.pass, `zoomed held raster keeps P1 content and paint order (${JSON.stringify(content)})`).toBe(true);
}

async function assertPdfReference(surface: Locator, reference: string,
  pageSize: { width: number; height: number }, zones: Zones, label: string,
  referencePageNumber = 1, hideOutline = false) {
  const box = await surface.boundingBox();
  expect(box).toBeTruthy();
  const prefix = path.join(artifacts, `${label}-${++screenshotSerial}-${Math.round(box!.width)}x${Math.round(box!.height)}`);
  execFileSync('pdftoppm', ['-f', String(referencePageNumber), '-l', String(referencePageNumber), '-singlefile',
    '-scale-to-x', String(Math.round(box!.width)),
    '-scale-to-y', String(Math.round(box!.height)), '-png', reference, prefix]);
  const actual = await artworkScreenshot(surface, label, hideOutline);
  writeFileSync(`${prefix}-actual.png`, actual);
  assertCompositionPngMatches({ actual, expected: readFileSync(`${prefix}.png`), page: pageSize,
    regions: [{ name: 'source', bounds: zones.source }, { name: 'target', bounds: zones.target }],
    // The translucent path differs by up to 50 RGB levels at Poppler/PDFium
    // edge pixels. Its held-vs-committed PDFium comparison below remains 8/0;
    // the double-upper mutant fails even this path-only cross-render allowance.
    channelTolerance: label.includes('path-under-translucent') ? 50 : 42,
    neighborhoodRadius: 1,
    // At 261x187, 12pt page tiles are only ~7 pixels wide; one Poppler/PDFium
    // photo edge can occupy a third of a tile outside both critical zones.
    // A 24pt page tile passes the true P1 while wrong P0 still fails the tight
    // source zone by 69.6% (checked below for the prepared cross-page source).
    tileSizePdf: label.includes('cross-page-image') ? 24 : 12,
    // At 221% the pair's photo edge reaches 18.24% in one 12pt tile. The
    // explicit wrong-P0 control below exceeds 56% in both affected zones.
    maxTileBadPixelRatio: label.includes('independent-text-image-leases') ? 0.20 : 0.18 });
}
async function assertVisiblePdfReference(page: Page, surface: Locator, reference: string,
  label: string, hideOutline = false) {
  const { x, y, width, height, sheet } = await visibleArtworkClip(page, surface);
  expect(width).toBeGreaterThan(100);
  expect(height).toBeGreaterThan(100);
  const prefix = path.join(artifacts, `${label}-${++screenshotSerial}`);
  execFileSync('pdftoppm', ['-f', '1', '-l', '1', '-singlefile',
    '-scale-to-x', String(Math.round(sheet.width)), '-scale-to-y', String(Math.round(sheet.height)),
    '-x', String(Math.round(x - sheet.x)), '-y', String(Math.round(y - sheet.y)),
    '-W', String(width), '-H', String(height), '-png', reference, prefix]);
  const actual = await artworkScreenshot(surface, label, hideOutline, { page, x, y, width, height });
  writeFileSync(`${prefix}-actual.png`, actual);
  const cropPage = { width: width / sheet.width * fixture.page.width,
    height: height / sheet.height * fixture.page.height };
  assertCompositionPngMatches({ actual, expected: readFileSync(`${prefix}.png`), page: cropPage,
    regions: [{ name: 'source', bounds: { x: 0, y: 0, width: cropPage.width / 2, height: cropPage.height } },
      { name: 'target', bounds: { x: cropPage.width / 2, y: 0,
        width: cropPage.width / 2, height: cropPage.height } }],
    channelTolerance: 42, neighborhoodRadius: 1 });
}
async function visiblePdfPair(page: Page, surface: Locator, reference: string,
  label: string, hideOutline = false) {
  const clip = await visibleArtworkClip(page, surface);
  expect(clip.width).toBeGreaterThan(100);
  expect(clip.height).toBeGreaterThan(100);
  const prefix = path.join(artifacts, `${label}-${++screenshotSerial}`);
  execFileSync('pdftoppm', ['-f', '1', '-l', '1', '-singlefile',
    '-scale-to-x', String(Math.round(clip.sheet.width)),
    '-scale-to-y', String(Math.round(clip.sheet.height)),
    '-x', String(Math.round(clip.x - clip.sheet.x)),
    '-y', String(Math.round(clip.y - clip.sheet.y)),
    '-W', String(clip.width), '-H', String(clip.height), '-png', reference, prefix]);
  const actual = await artworkScreenshot(surface, label, hideOutline, clip);
  const expected = readFileSync(`${prefix}.png`);
  writeFileSync(`${prefix}-actual.png`, actual);
  return { actual, expected, clip };
}
function assertVisibleSourceZone(actual: Buffer, expected: Buffer,
  clip: Awaited<ReturnType<typeof visibleArtworkClip>>, zone: Rect) {
  const scale = clip.sheet.width / fixture.page.width;
  const left = Math.max(0, Math.floor(clip.sheet.x + zone.x * scale - clip.x));
  const top = Math.max(0, Math.floor(clip.sheet.y
    + (fixture.page.height - zone.y - zone.height) * scale - clip.y));
  const right = Math.min(clip.width, Math.ceil(clip.sheet.x + (zone.x + zone.width) * scale - clip.x));
  const bottom = Math.min(clip.height, Math.ceil(clip.sheet.y
    + (fixture.page.height - zone.y) * scale - clip.y));
  const width = right - left, height = bottom - top;
  expect(width, 'the known source zone must be visible during the crop-exit gesture').toBeGreaterThan(20);
  expect(height).toBeGreaterThan(20);
  const comparison = compareCompositionPng({ actual, expected,
    actualPageRect: { x: left, y: top, width, height },
    expectedPageRect: { x: left, y: top, width, height },
    page: { width: width / scale, height: height / scale },
    // This is specifically the source-cleanup check. Both independently scored
    // regions partition the tight source zone; the target is checked against
    // the committed native PDF once that PDF becomes available.
    regions: [{ name: 'source', bounds: { x: 0, y: 0, width: width / scale / 2,
      height: height / scale } },
    { name: 'target', bounds: { x: width / scale / 2, y: 0,
      width: width / scale / 2, height: height / scale } }],
    channelTolerance: 42, neighborhoodRadius: 1 });
  expect(comparison.pass, `source cleanup differs from independently rendered empty PDF: ${JSON.stringify(comparison)}`)
    .toBe(true);
}
async function visibleArtworkClip(page: Page, surface: Locator) {
  const sheet = await surface.boundingBox(), viewport = await page.locator('.oo-pdf-viewport').boundingBox();
  expect(sheet && viewport).toBeTruthy();
  const x = Math.ceil(Math.max(sheet!.x, viewport!.x));
  const y = Math.ceil(Math.max(sheet!.y, viewport!.y));
  const right = Math.floor(Math.min(sheet!.x + sheet!.width, viewport!.x + viewport!.width));
  const bottom = Math.floor(Math.min(sheet!.y + sheet!.height, viewport!.y + viewport!.height));
  return { page, sheet: sheet!, x, y, width: right - x, height: bottom - y };
}
async function assertWrongPairP0Rejected(surface: Locator, scenario: Case, zones: Zones) {
  const box = await surface.boundingBox();
  expect(box).toBeTruthy();
  const prefix = path.join(artifacts, `independent-text-image-leases-wrong-p0-${++screenshotSerial}`);
  execFileSync('pdftoppm', ['-f', '1', '-l', '1', '-singlefile',
    '-scale-to-x', String(Math.round(box!.width)), '-scale-to-y', String(Math.round(box!.height)),
    '-png', scenario.references.p0, prefix]);
  const actual = await artworkScreenshot(surface, 'pair-p0-control');
  const comparison = compareCompositionPng({ actual, expected: readFileSync(`${prefix}.png`),
    page: fixture.page, regions: [{ name: 'source', bounds: zones.source },
      { name: 'target', bounds: zones.target }], channelTolerance: 42, neighborhoodRadius: 1,
    maxTileBadPixelRatio: 0.20 });
  expect(comparison.pass, 'unchanged P0 must not pass the pair-specific Poppler allowance').toBe(false);
  expect(comparison.regions.every(region => region.maxTileBadPixelRatio > 0.20)).toBe(true);
}
async function artworkScreenshot(surface: Locator, _label: string, hideOutline = false,
  visibleClip?: { page: Page; x: number; y: number; width: number; height: number }): Promise<Buffer> {
  // Floating app controls and transient export toasts can overlap the page
  // surface. Hide them only for the pixel capture, preserving layout and the
  // live interaction. The selected path hit stroke is editor chrome too.
  const style = await surface.evaluateHandle((_element, hideOutline) => {
    const state = (window as any).__dragReleaseGateState;
    if (hideOutline && state) state.captureHidden = (state.captureHidden || 0) + 1;
    const node = document.createElement('style');
    node.textContent = `
      body.oo-pdf-workbench-route :is(.oo-pdf-topbar,.oo-pdf-toolbar,.oo-pdf-inspector,.oo-pdf-apply-status,.toast-container,.oo-pdf-zoom-popover,.oo-pdf-selection-actions) {
        visibility: hidden !important;
      }
      .oo-pdf-page-surface .oo-pdf-native-path-hit path {
        stroke: transparent !important; fill: transparent !important;
      }
      .oo-pdf-page-surface .oo-pdf-textbox {
        border-color: transparent !important; box-shadow: none !important;
        outline: none !important;
      }
      .oo-pdf-page-surface .oo-pdf-textbox:is(:hover,.is-selected,.is-dragging) {
        background-color: transparent !important;
      }
      .oo-pdf-page-surface .oo-pdf-textbox.is-preview-backed {
        border-color: transparent !important; box-shadow: none !important;
      }
      .oo-pdf-page-surface .oo-pdf-oriented-hit-surface {
        border-color: transparent !important; box-shadow: none !important; outline: none !important;
      }
      .oo-pdf-page-surface :is(.oo-pdf-textbox,.oo-pdf-oriented-hit-surface)::before { box-shadow: none !important; }
      /* The glyph-aligned selection draws its outline as a border on ::before. */
      .oo-pdf-page-surface .oo-pdf-textbox.has-glyph-frame::before { border-color: transparent !important; }
      /* So do a drawn shape and a group (support/selection-chrome.ts; this runs in the page). */
      .oo-pdf-object::before, .oo-pdf-object-content::before, .oo-pdf-multi-selection::before { content: none !important; }
      .oo-pdf-page-surface .oo-pdf-multi-selection {
        border-color: transparent !important; background: transparent !important;
        box-shadow: none !important;
      }
      ${hideOutline ? '.oo-pdf-page-surface .oo-pdf-release-outline { visibility: hidden !important; }' : ''}
    `;
    document.head.appendChild(node);
    return node;
  }, hideOutline);
  try {
    return visibleClip
      ? await visibleClip.page.screenshot({ clip: { x: visibleClip.x, y: visibleClip.y,
        width: visibleClip.width, height: visibleClip.height }, scale: 'css' })
      : await surface.screenshot({ scale: 'css' });
  }
  finally { await style.evaluate((node, hideOutline) => {
    node.remove();
    const state = (window as any).__dragReleaseGateState;
    if (hideOutline && state) state.captureHidden = Math.max(0, (state.captureHidden || 0) - 1);
  }, hideOutline); }
}
async function assertReference(_page: Page, surface: Locator, name: string, phase: 'p0' | 'p1' | 'p2' | 'p3') {
  const scenario = fixture.cases[name], zones = scenario.zones[phase];
  return assertPdfReference(surface, scenario.references[phase], fixture.page,
    { source: zones.source, target: phase === 'p0' ? scenario.zones.p1.target : zones.target }, `${name}-${phase}`);
}

for (const name of ['text-over-raster', 'image-over-raster', 'path-under-translucent']) {
  // The path case is critical: it holds a native path whose selection chrome lies over the page (PDF-A16).
  test(`${name}: release holds P1 through commit and tile paint`,
    name === 'path-under-translucent' ? { tag: '@critical' } : {}, async ({ page }) => {
    const surface = await openCase(page, name);
    const target = await targetFor(page, surface, fixture.cases[name]);
    let committedPathPixels: Buffer | null = null;
    if (name === 'path-under-translucent') {
      await target.focus();
      await expect(target).toHaveClass(/is-selected/);
      const before = await revision(page);
      await performDrag(page, surface, target, fixture.phases.p1, fixture.page, false);
      await waitRevision(page, before);
      committedPathPixels = await artworkScreenshot(surface, name);
      writeFileSync(path.join(artifacts, 'path-under-translucent-p1-pdfium-committed.png'), committedPathPixels);
      const undoBefore = await revision(page);
      await page.getByRole('button', { name: 'Undo', exact: true }).click();
      await waitRevision(page, undoBefore);
      await target.focus();
    }
    await installGates(page); // Initial P0 is already painted.
    await dragBy(page, surface, target, fixture.phases.p1);
    if (committedPathPixels) {
      const heldPathPixels = await artworkScreenshot(surface, name);
      writeFileSync(path.join(artifacts, 'path-under-translucent-p1-pdfium-held.png'), heldPathPixels);
      assertCompositionPngMatches({ actual: heldPathPixels, expected: committedPathPixels,
        page: fixture.page, regions: [{ name: 'source', bounds: fixture.cases[name].zones.p1.source },
          { name: 'target', bounds: fixture.cases[name].zones.p1.target }],
        channelTolerance: 8, neighborhoodRadius: 0 });
    }
    await assertReference(page, surface, name, 'p1');
    await releaseGate(page, 'commits', 0);
    await expect.poll(() => gateCount(page, 'tiles')).toBeGreaterThan(0);
    await expect(page.locator(overlay)).toBeVisible();
    await assertReference(page, surface, name, 'p1');
    await assertNoHeldFrameGap(page);
    await releaseAllTiles(page);
    await expect(page.locator(overlay)).toHaveCount(0);
    await assertReference(page, surface, name, 'p1');
  });
}

for (const firstPageToPrepare of ['source', 'destination'] as const) {
test(`cross-page cold image drop switches both pages together after ${firstPageToPrepare} tiles prepare first`, async ({ page }) => {
  const name = 'cross-page-image', scenario = fixture.cases[name];
  await page.setViewportSize({ width: 1440, height: 1000 });
  await openCase(page, name);
  for (let i = 0; i < 5; i++) await clickZoom(page, 'out');
  const sourceSurface = page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-page-surface');
  const destinationSurface = page.locator('.oo-pdf-sheet').nth(1).locator('.oo-pdf-page-surface');
  await expect(destinationSurface).toBeVisible();
  const image = await targetFor(page, sourceSurface, { ...scenario, targetKind: 'native-image' });
  await image.click();
  const imageBox = await image.boundingBox(), destinationBox = await destinationSurface.boundingBox();
  expect(imageBox && destinationBox && scenario.destinationBounds).toBeTruthy();
  const zoom = destinationBox!.width / fixture.page.width;
  const destination = scenario.destinationBounds!;
  const end = { x: destinationBox!.x + (destination.x + destination.width / 2) * zoom,
    y: destinationBox!.y + (fixture.page.height - destination.y - destination.height / 2) * zoom };
  await installGates(page);
  // Keep native preparation pending at gesture admission. The commit and all
  // raster work still run through the real session; only this optional preview
  // lease is unavailable, making the cold-path contract deterministic.
  await sourceSurface.evaluate(surface => {
    (surface as any).pdfDragCompositionLoader = () => null;
  });
  await page.mouse.move(imageBox!.x + imageBox!.width / 2, imageBox!.y + imageBox!.height / 2);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 18 });
  await page.mouse.up();
  await expect.poll(() => gateCount(page, 'commits')).toBeGreaterThan(0);
  await expect(sourceSurface.locator(overlay), 'cold admission must not show B/S/U').toHaveCount(0);
  const destinationOutline = destinationSurface.locator(fallbackOutline);
  await expect(destinationOutline).toBeVisible();
  await startOverlayMonitor(page, fallbackOutline);
  const frame = await destinationOutline.boundingBox();
  expect(frame).toBeTruthy();
  expect(Math.hypot(frame!.x + frame!.width / 2 - end.x,
    frame!.y + frame!.height / 2 - end.y)).toBeLessThan(15);
  writeFileSync(path.join(artifacts, `${name}-held-destination-outline-${firstPageToPrepare}.png`),
    await artworkScreenshot(destinationSurface, name));
  const sourceZones = { source: scenario.zones.p0.source, target: scenario.zones.p0.target };
  await assertPdfReference(sourceSurface, scenario.references.p0, fixture.page,
    sourceZones, `${name}-held-source-original-${firstPageToPrepare}`, 1, true);
  await assertPdfReference(destinationSurface, scenario.references.p0, fixture.page,
    sourceZones, `${name}-held-destination-p0-${firstPageToPrepare}`, 2, true);
  await releaseGate(page, 'commits', 0);
  const pageIds = await page.locator('.oo-pdf-sheet').evaluateAll(nodes =>
    nodes.map(node => node.getAttribute('data-page-id') || ''));
  expect(pageIds).toHaveLength(2);
  await expect.poll(() => heldTilePageIds(page)).toEqual(expect.arrayContaining(pageIds));
  const committedRevision = await revision(page);
  const shownBefore = await Promise.all([sourceSurface.getAttribute('data-shown-revision'),
    destinationSurface.getAttribute('data-shown-revision')]);
  expect(shownBefore[0]).not.toBeNull();
  expect(shownBefore[1]).not.toBeNull();
  await page.evaluate(() => {
    const state = (window as any).__dragReleaseGateState;
    state.jointFrames = [] as string[][];
    const tick = () => {
      if (!state.jointFrames) return;
      state.jointFrames.push([...document.querySelectorAll('.oo-pdf-page-surface')]
        .slice(0, 2).map(node => node.getAttribute('data-shown-revision') || ''));
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await expect(destinationOutline).toBeVisible();
  const firstIndex = firstPageToPrepare === 'source' ? 0 : 1;
  await releaseTilesForPage(page, pageIds[firstIndex]);
  await expect.poll(() => (firstIndex ? destinationSurface : sourceSurface)
    .getAttribute('data-prepared-revision'), { timeout: 30_000 }).toBe(String(committedRevision));
  await expect(sourceSurface).toHaveAttribute('data-shown-revision', shownBefore[0] || '');
  await expect(destinationSurface).toHaveAttribute('data-shown-revision', shownBefore[1] || '');
  await expect(destinationOutline).toBeVisible();
  await assertNoHeldFrameGap(page);
  await assertPdfReference(sourceSurface, scenario.references.p0, fixture.page,
    sourceZones, `${name}-source-still-p0-after-${firstPageToPrepare}-tiles`, 1, true);
  await assertPdfReference(destinationSurface, scenario.references.p0, fixture.page,
    sourceZones, `${name}-destination-still-p0-after-${firstPageToPrepare}-tiles`, 2, true);
  await releaseAllTiles(page);
  await expect(sourceSurface).toHaveAttribute('data-shown-revision', String(committedRevision));
  await expect(destinationSurface).toHaveAttribute('data-shown-revision', String(committedRevision));
  await expect(destinationOutline).toHaveCount(0);
  const jointFrames = await page.evaluate(() => (window as any).__dragReleaseGateState.jointFrames as string[][]);
  expect(jointFrames.every(([source, destination]) => source === destination),
    'source and destination generations must never differ in a presented animation frame').toBe(true);
  // Both fixture pages contain a stationary photo image. Pixel comparison below
  // checks the moved orange image without confusing it with that background.
  await assertPdfReference(sourceSurface, scenario.references.p1, fixture.page,
    sourceZones, `${name}-painted-source-p1`, 1);
  await assertPdfReference(destinationSurface, scenario.references.p1, fixture.page,
    sourceZones, `${name}-painted-destination-p1`, 2);
});
}

test('prepared native image crossing pages keeps proven source cleanup until joint paint', async ({ page }) => {
  const name = 'cross-page-image', scenario = fixture.cases[name];
  await page.setViewportSize({ width: 1440, height: 1000 });
  await openCase(page, name);
  for (let i = 0; i < 5; i++) await clickZoom(page, 'out');
  const sourceSurface = page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-page-surface');
  const destinationSurface = page.locator('.oo-pdf-sheet').nth(1).locator('.oo-pdf-page-surface');
  await expect(destinationSurface).toBeVisible();
  const image = await targetFor(page, sourceSurface, { ...scenario, targetKind: 'native-image' });
  await image.click();
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfDragPreview?.previewKind),
    { timeout: 30_000 }).toBe('raster');
  const prewarmReady = await page.evaluate(() => (window as any).__fernworkPdfDragPreview?.ready);
  if (prewarmReady !== undefined) {
    await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfDragPreview?.ready)).toBe(true);
  }
  const sourceBox = await image.boundingBox(), destinationBox = await destinationSurface.boundingBox();
  expect(sourceBox && destinationBox && scenario.destinationBounds).toBeTruthy();
  const zoom = destinationBox!.width / fixture.page.width;
  const destination = scenario.destinationBounds!;
  const end = { x: destinationBox!.x + (destination.x + destination.width / 2) * zoom,
    y: destinationBox!.y + (fixture.page.height - destination.y - destination.height / 2) * zoom };
  await installGates(page);
  const start = { x: sourceBox!.x + sourceBox!.width / 2, y: sourceBox!.y + sourceBox!.height / 2 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 8 * zoom, start.y, { steps: 4 });
  await expect(page.locator(overlay)).toBeVisible();
  await page.mouse.move(end.x, end.y, { steps: 18 });
  await expect(destinationSurface.locator('.oo-pdf-drag-composition-elsewhere')).toBeVisible();
  await expect(page.locator(fallbackOutline)).toHaveCount(0);
  await page.mouse.up();
  await expect.poll(() => gateCount(page, 'commits')).toBeGreaterThan(0);
  const heldImage = destinationSurface.locator('.oo-pdf-drag-composition-elsewhere');
  await expect(heldImage).toBeVisible();
  const zones = { source: scenario.zones.p0.source, target: scenario.zones.p0.target };
  await assertPdfReference(sourceSurface, scenario.references.p1, fixture.page, zones,
    `${name}-prepared-held-source-cleanup`, 1, true);
  const sourceBoxForControl = await sourceSurface.boundingBox();
  expect(sourceBoxForControl).toBeTruthy();
  const wrongP0Prefix = path.join(artifacts, `${name}-prepared-wrong-p0-control`);
  execFileSync('pdftoppm', ['-f', '1', '-l', '1', '-singlefile',
    '-scale-to-x', String(Math.round(sourceBoxForControl!.width)),
    '-scale-to-y', String(Math.round(sourceBoxForControl!.height)), '-png',
    scenario.references.p0, wrongP0Prefix]);
  const wrongP0 = compareCompositionPng({ actual: await artworkScreenshot(sourceSurface, name, true),
    expected: readFileSync(`${wrongP0Prefix}.png`), page: fixture.page,
    regions: [{ name: 'source', bounds: zones.source }, { name: 'target', bounds: zones.target }],
    channelTolerance: 42, neighborhoodRadius: 1, tileSizePdf: 24 });
  expect(wrongP0.pass).toBe(false);
  expect(wrongP0.regions.find(region => region.name === 'source')!.badPixelRatio).toBeGreaterThan(0.5);
  await assertPdfReference(destinationSurface, scenario.references.p1, fixture.page, zones,
    `${name}-prepared-held-target-image`, 2, true);
  await releaseGate(page, 'commits', 0);
  const pageIds = await page.locator('.oo-pdf-sheet').evaluateAll(nodes =>
    nodes.map(node => node.getAttribute('data-page-id') || ''));
  await expect.poll(() => heldTilePageIds(page)).toEqual(expect.arrayContaining(pageIds));
  const committedRevision = await revision(page);
  await releaseTilesForPage(page, pageIds[0]);
  await expect.poll(() => sourceSurface.getAttribute('data-prepared-revision')).toBe(String(committedRevision));
  await expect(heldImage).toBeVisible();
  await assertPdfReference(sourceSurface, scenario.references.p1, fixture.page, zones,
    `${name}-prepared-source-stays-clean-after-source-tiles`, 1, true);
  await releaseAllTiles(page);
  await expect(sourceSurface).toHaveAttribute('data-shown-revision', String(committedRevision));
  await expect(destinationSurface).toHaveAttribute('data-shown-revision', String(committedRevision));
  await expect(heldImage).toHaveCount(0);
  await assertPdfReference(sourceSurface, scenario.references.p1, fixture.page, zones,
    `${name}-prepared-painted-source`, 1);
  await assertPdfReference(destinationSurface, scenario.references.p1, fixture.page, zones,
    `${name}-prepared-painted-target`, 2);
});

for (const offscreenSource of ['cold', 'prepared'] as const) {
test(`${offscreenSource} cross-page hold waits for mounted offscreen source overview`, async ({ page }) => {
  const name = 'cross-page-image', scenario = fixture.cases[name];
  await page.setViewportSize({ width: 1440, height: 1000 });
  await openCase(page, name);
  for (let i = 0; i < 5; i++) await clickZoom(page, 'out');
  const sourceSurface = page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-page-surface');
  const destinationSurface = page.locator('.oo-pdf-sheet').nth(1).locator('.oo-pdf-page-surface');
  const image = await targetFor(page, sourceSurface, { ...scenario, targetKind: 'native-image' });
  if (offscreenSource === 'prepared') {
    await image.click();
    await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfDragPreview?.previewKind),
      { timeout: 30_000 }).toBe('raster');
    await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfDragPreview?.ready),
      { timeout: 30_000 }).toBe(true);
  }
  const sourceBox = await image.boundingBox(), destinationBox = await destinationSurface.boundingBox();
  expect(sourceBox && destinationBox && scenario.destinationBounds).toBeTruthy();
  const zoom = destinationBox!.width / fixture.page.width, destination = scenario.destinationBounds!;
  const end = { x: destinationBox!.x + (destination.x + destination.width / 2) * zoom,
    y: destinationBox!.y + (fixture.page.height - destination.y - destination.height / 2) * zoom };
  await installGates(page);
  if (offscreenSource === 'cold') await sourceSurface.evaluate(surface => {
    (surface as any).pdfDragCompositionLoader = () => null;
  });
  await page.mouse.move(sourceBox!.x + sourceBox!.width / 2, sourceBox!.y + sourceBox!.height / 2);
  await page.mouse.down();
  if (offscreenSource === 'prepared') {
    await page.mouse.move(sourceBox!.x + sourceBox!.width / 2 + 8 * zoom,
      sourceBox!.y + sourceBox!.height / 2, { steps: 4 });
    await expect(sourceSurface.locator(overlay)).toBeVisible();
  }
  await page.mouse.move(end.x, end.y, { steps: 18 });
  await page.mouse.up();
  await expect.poll(() => gateCount(page, 'commits')).toBeGreaterThan(0);
  if (offscreenSource === 'cold') await expect(sourceSurface.locator(overlay)).toHaveCount(0);
  const heldSelector = offscreenSource === 'prepared' ? '.oo-pdf-drag-composition-elsewhere' : fallbackOutline;
  const heldTarget = destinationSurface.locator(heldSelector);
  await expect(heldTarget).toBeVisible();
  await startOverlayMonitor(page, heldSelector);
  const previousRevision = await revision(page);
  await releaseGate(page, 'commits', 0);
  const pageIds = await page.locator('.oo-pdf-sheet').evaluateAll(nodes =>
    nodes.map(node => node.getAttribute('data-page-id') || ''));
  expect(pageIds).toHaveLength(2);
  const committedRevision = await awaitCommittedRevision(page, previousRevision);
  const sourceBefore = await sourceSurface.getAttribute('data-shown-revision');
  const destinationBefore = await destinationSurface.getAttribute('data-shown-revision');
  const sourceReference = offscreenSource === 'prepared' ? scenario.references.p1 : scenario.references.p0;
  await page.evaluate(() => {
    const state = (window as any).__dragReleaseGateState;
    state.jointFrames = [] as string[][];
    const tick = () => {
      if (!state.jointFrames) return;
      state.jointFrames.push([...document.querySelectorAll('.oo-pdf-page-surface')]
        .slice(0, 2).map(node => node.getAttribute('data-shown-revision') || ''));
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await page.setViewportSize({ width: 1100, height: 650 });
  const viewport = page.locator('.oo-pdf-viewport');
  let sourceOffscreen = false;
  for (let attempt = 0; attempt < 7; attempt++) {
    await destinationSurface.scrollIntoViewIfNeeded();
    await viewport.evaluate(node => { node.scrollTop = node.scrollHeight; });
    sourceOffscreen = await page.evaluate(sourceId => {
      const sheet = [...document.querySelectorAll('.oo-pdf-sheet')].find(node =>
        (node as HTMLElement).dataset.pageId === sourceId);
      const source = sheet?.querySelector('.oo-pdf-page-surface')?.getBoundingClientRect();
      const view = document.querySelector('.oo-pdf-viewport')?.getBoundingClientRect();
      return !!source && !!view && source.bottom <= view.top + 1;
    }, pageIds[0]);
    if (sourceOffscreen) break;
    await clickZoom(page, 'in');
  }
  expect(sourceOffscreen, 'source page must be strictly outside the visible viewport').toBe(true);
  await expect(sourceSurface).toBeAttached();
  await expect(heldTarget).toBeVisible();
  await assertNoHeldFrameGap(page);
  const zones = { source: scenario.zones.p0.source, target: scenario.zones.p0.target };
  await assertPdfReference(destinationSurface, sourceReference, fixture.page, zones,
    `${name}-destination-visible-source-offscreen`, 2, true);
  await expect.poll(() => heldTilePageIds(page)).toContain(pageIds[1]);
  await expect.poll(() => page.evaluate(sourceId => (window as any).__dragReleaseGateState.tiles
    .some((entry: any) => String(entry.info.pageId) === sourceId
      && entry.info.revision === (window as any).__fernworkPdfSession?.revision
      && entry.info.tile == null), pageIds[0]),
  { timeout: 30_000 }).toBe(true);
  await releaseTilesForPage(page, pageIds[1]);
  await expect(sourceSurface).toHaveAttribute('data-shown-revision', sourceBefore || '');
  await expect(destinationSurface).toHaveAttribute('data-shown-revision', destinationBefore || '');
  await expect(heldTarget).toBeVisible();
  await assertPdfReference(destinationSurface, sourceReference, fixture.page, zones,
    `${name}-${offscreenSource}-destination-held-with-source-offscreen`, 2, true);
  await sourceSurface.scrollIntoViewIfNeeded();
  await expect(sourceSurface).toBeInViewport();
  await expect(heldTarget).toBeVisible();
  await assertPdfReference(sourceSurface, sourceReference, fixture.page, zones,
    `${name}-${offscreenSource}-source-safe-on-reentry`, 1, true);
  await releaseTilesForPage(page, pageIds[0]);
  await expect(destinationSurface).toHaveAttribute('data-shown-revision', String(committedRevision),
    { timeout: 30_000 });
  await expect(sourceSurface).toHaveAttribute('data-shown-revision', String(committedRevision),
    { timeout: 30_000 });
  await expect(heldTarget).toHaveCount(0);
  await expect(sourceSurface.locator(overlay)).toHaveCount(0);
  await expect(sourceSurface.locator(fallbackOutline)).toHaveCount(0);
  const jointFrames = await page.evaluate(() => (window as any).__dragReleaseGateState.jointFrames as string[][]);
  expect(jointFrames.every(([source, destination]) => source === destination),
    'linked source and destination must switch on the same presented frame').toBe(true);
  await assertPdfReference(sourceSurface, scenario.references.p1, fixture.page, zones,
    `${name}-${offscreenSource}-source-clean-after-joint-switch`, 1);
  await assertPdfReference(destinationSurface, scenario.references.p1, fixture.page, zones,
    `${name}-${offscreenSource}-destination-painted-after-joint-switch`, 2);
  await releaseAllTiles(page);
});
}

test('failed offscreen source overview withholds stale pixels while destination completes', async ({ page }) => {
  const name = 'cross-page-image', scenario = fixture.cases[name];
  await page.setViewportSize({ width: 1440, height: 1000 });
  await openCase(page, name);
  for (let i = 0; i < 5; i++) await clickZoom(page, 'out');
  const sourceSurface = page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-page-surface');
  const destinationSurface = page.locator('.oo-pdf-sheet').nth(1).locator('.oo-pdf-page-surface');
  const image = await targetFor(page, sourceSurface, { ...scenario, targetKind: 'native-image' });
  const sourceBox = await image.boundingBox(), destinationBox = await destinationSurface.boundingBox();
  expect(sourceBox && destinationBox && scenario.destinationBounds).toBeTruthy();
  const zoom = destinationBox!.width / fixture.page.width, destination = scenario.destinationBounds!;
  const end = { x: destinationBox!.x + (destination.x + destination.width / 2) * zoom,
    y: destinationBox!.y + (fixture.page.height - destination.y - destination.height / 2) * zoom };
  await installGates(page);
  await sourceSurface.evaluate(surface => {
    (surface as any).pdfDragCompositionLoader = () => null;
  });
  await page.mouse.move(sourceBox!.x + sourceBox!.width / 2, sourceBox!.y + sourceBox!.height / 2);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 18 });
  await page.mouse.up();
  await expect.poll(() => gateCount(page, 'commits')).toBeGreaterThan(0);
  const outline = destinationSurface.locator(fallbackOutline);
  await expect(outline).toBeVisible();
  const previousRevision = await revision(page);
  await releaseGate(page, 'commits', 0);
  const pageIds = await page.locator('.oo-pdf-sheet').evaluateAll(nodes =>
    nodes.map(node => node.getAttribute('data-page-id') || ''));
  expect(pageIds).toHaveLength(2);
  const committedRevision = await awaitCommittedRevision(page, previousRevision);
  await page.setViewportSize({ width: 1100, height: 650 });
  const viewport = page.locator('.oo-pdf-viewport');
  for (let attempt = 0; attempt < 7; attempt++) {
    await destinationSurface.scrollIntoViewIfNeeded();
    await viewport.evaluate(node => { node.scrollTop = node.scrollHeight; });
    const offscreen = await page.evaluate(sourceId => {
      const sheet = [...document.querySelectorAll('.oo-pdf-sheet')].find(node =>
        (node as HTMLElement).dataset.pageId === sourceId);
      const source = sheet?.querySelector('.oo-pdf-page-surface')?.getBoundingClientRect();
      const view = document.querySelector('.oo-pdf-viewport')?.getBoundingClientRect();
      return !!source && !!view && source.bottom <= view.top + 1;
    }, pageIds[0]);
    if (offscreen) break;
    await clickZoom(page, 'in');
  }
  await expect(sourceSurface).toBeAttached();
  await expect.poll(() => page.evaluate(({ pageId, atRevision }) =>
    (window as any).__dragReleaseGateState.tiles.some((entry: any) =>
      String(entry.info.pageId) === pageId && entry.info.revision === atRevision
        && entry.info.tile == null), { pageId: pageIds[0], atRevision: committedRevision }),
  { timeout: 30_000 }).toBe(true);
  await releaseTilesForPage(page, pageIds[1]);
  await expect(outline).toBeVisible();
  const failedRequests = await rejectOverviewForPage(page, pageIds[0], committedRevision, pageIds[1]);
  await expect(sourceSurface).toHaveClass(/is-atomic-withheld/, { timeout: 30_000 });
  writeFileSync(path.join(artifacts, `${name}-overview-error-gated-requests.json`),
    JSON.stringify({ committedRevision, pageIds, initiallyFailed: failedRequests,
      gateLedger: await page.evaluate(() => ({
        failed: (window as any).__dragReleaseGateState.failedOverviews,
        destinationAutoReleased: (window as any).__dragReleaseGateState.autoReleasedDestination,
        held: (window as any).__dragReleaseGateState.tiles.map((entry: any) => ({
          info: entry.info, released: !!entry.released })) })) }, null, 2));
  await expect(destinationSurface).toHaveAttribute('data-shown-revision', String(committedRevision));
  await expect(outline).toHaveCount(0);
  await sourceSurface.scrollIntoViewIfNeeded();
  await expect(sourceSurface).toHaveClass(/is-atomic-withheld/);
  const staleVisible = await sourceSurface.evaluate(node => [...node.children].some(child =>
    getComputedStyle(child).visibility !== 'hidden' && child.getBoundingClientRect().width > 0));
  expect(staleVisible, 'failed offscreen source must show a neutral placeholder, not stale P0 ink').toBe(false);
  writeFileSync(path.join(artifacts, `${name}-overview-error-neutral-placeholder.png`),
    await artworkScreenshot(sourceSurface, name));
  await page.evaluate(() => (window as any).__dragReleaseGateState.restoreOverviewGate?.());
  await releaseTilesThroughRevision(page, committedRevision);
  await clickZoom(page, 'in');
  await expect(sourceSurface).not.toHaveClass(/is-atomic-withheld/, { timeout: 30_000 });
  const zones = { source: scenario.zones.p0.source, target: scenario.zones.p0.target };
  await assertPdfReference(sourceSurface, scenario.references.p1, fixture.page, zones,
    `${name}-overview-error-recovered-source`, 1);
});

test('unmounted source cannot block destination or repaint stale P0 on remount', async ({ page }) => {
  const name = 'cross-page-image-spaced', scenario = fixture.cases[name];
  // Keep the first drag above the editable hitbox's 8px minimum-height floor.
  // The later viewport reduction still forces a real source-page unmount.
  await page.setViewportSize({ width: 1440, height: 2200 });
  const firstSurface = await openCase(page, name);
  const sourceSheet = page.locator('.oo-pdf-sheet').first();
  const destinationSheet = page.locator('.oo-pdf-sheet').nth((scenario.destinationPageNumber || 10) - 1);
  const viewport = page.locator('.oo-pdf-viewport');
  for (let i = 0; i < 20; i++) {
    const sheet = await destinationSheet.boundingBox(), view = await viewport.boundingBox();
    if (sheet && view && sheet.y + sheet.height < view.y + view.height - 8) break;
    await clickZoom(page, 'out');
  }
  const destinationSurface = destinationSheet.locator('.oo-pdf-page-surface');
  await expect(destinationSurface).toBeAttached();
  const image = await targetFor(page, firstSurface, { ...scenario, targetKind: 'native-image' });
  let sourceBox = await image.boundingBox(), destinationBox = await destinationSurface.boundingBox();
  expect(sourceBox && destinationBox && scenario.destinationBounds).toBeTruthy();
  const zoom = destinationBox!.width / fixture.page.width, destination = scenario.destinationBounds!;
  expect(scenario.sourceBounds.height * zoom,
    'the source native image must project taller than the editable hitbox floor').toBeGreaterThan(8);
  let end = { x: destinationBox!.x + (destination.x + destination.width / 2) * zoom,
    y: destinationBox!.y + (fixture.page.height - destination.y - destination.height / 2) * zoom };
  let viewportBox = await viewport.boundingBox();
  expect(viewportBox).toBeTruthy();
  if (end.y >= viewportBox!.y + viewportBox!.height - 8) {
    // Inter-page spacing keeps page 10's target just below the viewport even
    // at minimum zoom. Pan before pointerdown; both source and target remain
    // visible, and no mid-drag sheet-origin change enters this lifecycle test.
    await viewport.evaluate((node, amount) => { node.scrollTop += amount; },
      Math.ceil(end.y - (viewportBox!.y + viewportBox!.height - 40)));
    sourceBox = await image.boundingBox();
    destinationBox = await destinationSurface.boundingBox();
    viewportBox = await viewport.boundingBox();
    expect(sourceBox && destinationBox && viewportBox).toBeTruthy();
    end = { x: destinationBox!.x + (destination.x + destination.width / 2) * zoom,
      y: destinationBox!.y + (fixture.page.height - destination.y - destination.height / 2) * zoom };
  }
  expect(end.y).toBeGreaterThan(viewportBox!.y);
  expect(end.y).toBeLessThan(viewportBox!.y + viewportBox!.height);
  expect(sourceBox!.y + sourceBox!.height / 2).toBeGreaterThan(viewportBox!.y);
  expect(Math.abs(sourceBox!.height - scenario.sourceBounds.height * zoom),
    'the editable image hitbox must equal the native projected height at gesture zoom')
    .toBeLessThan(0.75);
  // Start at the independent native center so the gesture and P1 fixture use
  // the same geometry; this test deliberately avoids the low-zoom 8px floor.
  const sourcePageBox = await firstSurface.boundingBox();
  expect(sourcePageBox).toBeTruthy();
  const nativeStart = {
    x: sourcePageBox!.x + (scenario.sourceBounds.x + scenario.sourceBounds.width / 2) * zoom,
    y: sourcePageBox!.y + (fixture.page.height - scenario.sourceBounds.y
      - scenario.sourceBounds.height / 2) * zoom,
  };
  expect(nativeStart.y).toBeGreaterThan(viewportBox!.y);
  expect(nativeStart.y).toBeLessThan(viewportBox!.y + viewportBox!.height);
  await installGates(page);
  // This case follows the fallback outline across a real unmount. As in the other cold
  // cross-page tests, do not let an optional sprite replace that outline during the drag.
  await firstSurface.evaluate(surface => {
    (surface as any).pdfDragCompositionLoader = () => null;
  });
  await page.mouse.move(nativeStart.x, nativeStart.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 24 });
  await page.mouse.up();
  await expect.poll(() => gateCount(page, 'commits')).toBeGreaterThan(0);
  const outline = destinationSurface.locator(fallbackOutline);
  await expect(outline).toBeVisible();
  const previousRevision = await revision(page);
  await releaseGate(page, 'commits', 0);
  const committedRevision = await awaitCommittedRevision(page, previousRevision);
  const sourceId = await sourceSheet.getAttribute('data-page-id');
  const destinationId = await destinationSheet.getAttribute('data-page-id');
  expect(sourceId && destinationId).toBeTruthy();
  await page.setViewportSize({ width: 1440, height: 1000 });
  for (let i = 0; i < 36; i++) {
    await destinationSheet.evaluate(node => node.scrollIntoView({ block: 'center' }));
    await page.evaluate(() => new Promise<void>(resolve =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    if (await sourceSheet.locator('.oo-pdf-page-surface').count() === 0) break;
    await clickZoom(page, 'in');
  }
  // The final zoom changes the render range on the next viewport scroll/RAF.
  // Scroll after it, rather than sampling the range computed for the prior zoom.
  await destinationSheet.evaluate(node => node.scrollIntoView({ block: 'center' }));
  await page.evaluate(() => new Promise<void>(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const virtualizationDiagnostic = await page.evaluate(() => {
    const viewport = document.querySelector('.oo-pdf-viewport') as HTMLElement | null;
    return { viewport: viewport ? { rect: viewport.getBoundingClientRect().toJSON(),
      scrollTop: viewport.scrollTop, scrollHeight: viewport.scrollHeight,
      clientHeight: viewport.clientHeight } : null,
    sheets: [...document.querySelectorAll('.oo-pdf-sheet')].map((sheet, index) => ({
      index, pageId: (sheet as HTMLElement).dataset.pageId,
      rect: sheet.getBoundingClientRect().toJSON(),
      surfaceMounted: !!sheet.querySelector('.oo-pdf-page-surface'),
    })) };
  });
  writeFileSync(path.join(artifacts, `${name}-virtualization-before-unmount-assert.json`),
    JSON.stringify(virtualizationDiagnostic, null, 2));
  await expect(sourceSheet.locator('.oo-pdf-page-surface'),
    'source must really be a virtualized placeholder, not merely offscreen').toHaveCount(0);
  await expect(destinationSurface).toBeAttached();
  await expect(outline).toBeVisible();
  await expect.poll(() => heldTilePageIds(page)).toContain(destinationId!);
  // Release only the destination's committed-revision gates, including ones
  // requested after this point; the unmounted source stays gated.
  await releasePageRevisionUntilShown(page, destinationSurface, destinationId!, committedRevision,
    `${name}-destination-r${committedRevision}`);
  await expect(sourceSheet.locator('.oo-pdf-page-surface'),
    'the source must still be unmounted when the destination publishes').toHaveCount(0);
  await expect(outline).toHaveCount(0);
  const zones = { source: scenario.zones.p0.source, target: scenario.zones.p0.target };
  await assertPdfReference(destinationSurface, scenario.references.p1, fixture.page, zones,
    `${name}-destination-after-source-unmount`, scenario.destinationPageNumber || 10);
  await releaseTilesThroughRevision(page, committedRevision);
  await page.evaluate(({ sourceId, committedRevision }) => {
    const state = (window as any).__dragReleaseGateState;
    state.reentryFrames = [] as Array<{ shown: string | null; staleVisible: boolean; sourcePixel: number[] | null;
      oldOrangeInk: boolean }>;
    const tick = () => {
      if (!state.reentryFrames) return;
      const sheet = [...document.querySelectorAll('.oo-pdf-sheet')].find(node =>
        node.getAttribute('data-page-id') === sourceId);
      const surface = sheet?.querySelector('.oo-pdf-page-surface');
      if (surface) {
        let sourcePixel: number[] | null = null;
        const staleVisible = [...surface.querySelectorAll('.oo-pdf-page-canvas,.oo-pdf-page-tile')]
          .some(node => {
            const canvas = node as HTMLCanvasElement;
            const rendered = Number(canvas.dataset.renderRevision);
            if (canvas.classList.contains('oo-pdf-page-canvas') && canvas.width > 0
                && getComputedStyle(canvas).visibility === 'visible') {
              const ctx = canvas.getContext('2d', { willReadFrequently: true });
              if (ctx) sourcePixel = [...ctx.getImageData(Math.round(119 / 460 * canvas.width),
                Math.round(184 / 330 * canvas.height), 1, 1).data];
            }
            // A freshly allocated canvas has a 300x150 backing and reports
            // RGB(0,0,0) but alpha zero. It cannot display old PDF ink.
            return canvas.width > 0 && (!Number.isFinite(rendered) || rendered < committedRevision)
              && getComputedStyle(canvas).visibility === 'visible'
              && !!sourcePixel && sourcePixel[3] > 0;
          });
        const oldOrangeInk = !!sourcePixel && sourcePixel[0] > 120
          && sourcePixel[0] > sourcePixel[1] + 35 && sourcePixel[2] < 105
          && sourcePixel[3] > 0;
        state.reentryFrames.push({ shown: surface.getAttribute('data-shown-revision'),
          staleVisible, sourcePixel, oldOrangeInk });
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, { sourceId, committedRevision });
  await sourceSheet.scrollIntoViewIfNeeded();
  const remountedSource = sourceSheet.locator('.oo-pdf-page-surface');
  await expect(remountedSource).toBeAttached();
  await expect(remountedSource).toHaveAttribute('data-shown-revision', String(committedRevision),
    { timeout: 30_000 });
  const reentryFrames = await page.evaluate(() => (window as any).__dragReleaseGateState.reentryFrames);
  writeFileSync(path.join(artifacts, `${name}-remount-frames.json`), JSON.stringify(reentryFrames, null, 2));
  expect(reentryFrames.every((frame: { staleVisible: boolean }) => !frame.staleVisible),
    'remounted source must never show a stale P0 raster').toBe(true);
  expect(reentryFrames.every((frame: { oldOrangeInk: boolean }) => !frame.oldOrangeInk),
    'remounted source must never flash the orange P0 image').toBe(true);
  await assertPdfReference(remountedSource, scenario.references.p1, fixture.page, zones,
    `${name}-source-after-remount`, 1);
});

test('backdrop-dependent path holds an honest outline with original blended source until paint', async ({ page }) => {
  const name = 'multiply-blend-outline', scenario = fixture.cases[name];
  const surface = await openCase(page, name);
  const target = await targetFor(page, surface, { ...scenario, targetKind: 'native-path' });
  await target.focus();
  await expect(target).toHaveAttribute('aria-pressed', 'true');
  const sourceBox = await target.boundingBox(); expect(sourceBox).toBeTruthy();
  await installGates(page);
  await performDrag(page, surface, target, fixture.phases.p1, fixture.page, false);
  await expect.poll(() => gateCount(page, 'commits')).toBeGreaterThan(0);
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfDragPreview?.reason || ''))
    .toMatch(/backdrop-dependent|unproven-upper-paint/);
  await expect(page.locator(overlay)).toHaveCount(0);
  await assertFallbackOutlineAt(page, surface, sourceBox!, fixture.page, fixture.phases.p1);
  await startOverlayMonitor(page, fallbackOutline);
  writeFileSync(path.join(artifacts, `${name}-held-outline.png`), await artworkScreenshot(surface, name));
  await assertPdfReference(surface, scenario.references.p0, fixture.page,
    scenario.zones.p1, `${name}-held-original-p0`, 1, true);
  await releaseGate(page, 'commits', 0);
  await expect.poll(() => gateCount(page, 'tiles')).toBeGreaterThan(0);
  await expect(page.locator(fallbackOutline)).toBeVisible();
  await assertPdfReference(surface, scenario.references.p0, fixture.page,
    scenario.zones.p1, `${name}-held-tile-original-p0`, 1, true);
  await assertNoHeldFrameGap(page);
  await releaseAllTiles(page);
  await expect(page.locator(fallbackOutline)).toHaveCount(0);
  await assertReference(page, surface, name, 'p1');
});

test('mid-drag pan keeps the held image outline consistent with committed geometry', async ({ page }) => {
  const name = 'image-over-raster', scenario = fixture.cases[name];
  await page.setViewportSize({ width: 900, height: 800 });
  const surface = await openCase(page, name);
  const image = await targetFor(page, surface, scenario);
  const viewport = page.locator('.oo-pdf-viewport');
  const targetBounds = { ...scenario.sourceBounds,
    x: scenario.sourceBounds.x + fixture.phases.p2.x,
    y: scenario.sourceBounds.y + fixture.phases.p2.y };
  let zoomSteps = 0, outsidePreparedViewport = false;
  for (; zoomSteps < 16; zoomSteps++) {
    await clickZoom(page, 'in');
    await image.scrollIntoViewIfNeeded();
    const sheet = await surface.boundingBox(), viewportBox = await viewport.boundingBox();
    expect(sheet && viewportBox).toBeTruthy();
    const scale = sheet!.width / fixture.page.width;
    const cropRight = (viewportBox!.x + viewportBox!.width - sheet!.x) / scale;
    if (targetBounds.x > cropRight + 5) { outsidePreparedViewport = true; break; }
  }
  expect(outsidePreparedViewport, 'destination must lie outside the first prepared crop').toBe(true);
  const sourceBox = await image.boundingBox(), sheetBefore = await surface.boundingBox();
  expect(sourceBox && sheetBefore).toBeTruthy();
  const zoom = sheetBefore!.width / fixture.page.width;
  await installGates(page);
  await page.mouse.move(sourceBox!.x + sourceBox!.width / 2, sourceBox!.y + sourceBox!.height / 2);
  await page.mouse.down();
  const viewportBeforePan = await viewport.boundingBox();
  expect(viewportBeforePan).toBeTruthy();
  const targetCenterBeforePan = sheetBefore!.x + (targetBounds.x + targetBounds.width / 2) * zoom;
  const viewportCenter = viewportBeforePan!.x + viewportBeforePan!.width / 2;
  await viewport.evaluate((node, dx) => { node.scrollLeft += dx; },
    Math.round(targetCenterBeforePan - viewportCenter));
  const sheetAfterPan = await surface.boundingBox();
  expect(sheetAfterPan).toBeTruthy();
  const end = { x: sheetAfterPan!.x + (targetBounds.x + targetBounds.width / 2) * zoom,
    y: sheetAfterPan!.y + (fixture.page.height - targetBounds.y - targetBounds.height / 2) * zoom };
  const pannedViewport = await viewport.boundingBox(); expect(pannedViewport).toBeTruthy();
  expect(end.x).toBeGreaterThan(pannedViewport!.x + 5);
  expect(end.x).toBeLessThan(pannedViewport!.x + pannedViewport!.width - 5);
  await page.mouse.move(end.x, end.y, { steps: 12 });
  await page.mouse.up();
  await expect.poll(() => gateCount(page, 'commits')).toBeGreaterThan(0);
  const outline = surface.locator(fallbackOutline);
  await expect(outline).toBeVisible();
  const outlinedTarget = await pdfBounds(surface, outline, fixture.page);
  const heldSheet = await surface.boundingBox(), heldViewport = await viewport.boundingBox();
  expect(heldSheet && heldViewport).toBeTruthy();
  const heldClip = { page,
    x: Math.ceil(Math.max(heldSheet!.x, heldViewport!.x)),
    y: Math.ceil(Math.max(heldSheet!.y, heldViewport!.y)),
    width: Math.floor(Math.min(heldSheet!.x + heldSheet!.width,
      heldViewport!.x + heldViewport!.width)) - Math.ceil(Math.max(heldSheet!.x, heldViewport!.x)),
    height: Math.floor(Math.min(heldSheet!.y + heldSheet!.height,
      heldViewport!.y + heldViewport!.height)) - Math.ceil(Math.max(heldSheet!.y, heldViewport!.y)) };
  writeFileSync(path.join(artifacts, `${name}-crop-edge-held-outline.png`),
    await artworkScreenshot(surface, name, false, heldClip));
  await assertVisiblePdfReference(page, surface, fixture.cases['image-over-raster-empty'].references.p0,
    `${name}-crop-edge-held-source-cleanup`, true);
  await releaseGate(page, 'commits', 0);
  await expect.poll(() => gateCount(page, 'tiles')).toBeGreaterThan(0);
  await expect(outline).toBeVisible();
  await assertVisiblePdfReference(page, surface, fixture.cases['image-over-raster-empty'].references.p0,
    `${name}-crop-edge-held-tile-source-cleanup`, true);
  await releaseAllTiles(page);
  await expect(outline).toHaveCount(0);
  for (let i = 0; i <= zoomSteps; i++) await clickZoom(page, 'out');
  const committedTarget = await pdfBounds(surface, image, fixture.page);
  expect(Math.abs(committedTarget.x - outlinedTarget.x)).toBeLessThan(3);
  expect(Math.abs(committedTarget.y - outlinedTarget.y)).toBeLessThan(3);
  const committed = await exportedPdf(page, `${name}-mid-drag-pan-committed`);
  const committedPixels = await reopenedPdfPixels(page, committed, `${name}-mid-drag-pan-p1`);
  const targetX = Math.max(0, Math.min(fixture.page.width - 20, outlinedTarget.x - 10));
  const targetY = Math.max(0, Math.min(fixture.page.height - 20, outlinedTarget.y - 10));
  const targetZone = { x: targetX, y: targetY,
    width: Math.min(120, fixture.page.width - targetX),
    height: Math.min(90, fixture.page.height - targetY) };
  await assertSameEngineReference(page, surface, committedPixels, fixture.page,
    { source: scenario.zones.p0.source, target: targetZone }, `${name}-mid-drag-pan-painted`);
});

test('image crop exit without viewport motion keeps proven source cleanup and target outline', async ({ page }) => {
  const name = 'image-over-raster', scenario = fixture.cases[name];
  await page.setViewportSize({ width: 900, height: 800 });
  const surface = await openCase(page, name);
  const originalRenderScale = await surface.locator('canvas.oo-pdf-page-canvas')
    .getAttribute('data-render-scale');
  expect(originalRenderScale).toBeTruthy();
  const image = await targetFor(page, surface, scenario);
  const viewport = page.locator('.oo-pdf-viewport');
  for (let i = 0; i < 12 && (await surface.boundingBox())!.width < fixture.page.width * 2.4; i++) {
    await clickZoom(page, 'in');
  }
  await image.scrollIntoViewIfNeeded();
  await image.click();
  await image.scrollIntoViewIfNeeded();
  let sourceBox = await image.boundingBox(), viewportBox = await viewport.boundingBox();
  expect(sourceBox && viewportBox).toBeTruthy();
  await viewport.evaluate((node, offset) => { node.scrollLeft += offset; },
    Math.round(sourceBox!.x - viewportBox!.x - 80));
  sourceBox = await image.boundingBox();
  viewportBox = await viewport.boundingBox();
  const sheet = await surface.boundingBox();
  expect(sourceBox && viewportBox && sheet).toBeTruthy();
  const scale = sheet!.width / fixture.page.width;
  const start = { x: sourceBox!.x + sourceBox!.width / 2,
    y: sourceBox!.y + sourceBox!.height / 2 };
  const end = { x: viewportBox!.x + viewportBox!.width - 20, y: start.y };
  const delta = { x: (end.x - start.x) / scale, y: 0 };
  const cropRight = (viewportBox!.x + viewportBox!.width - sheet!.x) / scale;
  const targetRight = scenario.sourceBounds.x + delta.x + scenario.sourceBounds.width;
  expect(start.x).toBeGreaterThan(viewportBox!.x + 50);
  expect(targetRight, 'target edge must leave the prepared visible crop').toBeGreaterThan(cropRight + 8);
  expect(targetRight, 'target remains on the PDF page').toBeLessThan(fixture.page.width - 2);
  // Page.screenshot with a fixed viewport intersection never scrolls the
  // oversized surface. Locator.screenshot would move the camera mid-gesture.
  const visibleClip = await visibleArtworkClip(page, surface);
  const beforePixels = await artworkScreenshot(surface, `${name}-crop-exit-p0`, true, visibleClip);
  const scrollBefore = await viewport.evaluate(node => ({ left: node.scrollLeft, top: node.scrollTop }));
  // The first 10px move can only show the native raster overlay once the
  // selected image's own preparation is ready at the final (scrolled) view.
  await expect(image).toHaveAttribute('aria-pressed', 'true');
  const imageSourceId = await image.getAttribute('data-source-id');
  expect(imageSourceId).toBeTruthy();
  const cropExitDiagnostic = async (stage: string) => {
    const state = await page.evaluate(() => ({
      preview: (window as any).__fernworkPdfDragPreview || null,
      admissions: ((window as any).__fernworkPdfDragAdmissionEvents || []).slice(-12),
      selected: [...document.querySelectorAll<HTMLElement>('.oo-pdf-imagebox.is-selected,.oo-pdf-native-object.is-selected')]
        .map(node => ({ sourceId: node.dataset.sourceId || '', rect: node.getBoundingClientRect().toJSON() })),
      overlays: document.querySelectorAll('.oo-pdf-drag-composition').length,
      session: { status: (window as any).__fernworkPdfSession?.status,
        revision: (window as any).__fernworkPdfSession?.revision },
    }));
    writeFileSync(path.join(artifacts, `${name}-crop-exit-${stage}-diagnostic.json`),
      JSON.stringify({ imageSourceId, start, end, state }, null, 2));
  };
  try {
    await expect.poll(() => page.evaluate(sourceId => {
      const preview = (window as any).__fernworkPdfDragPreview;
      return preview?.sourceId === sourceId && preview.previewKind === 'raster' &&
        preview.ready === true && typeof preview.jobId === 'string' && preview.jobId.length > 0;
    }, imageSourceId), { timeout: 30_000 }).toBe(true);
  } catch (error) {
    await cropExitDiagnostic('not-ready');
    throw error;
  }
  await installGates(page);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 10, start.y, { steps: 4 });
  try {
    await expect(surface.locator(overlay)).toBeVisible({ timeout: 20_000 });
  } catch (error) {
    await cropExitDiagnostic('missing-overlay');
    throw error;
  }
  await page.mouse.move(end.x, end.y, { steps: 12 });
  await expect(surface.locator(fallbackOutline)).toBeVisible();
  await page.mouse.up();
  await expect.poll(() => gateCount(page, 'commits')).toBeGreaterThan(0);
  const scrollAfter = await viewport.evaluate(node => ({ left: node.scrollLeft, top: node.scrollTop }));
  expect(scrollAfter).toEqual(scrollBefore);
  const outline = surface.locator(fallbackOutline);
  const outlinedTarget = await pdfBounds(surface, outline, fixture.page);
  expect(Math.abs(outlinedTarget.x - scenario.sourceBounds.x - delta.x)).toBeLessThan(4);
  await startOverlayMonitor(page, overlay);
  writeFileSync(path.join(artifacts, `${name}-no-pan-crop-exit-held-outline.png`),
    await artworkScreenshot(surface, name, false, visibleClip));
  const zones = { source: scenario.zones.p0.source,
    target: expand(outlinedTarget, 8, fixture.page) };
  const heldVisible = await visiblePdfPair(page, surface,
    fixture.cases['image-over-raster-empty'].references.p0,
    `${name}-no-pan-crop-exit-held-source-cleanup`, true);
  assertVisibleSourceZone(heldVisible.actual, heldVisible.expected, heldVisible.clip,
    scenario.zones.p0.source);
  await releaseGate(page, 'commits', 0);
  await expect.poll(() => gateCount(page, 'tiles')).toBeGreaterThan(0);
  await expect(outline).toBeVisible();
  const tileVisible = await visiblePdfPair(page, surface,
    fixture.cases['image-over-raster-empty'].references.p0,
    `${name}-no-pan-crop-exit-tile-source-cleanup`, true);
  assertVisibleSourceZone(tileVisible.actual, tileVisible.expected, tileVisible.clip,
    scenario.zones.p0.source);
  await assertNoHeldFrameGap(page);
  await releaseAllTiles(page);
  await expect(outline).toHaveCount(0);
  await waitPaintedRevision(page);
  const paintedAtGestureZoom = await artworkScreenshot(surface, name, true, visibleClip);
  const cropPage = { width: visibleClip.width / visibleClip.sheet.width * fixture.page.width,
    height: visibleClip.height / visibleClip.sheet.height * fixture.page.height };
  const negative = compareCompositionPng({ actual: paintedAtGestureZoom, expected: beforePixels,
    page: cropPage,
    regions: [{ name: 'source', bounds: { x: 0, y: 0,
      width: cropPage.width / 2, height: cropPage.height } },
    { name: 'target', bounds: { x: cropPage.width / 2, y: 0,
      width: cropPage.width / 2, height: cropPage.height } }],
    channelTolerance: 8, neighborhoodRadius: 0 });
  expect(negative.pass, 'unchanged P0 must fail the committed target/source comparison').toBe(false);
  // The reopened native reference starts at the PDF's 100% CSS scale. Return
  // the edited page to that same scale before an 8/0 same-engine comparison;
  // comparing 170% against 100% would count resampled photo edges as defects.
  for (let i = 0; i < 24 && (await surface.boundingBox())!.width > fixture.page.width + 2; i++) {
    await clickZoom(page, 'out');
  }
  expect(Math.abs((await surface.boundingBox())!.width - fixture.page.width),
    'committed and reopened PDFium captures must use the same CSS page scale').toBeLessThan(2);
  await expect(surface.locator('canvas.oo-pdf-page-canvas'))
    .toHaveAttribute('data-render-scale', originalRenderScale!);
  await waitPaintedRevision(page);
  await surface.scrollIntoViewIfNeeded();
  const committedTarget = await pdfBounds(surface, image, fixture.page);
  expect(Math.abs(committedTarget.x - outlinedTarget.x)).toBeLessThan(3);
  const committed = await exportedPdf(page, `${name}-no-pan-crop-exit-committed`);
  // Policy B permits the proven sprite inside the prepared crop while the
  // whole destination is outlined. Its visible slice must match the actual
  // native commit, not the empty-background PDF used for source cleanup.
  const heldPrefix = path.join(artifacts, `${name}-held-vs-native-visible-${++screenshotSerial}`);
  const heldClip = heldVisible.clip;
  execFileSync('pdftoppm', ['-f', '1', '-l', '1', '-singlefile',
    '-scale-to-x', String(Math.round(heldClip.sheet.width)),
    '-scale-to-y', String(Math.round(heldClip.sheet.height)),
    '-x', String(Math.round(heldClip.x - heldClip.sheet.x)),
    '-y', String(Math.round(heldClip.y - heldClip.sheet.y)),
    '-W', String(heldClip.width), '-H', String(heldClip.height), '-png', committed, heldPrefix]);
  const committedVisible = readFileSync(`${heldPrefix}.png`);
  writeFileSync(`${heldPrefix}-actual.png`, heldVisible.actual);
  const heldCropPage = { width: heldClip.width / heldClip.sheet.width * fixture.page.width,
    height: heldClip.height / heldClip.sheet.height * fixture.page.height };
  assertCompositionPngMatches({ actual: heldVisible.actual, expected: committedVisible,
    page: heldCropPage,
    regions: [{ name: 'source', bounds: { x: 0, y: 0,
      width: heldCropPage.width / 2, height: heldCropPage.height } },
    { name: 'target', bounds: { x: heldCropPage.width / 2, y: 0,
      width: heldCropPage.width / 2, height: heldCropPage.height } }],
    channelTolerance: 42, neighborhoodRadius: 1 });
  const committedPixels = await reopenedPdfPixels(page, committed, `${name}-no-pan-crop-exit-p1`);
  await assertSameEngineReference(page, surface, committedPixels, fixture.page, zones,
    `${name}-no-pan-crop-exit-painted`);
});

test('the selected image preview recovers after a visible tile cancels its reused job', async ({ page }) => {
  await page.addInitScript(() => { (window as any).__fernworkPdfDebug = true; });
  const name = 'image-over-raster';
  const surface = await openCase(page, name);
  const image = await targetFor(page, surface, fixture.cases[name]);
  const sourceId = await image.getAttribute('data-source-id');
  expect(sourceId).toBeTruthy();
  // Let a real visible tile preempt the first job. Deliver the cancellation only after the
  // selection has asked for the same image and found that job still in progress.
  await surface.evaluate(node => {
    const engine = (node as any).pdfReleaseRuntime.engine;
    const pageId = node.closest('.oo-pdf-sheet')!.getAttribute('data-page-id');
    const render = engine.renderDragComposition.bind(engine);
    const gate = (window as any).__previewGate = {} as any;
    const release = new Promise<void>(resolve => { gate.release = resolve; });
    engine.renderDragComposition = async (payload: any) => {
      engine.renderDragComposition = render;
      gate.jobId = payload.jobId;
      const preview = render(payload);
      await Promise.resolve();
      const tile = engine.render({ pageId, pageIndex: payload.pageIndex, scale: 1,
        tile: { x: 0, y: 0, width: 4, height: 4 }, jobId: 'visible-during-preparation' });
      try {
        return await preview;
      } catch (error: any) {
        await tile;
        gate.cancelled = error.code === 'render-cancelled' || error.name === 'AbortError';
        await release;
        throw error;
      }
    };
  });
  await image.click();
  await expect(image).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => page.evaluate(() => {
    const gate = (window as any).__previewGate;
    return gate.cancelled && (window as any).__fernworkPdfDragAdmissionEvents.some((event: any) =>
      event.jobId === gate.jobId && event.caller === 'selection-prewarm' && event.reason === 'reused-existing');
  })).toBe(true);
  await page.evaluate(() => (window as any).__previewGate.release());
  await expect.poll(() => page.evaluate(id => {
    const preview = (window as any).__fernworkPdfDragPreview;
    return preview?.sourceId === id && preview.ready && preview.previewKind === 'raster' &&
      preview.jobId !== (window as any).__previewGate.jobId;
  }, sourceId)).toBe(true);
});

test('click-select prewarm survives the tap and starts the next text drag as native raster', async ({ page }) => {
  await page.addInitScript(() => {
    (window as any).__dragCompositionPosts = 0;
    const original = (Worker.prototype as any).postMessage;
    (Worker.prototype as any).postMessage = function(this: Worker, ...args: any[]) {
      if (args[0]?.type === 'renderDragComposition') (window as any).__dragCompositionPosts++;
      return original.apply(this, args);
    };
  });
  const name = 'text-over-raster';
  const surface = await openCase(page, name);
  const target = await targetFor(page, surface, fixture.cases[name]);
  await target.click();
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfDragPreview?.previewKind),
    { timeout: 30_000 }).toBe('raster');
  const preparation = await page.evaluate(() => ({
    posts: Number((window as any).__dragCompositionPosts || 0),
    jobId: String((window as any).__fernworkPdfDragPreview?.jobId || ''),
    ready: (window as any).__fernworkPdfDragPreview?.ready,
  }));
  expect(preparation.posts).toBeGreaterThan(0);
  expect(preparation.jobId).not.toBe('');
  if (preparation.ready !== undefined) {
    await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfDragPreview?.ready),
      { timeout: 20_000 }).toBe(true);
  }
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await installGates(page);
  await dragBy(page, surface, target, fixture.phases.p1);
  await expect(page.locator(overlay)).toHaveAttribute('data-target-kind', 'text');
  expect(await page.evaluate(() => Number((window as any).__dragCompositionPosts || 0)),
    'drag must reuse the clicked object\'s prepared raster, without another worker render').toBe(preparation.posts);
  expect(await page.evaluate(() => String((window as any).__fernworkPdfDragPreview?.jobId || ''))).toBe(preparation.jobId);
  await assertReference(page, surface, name, 'p1');
  await releaseGate(page, 'commits', 0);
  await expect.poll(() => gateCount(page, 'tiles')).toBeGreaterThan(0);
  await assertReference(page, surface, name, 'p1');
  await releaseAllTiles(page);
  await expect(page.locator(overlay)).toHaveCount(0);
  await assertReference(page, surface, name, 'p1');
});

test('rejected commit restores P0 without a moved ghost', async ({ page }) => {
  const name = 'text-over-raster';
  const surface = await openCase(page, name);
  const target = await targetFor(page, surface, fixture.cases[name]);
  await installGates(page);
  await dragBy(page, surface, target, fixture.phases.p1);
  await assertReference(page, surface, name, 'p1');
  await assertNoHeldFrameGap(page);
  await releaseGate(page, 'commits', 0, true);
  await expect(page.locator(overlay)).toHaveCount(0);
  await assertReference(page, surface, name, 'p0');
});

test('second drag of the same object supersedes before the first commit acknowledgement', async ({ page }) => {
  const name = 'text-over-raster';
  const warnings = recordPdfWarnings(page);
  const surface = await openCase(page, name);
  const target = await targetFor(page, surface, fixture.cases[name]);
  await installGates(page);
  await dragBy(page, surface, target, fixture.phases.p1);
  await assertReference(page, surface, name, 'p1');
  await expect(page.locator(overlay)).toBeVisible();
  const secondDelta = { x: fixture.phases.p2.x - fixture.phases.p1.x,
    y: fixture.phases.p2.y - fixture.phases.p1.y };
  await dragBy(page, surface, target, secondDelta);
  await assertReference(page, surface, name, 'p2');
  await assertNoHeldFrameGap(page);
  await releaseGate(page, 'commits', 0);
  await expect.poll(() => gateCount(page, 'commits')).toBe(2);
  await assertReference(page, surface, name, 'p2');
  await releaseGate(page, 'commits', 1);
  await releaseAllTiles(page);
  await expectOrDump(page, `${name}-second-drag-overlay-stays`, warnings,
    () => expect(page.locator(overlay)).toHaveCount(0));
  await assertReference(page, surface, name, 'p2');
});

test('second drag supersedes an acknowledged first commit while its tile is still held', { tag: '@critical' }, async ({ page }) => {
  const name = 'text-over-raster';
  const surface = await openCase(page, name);
  const target = await targetFor(page, surface, fixture.cases[name]);
  await installGates(page);
  await dragBy(page, surface, target, fixture.phases.p1);
  await releaseGate(page, 'commits', 0);
  await expect.poll(() => gateCount(page, 'tiles')).toBeGreaterThan(0);
  await assertReference(page, surface, name, 'p1');
  const secondDelta = { x: fixture.phases.p2.x - fixture.phases.p1.x,
    y: fixture.phases.p2.y - fixture.phases.p1.y };
  await dragBy(page, surface, target, secondDelta);
  await assertReference(page, surface, name, 'p2');
  await releaseGate(page, 'commits', 1);
  await expect.poll(() => tileRevisionCount(page)).toBeGreaterThanOrEqual(2);
  await assertReference(page, surface, name, 'p2');
  await releaseAllTiles(page);
  await expect(page.locator(overlay)).toHaveCount(0);
  await assertReference(page, surface, name, 'p2');
});

test('Escape from a successor drag returns to the first unpainted P1 hold', async ({ page }) => {
  const name = 'text-over-raster';
  const surface = await openCase(page, name);
  const target = await targetFor(page, surface, fixture.cases[name]);
  await installGates(page);
  await dragBy(page, surface, target, fixture.phases.p1);
  await releaseGate(page, 'commits', 0);
  await expect.poll(() => gateCount(page, 'tiles')).toBeGreaterThan(0);
  await assertReference(page, surface, name, 'p1');
  const firstHeldPixels = await artworkScreenshot(surface, name);
  writeFileSync(path.join(artifacts, 'escape-first-p1-held.png'), firstHeldPixels);
  const secondDelta = { x: fixture.phases.p2.x - fixture.phases.p1.x,
    y: fixture.phases.p2.y - fixture.phases.p1.y };
  await beginDrag(page, surface, target, secondDelta);
  await assertReference(page, surface, name, 'p2');
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(page.locator(overlay)).toBeVisible();
  await expect.poll(() => gateCount(page, 'commits')).toBe(1);
  const restoredPixels = await artworkScreenshot(surface, name);
  writeFileSync(path.join(artifacts, 'escape-restored-p1-held.png'), restoredPixels);
  assertCompositionPngMatches({ actual: restoredPixels, expected: firstHeldPixels,
    page: fixture.page, regions: [{ name: 'source', bounds: fixture.cases[name].zones.p1.source },
      { name: 'target', bounds: fixture.cases[name].zones.p1.target }],
    channelTolerance: 8, neighborhoodRadius: 0 });
  await assertReference(page, surface, name, 'p1');
  await releaseAllTiles(page);
  await expect(page.locator(overlay)).toHaveCount(0);
  await assertReference(page, surface, name, 'p1');
});

test('pointercancel of a successor restores the first pending P1 hold', async ({ page }) => {
  const name = 'text-over-raster';
  const surface = await openCase(page, name);
  const target = await targetFor(page, surface, fixture.cases[name]);
  await installGates(page);
  await dragBy(page, surface, target, fixture.phases.p1);
  const secondDelta = { x: fixture.phases.p2.x - fixture.phases.p1.x,
    y: fixture.phases.p2.y - fixture.phases.p1.y };
  await beginDrag(page, surface, target, secondDelta);
  await assertReference(page, surface, name, 'p2');
  await target.dispatchEvent('pointercancel', { pointerId: 1, pointerType: 'mouse', isPrimary: true, bubbles: true });
  await page.mouse.up();
  await expect(page.locator(overlay)).toBeVisible();
  await expect.poll(() => gateCount(page, 'commits')).toBe(1);
  await assertReference(page, surface, name, 'p1');
  await releaseGate(page, 'commits', 0);
  await expect.poll(() => gateCount(page, 'tiles')).toBeGreaterThan(0);
  await assertReference(page, surface, name, 'p1');
  await releaseAllTiles(page);
  await expect(page.locator(overlay)).toHaveCount(0);
  await assertReference(page, surface, name, 'p1');
});

// An orphaned drag: pressed and moved, its release never arrives (the window lost focus, or the press came with another
// pointer id than the next one). The focus loss or the next press ends it: no picture of it stays on the page, the next
// drag commits, Undo gives the original page, and the editor never waits for its pointer (it hung with pointer id 7).
for (const [orphanPointerId, ending] of [[1, 'next press'], [1, 'focus loss'], [7, 'next press']] as const) {
  test(`orphaned drag (pointer ${orphanPointerId}, ended by the ${ending}) leaves no picture and never blocks the editor`, async ({ page }) => {
    const name = 'text-over-raster';
    const surface = await openCase(page, name);
    const target = await targetFor(page, surface, fixture.cases[name]);
    const sheet = (await surface.boundingBox())!, box = (await target.boundingBox())!;
    const zoom = sheet.width / fixture.page.width;
    const start = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await target.evaluate(async (element, { id, start, delta }) => {
      const send = (type: string, x: number, y: number, buttons: number) => element.dispatchEvent(new PointerEvent(type, {
        bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, button: 0, buttons,
        pointerId: id, pointerType: 'mouse', isPrimary: true }));
      send('pointerdown', start.x, start.y, 1);
      for (let i = 1; i <= 8; i++) {
        await new Promise(resolve => requestAnimationFrame(resolve));
        send('pointermove', start.x + delta.x * i / 8, start.y + delta.y * i / 8, 1);
      }
    }, { id: orphanPointerId, start, delta: { x: fixture.phases.p1.x * zoom, y: -fixture.phases.p1.y * zoom } });
    await expect(page.locator(overlay).last()).toBeVisible({ timeout: 20_000 });
    if (ending === 'focus loss') {
      await page.evaluate(() => window.dispatchEvent(new FocusEvent('blur')));
      await expect(page.locator(overlay)).toHaveCount(0);
    }
    // The next drag grabs the line where it shows and takes it to P2.
    const now = (await target.boundingBox())!;
    const before = await revision(page);
    await page.mouse.move(now.x + now.width / 2, now.y + now.height / 2);
    await page.mouse.down();
    await page.mouse.move(start.x + fixture.phases.p2.x * zoom, start.y - fixture.phases.p2.y * zoom, { steps: 8 });
    await page.mouse.up();
    await waitRevision(page, before);
    await expect(page.locator(overlay)).toHaveCount(0, { timeout: 30_000 });
    await expect.poll(() => page.evaluate(() => [...document.querySelectorAll('.oo-pdf-page-surface')]
      .reduce((count, node) => count + Number((node as any).pdfActiveDragPointers?.size || 0), 0)),
    { message: 'no pointer of the orphaned drag is left open' }).toBe(0);
    await assertReference(page, surface, name, 'p2');
    const undo = page.getByRole('button', { name: 'Undo', exact: true });
    await expect(undo).toBeEnabled({ timeout: 10_000 });
    const undoBefore = await revision(page);
    await undo.click();
    await waitRevision(page, undoBefore);
    await expect(page.locator(overlay)).toHaveCount(0, { timeout: 30_000 });
    await expect(undo).toBeDisabled({ timeout: 10_000 });
    await assertReference(page, surface, name, 'p0');
  });
}

test('rejected first commit cannot dismiss the newer same-object P2 hold', async ({ page }) => {
  const name = 'text-over-raster';
  const surface = await openCase(page, name);
  const target = await targetFor(page, surface, fixture.cases[name]);
  await installGates(page);
  await dragBy(page, surface, target, fixture.phases.p1);
  const secondDelta = { x: fixture.phases.p2.x - fixture.phases.p1.x,
    y: fixture.phases.p2.y - fixture.phases.p1.y };
  await dragBy(page, surface, target, secondDelta);
  await assertReference(page, surface, name, 'p2');
  await releaseGate(page, 'commits', 0, true);
  await expect.poll(() => gateCount(page, 'commits')).toBe(2);
  await expect(page.locator(overlay)).toBeVisible();
  await assertReference(page, surface, name, 'p2');
  await releaseGate(page, 'commits', 1);
  await expect.poll(() => gateCount(page, 'tiles')).toBeGreaterThan(0);
  await releaseAllTiles(page);
  await expect(page.locator(overlay)).toHaveCount(0);
  await assertReference(page, surface, name, 'p2');
});

test('selecting another object does not dismiss the first held release', async ({ page }) => {
  const name = 'text-over-raster';
  const surface = await openCase(page, name);
  const target = await targetFor(page, surface, fixture.cases[name]);
  await installGates(page);
  await dragBy(page, surface, target, fixture.phases.p1);
  await expect(page.locator(overlay)).toBeVisible();
  const photo = page.locator('.oo-pdf-imagebox').first();
  await expect(photo).toBeAttached();
  const surfaceBox = await surface.boundingBox();
  expect(surfaceBox).toBeTruthy();
  // Click the photo far from both text positions while the first commit is held.
  await page.mouse.click(surfaceBox!.x + 0.82 * surfaceBox!.width,
    surfaceBox!.y + 0.25 * surfaceBox!.height);
  await expect(page.locator(overlay)).toBeVisible();
  await assertReference(page, surface, name, 'p1');
  await assertNoHeldFrameGap(page);
  await releaseGate(page, 'commits', 0);
  await expect.poll(() => gateCount(page, 'tiles')).toBeGreaterThan(0);
  await assertReference(page, surface, name, 'p1');
  await releaseAllTiles(page);
  await expect(page.locator(overlay)).toHaveCount(0);
  await assertReference(page, surface, name, 'p1');
});

test('zoom during a held text release preserves P1 visual truth', async ({ page }) => {
  // Was knownDefect (test.fail) for PDF-F26 until 27.11.: the cloud renderer passed the strict comparison, so the
  // "known failure" turned red there in every landing run (28 of 28 since 20.11., as timeouts while saving the trace).
  const name = 'text-over-raster';
  const surface = await openCase(page, name);
  const target = await targetFor(page, surface, fixture.cases[name]);
  await installGates(page);
  await dragBy(page, surface, target, fixture.phases.p1);
  await releaseGate(page, 'commits', 0);
  await expect.poll(() => gateCount(page, 'tiles')).toBeGreaterThan(0);
  await assertReference(page, surface, name, 'p1');
  await clickZoom(page, 'in');
  await expect(surface).toBeVisible();
  await assertScaledHeldReference(surface, name, 'p1');
  await releaseAllTiles(page);
  await assertReference(page, surface, name, 'p1');
});

async function assertFallbackOutlineAt(page: Page, surface: Locator, sourceBox: { x: number; y: number; width: number; height: number },
  pageSize: { width: number; height: number }, delta: { x: number; y: number }) {
  const outline = page.locator(fallbackOutline);
  await expect(outline).toBeVisible();
  const frame = await outline.boundingBox(), sheet = await surface.boundingBox();
  expect(frame && sheet).toBeTruthy();
  const scale = sheet!.width / pageSize.width;
  const intendedX = sourceBox.x + sourceBox.width / 2 + delta.x * scale;
  const intendedY = sourceBox.y + sourceBox.height / 2 - delta.y * scale;
  expect(Math.abs(frame!.x + frame!.width / 2 - intendedX), 'fallback outline X follows the drop').toBeLessThan(12);
  expect(Math.abs(frame!.y + frame!.height / 2 - intendedY), 'fallback outline Y follows the drop').toBeLessThan(12);
}

test('native text and image multiselection holds honest P1 outline over original P0 paint', async ({ page }) => {
  const name = 'multi-text-image-over-raster';
  const surface = await openCase(page, name);
  const text = page.locator('.oo-pdf-textbox[data-source-text*="MOVE TEXT"]').first();
  await expect(text).toBeVisible();
  const image = await targetFor(page, surface, {
    ...fixture.cases[name], targetKind: 'native-image',
    sourceBounds: { x: 72, y: 78, width: 94, height: 61 },
  });
  await text.click();
  await image.click({ modifiers: ['Shift'] });
  const selection = page.locator('.oo-pdf-multi-selection');
  await expect(selection).toBeVisible();
  const sourceBox = await selection.boundingBox();
  expect(sourceBox).toBeTruthy();
  const beforePixels = await artworkScreenshot(surface, `${name}-before`);
  const zones = fixture.cases[name].zones.p1;
  await installGates(page);
  await dragBy(page, surface, selection, fixture.phases.p1, fixture.page, false);
  await expect.poll(() => gateCount(page, 'commits')).toBeGreaterThan(0);
  await assertFallbackOutlineAt(page, surface, sourceBox!, fixture.page, fixture.phases.p1);
  await startOverlayMonitor(page, fallbackOutline);
  writeFileSync(path.join(artifacts, `${name}-held-outline.png`), await artworkScreenshot(surface, name));
  await assertSameEngineReference(page, surface, beforePixels, fixture.page, zones, `${name}-held-original-p0`, true);
  await assertNoHeldFrameGap(page);
  await releaseGate(page, 'commits', 0);
  await expect.poll(() => gateCount(page, 'tiles')).toBeGreaterThan(0);
  await expect(page.locator(fallbackOutline)).toBeVisible();
  await assertSameEngineReference(page, surface, beforePixels, fixture.page, zones, `${name}-held-tile-original-p0`, true);
  await assertNoHeldFrameGap(page);
  await releaseAllTiles(page);
  await expect(page.locator(fallbackOutline)).toHaveCount(0);
  await assertReference(page, surface, name, 'p1');
});

test('Undo during a held mixed-group move restores P0 without translated draft ghosts', async ({ page }) => {
  const name = 'multi-text-image-over-raster';
  const surface = await openCase(page, name);
  const text = page.locator('.oo-pdf-textbox[data-source-text*="MOVE TEXT"]').first();
  const image = await targetFor(page, surface, { ...fixture.cases[name], targetKind: 'native-image',
    sourceBounds: { x: 72, y: 78, width: 94, height: 61 } });
  await text.click();
  await image.click({ modifiers: ['Shift'] });
  const selection = page.locator('.oo-pdf-multi-selection');
  await expect(selection).toBeVisible();
  await installGates(page);
  await dragBy(page, surface, selection, fixture.phases.p1, fixture.page, false);
  await expect.poll(() => gateCount(page, 'commits')).toBeGreaterThan(0);
  await expect(page.locator(fallbackOutline)).toBeVisible();
  await releaseGate(page, 'commits', 0);
  await expect.poll(() => gateCount(page, 'tiles')).toBeGreaterThan(0);
  // Undo is itself a native transaction. Let that inverse transaction apply;
  // this test holds only the first move's raster tiles at this point.
  await page.evaluate(() => { (window as any).__fernworkPdfDragCommitGate = undefined; });
  const beforeUndo = await revision(page);
  const undo = page.getByRole('button', { name: 'Undo', exact: true });
  try {
    await expect(undo).toBeEnabled({ timeout: 8_000 });
    await undo.click();
    await waitRevision(page, beforeUndo);
  } catch (error) {
    const state = await page.evaluate(() => ({
      revision: (window as any).__fernworkPdfSession?.revision,
      lastTransaction: (window as any).__fernworkPdfSession?.transactionLog?.at(-1),
      undoState: document.querySelector('.oo-pdf-shell')?.getAttribute('data-pdf-undo-state'),
      liveCommitCount: document.querySelector('.oo-pdf-shell')?.getAttribute('data-live-commit-count'),
      undoDisabled: (document.querySelector('button[aria-label="Undo"]') as HTMLButtonElement | null)?.disabled,
      heldTiles: (window as any).__dragReleaseGateState?.tiles?.length,
      heldOverlays: document.querySelectorAll('.oo-pdf-release-outline').length,
      lastError: String((window as any).__fernworkLastLivePdfError || ''),
    }));
    writeFileSync(path.join(artifacts, `${name}-undo-while-held-diagnostic.json`),
      JSON.stringify(state, null, 2));
    throw error;
  }
  await expect(page.locator(fallbackOutline)).toHaveCount(0);
  await assertReference(page, surface, name, 'p0');
  await releaseAllTiles(page);
  await assertReference(page, surface, name, 'p0');
});

test.describe('atomic sharp-tile publication', () => {
test.use({ deviceScaleFactor: 2 });

test('A and overlapping B keep P1 until every R2 tile is prepared, then switch atomically to P2', async ({ page }) => {
  await page.addInitScript(() => { (window as any).__fernworkPdfDebug = true; });
  const name = 'independent-text-image-leases';
  const scenario = fixture.cases[name];
  const movement = scenario.movements!;
  const ledger: Array<Record<string, unknown>> = [];
  const captureLedger = async (phase: string) => {
    const entry = await page.evaluate(phase => {
      const runtime = (window as any).__fernworkPdfDebugRuntime;
      const canvases = [...document.querySelectorAll('canvas.oo-pdf-page-tile, canvas.oo-pdf-page-canvas')]
        .map(node => {
          const canvas = node as HTMLCanvasElement, rect = canvas.getBoundingClientRect();
          const style = getComputedStyle(canvas);
          return { pageId: canvas.closest('.oo-pdf-sheet')?.getAttribute('data-page-id'),
            kind: canvas.classList.contains('oo-pdf-page-tile') ? 'tile' : 'overview',
            slot: canvas.classList.contains('is-stage') ? 'stage' : 'display',
            shown: style.visibility === 'visible' && style.display !== 'none' && rect.width > 0 && rect.height > 0,
            bytes: canvas.width * canvas.height * 4, revision: canvas.dataset.renderRevision };
        });
      const grouped = canvases.reduce((sum: Record<string, number>, canvas) => {
        const key = `${canvas.pageId}:${canvas.kind}:${canvas.slot}:${canvas.shown ? 'visible' : 'hidden'}`;
        sum[key] = (sum[key] || 0) + canvas.bytes;
        return sum;
      }, {});
      const overlay = document.querySelector('.oo-pdf-drag-composition[data-preview-kind="native-composition"]');
      return { phase, time: performance.now(), dpr: devicePixelRatio,
        revision: (window as any).__fernworkPdfSession?.revision,
        preview: (window as any).__fernworkPdfDragPreview,
        nativeOverlayVisible: !!overlay && getComputedStyle(overlay).visibility === 'visible'
          && overlay.getBoundingClientRect().width > 0,
        compositionBytes: runtime?.compositionBytes ?? null,
        compositionReservedBytes: runtime?.compositionReservedBytes ?? null,
        atomicStagedOverviewBytes: runtime?.atomicStagedOverviewBytes instanceof Map
          ? [...runtime.atomicStagedOverviewBytes.entries()] : null,
        rasterCacheBytes: runtime?.cache?.byteSize ?? null,
        mountedCanvasBytes: canvases.reduce((sum, canvas) => sum + canvas.bytes, 0),
        mountedCanvasByPageAndSlot: grouped,
        // rawBytes is a transfer size, not additional retained memory.
        rawTransferBytes: (window as any).__fernworkPdfDragPreview?.timing?.rawBytes ?? null };
    }, phase);
    ledger.push(entry);
    writeFileSync(path.join(artifacts, `${name}-native-dpr2-memory-ledger.json`),
      JSON.stringify(ledger, null, 2));
    return entry;
  };
  await page.setViewportSize({ width: 1440, height: 1100 });
  const surface = await openCase(page, name);
  for (let i = 0; i < 8 && (await surface.boundingBox())!.width < fixture.page.width * 2.4; i++) {
    await clickZoom(page, 'in');
  }
  const zoomedSheet = await surface.boundingBox(), visibleViewport = await page.locator('.oo-pdf-viewport').boundingBox();
  expect(zoomedSheet && visibleViewport).toBeTruthy();
  expect(zoomedSheet!.width / fixture.page.width).toBeGreaterThanOrEqual(2.39);
  expect(zoomedSheet!.height).toBeLessThan(visibleViewport!.height);
  const text = page.locator('.oo-pdf-textbox[data-source-text*="MOVE TEXT"]').first();
  await expect(text).toBeVisible();
  const image = await targetFor(page, surface, { ...scenario, targetKind: 'native-image',
    sourceBounds: { x: 72, y: 78, width: 94, height: 61 } });
  await text.scrollIntoViewIfNeeded();
  await expect(text).toBeInViewport();
  await expect(page.locator('.oo-pdf-page-tile').first(), 'DPR2 must activate multiple sharp tiles').toBeAttached();
  await expect(surface.locator('.oo-pdf-page-canvas')).toHaveAttribute('data-tile-covered', 'true',
    { timeout: 30_000 });
  await text.click();
  await waitNativePrewarm(page, surface, `${name}-overlap-a`);
  await captureLedger('before-pointerdown');
  await installGates(page);

  await dragBy(page, surface, text, movement.p1.text);
  await expect.poll(() => gateCount(page, 'commits')).toBe(1);
  await expect(page.locator(overlay)).toBeVisible();
  const heldLedger = await captureLedger('decoded-native-held-p1');
  expect(heldLedger.nativeOverlayVisible).toBe(true);
  expect((heldLedger.preview as { ready?: boolean } | null)?.ready).toBe(true);
  expect(Number(heldLedger.compositionBytes)).toBeGreaterThan(0);
  await assertReference(page, surface, name, 'p1');
  await assertWrongPairP0Rejected(surface, scenario, scenario.zones.p1);
  await releaseGate(page, 'commits', 0);
  await expect.poll(() => tileRevisionCount(page)).toBeGreaterThanOrEqual(1);
  const r1 = await revision(page);
  await expect(page.locator(overlay)).toHaveCount(1);

  const imageBox = await image.boundingBox();
  expect(imageBox).toBeTruthy();
  await performDrag(page, surface, image, movement.p2.image, fixture.page, false);
  await expect.poll(() => gateCount(page, 'commits')).toBe(2);
  await expect(page.locator(overlay)).toHaveCount(1);
  await expect(page.locator(fallbackOutline)).toBeVisible();
  await assertFallbackOutlineAt(page, surface, imageBox!, fixture.page, movement.p2.image);
  await assertPdfReference(surface, scenario.references.p1, fixture.page, scenario.zones.p1,
    `${name}-b-cold-old-generation`, 1, true);
  await releaseGate(page, 'commits', 1);
  await releaseTilesThroughRevision(page, r1);
  await expect.poll(() => tileRevisionCount(page)).toBeGreaterThanOrEqual(2);
  const competingRevision = await revision(page);
  const tileDiagnostic = await page.evaluate(() => ({
    revision: (window as any).__fernworkPdfSession?.revision,
    gates: (window as any).__dragReleaseGateState.tiles.map((entry: any) => entry.info),
    surface: document.querySelector('.oo-pdf-page-surface')?.getBoundingClientRect().toJSON(),
    viewport: document.querySelector('.oo-pdf-viewport')?.getBoundingClientRect().toJSON(),
    tiles: [...document.querySelectorAll('.oo-pdf-page-tile')].map(node => ({
      x: (node as HTMLElement).dataset.tileX, y: (node as HTMLElement).dataset.tileY,
      w: (node as HTMLElement).dataset.tileW, h: (node as HTMLElement).dataset.tileH,
      priority: (node as HTMLElement).dataset.renderPriority,
      bounds: node.getBoundingClientRect().toJSON(),
    })),
  }));
  writeFileSync(path.join(artifacts, `${name}-r2-tile-gates-diagnostic.json`),
    JSON.stringify(tileDiagnostic, null, 2));
  await expect.poll(() => page.evaluate((revision) => new Set(
    (window as any).__dragReleaseGateState.tiles.filter((entry: any) => entry.info.revision === revision && entry.info.tile)
      .map((entry: any) => JSON.stringify(entry.info.tile))).size, competingRevision),
  { timeout: 10_000 }).toBeGreaterThanOrEqual(2);
  const competingTiles = await page.evaluate((revision) => [...new Set(
    (window as any).__dragReleaseGateState.tiles.filter((entry: any) => entry.info.revision === revision && entry.info.tile)
      .map((entry: any) => JSON.stringify(entry.info.tile)))], competingRevision);
  expect(competingTiles.length, 'partial paint requires at least two distinct held R2 tiles').toBeGreaterThanOrEqual(2);
  const transactions = await page.evaluate(() => {
    const log = (window as any).__fernworkPdfSession?.transactionLog || [];
    return log.slice(-2).map((entry: any) => ({
      revision: entry.revision, effects: entry.effects, dirtyPages: entry.dirtyPages,
      commandTypes: entry.commandTypes, transactionId: entry.transactionId,
    }));
  });
  writeFileSync(path.join(artifacts, `${name}-overlap-r1-r2-effects.json`),
    JSON.stringify({ transactions }, null, 2));
  const competingImage = { x: 72 + movement.p2.image.x, y: 78 + movement.p2.image.y,
    width: 94, height: 61 };
  const partialTile = await releaseOneOverlappingTile(page, competingRevision,
    competingImage, fixture.page.height);
  expect(await page.evaluate((revision) => (window as any).__dragReleaseGateState.tiles
    .filter((entry: any) => entry.info.revision === revision && !entry.released).length,
  competingRevision), 'at least one R2 tile stays gated after the overlap tile paints').toBeGreaterThanOrEqual(1);
  writeFileSync(path.join(artifacts, `${name}-partial-r2-tile.json`),
    JSON.stringify({ partialTile, competingImage, revision: competingRevision }, null, 2));
  const shownBeforePartial = await surface.getAttribute('data-shown-revision');
  await waitTilePreparedButHidden(page, partialTile.tile);
  const partialLedger = await captureLedger('native-held-with-hidden-r2-tile');
  expect(partialLedger.nativeOverlayVisible).toBe(true);
  expect(Number(partialLedger.compositionBytes)).toBeGreaterThan(0);
  const mountedSlots = partialLedger.mountedCanvasByPageAndSlot as Record<string, number>;
  expect(Object.entries(mountedSlots).some(([key, bytes]) =>
    key.includes(':stage:hidden') && bytes > 0),
  'prepared R2 sharp tile must occupy a hidden canvas while native P1 remains visible').toBe(true);
  await expect(surface).toHaveAttribute('data-shown-revision', shownBeforePartial || '');
  await expect(page.locator(fallbackOutline)).toBeVisible();
  const partialState = await page.evaluate(() => ({
    sessionRevision: (window as any).__fernworkPdfSession?.revision,
    shownRevision: document.querySelector('.oo-pdf-page-surface')?.getAttribute('data-shown-revision'),
    preparedRevision: document.querySelector('.oo-pdf-page-surface')?.getAttribute('data-prepared-revision'),
    overlays: [...document.querySelectorAll('.oo-pdf-drag-composition')].map(node => ({
      sourceId: (node as HTMLElement).dataset.sourceId,
      previewKind: (node as HTMLElement).dataset.previewKind,
      targetKind: (node as HTMLElement).dataset.targetKind,
      bounds: node.getBoundingClientRect().toJSON(),
    })),
    pageRenderRevisions: [...document.querySelectorAll('.oo-pdf-page-canvas')].map(node =>
      (node as HTMLElement).dataset.renderRevision),
    tiles: [...document.querySelectorAll('.oo-pdf-page-tile')].map(node => ({
      x: (node as HTMLElement).dataset.tileX, y: (node as HTMLElement).dataset.tileY,
      classes: node.className,
    })),
    heldTileGates: (window as any).__dragReleaseGateState.tiles.map((entry: any) => entry.info),
  }));
  writeFileSync(path.join(artifacts, `${name}-partial-r2-state.json`),
    JSON.stringify(partialState, null, 2));
  await assertPdfReference(surface, scenario.references.p1, fixture.page, scenario.zones.p1,
    `${name}-one-r2-tile-hidden`, 1, true);
  await releaseAllTiles(page);
  await expect(surface).toHaveAttribute('data-shown-revision', String(competingRevision));
  await expect(page.locator(overlay)).toHaveCount(0);
  await expect(page.locator(fallbackOutline)).toHaveCount(0);
  await captureLedger('after-joint-switch-p2');
  await assertReference(page, surface, name, 'p2');
});

test('a small pan after held switch reveals sharp overscan tiles instead of a hidden old slot', async ({ page }) => {
  await page.addInitScript(() => { (window as any).__fernworkPdfDebug = true; });
  const name = 'image-over-raster', scenario = fixture.cases[name];
  await page.setViewportSize({ width: 900, height: 650 });
  const surface = await openCase(page, name);
  for (let i = 0; i < 10 && (await surface.boundingBox())!.width < fixture.page.width * 2.4; i++) {
    await clickZoom(page, 'in');
  }
  const image = await targetFor(page, surface, scenario);
  await image.scrollIntoViewIfNeeded();
  await expect(page.locator('.oo-pdf-page-tile').first()).toBeAttached();
  await image.click();
  // The stale-old-slot scenario needs a painted R0 overscan tile near the
  // viewport edge and no R0 tile work still in flight: an R0 render that
  // finishes after the eviction below would be promoted to R1 without ever
  // reaching the R1 gate, so no uncached R1 overscan successor would be held.
  const r0TileState = () => page.evaluate(() => {
    const view = document.querySelector('.oo-pdf-viewport')!.getBoundingClientRect();
    const display = [...document.querySelectorAll('canvas.oo-pdf-page-tile:not(.is-stage)')] as HTMLCanvasElement[];
    const painted = (tile: HTMLCanvasElement) => tile.classList.contains('is-painted') && tile.width > 0
      && tile.dataset.renderRevision === '0';
    const nearOverscan = display.filter(tile => {
      if (tile.dataset.renderPriority !== 'overscan') return false;
      const rect = tile.getBoundingClientRect();
      return rect.left < view.right + 180 && rect.top < view.bottom + 180
        && rect.right > view.left && rect.bottom > view.top
        && (rect.left >= view.right || rect.top >= view.bottom);
    });
    return { displayTiles: display.length, unpainted: display.filter(tile => !painted(tile)).length,
      nearOverscan: nearOverscan.length, nearOverscanPainted: nearOverscan.filter(painted).length };
  });
  try {
    await expect.poll(async () => {
      const state = await r0TileState();
      return state.displayTiles > 0 && state.unpainted === 0 && state.nearOverscanPainted > 0;
    }, { timeout: 30_000 }).toBe(true);
  } catch (error) {
    writeFileSync(path.join(artifacts, `${name}-overscan-r0-settle-failure.json`),
      JSON.stringify(await r0TileState(), null, 2));
    throw error;
  }
  await installGates(page);
  // Evict after the release is held, immediately before native R1 dispatch.
  // This prevents unchanged R0 overscan entries from being promoted to R1.
  // Mounted R0 canvases remain intact and continue to display the old page.
  const evictRasterCache = async () => page.evaluate(() => {
    const cache = (window as any).__fernworkPdfDebugRuntime?.cache;
    if (!cache || typeof cache.clear !== 'function') throw new Error('RasterCache.clear unavailable');
    const priorBytes = cache.byteSize;
    const mountedTiles = [...document.querySelectorAll('canvas.oo-pdf-page-tile')]
      .filter(node => (node as HTMLCanvasElement).width > 0).length;
    const mountedPaintedR0Overscan = [...document.querySelectorAll(
      'canvas.oo-pdf-page-tile[data-render-priority="overscan"]:not(.is-stage)')]
      .filter(node => (node as HTMLCanvasElement).width > 0 && node.classList.contains('is-painted')
        && (node as HTMLElement).dataset.renderRevision === '0').length;
    cache.clear();
    return { priorBytes, afterBytes: cache.byteSize, mountedTiles, mountedPaintedR0Overscan };
  });
  // Cold admission still installs the atomic raster barrier. It lets this
  // test isolate the held-switch overscan invariant from native prep timing.
  await surface.evaluate(node => { (node as any).pdfDragCompositionLoader = () => null; });
  const sourceBox = await image.boundingBox();
  expect(sourceBox).toBeTruthy();
  await dragBy(page, surface, image, fixture.phases.p1, fixture.page, false);
  await expect.poll(() => gateCount(page, 'commits')).toBeGreaterThan(0);
  await expect(surface.locator(overlay)).toHaveCount(0);
  await assertFallbackOutlineAt(page, surface, sourceBox!, fixture.page, fixture.phases.p1);
  const cacheEviction = await evictRasterCache();
  expect(cacheEviction.mountedTiles,
    'evict cached rasters without removing the mounted R0 tile canvas').toBeGreaterThan(0);
  expect(cacheEviction.afterBytes).toBe(0);
  expect(cacheEviction.mountedPaintedR0Overscan,
    'a painted R0 overscan tile must be mounted when its cached raster is evicted').toBeGreaterThan(0);
  writeFileSync(path.join(artifacts, `${name}-overscan-cold-cache-condition.json`),
    JSON.stringify(cacheEviction, null, 2));
  const previousRevision = await revision(page);
  await releaseGate(page, 'commits', 0);
  const committedRevision = await awaitCommittedRevision(page, previousRevision);
  await expect.poll(() => gateCount(page, 'tiles')).toBeGreaterThan(0);
  await page.evaluate(committedRevision => {
    const state = (window as any).__dragReleaseGateState;
    const visible = (info: any) => {
      if (info.revision !== committedRevision) return false;
      if (!info.tile) return true; // The overview participates in the switch.
      const sheet = document.querySelector('.oo-pdf-page-surface')?.getBoundingClientRect();
      const view = document.querySelector('.oo-pdf-viewport')?.getBoundingClientRect();
      if (!sheet || !view) return false;
      const pageWidth = Number((document.querySelector('.oo-pdf-page-surface') as any)?.pdfPageSize?.width);
      const scale = sheet.width / pageWidth;
      const tile = info.tile;
      const left = sheet.left + tile.x * scale, top = sheet.top + tile.y * scale;
      return left < view.right && top < view.bottom
        && left + tile.width * scale > view.left && top + tile.height * scale > view.top;
    };
    for (const entry of state.tiles) if (visible(entry.info)) {
      entry.released = true;
      entry.resolve();
    }
    (window as any).__fernworkPdfTileGate = (info: any) => {
      if (info.revision <= state.autoReleaseThroughRevision || visible(info)) return undefined;
      return new Promise<void>((resolve, reject) => { state.tiles.push({ info, resolve, reject, released: false }); });
    };
  }, committedRevision);
  const overscanGateDiagnostic = await page.evaluate(committedRevision => {
    const surface = document.querySelector('.oo-pdf-page-surface');
    const viewport = document.querySelector('.oo-pdf-viewport');
    return { committedRevision,
      shownRevision: surface?.getAttribute('data-shown-revision'),
      preparedRevision: surface?.getAttribute('data-prepared-revision'),
      viewport: viewport?.getBoundingClientRect().toJSON(),
      gates: (window as any).__dragReleaseGateState.tiles.map((entry: any) => ({
        info: entry.info, released: !!entry.released })),
      canvases: [...document.querySelectorAll('canvas.oo-pdf-page-tile')].map(node => ({
        rect: node.getBoundingClientRect().toJSON(),
        className: node.className,
        priority: (node as HTMLElement).dataset.renderPriority,
        revision: (node as HTMLElement).dataset.renderRevision,
        key: [(node as HTMLElement).dataset.tileX, (node as HTMLElement).dataset.tileY,
          (node as HTMLElement).dataset.tileW, (node as HTMLElement).dataset.tileH].join(':'),
        visibility: getComputedStyle(node).visibility })) };
  }, committedRevision);
  writeFileSync(path.join(artifacts, `${name}-overscan-gate-prerequisite.json`),
    JSON.stringify(overscanGateDiagnostic, null, 2));
  await expect.poll(() => page.evaluate(committedRevision =>
    (window as any).__dragReleaseGateState.tiles.some((entry: any) => entry.info.revision === committedRevision
      && entry.info.tile && !entry.released), committedRevision)).toBe(true);
  await expect(surface).toHaveAttribute('data-shown-revision', String(committedRevision));
  await expect(surface.locator(overlay)).toHaveCount(0);
  await expect(surface.locator(fallbackOutline)).toHaveCount(0);
  const viewport = page.locator('.oo-pdf-viewport');
  const overscanBefore = await page.evaluate(() => [...document.querySelectorAll(
    '.oo-pdf-page-tile[data-render-priority="overscan"]')].map(node => {
    const tile = node as HTMLElement, rect = tile.getBoundingClientRect();
    const view = document.querySelector('.oo-pdf-viewport')!.getBoundingClientRect();
    return { key: [tile.dataset.tileX, tile.dataset.tileY, tile.dataset.tileW, tile.dataset.tileH].join(':'),
      near: rect.left < view.right + 180 && rect.top < view.bottom + 180
        && rect.right > view.left && rect.bottom > view.top,
      outside: rect.left >= view.right || rect.top >= view.bottom,
    };
  }).filter(entry => entry.near && entry.outside).map(entry => entry.key));
  expect(overscanBefore.length, 'a staged overscan tile must lie within a small pan').toBeGreaterThan(0);
  const heldOverscanKeys = await page.evaluate(committedRevision =>
    (window as any).__dragReleaseGateState.tiles.filter((entry: any) =>
      entry.info.revision === committedRevision && entry.info.tile && !entry.released)
      .map((entry: any) => [entry.info.tile.x, entry.info.tile.y,
        entry.info.tile.width, entry.info.tile.height].join(':')), committedRevision);
  expect(heldOverscanKeys.some((key: string) => overscanBefore.includes(key)),
    'at least one near overscan tile must stay gated through the atomic switch').toBe(true);
  const hiddenOldSlots = await page.evaluate(({ heldOverscanKeys, committedRevision }) => {
    const key = (tile: HTMLElement) => [tile.dataset.tileX, tile.dataset.tileY,
      tile.dataset.tileW, tile.dataset.tileH].join(':');
    const nodes = [...document.querySelectorAll('canvas.oo-pdf-page-tile')] as HTMLCanvasElement[];
    const old = nodes.filter(tile => heldOverscanKeys.includes(key(tile))
      && Number(tile.dataset.renderRevision) !== committedRevision
      && getComputedStyle(tile).visibility === 'hidden');
    (window as any).__heldOverscanOldSlots = old;
    return old.length;
  }, { heldOverscanKeys, committedRevision });
  expect(hiddenOldSlots, 'the pending overscan key must retain a hidden old DOM slot at the switch')
    .toBeGreaterThan(0);
  const scrollBefore = await viewport.evaluate(node => ({ left: node.scrollLeft, top: node.scrollTop }));
  // Pan just far enough to bring the nearest held overscan tile into view (12-24 px of it), never past the 192 px
  // overscan ring. A fixed 120 px pan missed it whenever that tile lay 120-180 px outside the view ("near" is 180 px):
  // red on main since 15.11. with no tile of the held keys in the strict view after the pan (transitioned = 0).
  const pan = await page.evaluate(heldOverscanKeys => {
    const view = document.querySelector('.oo-pdf-viewport')!.getBoundingClientRect();
    const key = (tile: HTMLElement) => [tile.dataset.tileX, tile.dataset.tileY, tile.dataset.tileW, tile.dataset.tileH].join(':');
    const needs = ([...document.querySelectorAll('canvas.oo-pdf-page-tile')] as HTMLElement[])
      .filter(tile => heldOverscanKeys.includes(key(tile))).map(tile => {
        const rect = tile.getBoundingClientRect();
        return { x: Math.max(0, rect.left - view.right), y: Math.max(0, rect.top - view.bottom) };
      }).filter(need => need.x < 180 && need.y < 180).sort((a, b) => Math.max(a.x, a.y) - Math.max(b.x, b.y));
    if (!needs.length) return null;
    const step = (need: number) => need > 0 ? Math.min(need + 24, 192) : 0;
    return { left: step(needs[0].x), top: step(needs[0].y) };
  }, heldOverscanKeys);
  expect(pan, 'a held overscan tile lies within a small pan').toBeTruthy();
  await viewport.evaluate((node, pan) => { node.scrollLeft += pan.left; node.scrollTop += pan.top; }, pan!);
  const scrollAfter = await viewport.evaluate(node => ({ left: node.scrollLeft, top: node.scrollTop }));
  expect(scrollAfter.left - scrollBefore.left + scrollAfter.top - scrollBefore.top).toBeGreaterThan(0);
  expect(Math.max(scrollAfter.left - scrollBefore.left, scrollAfter.top - scrollBefore.top)).toBeLessThan(193);
  expect(await page.evaluate(() => (window as any).__heldOverscanOldSlots
    .some((node: HTMLCanvasElement) => node.isConnected)),
  'the same overscan tile DOM slot must survive the small pan').toBe(true);
  await releaseAllTiles(page);
  const strictTileState = async () => page.evaluate(({ priorKeys, committedRevision }) => {
    const view = document.querySelector('.oo-pdf-viewport')!.getBoundingClientRect();
    const tiles = [...document.querySelectorAll('canvas.oo-pdf-page-tile')] as HTMLCanvasElement[];
    const strict = tiles.filter(tile => {
      const rect = tile.getBoundingClientRect();
      return rect.left < view.right && rect.right > view.left && rect.top < view.bottom && rect.bottom > view.top;
    });
    const keys = [...new Set(strict.map(tile =>
      [tile.dataset.tileX, tile.dataset.tileY, tile.dataset.tileW, tile.dataset.tileH].join(':')))];
    const transitioned = keys.filter(key => priorKeys.includes(key));
    const missing = transitioned.filter(key => !strict.some(tile =>
      [tile.dataset.tileX, tile.dataset.tileY, tile.dataset.tileW, tile.dataset.tileH].join(':') === key
      && tile.classList.contains('is-ready') && tile.width > 0 && tile.height > 0
      && Number(tile.dataset.renderRevision) === committedRevision
      && getComputedStyle(tile).visibility === 'visible'));
    return { transitioned, missing, tiles: strict.map(tile => ({
      key: [tile.dataset.tileX, tile.dataset.tileY, tile.dataset.tileW, tile.dataset.tileH].join(':'),
      classes: tile.className, revision: tile.dataset.renderRevision,
      visible: getComputedStyle(tile).visibility, width: tile.width, height: tile.height,
    })) };
  }, { priorKeys: overscanBefore, committedRevision });
  try {
    await expect.poll(async () => (await strictTileState()).transitioned.length).toBeGreaterThan(0);
  } catch (error) {
    writeFileSync(test.info().outputPath(`${name}-overscan-no-transition-failure.json`),
      JSON.stringify({ overscanBefore, heldOverscanKeys, scrollBefore, scrollAfter,
        scrollNow: await viewport.evaluate(node => ({ left: node.scrollLeft, top: node.scrollTop })),
        state: await strictTileState() }, null, 2));
    throw error;
  }
  try {
    await expect.poll(async () => (await strictTileState()).missing.length, { timeout: 15_000 }).toBe(0);
  } catch (error) {
    writeFileSync(path.join(artifacts, `${name}-overscan-after-held-switch-failure.json`),
      JSON.stringify({ overscanBefore, scrollBefore, scrollAfter, state: await strictTileState() }, null, 2));
    throw error;
  }
  const state = await strictTileState();
  writeFileSync(path.join(artifacts, `${name}-overscan-after-held-switch.json`),
    JSON.stringify({ overscanBefore, scrollBefore, scrollAfter, state }, null, 2));
  await assertVisiblePdfReference(page, surface, scenario.references.p1,
    `${name}-overscan-sharp-after-pan`);
});

test('A second gesture stays cold while overlapping B revision is pending, then reaches P3 once painted', async ({ page }) => {
  const name = 'independent-text-image-leases';
  const warnings = recordPdfWarnings(page);
  const scenario = fixture.cases[name], movement = scenario.movements!;
  await page.setViewportSize({ width: 1440, height: 1100 });
  const surface = await openCase(page, name);
  for (let i = 0; i < 8 && (await surface.boundingBox())!.width < fixture.page.width * 2.4; i++) {
    await clickZoom(page, 'in');
  }
  const text = page.locator('.oo-pdf-textbox[data-source-text*="MOVE TEXT"]').first();
  const image = await targetFor(page, surface, { ...scenario, targetKind: 'native-image',
    sourceBounds: { x: 72, y: 78, width: 94, height: 61 } });
  await text.scrollIntoViewIfNeeded();
  await expect(text).toBeInViewport();
  await expect(page.locator('.oo-pdf-page-tile').first(), 'DPR2 must activate multiple sharp tiles').toBeAttached();
  await expect(surface.locator('.oo-pdf-page-canvas')).toHaveAttribute('data-tile-covered', 'true',
    { timeout: 30_000 });
  await text.click();
  await waitNativePrewarm(page, surface, `${name}-successor-a`);
  await installGates(page);
  await dragBy(page, surface, text, movement.p1.text);
  await releaseGate(page, 'commits', 0);
  await expect.poll(() => tileRevisionCount(page)).toBeGreaterThanOrEqual(1);
  const r1 = await revision(page);
  await expect(page.locator(overlay)).toHaveCount(1);
  await performDrag(page, surface, image, movement.p2.image, fixture.page, false);
  await expect(page.locator(fallbackOutline)).toBeVisible();
  await expect.poll(() => gateCount(page, 'commits')).toBe(2);
  await releaseGate(page, 'commits', 1);
  await releaseTilesThroughRevision(page, r1);
  await expect.poll(() => tileRevisionCount(page)).toBeGreaterThanOrEqual(2);
  const r2 = await revision(page);
  const competingImage = { x: 72 + movement.p2.image.x, y: 78 + movement.p2.image.y,
    width: 94, height: 61 };
  await expect.poll(() => page.evaluate((revision) => new Set((window as any).__dragReleaseGateState.tiles
    .filter((entry: any) => entry.info.revision === revision && entry.info.tile)
    .map((entry: any) => JSON.stringify(entry.info.tile))).size, r2),
  { timeout: 10_000 }).toBeGreaterThanOrEqual(2);
  const tileCount = await page.evaluate((revision) => new Set((window as any).__dragReleaseGateState.tiles
    .filter((entry: any) => entry.info.revision === revision && entry.info.tile)
    .map((entry: any) => JSON.stringify(entry.info.tile))).size, r2);
  expect(tileCount).toBeGreaterThanOrEqual(2);
  const partialTile = await releaseOneOverlappingTile(page, r2, competingImage, fixture.page.height);
  await expectOrDump(page, `${name}-a2-partial-r2-prepared`, warnings,
    () => waitTilePreparedButHidden(page, partialTile.tile));
  await assertPdfReference(surface, scenario.references.p1, fixture.page, scenario.zones.p1,
    `${name}-a2-before-foreign-switch`, 1, true);

  const textSourceId = await text.getAttribute('data-source-id');
  const sheet = await surface.boundingBox();
  expect(textSourceId && sheet).toBeTruthy();
  const scale = sheet!.width / fixture.page.width;
  const secondDelta = { x: movement.p3.text.x - movement.p1.text.x,
    y: movement.p3.text.y - movement.p1.text.y };
  const hitStack = await page.evaluate(({ sheet, scale, textSourceId }) => {
    const text = [...document.querySelectorAll('.oo-pdf-textbox')].find(node =>
      (node as HTMLElement).dataset.sourceId === textSourceId) as HTMLElement | undefined;
    const at = { x: sheet.x + 250 * scale, y: sheet.y + (330 - 159) * scale };
    const describe = (node: Element) => ({ sourceId: (node.closest('[data-source-id]') as HTMLElement | null)?.dataset.sourceId || null,
      classes: (node as HTMLElement).className || '', bounds: node.getBoundingClientRect().toJSON() });
    return { text: text ? { ...describe(text), display: getComputedStyle(text).display,
      pointerEvents: getComputedStyle(text).pointerEvents, zIndex: getComputedStyle(text).zIndex } : null,
      at, stack: document.elementsFromPoint(at.x, at.y).slice(0, 8).map(describe),
      selectedImages: [...document.querySelectorAll('.oo-pdf-imagebox.is-selected')].map(describe) };
  }, { sheet: sheet!, scale, textSourceId });
  writeFileSync(path.join(artifacts, `${name}-a2-hit-stack-before-deselect.json`),
    JSON.stringify(hitStack, null, 2));
  // Clear B's UI selection through the normal keyboard path. Its pending
  // native release remains held; otherwise the selected image layer masks A's
  // hit target even where B itself has no painted pixels.
  const shownBeforeEscape = await surface.getAttribute('data-shown-revision');
  await page.keyboard.press('Escape');
  await expect(page.locator(fallbackOutline)).toBeVisible();
  await expect(surface).toHaveAttribute('data-shown-revision', shownBeforeEscape || '');
  const hitPoints = await page.evaluate(({ sheet, scale }) => [230, 250, 215, 270, 190, 180]
    .flatMap(pdfX => [159, 165, 153].map(pdfY => {
      const x = sheet.x + pdfX * scale, y = sheet.y + (330 - pdfY) * scale;
      const node = document.elementFromPoint(x, y);
      return { x, y, pdfX, pdfY, sourceId: (node?.closest('[data-source-id]') as HTMLElement | null)?.dataset.sourceId || null,
        hitClass: (node as HTMLElement | null)?.className || null };
    })), { sheet: sheet!, scale });
  writeFileSync(path.join(artifacts, `${name}-a2-hit-points.json`), JSON.stringify(hitPoints, null, 2));
  const start = hitPoints.find(point => point.sourceId === textSourceId);
  expect(start, 'A2 must start on the moved A text hit target, away from B image').toBeTruthy();
  const a2Before = await text.boundingBox();
  expect(a2Before).toBeTruthy();
  await page.mouse.move(start!.x, start!.y);
  await page.mouse.down();
  await page.mouse.move(start!.x + secondDelta.x * scale, start!.y - secondDelta.y * scale, { steps: 8 });
  const a2During = await text.boundingBox();
  expect(a2During).toBeTruthy();
  expect(Math.abs(a2During!.x - a2Before!.x - secondDelta.x * scale)).toBeLessThan(5);
  expect(Math.abs(a2During!.y - a2Before!.y + secondDelta.y * scale)).toBeLessThan(5);
  // A1's proven B/S/U remains while R2 is withheld. B's held destination and
  // A2's new cold destination each own an outline; A2 cannot mint a new raster.
  await expect(page.locator(overlay)).toHaveCount(1);
  await expect(page.locator(fallbackOutline)).toHaveCount(2);
  writeFileSync(path.join(artifacts, `${name}-a2-cold-active-r2-partial.png`),
    await artworkScreenshot(surface, name));
  // A1's held overlay is parked (foreign generation): it keeps cleaning A's
  // original source and adds A1's P1 destination to its stale cleanup, but no
  // longer paints that destination beside A2's outline. So no MOVE TEXT ink
  // may remain at P0, at P1 (no ghost) or at A2's cold P3 destination; B is
  // still the old-generation image at P1.
  await assertPdfReference(surface, scenario.references['p1-textless'], fixture.page, scenario.zones.p1,
    `${name}-a2-cold-over-old-generation`, 1, true);

  await releaseTilesThroughRevision(page, r2);
  await expectOrDump(page, `${name}-a2-r2-switch`, warnings,
    () => expect(surface).toHaveAttribute('data-shown-revision', String(r2)));
  await expect(page.locator(overlay)).toHaveCount(0);
  await expect(page.locator(fallbackOutline)).toHaveCount(1);
  await assertPdfReference(surface, scenario.references.p2, fixture.page, scenario.zones.p2,
    `${name}-a2-cold-over-r2-generation`, 1, true);
  await page.mouse.up();
  await expect.poll(() => gateCount(page, 'commits')).toBe(3);
  await expect(page.locator(fallbackOutline)).toHaveCount(1);
  await releaseGate(page, 'commits', 2);
  await expect.poll(() => revision(page)).toBeGreaterThan(r2);
  const r3 = await revision(page);
  await expect.poll(() => page.evaluate(revision =>
    (window as any).__dragReleaseGateState.tiles.some((entry: any) =>
      entry.info.revision === revision && entry.info.tile), r3)).toBe(true);
  await expect(page.locator(fallbackOutline)).toHaveCount(1);
  await assertPdfReference(surface, scenario.references.p2, fixture.page, scenario.zones.p2,
    `${name}-a2-held-until-r3-paint`, 1, true);
  await releaseTilesThroughRevision(page, r3);
  await waitPaintedRevision(page);
  await expect(page.locator(fallbackOutline)).toHaveCount(0);
  await assertReference(page, surface, name, 'p3');
});
});

const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
async function waitPaintedRevision(page: Page) {
  await expect(page.locator('.oo-pdf-page-canvas').first()).toHaveAttribute(
    'data-render-revision', String(await revision(page)), { timeout: 30_000 });
}
async function waitRevision(page: Page, previous: number) {
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(previous + 1);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}
function expand(rect: Rect, margin: number, pageSize: { width: number; height: number }): Rect {
  const x = Math.max(0, rect.x - margin), y = Math.max(0, rect.y - margin);
  return { x, y,
    width: Math.min(pageSize.width - x, rect.width + 2 * margin),
    height: Math.min(pageSize.height - y, rect.height + 2 * margin) };
}
function translate(rect: Rect, delta: { x: number; y: number }): Rect {
  return { ...rect, x: rect.x + delta.x, y: rect.y + delta.y };
}
async function pdfBounds(surface: Locator, target: Locator, pageSize: { width: number; height: number }): Promise<Rect> {
  const sheet = await surface.boundingBox(), box = await target.boundingBox();
  expect(sheet && box).toBeTruthy();
  const scale = sheet!.width / pageSize.width;
  return { x: (box!.x - sheet!.x) / scale,
    y: pageSize.height - (box!.y - sheet!.y + box!.height) / scale,
    width: box!.width / scale, height: box!.height / scale };
}
async function exportedPdf(page: Page, label: string) {
  // Into this worker's folder: under test/artifacts/ two workers saved and read the same `<label>-<name>.pdf`
  // (cloud 29.11.: qpdf "unexpected EOF", and pixels of the other worker's export, in the crop-exit test).
  const result = await clickAndDownload(page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    path.relative(ARTIFACTS, path.join(artifacts, label)));
  execFileSync('qpdf', ['--check', result.path]);
  return result.path;
}

async function assertSameEngineReference(page: Page, surface: Locator, expected: Buffer,
  pageSize: { width: number; height: number }, zones: Zones, label: string, hideOutline = false) {
  await page.mouse.move(0, 0);
  const actual = await artworkScreenshot(surface, label, hideOutline);
  const prefix = path.join(artifacts, `${label}-${++screenshotSerial}`);
  writeFileSync(`${prefix}-actual.png`, actual);
  writeFileSync(`${prefix}-pdfium-reference.png`, expected);
  assertCompositionPngMatches({ actual, expected, page: pageSize,
    regions: [{ name: 'source', bounds: zones.source }, { name: 'target', bounds: zones.target }],
    channelTolerance: 8, neighborhoodRadius: 0 });
}

async function reopenedPdfPixels(page: Page, exportedPath: string, label: string,
  inspectReference?: (referencePage: Page) => Promise<void>): Promise<Buffer> {
  const browser = page.context().browser();
  expect(browser).toBeTruthy();
  const viewport = page.viewportSize() || { width: 1280, height: 720 };
  const referenceContext = await browser!.newContext({ baseURL: new URL(page.url()).origin,
    viewport, deviceScaleFactor: await page.evaluate(() => window.devicePixelRatio) });
  const referencePage = await referenceContext.newPage();
  if (inspectReference) await referencePage.addInitScript(() => {
    (window as any).__fernworkPdfDebug = true;
  });
  const errors: string[] = [];
  referencePage.on('pageerror', error => errors.push(`pageerror: ${error.message}`));
  referencePage.on('requestfailed', request => errors.push(`requestfailed: ${request.url()} ${request.failure()?.errorText || ''}`));
  try {
    const referenceSurface = await openPdf(referencePage, exportedPath);
    const renderedRevision = await revision(referencePage);
    await expect(referencePage.locator('.oo-pdf-page-canvas').first()).toHaveAttribute(
      'data-render-revision', String(renderedRevision), { timeout: 30_000 });
    await referencePage.mouse.move(0, 0);
    const rasterGeometry = await referenceSurface.locator('canvas.oo-pdf-page-canvas').evaluate(canvas => ({
      width: (canvas as HTMLCanvasElement).width, height: (canvas as HTMLCanvasElement).height,
      css: canvas.getBoundingClientRect().toJSON(),
      renderScale: (canvas as HTMLElement).dataset.renderScale,
      renderRevision: (canvas as HTMLElement).dataset.renderRevision,
    }));
    writeFileSync(path.join(artifacts, `${label}-native-raster-geometry.json`),
      JSON.stringify(rasterGeometry, null, 2));
    // Capture native backing pixels and record their resampling scale. Keep
    // this independent of the compositor's B/S/U preview bitmap.
    const base64 = await referenceSurface.locator('canvas.oo-pdf-page-canvas').evaluate(canvas => {
      const source = canvas as HTMLCanvasElement;
      const bounds = source.getBoundingClientRect();
      const target = document.createElement('canvas');
      target.width = Math.round(bounds.width);
      target.height = Math.round(bounds.height);
      target.getContext('2d')!.drawImage(source, 0, 0, target.width, target.height);
      return target.toDataURL('image/png').split(',')[1];
    });
    const pixels = Buffer.from(base64, 'base64');
    writeFileSync(path.join(artifacts, `${label}-reopened-pdfium.png`), pixels);
    if (inspectReference) await inspectReference(referencePage);
    return pixels;
  } catch (error) {
    writeFileSync(path.join(artifacts, `${label}-reference-open-errors.json`),
      JSON.stringify({ errors }, null, 2));
    throw error;
  } finally { await referenceContext.close(); }
}

async function inspectVerifiedFrame(page: Page) {
  const result = await page.evaluate(async () => {
    const engine = (window as any).__fernworkPdfDebugRuntime?.engine;
    if (!engine?.inspectPage) throw new Error('Verified-frame geometry requires the PDFium debug runtime.');
    const inspected = await engine.inspectPage({ pageIndex: 0 });
    const frames = (inspected.objects || []).filter((object: any) =>
      object?.textFrame === true && object?.nested !== true &&
      String(object?.text || '').includes('ALPHA BAND THREE'));
    if (frames.length !== 1) throw new Error(`Expected one native verified Form, found ${frames.length}.`);
    const frame = frames[0];
    const matrix = Array.isArray(frame.matrix) ? frame.matrix
      : ['a', 'b', 'c', 'd', 'e', 'f'].map(key => Number(frame.matrix?.[key]));
    const rawPageBounds = frame.pageBounds;
    const pageBounds = rawPageBounds && Number.isFinite(rawPageBounds.left) &&
      Number.isFinite(rawPageBounds.bottom) && Number.isFinite(rawPageBounds.right) &&
      Number.isFinite(rawPageBounds.top)
      ? { x: rawPageBounds.left, y: rawPageBounds.bottom,
        width: rawPageBounds.right - rawPageBounds.left,
        height: rawPageBounds.top - rawPageBounds.bottom }
      : frame.pageBounds;
    const rawAppearanceBounds = frame.bounds;
    const appearanceBounds = rawAppearanceBounds && Number.isFinite(rawAppearanceBounds.left) &&
      Number.isFinite(rawAppearanceBounds.bottom) && Number.isFinite(rawAppearanceBounds.right) &&
      Number.isFinite(rawAppearanceBounds.top)
      ? { x: rawAppearanceBounds.left, y: rawAppearanceBounds.bottom,
        width: rawAppearanceBounds.right - rawAppearanceBounds.left,
        height: rawAppearanceBounds.top - rawAppearanceBounds.bottom }
      : null;
    return { pageId: inspected.pageId, revision: inspected.revision,
      stableId: frame.stableId, objectIndex: frame.objectIndex,
      matrix, pageBounds, rawPageBounds, bounds: frame.bounds, appearanceBounds,
      childCount: frame.form?.children?.length ?? null };
  });
  expect(result.stableId).toBeTruthy();
  expect(result.matrix).toHaveLength(6);
  expect(result.pageBounds).toBeTruthy();
  expect(result.appearanceBounds, 'all three painted frame lines need native bounds').toBeTruthy();
  return result;
}

async function verifiedFramePageCanvasPixels(surface: Locator, label: string) {
  const base64 = await surface.locator('canvas.oo-pdf-page-canvas').evaluate(canvas => {
    const source = canvas as HTMLCanvasElement;
    const bounds = source.getBoundingClientRect();
    const output = document.createElement('canvas');
    output.width = Math.round(bounds.width);
    output.height = Math.round(bounds.height);
    output.getContext('2d')!.drawImage(source, 0, 0, output.width, output.height);
    return output.toDataURL('image/png').split(',')[1];
  });
  const pixels = Buffer.from(base64, 'base64');
  writeFileSync(path.join(artifacts, `${label}-raw-page-canvas.png`), pixels);
  return pixels;
}

async function renderVerifiedFrameWithoutTarget(page: Page, frame: Awaited<ReturnType<typeof inspectVerifiedFrame>>,
  label: string) {
  const base64 = await page.evaluate(async ({ stableId, pageId, label }) => {
    const engine = (window as any).__fernworkPdfDebugRuntime?.engine;
    const canvas = document.querySelector('canvas.oo-pdf-page-canvas') as HTMLCanvasElement | null;
    if (!engine?.render || !canvas) throw new Error('Missing PDFium render or current page canvas.');
    const scale = Number(canvas.dataset.renderScale);
    if (!(scale > 0)) throw new Error('Current native raster scale is unavailable.');
    const controller = new AbortController();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const render = engine.render({ pageId, pageIndex: 0, scale,
      rotation: 0, annotationMode: 'semantic-overlays',
      hiddenNativeStableIds: [stableId], hiddenAnnotationObjectNumbers: [],
      byteOrder: 'RGBA', priority: 0, signal: controller.signal,
      jobId: `${label}-without-target-${crypto.randomUUID()}` });
    const raster = await Promise.race([render, new Promise<never>((_resolve, reject) => {
      timeout = setTimeout(() => {
        controller.abort();
        reject(new Error('Target-hidden PDFium reference render exceeded 20 seconds.'));
      }, 20_000);
    })]).finally(() => { if (timeout) clearTimeout(timeout); });
    if (raster.format !== 'RGBA' || raster.width !== canvas.width || raster.height !== canvas.height ||
        raster.stride !== raster.width * 4 || raster.revision !== engine.revision) {
      throw new Error('Target-hidden native reference differs from the committed raster generation.');
    }
    const backing = document.createElement('canvas');
    backing.width = raster.width;
    backing.height = raster.height;
    const context = backing.getContext('2d');
    if (!context) throw new Error('Target-hidden native reference canvas is unavailable.');
    const raw = raster.pixels instanceof Uint8Array
      ? raster.pixels : new Uint8Array(raster.pixels);
    if (raw.byteLength !== raster.width * raster.height * 4) {
      throw new Error('Target-hidden native reference has an unexpected RGBA byte length.');
    }
    const pixels = new Uint8ClampedArray(raw.buffer, raw.byteOffset, raw.byteLength);
    context.putImageData(new ImageData(pixels, raster.width, raster.height), 0, 0);
    const displayed = document.createElement('canvas');
    const bounds = canvas.getBoundingClientRect();
    displayed.width = Math.round(bounds.width);
    displayed.height = Math.round(bounds.height);
    displayed.getContext('2d')!.drawImage(backing, 0, 0, displayed.width, displayed.height);
    return displayed.toDataURL('image/png').split(',')[1];
  }, { stableId: frame.stableId, pageId: frame.pageId, label });
  const pixels = Buffer.from(base64, 'base64');
  writeFileSync(path.join(artifacts, `${label}-p1-without-target-native.png`), pixels);
  return pixels;
}

async function assertVerifiedFrameNativeGeometry(page: Page, surface: Locator,
  before: Awaited<ReturnType<typeof inspectVerifiedFrame>>,
  committed: Awaited<ReturnType<typeof inspectVerifiedFrame>>,
  restored: Awaited<ReturnType<typeof inspectVerifiedFrame>>,
  pageSize: { width: number; height: number }, label: string) {
  const presentation = await surface.evaluate((node, pageWidth) => {
    const overlay = node.querySelector('.oo-pdf-drag-composition');
    const sprite = overlay?.querySelector('canvas.oo-pdf-drag-composition-layer.is-sprite') as HTMLElement | null;
    const destination = overlay?.querySelector('.oo-pdf-drag-composition-window.is-destination');
    const pageCanvas = node.querySelector('canvas.oo-pdf-page-canvas') as HTMLCanvasElement | null;
    if (!sprite || !pageCanvas) throw new Error('The native Form sprite is not visible for G5 geometry.');
    const transform = new DOMMatrixReadOnly(getComputedStyle(sprite).transform);
    return { cssDx: transform.m41, cssDy: transform.m42,
      zoom: (node as HTMLElement).clientWidth / pageWidth,
      devicePixelRatio: window.devicePixelRatio,
      pageCanvas: { width: pageCanvas.width, height: pageCanvas.height,
        css: pageCanvas.getBoundingClientRect().toJSON(),
        renderScale: pageCanvas.dataset.renderScale },
      overlay: overlay?.getBoundingClientRect().toJSON(),
      destination: destination?.getBoundingClientRect().toJSON() };
  }, pageSize.width);
  const nativeDx = committed.matrix[4] - restored.matrix[4];
  const nativeDy = committed.matrix[5] - restored.matrix[5];
  const screenDx = nativeDx * presentation.zoom;
  const screenDy = -nativeDy * presentation.zoom;
  const geometry = { before, committed, restored, presentation,
    nativeDeltaPdf: { x: nativeDx, y: nativeDy },
    intendedScreenDelta: { x: screenDx, y: screenDy },
    previewMinusCommittedCss: {
      x: presentation.cssDx - screenDx,
      y: presentation.cssDy - screenDy,
    },
    nativeBoundsDeltaPdf: {
      x: committed.pageBounds.x - restored.pageBounds.x,
      y: committed.pageBounds.y - restored.pageBounds.y,
    },
    appearanceBoundsDeltaPdf: {
      x: committed.appearanceBounds!.x - restored.appearanceBounds!.x,
      y: committed.appearanceBounds!.y - restored.appearanceBounds!.y,
    },
    nativeDeviceDelta: {
      x: nativeDx * presentation.pageCanvas.width / pageSize.width,
      y: -nativeDy * presentation.pageCanvas.height / pageSize.height,
    },
  };
  writeFileSync(path.join(artifacts, `${label}-g5-native-preview-geometry.json`),
    JSON.stringify(geometry, null, 2));
  expect(before.objectIndex).toBe(committed.objectIndex);
  expect(Math.abs(before.matrix[4] - restored.matrix[4])).toBeLessThan(0.01);
  expect(Math.abs(before.matrix[5] - restored.matrix[5])).toBeLessThan(0.01);
  expect(Math.abs(geometry.previewMinusCommittedCss.x), 'G5 X: preview must match native committed move').toBeLessThanOrEqual(0.1);
  expect(Math.abs(geometry.previewMinusCommittedCss.y), 'G5 Y: preview must match native committed move').toBeLessThanOrEqual(0.1);
  expect(Math.abs((committed.pageBounds.x - restored.pageBounds.x) - nativeDx)).toBeLessThan(0.01);
  expect(Math.abs((committed.pageBounds.y - restored.pageBounds.y) - nativeDy)).toBeLessThan(0.01);
  expect(Math.abs(geometry.appearanceBoundsDeltaPdf.x - nativeDx)).toBeLessThan(0.01);
  expect(Math.abs(geometry.appearanceBoundsDeltaPdf.y - nativeDy)).toBeLessThan(0.01);
  return geometry;
}

function verifiedFrameTargetPixelBounds(bounds: Rect, pageSize: { width: number; height: number }): Rect {
  const margin = 4;
  const x = Math.max(0, bounds.x - margin);
  const y = Math.max(0, pageSize.height - bounds.y - bounds.height - margin);
  return { x, y, width: Math.min(pageSize.width - x, bounds.width + 2 * margin),
    height: Math.min(pageSize.height - y, bounds.height + 2 * margin) };
}

function verifiedFrameLinePixelBounds(frame: Awaited<ReturnType<typeof inspectVerifiedFrame>>,
  pageSize: { width: number; height: number }) {
  // The fixture writes one Form with a 24 pt first line and 1.2 line height.
  // inspectPage.pageBounds describes that semantic first line only. The
  // separate native appearanceBounds must cover all three painted lines.
  const pitch = 24 * 1.2;
  const first = frame.pageBounds;
  const appearance = frame.appearanceBounds!;
  expect(Math.abs(first.y + first.height - (appearance.y + appearance.height)))
    .toBeLessThan(0.1);
  expect(Math.abs(first.y - 2 * pitch - appearance.y)).toBeLessThan(1);
  const lines = [0, 1, 2].map(index => verifiedFrameTargetPixelBounds({
    ...first, y: first.y - index * pitch,
  }, pageSize));
  return lines;
}

function assertVerifiedFrameHiddenReference(committed: Buffer, withoutTarget: Buffer,
  target: Rect, label: string) {
  const expected = decodePng(committed), hidden = decodePng(withoutTarget);
  expect(hidden.width).toBe(expected.width);
  expect(hidden.height).toBe(expected.height);
  let changed = 0;
  for (let y = Math.floor(target.y); y < Math.ceil(target.y + target.height); y++) {
    for (let x = Math.floor(target.x); x < Math.ceil(target.x + target.width); x++) {
      const index = (y * expected.width + x) * 4;
      if (Math.max(...[0, 1, 2].map(channel =>
        Math.abs(expected.rgba[index + channel] - hidden.rgba[index + channel]))) > 24) changed++;
    }
  }
  writeFileSync(path.join(artifacts, `${label}-p1-without-target-proof.json`),
    JSON.stringify({ changedPixels: changed, targetPixelBounds: target,
      width: expected.width, height: expected.height }, null, 2));
  expect(changed, 'native target-hidden reference must actually remove the Form ink').toBeGreaterThan(200);
}

async function verifyHeldAgainstExport(page: Page, surface: Locator, target: Locator,
  pageSize: { width: number; height: number }, delta: { x: number; y: number }, label: string,
  phase: 'fractional' | 'integer' = 'fractional') {
  const nativeFrame = label.startsWith('verified-frame');
  const diagnoseNativeFrame = nativeFrame;
  let hit = nativeFrame ? await exposedTextFramePoint(target, `${label}-first`) : undefined;
  if (hit) {
    await page.mouse.click(hit.x, hit.y);
    // The hit rule (PDF-A17) must give a click on exposed text to the text, not to a fill behind it.
    await expect(target, 'a click on the exposed text frame selects it').toHaveClass(/is-selected/);
  } else await target.click();
  const initialFrame = diagnoseNativeFrame ? await inspectVerifiedFrame(page) : null;
  const source = await pdfBounds(surface, target, pageSize);
  const zones = { source: expand(source, 15, pageSize), target: expand(translate(source, delta), 15, pageSize) };
  await page.mouse.move(0, 0);
  const beforeSurfacePixels = await artworkScreenshot(surface, `${label}-before`);
  const beforePixels = nativeFrame
    ? await verifiedFramePageCanvasPixels(surface, `${label}-initial-p0`) : beforeSurfacePixels;
  if (nativeFrame) {
    writeFileSync(path.join(artifacts, `${label}-initial-p0-surface.png`), beforeSurfacePixels);
    const overlapCandidates = await surface.evaluate(node =>
      [...node.querySelectorAll('[data-selection-key].is-overlap-candidate')].map(candidate => ({
        key: candidate.getAttribute('data-selection-key'),
        className: (candidate as HTMLElement).className,
        rect: candidate.getBoundingClientRect().toJSON(),
        outline: getComputedStyle(candidate).outline,
      })));
    writeFileSync(path.join(artifacts, `${label}-initial-p0-overlap-candidates.json`),
      JSON.stringify(overlapCandidates, null, 2));
    const surfaceVersusCanvas = compareCompositionPng({ actual: beforeSurfacePixels, expected: beforePixels,
      page: pageSize,
      regions: [{ name: 'source', bounds: zones.source }, { name: 'target', bounds: zones.target }],
      channelTolerance: 8, neighborhoodRadius: 0 });
    writeFileSync(path.join(artifacts, `${label}-initial-p0-surface-vs-canvas.json`),
      JSON.stringify(surfaceVersusCanvas, null, 2));
    // The 2400ms hit-cycle marker is selectable UI chrome, not PDF paint. Its
    // native-object layer can be above the B/S/U overlay; retain the unsuppressed
    // initial evidence above, then remove only that outline for paint oracles.
    await page.addStyleTag({ content:
      '.oo-pdf-page-surface [data-selection-key].is-overlap-candidate { outline: none !important; box-shadow: none !important; }' });
  }
  await exportedPdf(page, `${label}-before`);
  const before = await revision(page);
  if (nativeFrame) hit = await exposedTextFramePoint(target, `${label}-initial-commit`);
  await performDrag(page, surface, target, delta, pageSize, false, hit);
  await waitRevision(page, before);
  await expect(page.locator(overlay)).toHaveCount(0);
  await waitPaintedRevision(page);
  const liveCommittedFrame = diagnoseNativeFrame ? await inspectVerifiedFrame(page) : null;
  const committed = await exportedPdf(page, `${label}-committed-reference`);
  const freshReference: { current?: { frame: Awaited<ReturnType<typeof inspectVerifiedFrame>>;
    withoutTarget: Buffer } } = {};
  const committedPixels = await reopenedPdfPixels(page, committed, `${label}-p1`,
    diagnoseNativeFrame ? async referencePage => {
      writeFileSync(path.join(artifacts, `${label}-fresh-reference-stage.json`),
        JSON.stringify({ stage: 'captured-exported-p1-canvas' }, null, 2));
      const frame = await inspectVerifiedFrame(referencePage);
      writeFileSync(path.join(artifacts, `${label}-fresh-reference-stage.json`),
        JSON.stringify({ stage: 'inspected-exported-p1-form', stableId: frame.stableId }, null, 2));
      const withoutTarget = await renderVerifiedFrameWithoutTarget(referencePage, frame, label);
      freshReference.current = { frame, withoutTarget };
      writeFileSync(path.join(artifacts, `${label}-fresh-reference-stage.json`),
        JSON.stringify({ stage: 'rendered-target-hidden-p1', stableId: frame.stableId }, null, 2));
    } : undefined);
  const committedFrame = freshReference.current?.frame || null;
  const committedWithoutTarget = freshReference.current?.withoutTarget || null;
  if (liveCommittedFrame && committedFrame) {
    const nativePersistence = { liveCommittedFrame, freshExportedFrame: committedFrame,
      matrixError: liveCommittedFrame.matrix.map((value: number, index: number) =>
        committedFrame.matrix[index] - value) };
    writeFileSync(path.join(artifacts, `${label}-g5-exported-native-geometry.json`),
      JSON.stringify(nativePersistence, null, 2));
    expect(liveCommittedFrame.objectIndex).toBe(committedFrame.objectIndex);
    expect(Math.max(...nativePersistence.matrixError.map((value: number) => Math.abs(value))))
      .toBeLessThan(0.01);
  }
  const targetPixelBounds = committedFrame
    ? verifiedFrameTargetPixelBounds(committedFrame.appearanceBounds!, pageSize) : null;
  if (committedWithoutTarget && targetPixelBounds) {
    assertVerifiedFrameHiddenReference(committedPixels, committedWithoutTarget, targetPixelBounds, label);
  }
  const undoBefore = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await waitRevision(page, undoBefore);
  await expect(page.locator(overlay)).toHaveCount(0);
  await waitPaintedRevision(page);
  // The hit-cycle UI deliberately draws 1px outlines on overlapping objects
  // before any gesture. Compare native P0 canvas pixels across Undo here; the
  // separate surface-vs-canvas artifact above retains the chrome diagnostic.
  const restoredNativePixels = await verifiedFramePageCanvasPixels(surface,
    `${label}-restored-before-gate`);
  const restoredNativeComparison = compareCompositionPng({
    actual: restoredNativePixels, expected: beforePixels, page: pageSize,
    regions: [{ name: 'source', bounds: zones.source }, { name: 'target', bounds: zones.target }],
    channelTolerance: 8, neighborhoodRadius: 0,
  });
  writeFileSync(path.join(artifacts, `${label}-restored-native-p0-comparison.json`),
    JSON.stringify(restoredNativeComparison, null, 2));
  expect(restoredNativeComparison.pass, 'Undo must restore the P0 native page raster').toBe(true);
  const restoredFrame = diagnoseNativeFrame ? await inspectVerifiedFrame(page) : null;
  hit = nativeFrame ? await exposedTextFramePoint(target, `${label}-held`) : undefined;
  // A tap on an already-selected overlapping Form deliberately cycles to the
  // next object after 450 ms. Keep the selected Form for the following drag.
  if (!(await target.evaluate(node => node.classList.contains('is-selected')))) {
    if (hit) await page.mouse.click(hit.x, hit.y);
    else await target.click();
  }
  await expect(target).toHaveClass(/is-selected/);
  await installGates(page);
  try { await performDrag(page, surface, target, delta, pageSize, true, hit); }
  catch (error) {
    const diagnostic = await page.evaluate(() => ({
      preview: (window as any).__fernworkPdfDragPreview,
      revision: (window as any).__fernworkPdfSession?.revision,
      selected: [...document.querySelectorAll('.oo-pdf-textbox.is-selected, .oo-pdf-imagebox.is-selected, .oo-pdf-object.is-selected')]
        .map(node => ({ sourceId: (node as HTMLElement).dataset.sourceId,
          sourceText: (node as HTMLElement).dataset.sourceText,
          classes: (node as HTMLElement).className,
          bounds: node.getBoundingClientRect().toJSON(),
          status: node.querySelector('[role="status"]')?.textContent })),
      nativeOverlays: document.querySelectorAll('.oo-pdf-drag-composition').length,
      outlines: document.querySelectorAll('.oo-pdf-release-outline').length,
      gateCount: (window as any).__dragReleaseGateState?.commits?.length,
    }));
    writeFileSync(path.join(artifacts, `${label}-native-overlay-failure.json`),
      JSON.stringify(diagnostic, null, 2));
    throw error;
  }
  if (nativeFrame) {
    const identity = await page.evaluate(() => (window as any).__fernworkPdfDragPreview);
    const intendedId = await target.getAttribute('data-source-id');
    expect(identity?.sourceId, 'held native preview must target the selected text frame').toBe(intendedId);
    expect(identity?.targetKind).toBe('form');
  }
  const heldGeometry = await page.evaluate(() => ({
    preview: (window as any).__fernworkPdfDragPreview,
    pageCanvas: [...document.querySelectorAll('canvas.oo-pdf-page-canvas')].map(canvas => ({
      width: (canvas as HTMLCanvasElement).width, height: (canvas as HTMLCanvasElement).height,
      css: canvas.getBoundingClientRect().toJSON(),
      renderScale: (canvas as HTMLElement).dataset.renderScale,
    })),
    overlays: [...document.querySelectorAll('.oo-pdf-drag-composition')].map(node => ({
      kind: (node as HTMLElement).dataset.previewKind,
      bounds: node.getBoundingClientRect().toJSON(),
    })),
  }));
  writeFileSync(path.join(artifacts, `${label}-held-raster-geometry.json`),
    JSON.stringify(heldGeometry, null, 2));
  if (initialFrame && committedFrame && restoredFrame) {
    const geometry = await assertVerifiedFrameNativeGeometry(page, surface,
      initialFrame, committedFrame, restoredFrame, pageSize, label);
    expect(Math.abs(geometry.nativeDeltaPdf.x - delta.x)).toBeLessThan(0.01);
    expect(Math.abs(geometry.nativeDeltaPdf.y - delta.y)).toBeLessThan(0.01);
  }
  expect(committedFrame && committedWithoutTarget && targetPixelBounds).toBeTruthy();
  const frameLines = verifiedFrameLinePixelBounds(committedFrame!, pageSize);
  const measureHeldFrame = async (stage: string) => {
    const actual = await artworkScreenshot(surface, `${label}-${stage}`);
    const image = decodePng(actual);
    const geometry = await surface.evaluate(node => {
      const pageCanvas = node.querySelector('canvas.oo-pdf-page-canvas') as HTMLCanvasElement | null;
      const sprite = node.querySelector('canvas.oo-pdf-drag-composition-layer.is-sprite') as HTMLCanvasElement | null;
      if (!pageCanvas || !sprite) throw new Error('Held native Form layers are not ready');
      const pageRect = pageCanvas.getBoundingClientRect();
      const spriteRect = sprite.getBoundingClientRect();
      return { surface: node.getBoundingClientRect().toJSON(),
        pageBackingPixelsPerCss: { x: pageCanvas.width / pageRect.width,
          y: pageCanvas.height / pageRect.height },
        previewBackingPixelsPerCss: { x: sprite.width / spriteRect.width,
          y: sprite.height / spriteRect.height } };
    });
    const pixelGeometry = {
      screenshotPixelsPerCss: { x: image.width / geometry.surface.width,
        y: image.height / geometry.surface.height },
      previewBackingPixelsPerCss: geometry.previewBackingPixelsPerCss,
      pageBackingPixelsPerCss: geometry.pageBackingPixelsPerCss,
    };
    const pagePhaseY = Math.abs(delta.y) * geometry.pageBackingPixelsPerCss.y *
      geometry.surface.height / pageSize.height;
    const phaseDistance = Math.abs(pagePhaseY - Math.round(pagePhaseY));
    if (phase === 'integer') expect(phaseDistance, 'integer backing-phase control').toBeLessThan(0.01);
    else expect(phaseDistance, 'fractional backing phase must be measured, not assumed').toBeGreaterThan(0.05);
    const phaseResult = comparePhaseAwareCompositionRegistration({
      actual, expected: committedPixels, expectedWithoutTarget: committedWithoutTarget!,
      targetPixelBounds: targetPixelBounds!, linePixelBounds: frameLines,
      pixelGeometry, phase,
    });
    const content = compareScaleAwareCompositionPng(actual, committedPixels);
    const strict = compareCompositionPng({ actual, expected: committedPixels, page: pageSize,
      regions: [{ name: 'source', bounds: zones.source }, { name: 'target', bounds: zones.target }],
      channelTolerance: 8, neighborhoodRadius: 0 });
    const evidence = { phase, pagePhaseY, phaseDistance, pixelGeometry,
      fullNativeBounds: committedFrame!.appearanceBounds, linePixelBounds: frameLines,
      phaseResult, content, strict };
    writeFileSync(path.join(artifacts, `${label}-${stage}-phase-evidence.json`),
      JSON.stringify(evidence, null, 2));
    writeFileSync(path.join(artifacts, `${label}-${stage}-phase-actual.png`), actual);
    expect(content.pass, 'G1/G2 content and paint-order comparison').toBe(true);
    expect(phaseResult.pass, 'G3-phase per-line native ink and G4 RGB backdrop').toBe(true);
    if (phase === 'integer') expect(strict.pass, 'integer phase retains the original strict pixel gate').toBe(true);
  };
  await measureHeldFrame('held-commit');
  await assertNoHeldFrameGap(page);
  await releaseGate(page, 'commits', 0);
  await expect.poll(() => gateCount(page, 'tiles')).toBeGreaterThan(0);
  await measureHeldFrame('held-tile');
  await assertNoHeldFrameGap(page);
  await releaseAllTiles(page);
  await expect(page.locator(overlay)).toHaveCount(0);
  await assertSameEngineReference(page, surface, committedPixels, pageSize, zones, `${label}-painted`);
}

// `without` (the page before the shape was drawn): a drawn shape is taken off the page while it is held (interaction/annotation-lift.js): from the release on the
// page looks as the committed file does, with nothing at the old place. Else the original stays until the paint.
async function verifyFallbackHeldAgainstExport(page: Page, surface: Locator, target: Locator,
  pageSize: { width: number; height: number }, delta: { x: number; y: number }, label: string, { without = null as Buffer | null } = {}) {
  await target.click();
  const source = await pdfBounds(surface, target, pageSize);
  const zones = { source: expand(source, 15, pageSize), target: expand(translate(source, delta), 15, pageSize) };
  await page.mouse.move(0, 0);
  const beforePixels = await artworkScreenshot(surface, `${label}-before`);
  await exportedPdf(page, `${label}-before`);
  const before = await revision(page);
  await performDrag(page, surface, target, delta, pageSize, false);
  await waitRevision(page, before);
  await expect(page.locator(fallbackOutline)).toHaveCount(0);
  await waitPaintedRevision(page);
  const committed = await exportedPdf(page, `${label}-committed-reference`);
  const committedPixels = await reopenedPdfPixels(page, committed, `${label}-p1`);
  const undoBefore = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await waitRevision(page, undoBefore);
  await waitPaintedRevision(page);
  await assertSameEngineReference(page, surface, beforePixels, pageSize, zones, `${label}-restored-before-gate`);
  await target.click();
  const sourceBox = await target.boundingBox();
  expect(sourceBox).toBeTruthy();
  await installGates(page);
  await performDrag(page, surface, target, delta, pageSize, false);
  await expect.poll(() => gateCount(page, 'commits')).toBeGreaterThan(0);
  await assertFallbackOutlineAt(page, surface, sourceBox!, pageSize, delta);
  await startOverlayMonitor(page, fallbackOutline);
  writeFileSync(path.join(artifacts, `${label}-held-outline.png`), await artworkScreenshot(surface, label));
  // The held shape is the browser's drawing, the committed one PDFium's: their edges are smoothed differently (up to 70
  // levels in the edge's own pixels), so there the shape's place is measured instead, to a third of a pixel. Everything
  // else keeps the strict limits: the old place must be empty, the inside equal.
  const assertHeld = async (name: string) => {
    if (!without) { await assertSameEngineReference(page, surface, beforePixels, pageSize, zones, `${name}-original-p0`, true); return; }
    await page.mouse.move(0, 0);
    const actual = await artworkScreenshot(surface, name, true);
    writeFileSync(test.info().outputPath(`${name}-held.png`), actual);
    writeFileSync(test.info().outputPath(`${name}-committed.png`), committedPixels);
    const strict = compareCompositionPng({ actual, expected: committedPixels, page: pageSize, channelTolerance: 8, neighborhoodRadius: 0,
      regions: [{ name: 'source', bounds: zones.source }, { name: 'target', bounds: zones.target }] });
    expect(strict.regions[0].pass, `${name}: nothing is left at the old place (${JSON.stringify(strict.regions[0])})`).toBe(true);
    expect(strict.page.badPixelRatio, `${name}: the page beside the shape is unchanged`).toBeLessThan(0.02);
    const content = compareScaleAwareCompositionPng(actual, committedPixels);
    const { width } = decodePng(actual), scale = width / pageSize.width, target = zones.target;
    const place = compareCompositionRegistration({ actual, expected: committedPixels, expectedWithoutTarget: without, coarserRasterScale: 1,
      targetPixelBounds: { x: target.x * scale, y: (pageSize.height - target.y - target.height) * scale, width: target.width * scale, height: target.height * scale } });
    expect(content.pass, `${name}: the inside is equal, only edges are smoothed differently (${JSON.stringify(content)})`).toBe(true);
    expect(place.pass, `${name}: the shape stands where it will be (${JSON.stringify(place)})`).toBe(true);
  };
  await assertHeld(`${label}-held`);
  await assertNoHeldFrameGap(page);
  await releaseGate(page, 'commits', 0);
  await expect.poll(() => gateCount(page, 'tiles')).toBeGreaterThan(0);
  await expect(page.locator(fallbackOutline)).toBeVisible();
  await assertHeld(`${label}-held-tile`);
  await assertNoHeldFrameGap(page);
  await releaseAllTiles(page);
  await expect(page.locator(fallbackOutline)).toHaveCount(0);
  await assertSameEngineReference(page, surface, committedPixels, pageSize, zones, `${label}-painted`);
}

test('verified native text frame keeps committed appearance while release is held', { tag: '@critical' }, async ({ page }, info) => {
  await page.addInitScript(() => { (window as any).__fernworkPdfDebug = true; });
  await page.setViewportSize({ width: 1440, height: 1000 });
  const pdf = info.outputPath('verified-frame.pdf');
  execFileSync(process.execPath, ['test/helpers/create-rich-overflow-drag-fixture.mjs', pdf, 'visible']);
  const document = await PDFDocument.load(readFileSync(pdf));
  const pageSize = document.getPage(0).getSize();
  const surface = await openPdf(page, pdf);
  const frame = page.locator('.oo-pdf-textbox[data-source-text*="ALPHA BAND THREE"]');
  await expect(frame).toHaveCount(1);
  await verifyHeldAgainstExport(page, surface, frame, pageSize, { x: 42, y: -22 }, 'verified-frame');
});

async function matchVerifiedFramePreviewScale(page: Page, surface: Locator) {
  const canvas = surface.locator('canvas.oo-pdf-page-canvas');
  const scale = Number(await canvas.getAttribute('data-render-scale'));
  expect(scale).toBeGreaterThan(1);
  await page.evaluate(scale => {
    const engine = (window as any).__fernworkPdfDebugRuntime?.engine;
    if (!engine?.renderDragComposition) throw new Error('Missing PDFium debug runtime for matched-scale control');
    const original = engine.renderDragComposition.bind(engine);
    engine.renderDragComposition = (payload: any) => original({ ...payload, scale });
  }, scale);
  return scale;
}

test('verified native text frame matches committed pixels when preview and page use one raster scale', async ({ page }, info) => {
  await page.addInitScript(() => { (window as any).__fernworkPdfDebug = true; });
  await page.setViewportSize({ width: 1440, height: 1000 });
  const pdf = info.outputPath('verified-frame-matched-scale.pdf');
  execFileSync(process.execPath, ['test/helpers/create-rich-overflow-drag-fixture.mjs', pdf, 'visible']);
  const document = await PDFDocument.load(readFileSync(pdf));
  const pageSize = document.getPage(0).getSize();
  const surface = await openPdf(page, pdf);
  await matchVerifiedFramePreviewScale(page, surface);
  const frame = page.locator('.oo-pdf-textbox[data-source-text*="ALPHA BAND THREE"]');
  await expect(frame).toHaveCount(1);
  await verifyHeldAgainstExport(page, surface, frame, pageSize, { x: 42, y: -22 },
    'verified-frame-matched-scale');
});

test('verified native text frame has an integer-bitmap-translation control', async ({ page }, info) => {
  await page.addInitScript(() => { (window as any).__fernworkPdfDebug = true; });
  await page.setViewportSize({ width: 1440, height: 1000 });
  const pdf = info.outputPath('verified-frame-integer-bitmap-translation.pdf');
  execFileSync(process.execPath, ['test/helpers/create-rich-overflow-drag-fixture.mjs', pdf, 'visible']);
  const document = await PDFDocument.load(readFileSync(pdf));
  const pageSize = document.getPage(0).getSize();
  const surface = await openPdf(page, pdf);
  await matchVerifiedFramePreviewScale(page, surface);
  const backing = await surface.locator('canvas.oo-pdf-page-canvas').evaluate(canvas => ({
    width: (canvas as HTMLCanvasElement).width,
    height: (canvas as HTMLCanvasElement).height,
  }));
  // The source Form is re-rasterized after commit. A whole-bitmap-pixel move
  // distinguishes a raster phase effect from an incorrect committed position.
  const delta = { x: 0, y: -88 };
  expect(Math.abs(delta.x * backing.width / pageSize.width - Math.round(delta.x * backing.width / pageSize.width)))
    .toBeLessThan(1e-6);
  expect(Math.abs(delta.y * backing.height / pageSize.height - Math.round(delta.y * backing.height / pageSize.height)))
    .toBeLessThan(1e-6);
  const frame = page.locator('.oo-pdf-textbox[data-source-text*="ALPHA BAND THREE"]');
  await expect(frame).toHaveCount(1);
  await verifyHeldAgainstExport(page, surface, frame, pageSize, delta,
    'verified-frame-integer-bitmap-translation', 'integer');
});

test.describe('verified native text frame at DPR 2', () => {
  test.use({ deviceScaleFactor: 2 });
  test('keeps exact geometry and bounded per-line phase over the photograph', async ({ page }, info) => {
    await page.addInitScript(() => { (window as any).__fernworkPdfDebug = true; });
    await page.setViewportSize({ width: 1440, height: 1000 });
    const pdf = info.outputPath('verified-frame-dpr2.pdf');
    execFileSync(process.execPath, ['test/helpers/create-rich-overflow-drag-fixture.mjs', pdf, 'visible']);
    const document = await PDFDocument.load(readFileSync(pdf));
    const pageSize = document.getPage(0).getSize();
    const surface = await openPdf(page, pdf);
    const frame = page.locator('.oo-pdf-textbox[data-source-text*="ALPHA BAND THREE"]');
    await expect(frame).toHaveCount(1);
    // Do not force preview scale beyond its 48 MiB admission. A noninteger
    // page-backing delta exercises glyph phase at the actual admitted scale.
    await verifyHeldAgainstExport(page, surface, frame, pageSize,
      { x: 42.37, y: -22.29 }, 'verified-frame-dpr2');
  });
});

test('created text annotation looks as committed from the release on, with nothing at its old place', async ({ page }) => {
  const surface = await openCase(page, 'text-over-raster');
  const before = await revision(page);
  const without = await artworkScreenshot(surface, 'without-text');
  await selectPdfTool(page, 'Text');
  const box = await surface.boundingBox(); expect(box).toBeTruthy();
  await page.mouse.click(box!.x + box!.width * 0.32, box!.y + box!.height * 0.26);
  const editor = page.locator('.oo-pdf-object.type-text textarea').last();
  await expect(editor).toBeVisible();
  await editor.fill('Created handoff');
  await editor.press('Control+Enter');
  await waitRevision(page, before);
  await selectAllObjects(page);
  const target = page.locator('.oo-pdf-object.type-text').last();
  await expect(target).toBeVisible();
  await verifyFallbackHeldAgainstExport(page, surface, target, fixture.page, { x: 40, y: -75 }, 'created-text', { without });
});

test('created image annotation holds original and outline until native paint', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const surface = await openCase(page, 'text-over-raster');
  const before = await revision(page);
  await page.locator('.oo-pdf-shell input[type="file"][accept*="image/"]').first()
    .setInputFiles(path.resolve('test/fixtures/images/img-blue.png'));
  const box = await surface.boundingBox(); expect(box).toBeTruthy();
  await page.mouse.click(box!.x + box!.width * 0.45, box!.y + box!.height * 0.24);
  await waitRevision(page, before);
  await selectAllObjects(page);
  const target = page.locator('.oo-pdf-object.type-image.is-live-committed').last();
  await expect(target).toBeVisible();
  await verifyFallbackHeldAgainstExport(page, surface, target, fixture.page, { x: 55, y: -22 }, 'created-image');
});

test('created rectangle annotation looks as committed from the release on, with nothing at its old place', async ({ page }) => {
  const surface = await openCase(page, 'text-over-raster');
  const before = await revision(page);
  const without = await artworkScreenshot(surface, 'without-rectangle');
  await selectPdfTool(page, 'Rect');
  const box = await surface.boundingBox(); expect(box).toBeTruthy();
  await page.mouse.move(box!.x + box!.width * 0.18, box!.y + box!.height * 0.22);
  await page.mouse.down();
  await page.mouse.move(box!.x + box!.width * 0.31, box!.y + box!.height * 0.37, { steps: 5 });
  await page.mouse.up();
  await waitRevision(page, before);
  await selectAllObjects(page);
  const target = page.locator('.oo-pdf-object.type-rect').last();
  await expect(target).toBeVisible();
  await verifyFallbackHeldAgainstExport(page, surface, target, fixture.page, { x: 58, y: -20 }, 'created-annotation', { without });
});
