import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { clickAndDownload, openPdfTools, selectAllObjects, uploadPdf, saveWorkspaceFromSettings, workerArtifacts } from './util';
import { compareCompositionPng, decodePng } from '../helpers/drag-composition-pixels';

// These are live PDFium descriptors, not synthetic bounds fed to the guard.
// The fixture generator writes ordinary PDF objects with deliberately distinct
// rotation, clipping, Form wrapping, stroke and page-origin geometry.
const artifacts = workerArtifacts('native-aabb-guard');
type Bounds = { left: number; bottom: number; right: number; top: number };
type Scenario = { file: string; kind: 'image' | 'path' | 'form'; viewBox: number[] };
let scenarios: Record<string, Scenario>;

test.beforeAll(() => {
  mkdirSync(artifacts, { recursive: true });
  execFileSync(process.execPath, ['test/helpers/create-native-aabb-guard-fixture.mjs', artifacts]);
  scenarios = JSON.parse(readFileSync(path.join(artifacts, 'metadata.json'), 'utf8'));
});

async function openCase(page: Page, scenario: Scenario) {
  await page.setViewportSize({ width: 1440, height: 1300 });
  await page.addInitScript(() => {
    (window as any).__fernworkPdfDebug = true;
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
  });
  await openPdfTools(page, 'document');
  await uploadPdf(page, scenario.file);
  await expect(page.locator('.oo-pdf-viewport'))
    .toHaveAttribute('data-pdf-session-status', 'open');
  await selectAllObjects(page);
  const first = page.locator('.oo-pdf-page-surface').first();
  await expect(first.locator('canvas.oo-pdf-page-canvas'))
    .toHaveAttribute('data-render-revision', '0', { timeout: 30_000 });
  const selector = scenario.kind === 'image'
    ? '.oo-pdf-imagebox' : `.oo-pdf-native-object.type-${scenario.kind}`;
  const target = first.locator(selector);
  return { first, second: page.locator('.oo-pdf-page-surface').nth(1), target };
}

async function inspect(page: Page, index: number) {
  return page.evaluate(async index => {
    const runtime = (window as any).__fernworkPdfDebugRuntime;
    if (!runtime?.ready || runtime.documentId !== (window as any).__fernworkPdfSession?.documentId)
      throw new Error('The newly opened PDFium runtime is not the active document');
    const result = await runtime.engine.inspectPage({ pageIndex: index });
    return { sessionId: runtime.engine.sessionId, revision: runtime.engine.revision,
      pageEpoch: result.pageEpoch, objects: result.objects };
  }, index);
}

async function pageRaster(page: Page, index: number): Promise<Buffer> {
  const dataUrl = await page.locator('.oo-pdf-page-surface').nth(index)
    .locator('canvas.oo-pdf-page-canvas').evaluate(canvas =>
      (canvas as HTMLCanvasElement).toDataURL('image/png'));
  return Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64');
}

function orangeInk(png: Buffer, bounds: Bounds, viewBox: number[]): number {
  const { width, height, rgba } = decodePng(png);
  const left = Math.max(0, Math.floor((bounds.left - viewBox[0]) / (viewBox[2] - viewBox[0]) * width));
  const right = Math.min(width, Math.ceil((bounds.right - viewBox[0]) / (viewBox[2] - viewBox[0]) * width));
  const top = Math.max(0, Math.floor((viewBox[3] - bounds.top) / (viewBox[3] - viewBox[1]) * height));
  const bottom = Math.min(height, Math.ceil((viewBox[3] - bounds.bottom) / (viewBox[3] - viewBox[1]) * height));
  let count = 0;
  for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
    const offset = (y * width + x) * 4;
    if (rgba[offset] > 155 && rgba[offset + 1] > 50 && rgba[offset + 1] < 150 &&
      rgba[offset + 2] < 105 && rgba[offset + 3] > 240) count++;
  }
  return count;
}

function orangeScreenInk(png: Buffer, rect: { x: number; y: number; width: number; height: number }) {
  const { width, height, rgba } = decodePng(png);
  let count = 0;
  for (let y = Math.max(0, Math.floor(rect.y) + 2); y < Math.min(height, Math.ceil(rect.y + rect.height) - 2); y++)
    for (let x = Math.max(0, Math.floor(rect.x) + 2); x < Math.min(width, Math.ceil(rect.x + rect.width) - 2); x++) {
      const offset = (y * width + x) * 4;
      if (rgba[offset] > 155 && rgba[offset + 1] > 50 && rgba[offset + 1] < 150 &&
        rgba[offset + 2] < 105 && rgba[offset + 3] > 240) count++;
    }
  return count;
}

async function installRevisionOneTileGate(page: Page) {
  await page.evaluate(() => {
    const pending: Array<{ info: any; resolve: () => void }> = [];
    (window as any).__nativeAabbTileGate = pending;
    (window as any).__fernworkPdfTileGate = (info: any) =>
      Number(info?.revision) !== 1 ? undefined :
        new Promise<void>(resolve => pending.push({ info, resolve }));
  });
}

async function releaseRevisionOneTileGate(page: Page) {
  return page.evaluate(() => {
    const pending = (window as any).__nativeAabbTileGate || [];
    const seen = pending.map((entry: any) => entry.info);
    (window as any).__fernworkPdfTileGate = undefined;
    for (const entry of pending) entry.resolve();
    return seen;
  });
}

function orientedTranslationPixels(sourceP0: Buffer, destinationP1: Buffer,
  source: Bounds, destination: Bounds, viewBox: number[]) {
  const before = decodePng(sourceP0), after = decodePng(destinationP1);
  expect([before.width, before.height]).toEqual([after.width, after.height]);
  const scaleX = before.width / (viewBox[2] - viewBox[0]);
  const scaleY = before.height / (viewBox[3] - viewBox[1]);
  const dx = Math.round((destination.left - source.left) * scaleX);
  const dy = Math.round((source.top - destination.top) * scaleY);
  const left = Math.ceil((source.left - viewBox[0]) * scaleX) + 3;
  const right = Math.floor((source.right - viewBox[0]) * scaleX) - 3;
  const top = Math.ceil((viewBox[3] - source.top) * scaleY) + 3;
  const bottom = Math.floor((viewBox[3] - source.bottom) * scaleY) - 3;
  let samples = 0, bad = 0;
  for (let y = top; y < bottom; y += 2) for (let x = left; x < right; x += 2) {
    const oldPixel = (y * before.width + x) * 4;
    const newPixel = ((y + dy) * after.width + x + dx) * 4;
    if (newPixel < 0 || newPixel + 3 >= after.rgba.length) continue;
    if (before.rgba[oldPixel] < 155 || before.rgba[oldPixel + 1] > 150 ||
      before.rgba[oldPixel + 2] > 105) continue;
    samples++;
    if ([0, 1, 2].some(channel =>
      Math.abs(before.rgba[oldPixel + channel] - after.rgba[newPixel + channel]) > 12)) bad++;
  }
  return { dx, dy, samples, bad, badRatio: samples ? bad / samples : 1 };
}

async function startFrameWatch(page: Page) {
  await page.evaluate(() => {
    const state: { frames: any[]; running: boolean } = { frames: [], running: true };
    (window as any).__nativeAabbFrameWatch = state;
    const tick = () => {
      if (!state.running || state.frames.length >= 600) return;
      const pages = [...document.querySelectorAll<HTMLElement>('.oo-pdf-page-surface')];
      state.frames.push({ time: performance.now(), shellMounted: Boolean(document.querySelector('.oo-pdf-shell')),
        pageCount: pages.length,
        pages: pages.map(node => ({ pageId: node.dataset.pageId,
          shownRevision: node.dataset.shownRevision,
          heldSprite: Boolean(node.querySelector('.oo-pdf-drag-composition-elsewhere')),
          rasterRevision: node.querySelector<HTMLCanvasElement>('canvas.oo-pdf-page-canvas')?.dataset.renderRevision,
          nativeImageCount: node.querySelectorAll('.oo-pdf-imagebox').length })),
        nativePreviewCount: document.querySelectorAll('.oo-pdf-drag-composition[data-preview-kind="native-composition"]').length,
        outlineCount: document.querySelectorAll('.oo-pdf-release-outline').length,
        visibleDestinationOutlines: [...document.querySelectorAll<HTMLElement>(
          '.oo-pdf-release-outline-frame.is-destination, .oo-pdf-release-outline-frame')]
          .filter(node => { const rect = node.getBoundingClientRect();
            return getComputedStyle(node).visibility !== 'hidden' &&
              getComputedStyle(node).display !== 'none' && rect.width > 1 && rect.height > 1; })
          .map(node => node.getBoundingClientRect().toJSON()) });
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

async function finishFrameWatch(page: Page, info: TestInfo) {
  // The DOM can already say R1 before the next animation frame samples it. Keep every
  // earlier sample, including the first frame that showed the new revision on either page.
  await page.waitForFunction(() => (window as any).__nativeAabbFrameWatch.frames.at(-1)?.pages[1]?.shownRevision === '1');
  const result = await page.evaluate(() => {
    const state = (window as any).__nativeAabbFrameWatch;
    if (!state) return [];
    state.running = false;
    return state.frames;
  });
  writeFileSync(info.outputPath('release-to-revision-frames.json'), JSON.stringify(result, null, 2));
  expect(result.length).toBeGreaterThan(0);
  expect(result.every((frame: any) => frame.shellMounted && frame.pageCount === 2),
    'the editor and both pages must remain mounted throughout release').toBe(true);
  const oldFrames = result.filter((frame: any) => frame.pages[1]?.shownRevision !== '1');
  expect(oldFrames.length).toBeGreaterThan(0);
  // PDF-A12 (547a1d69a): a prepared image is held on the destination sheet as its sprite; without one the outline.
  expect(oldFrames.every((frame: any) => frame.visibleDestinationOutlines.length > 0 || frame.pages[1]?.heldSprite),
    'while page 2 still shows R0, the held image or a real destination outline must remain visible').toBe(true);
  expect(result.at(-1)?.pages[1]?.shownRevision).toBe('1');
  const firstNewFrame = result.findIndex((frame: any) => frame.pages[1]?.shownRevision === '1');
  expect(firstNewFrame).toBeGreaterThan(0);
  expect(result[firstNewFrame].pages[0]?.shownRevision,
    'both linked pages must publish R1 in the same sampled frame').toBe('1');
  expect(result.slice(0, firstNewFrame).every((frame: any) =>
    frame.pages[0]?.shownRevision === '0' && frame.pages[1]?.shownRevision === '0'),
  'neither page may publish R1 before the joint switch').toBe(true);
  return result;
}

async function assertHeldRotatedImage(page: Page, info: TestInfo, scenario: Scenario,
  sourceBounds: Bounds, movedBounds: Bounds) {
  const surfaces = page.locator('.oo-pdf-page-surface');
  await expect(surfaces.nth(0)).toHaveAttribute('data-shown-revision', '0');
  await expect(surfaces.nth(1)).toHaveAttribute('data-shown-revision', '0');
  const screenshot = await page.screenshot({ scale: 'css' });
  writeFileSync(info.outputPath('revision-one-held.png'), screenshot);
  const [sourcePage, destinationPage] = await Promise.all([
    surfaces.nth(0).boundingBox(), surfaces.nth(1).boundingBox(),
  ]);
  expect(sourcePage && destinationPage).toBeTruthy();
  const projectRect = (pageRect: NonNullable<typeof sourcePage>, bounds: Bounds) => {
    const scaleX = pageRect.width / (scenario.viewBox[2] - scenario.viewBox[0]);
    const scaleY = pageRect.height / (scenario.viewBox[3] - scenario.viewBox[1]);
    return { x: pageRect.x + (bounds.left - scenario.viewBox[0]) * scaleX,
      y: pageRect.y + (scenario.viewBox[3] - bounds.top) * scaleY,
      width: (bounds.right - bounds.left) * scaleX,
      height: (bounds.top - bounds.bottom) * scaleY };
  };
  const oldInk = orangeScreenInk(screenshot, projectRect(sourcePage!, sourceBounds));
  const destinationInk = orangeScreenInk(screenshot, projectRect(destinationPage!, movedBounds));
  // The held image may sit only at its native AABB: no orange ink elsewhere on page 2 (3 px for edge smoothing).
  const expected = projectRect(destinationPage!, movedBounds);
  const pageInk = orangeScreenInk(screenshot, { x: destinationPage!.x - 2, y: destinationPage!.y - 2,
    width: destinationPage!.width + 4, height: destinationPage!.height + 4 });
  const aroundInk = orangeScreenInk(screenshot, { x: expected.x - 5, y: expected.y - 5,
    width: expected.width + 10, height: expected.height + 10 });
  const heldSprite = await surfaces.nth(1).locator('.oo-pdf-drag-composition-elsewhere').count();
  const outlines = await page.locator('.oo-pdf-release-outline').evaluateAll(nodes => nodes.map(node => {
    const frame = node.querySelector<HTMLElement>('.oo-pdf-release-outline-frame');
    const rect = frame?.getBoundingClientRect();
    const owner = node.closest('.oo-pdf-page-surface');
    return { pageIndex: owner ? [...document.querySelectorAll('.oo-pdf-page-surface')]
      .indexOf(owner) : -1,
      visible: getComputedStyle(node).visibility !== 'hidden' &&
        getComputedStyle(node).display !== 'none' && Boolean(rect && rect.width > 1 && rect.height > 1),
      rect: rect?.toJSON() };
  }));
  const visible = outlines.filter(outline => outline.visible);
  writeFileSync(info.outputPath('revision-one-held.json'), JSON.stringify({
    oldInk, destinationInk, pageInk, aroundInk, heldSprite, outlines, expected, sourceBounds, movedBounds,
  }, null, 2));
  expect(oldInk, 'the old source ink must be cleaned while R0 is still shown').toBe(0);
  // PDF-A12 (547a1d69a, 2026-12-13): the prepared image is shown on the destination sheet until both pages paint R1;
  // before, a cross-page hold showed only an outline there.
  expect(heldSprite, 'page 2 holds the moved image while it still shows R0').toBe(1);
  expect(destinationInk, 'the held image is visible at its native AABB on page 2').toBeGreaterThan(150);
  expect(pageInk - aroundInk, 'the held image is drawn nowhere else on page 2').toBeLessThanOrEqual(5);
  expect(visible, 'the held image replaces the destination outline').toHaveLength(0);
}

async function verifyRotatedCrossPageHistory(page: Page, info: TestInfo,
  scenario: Scenario, baseline: { native: Bounds; object: any }, movedBounds: Bounds,
  pageErrors: string[]) {
  const revision = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(() => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)))
    .toBe(revision + 1);
  await expect(page.locator('.oo-pdf-page-surface').first())
    .toHaveAttribute('data-shown-revision', String(revision + 1));
  const sourceUndo = (await inspect(page, 0)).objects.filter((object: any) =>
    object.typeName === 'image' && object.nested !== true);
  const destinationUndo = (await inspect(page, 1)).objects.filter((object: any) =>
    object.typeName === 'image' && object.nested !== true);
  expect(sourceUndo).toHaveLength(1);
  expect(destinationUndo).toHaveLength(0);
  const undoBounds = (sourceUndo[0].pageBounds || sourceUndo[0].bounds) as Bounds;
  for (const side of ['left', 'bottom', 'right', 'top'] as const)
    expect(Math.abs(undoBounds[side] - baseline.native[side]),
      `Undo of 25-degree cross-page MOVE must restore source ${side}`).toBeLessThanOrEqual(0.5);
  for (const component of ['a', 'b', 'c', 'd', 'e', 'f'] as const)
    expect(Math.abs(sourceUndo[0].matrix[component] - baseline.object.matrix[component]),
      `Undo of 25-degree cross-page MOVE must restore matrix ${component}`)
      .toBeLessThanOrEqual(0.5);
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect.poll(() => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)))
    .toBe(revision + 2);
  await expect(page.locator('.oo-pdf-page-surface').nth(1))
    .toHaveAttribute('data-shown-revision', String(revision + 2));
  const sourceRedo = (await inspect(page, 0)).objects.filter((object: any) =>
    object.typeName === 'image' && object.nested !== true);
  const destinationRedo = (await inspect(page, 1)).objects.filter((object: any) =>
    object.typeName === 'image' && object.nested !== true);
  expect(sourceRedo).toHaveLength(0);
  expect(destinationRedo).toHaveLength(1);
  const redoBounds = (destinationRedo[0].pageBounds || destinationRedo[0].bounds) as Bounds;
  for (const side of ['left', 'bottom', 'right', 'top'] as const)
    expect(Math.abs(redoBounds[side] - movedBounds[side]),
      `Redo of 25-degree cross-page MOVE must restore destination ${side}`).toBeLessThanOrEqual(0.5);
  for (const component of ['a', 'b', 'c', 'd'] as const)
    expect(Math.abs(destinationRedo[0].matrix[component] - baseline.object.matrix[component]),
      `Redo must preserve rotated matrix ${component}`).toBeLessThanOrEqual(0.5);
  writeFileSync(info.outputPath('rotated-cross-page-history.json'), JSON.stringify({
    scenario: scenario.file, baseline: baseline.native, movedBounds, undoBounds, redoBounds,
    undoMatrix: sourceUndo[0].matrix, redoMatrix: destinationRedo[0].matrix,
    pageErrors,
  }, null, 2));
  expect(pageErrors).toEqual([]);
}

async function assertOrientedResizePreview(page: Page, image: Locator, info: TestInfo) {
  await expect(image).toHaveClass(/is-edited/);
  const preview = image.locator('canvas.oo-pdf-image-preview');
  await expect(preview).toBeVisible();
  const visual = await preview.evaluate(canvas => {
    const raw = (canvas as HTMLCanvasElement).toDataURL('image/png');
    const style = getComputedStyle(canvas);
    const box = canvas.closest('.oo-pdf-imagebox')!.getBoundingClientRect();
    const m = new DOMMatrix(style.transform);
    return { raw, box: box.toJSON(), previewRect: canvas.getBoundingClientRect().toJSON(),
      matrix: { a: m.a, b: m.b, c: m.c,
      d: m.d, e: m.e, f: m.f }, visibility: style.visibility, opacity: style.opacity };
  });
  const m = visual.matrix;
  expect(Math.abs(m.a), '90-degree image preview must not be upright').toBeLessThan(1);
  expect(Math.abs(m.d), '90-degree image preview must not be upright').toBeLessThan(1);
  expect(m.b, '90-degree image preview y basis').toBeLessThan(-20);
  expect(m.c, '90-degree image preview x basis').toBeGreaterThan(20);
  writeFileSync(info.outputPath('oriented-preview-geometry.json'), JSON.stringify({
    imageBox: visual.box, previewRect: visual.previewRect, matrix: m,
  }, null, 2));
  for (const side of ['x', 'y', 'width', 'height'] as const)
    expect(Math.abs(visual.previewRect[side] - visual.box[side]),
      `the actual preview bitmap ${side} must track the resized image frame`)
      .toBeLessThanOrEqual(1);
  const raw = decodePng(Buffer.from(visual.raw.slice(visual.raw.indexOf(',') + 1), 'base64'));
  // The quick bitmap preview is checked: PDFium's picture at a pointer rest (PDF-A15 step 2c), which replaces it while
  // the pointer rests, is left out of both shots.
  const quickPreview = '.oo-pdf-transform-rest-preview { visibility: hidden !important; } ' +
    '.oo-pdf-imagebox.oo-pdf-imagebox[data-transform-rest-preview] > canvas.oo-pdf-image-preview.oo-pdf-image-preview ' +
    '{ visibility: visible !important; }';
  const screenshot = await page.screenshot({ scale: 'css', style: quickPreview });
  const noPreview = await page.screenshot({ scale: 'css', style:
    `${quickPreview} .oo-pdf-imagebox.oo-pdf-imagebox.oo-pdf-imagebox canvas.oo-pdf-image-preview.oo-pdf-image-preview.oo-pdf-image-preview, .oo-pdf-imagebox .oo-pdf-image-preview { visibility: hidden !important; }` });
  writeFileSync(info.outputPath('oriented-mid-resize.png'), screenshot);
  const screen = decodePng(screenshot);
  const withoutPreview = decodePng(noPreview);
  const previewChanged = (x: number) => {
    let changed = 0;
    for (let y = Math.ceil(visual.box.y + visual.box.height * 0.3);
      y < Math.floor(visual.box.y + visual.box.height * 0.7); y++) {
      const offset = (y * screen.width + x) * 4;
      if (Math.max(...[0, 1, 2].map(channel =>
        Math.abs(screen.rgba[offset + channel] - withoutPreview.rgba[offset + channel]))) > 20)
        changed++;
    }
    return changed;
  };
  const edgePixels = { inside: previewChanged(Math.floor(visual.box.right - 2)),
    outside: previewChanged(Math.ceil(visual.box.right + 1)) };
  let samples = 0, matching = 0;
  for (const u of [0.2, 0.35, 0.5, 0.65, 0.8]) for (const v of [0.2, 0.35, 0.5, 0.65, 0.8]) {
    const sx = Math.round(visual.box.x + m.e + m.a * u + m.c * v);
    const sy = Math.round(visual.box.y + m.f + m.b * u + m.d * v);
    if (sx < 0 || sy < 0 || sx >= screen.width || sy >= screen.height) continue;
    const rawOffset = (Math.floor(v * raw.height) * raw.width + Math.floor(u * raw.width)) * 4;
    if (raw.rgba[rawOffset + 3] < 240) continue;
    samples++;
    const screenOffset = (sy * screen.width + sx) * 4;
    if ([0, 1, 2].every(channel =>
      Math.abs(raw.rgba[rawOffset + channel] - screen.rgba[screenOffset + channel]) <= 24)) matching++;
  }
  writeFileSync(info.outputPath('oriented-mid-resize.json'), JSON.stringify({
    matrix: m, imageBox: visual.box, previewRect: visual.previewRect,
    rawSize: { width: raw.width, height: raw.height },
    samples, matching, edgePixels, visibility: visual.visibility, opacity: visual.opacity,
  }, null, 2));
  expect(edgePixels.inside, 'the far edge of the resized frame must contain preview ink')
    .toBeGreaterThan(8);
  expect(edgePixels.outside, 'preview ink must not spill 2 CSS px beyond the resized frame')
    .toBe(0);
  expect(samples).toBeGreaterThanOrEqual(16);
  expect(matching / samples, 'visible bitmap pixels must follow the rotated affine basis')
    .toBeGreaterThanOrEqual(0.8);
}

async function verifyRightAngleContinuation(page: Page, info: TestInfo,
  scenario: Scenario, firstDestination: Bounds, pageErrors: string[]) {
  const second = page.locator('.oo-pdf-page-surface').nth(1);
  const image = second.locator('.oo-pdf-imagebox').first();
  await expect(image).toBeVisible();
  await image.click();
  await expect(image).toHaveAttribute('aria-pressed', 'true');
  await page.waitForTimeout(500);
  const beforeMove = await image.boundingBox();
  expect(beforeMove).toBeTruthy();
  const moveStart = { x: beforeMove!.x + beforeMove!.width / 2,
    y: beforeMove!.y + beforeMove!.height / 2 };
  await page.mouse.move(moveStart.x, moveStart.y);
  await page.mouse.down();
  await page.mouse.move(moveStart.x + 24, moveStart.y + 12, { steps: 8 });
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)))
    .toBe(2);
  await expect(second).toHaveAttribute('data-shown-revision', '2');
  const afterMove = (await inspect(page, 1)).objects.filter((object: any) =>
    object.typeName === 'image' && object.nested !== true);
  expect(afterMove).toHaveLength(1);
  const moved = (afterMove[0].pageBounds || afterMove[0].bounds) as Bounds;
  expect(moved.left).toBeGreaterThan(firstDestination.left + 12);
  expect(moved.bottom).toBeLessThan(firstDestination.bottom - 5);

  const handle = image.locator('.oo-pdf-resize.se');
  await expect(handle).toBeVisible();
  const handleBox = await handle.boundingBox();
  expect(handleBox).toBeTruthy();
  const resizeStart = { x: handleBox!.x + handleBox!.width / 2,
    y: handleBox!.y + handleBox!.height / 2 };
  await page.mouse.move(resizeStart.x, resizeStart.y);
  await page.mouse.down();
  await page.mouse.move(resizeStart.x + 18, resizeStart.y + 12, { steps: 8 });
  await assertOrientedResizePreview(page, image, info);
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)))
    .toBe(3);
  await expect(second).toHaveAttribute('data-shown-revision', '3');
  const resizedObjects = (await inspect(page, 1)).objects.filter((object: any) =>
    object.typeName === 'image' && object.nested !== true);
  expect(resizedObjects).toHaveLength(1);
  const resized = (resizedObjects[0].pageBounds || resizedObjects[0].bounds) as Bounds;
  expect(resized.right - resized.left).toBeGreaterThan(moved.right - moved.left + 5);
  const revisionBeforeUndo = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(() => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)))
    .toBe(revisionBeforeUndo + 1);
  await expect(second).toHaveAttribute('data-shown-revision', String(revisionBeforeUndo + 1));
  const afterUndo = (await inspect(page, 1)).objects.find((object: any) =>
    object.typeName === 'image' && object.nested !== true);
  expect(afterUndo).toBeTruthy();
  for (const side of ['left', 'bottom', 'right', 'top'] as const)
    expect(Math.abs(((afterUndo.pageBounds || afterUndo.bounds) as Bounds)[side] - moved[side]),
      `Undo must restore ${side} after page-2 resize`).toBeLessThanOrEqual(0.5);
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect.poll(() => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)))
    .toBe(revisionBeforeUndo + 2);
  await expect(second).toHaveAttribute('data-shown-revision', String(revisionBeforeUndo + 2));
  const afterRedo = (await inspect(page, 1)).objects.find((object: any) =>
    object.typeName === 'image' && object.nested !== true);
  expect(afterRedo).toBeTruthy();
  for (const side of ['left', 'bottom', 'right', 'top'] as const)
    expect(Math.abs(((afterRedo.pageBounds || afterRedo.bounds) as Bounds)[side] - resized[side]),
      `Redo must restore ${side} after page-2 resize`).toBeLessThanOrEqual(0.5);

  const finalRaster = await pageRaster(page, 1);
  const project = await clickAndDownload(page,
    () => saveWorkspaceFromSettings(page),
    'native-aabb-right-angle-project');
  const browser = page.context().browser();
  expect(browser).toBeTruthy();
  const projectContext = await browser!.newContext({ baseURL: new URL(page.url()).origin,
    acceptDownloads: true, viewport: { width: 1440, height: 1300 } });
  try {
    const restored = await projectContext.newPage();
    restored.on('pageerror', error => pageErrors.push(`project reopen: ${error}`));
    await restored.addInitScript(() => {
      (window as any).__fernworkPdfDebug = true;
      localStorage.setItem('oo-cookie-dismissed-v1', '1');
    });
    await openPdfTools(restored, 'document');
    await restored.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first()
      .setInputFiles({ name: 'right-angle-after-history.fwdoc',
        mimeType: 'application/vnd.fernwork.pdf-project+json', buffer: project.bytes });
    await expect(restored.locator('.oo-pdf-viewport'))
      .toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
    await expect(restored.locator('.oo-pdf-page-surface').nth(1)
      .locator('canvas.oo-pdf-page-canvas')).toHaveAttribute('data-render-revision', /\d+/);
    const restoredObject = (await inspect(restored, 1)).objects.find((object: any) =>
      object.typeName === 'image' && object.nested !== true);
    expect(restoredObject).toBeTruthy();
    for (const side of ['left', 'bottom', 'right', 'top'] as const)
      expect(Math.abs(((restoredObject.pageBounds || restoredObject.bounds) as Bounds)[side] - resized[side]),
        `project reopen must preserve ${side}`).toBeLessThanOrEqual(0.5);
    const exported = await clickAndDownload(restored,
      () => restored.getByRole('button', { name: 'Save PDF', exact: true }).click(),
      'native-aabb-right-angle-export');
    writeFileSync(info.outputPath('history-project-export.json'), JSON.stringify({
      moved, resized, undo: afterUndo.pageBounds || afterUndo.bounds,
      redo: afterRedo.pageBounds || afterRedo.bounds,
      restored: restoredObject.pageBounds || restoredObject.bounds,
      projectBytes: project.bytes.length, exportedBytes: exported.bytes.length,
    }, null, 2));
    const pdfContext = await browser!.newContext({ baseURL: new URL(page.url()).origin,
      acceptDownloads: true, viewport: { width: 1440, height: 1300 } });
    try {
      const reopened = await pdfContext.newPage();
      reopened.on('pageerror', error => pageErrors.push(`export reopen: ${error}`));
      await reopened.addInitScript(() => {
        (window as any).__fernworkPdfDebug = true;
        localStorage.setItem('oo-cookie-dismissed-v1', '1');
      });
      await openPdfTools(reopened, 'document');
      await uploadPdf(reopened, exported.path);
      await expect(reopened.locator('.oo-pdf-page-surface').nth(1)
        .locator('canvas.oo-pdf-page-canvas')).toHaveAttribute('data-render-revision', '0');
      const exportedObject = (await inspect(reopened, 1)).objects.find((object: any) =>
        object.typeName === 'image' && object.nested !== true);
      expect(exportedObject).toBeTruthy();
      for (const side of ['left', 'bottom', 'right', 'top'] as const)
        expect(Math.abs(((exportedObject.pageBounds || exportedObject.bounds) as Bounds)[side] - resized[side]),
          `fresh PDF reopen must preserve ${side}`).toBeLessThanOrEqual(0.5);
      const freshRaster = await pageRaster(reopened, 1);
      const comparison = compareCompositionPng({ actual: finalRaster, expected: freshRaster,
        page: { width: scenario.viewBox[2] - scenario.viewBox[0],
          height: scenario.viewBox[3] - scenario.viewBox[1] },
        regions: [{ name: 'target', bounds: {
          x: resized.left, y: resized.bottom,
          width: resized.right - resized.left, height: resized.top - resized.bottom } },
          { name: 'source', bounds: { x: firstDestination.left,
            y: firstDestination.bottom, width: firstDestination.right - firstDestination.left,
            height: firstDestination.top - firstDestination.bottom } }],
        channelTolerance: 8, maxPageBadPixelRatio: 0.02,
        maxRegionBadPixelRatio: 0.02, maxTileBadPixelRatio: 0.08 });
      writeFileSync(info.outputPath('fresh-export-pixel-comparison.json'),
        JSON.stringify(comparison, null, 2));
      expect(comparison.pass, 'independent exported PDF must reopen to the same oriented image ink')
        .toBe(true);
    } finally { await pdfContext.close(); }
  } finally { await projectContext.close(); }
  expect(pageErrors, 'no page error through move, resize, history and round trips').toEqual([]);
}

function predictedBounds(style: { left: number; top: number; width: number; height: number },
  scale: number, viewBox: number[]): Bounds {
  return { left: viewBox[0] + style.left / scale,
    bottom: viewBox[3] - (style.top + style.height) / scale,
    right: viewBox[0] + (style.left + style.width) / scale,
    top: viewBox[3] - style.top / scale };
}
function sideErrors(left: Bounds, right: Bounds) {
  return Object.fromEntries((['left', 'bottom', 'right', 'top'] as const)
    .map(side => [side, Math.abs(left[side] - right[side])])) as Record<keyof Bounds, number>;
}

async function observedGuardInput(page: Page, first: Locator, target: Locator,
  scenario: Scenario, info: { outputPath: (name: string) => string }) {
  const inspection = await inspect(page, 0);
  const all = inspection.objects.filter((object: any) => object.typeName === scenario.kind);
  const indexAttribute = await target.first().getAttribute('data-object-index');
  const objectIndex = indexAttribute == null ? NaN : Number(indexAttribute);
  const exact = Number.isInteger(objectIndex)
    ? all.filter((object: any) => Number(object.objectIndex) === objectIndex)
    : [];
  // A sole native descriptor is admissible if the semantic DOM has no index;
  // multiple candidates must be resolved by real object index, never guessed.
  const candidates = exact.length ? exact : all.length === 1 ? all : [];
  const element = await target.first().evaluate(node => {
    const style = getComputedStyle(node);
    return { left: parseFloat(style.left), top: parseFloat(style.top),
      width: parseFloat(style.width), height: parseFloat(style.height),
      sourceId: (node as HTMLElement).dataset.sourceId,
      objectIndex: (node as HTMLElement).dataset.objectIndex,
      rect: node.getBoundingClientRect().toJSON() };
  });
  const surface = await first.evaluate(node => ({
    rect: node.getBoundingClientRect().toJSON(),
    pageSize: (node as any).pdfPageSize,
  }));
  const scale = surface.rect.width / (scenario.viewBox[2] - scenario.viewBox[0]);
  const ui = predictedBounds(element, scale, scenario.viewBox);
  const object = candidates[0] as any;
  const native = (object?.pageBounds || object?.bounds) as Bounds | undefined;
  const errors = native ? sideErrors(ui, native) : null;
  const evidence = { scenario, inspection, allDescriptorCount: all.length,
    matchingDescriptorCount: candidates.length, element, surface, scale,
    ui, native, errors, object };
  writeFileSync(info.outputPath('real-native-inspection.json'), JSON.stringify(evidence, null, 2));
  expect(candidates, 'a selectable target must resolve to one real native descriptor')
    .toHaveLength(1);
  expect(native, 'the guard requires a real native page-space AABB').toBeTruthy();
  for (const side of ['left', 'bottom', 'right', 'top'] as const) {
    expect(errors![side], `${side} of live UI source rect versus native AABB`)
      .toBeLessThanOrEqual(0.5);
  }
  return { object, native: native!, element, scale };
}

for (const name of ['rotated-image', 'right-angle-image', 'clipped-image', 'wrapped-image',
  'stroked-path', 'shifted-viewbox-image']) {
  test(`${name}: UI baseline agrees with real native page AABB`, async ({ page }, info) => {
    test.setTimeout(90_000);
    const scenario = scenarios[name];
    const { first, target } = await openCase(page, scenario);
    if (name === 'wrapped-image') {
      const inspection = await inspect(page, 0);
      writeFileSync(info.outputPath('wrapped-native-inspection.json'),
        JSON.stringify({ inspection, selectableWrapperCount: await target.count() }, null, 2));
      expect(inspection.objects.some((object: any) =>
        object.typeName === 'image' && object.nested === true)).toBe(true);
      expect(inspection.objects.some((object: any) =>
        object.typeName === 'form' && object.nested !== true)).toBe(true);
    }
    await expect(target.first()).toBeVisible();
    await observedGuardInput(page, first, target, scenario, info);
  });
}

for (const name of ['rotated-image', 'right-angle-image', 'stroked-path']) {
  test(`${name}: real cross-page pointer MOVE passes native AABB guard`,
    async ({ page }, info) => {
      test.setTimeout(name === 'right-angle-image' ? 240_000 : 120_000);
      const pageErrors: string[] = [];
      page.on('pageerror', error => pageErrors.push(String(error)));
      const fatalPageError = new Promise<never>((_resolve, reject) =>
        page.on('pageerror', error => reject(error)));
      const scenario = scenarios[name];
      const { first, second, target } = await openCase(page, scenario);
      await expect(target.first()).toBeVisible();
      await expect(second.locator('canvas.oo-pdf-page-canvas'))
        .toHaveAttribute('data-render-revision', '0', { timeout: 30_000 });
      const baseline = await observedGuardInput(page, first, target, scenario, info);
      const sourceP0 = await pageRaster(page, 0);
      const sourceBox = await first.boundingBox(), destinationBox = await second.boundingBox();
      const targetBox = await target.first().boundingBox();
      expect(sourceBox && destinationBox && targetBox).toBeTruthy();
      // Select through the actual hit surface, then wait past the app's 450 ms
      // overlap-cycle interval before the separate real pointer drag.
      await target.first().click();
      await expect(target.first()).toHaveAttribute('aria-pressed', 'true');
      await page.waitForTimeout(500);
      const source = { x: targetBox!.x + targetBox!.width / 2,
        y: targetBox!.y + targetBox!.height / 2 };
      const targetPoint = { x: destinationBox!.x + (baseline.native.left + 80
        - scenario.viewBox[0]) * baseline.scale + targetBox!.width / 2,
      y: destinationBox!.y + (source.y - sourceBox!.y) };
      const viewport = await page.locator('.oo-pdf-viewport').boundingBox();
      expect(viewport).toBeTruthy();
      expect(targetPoint.y).toBeGreaterThan(viewport!.y + 8);
      expect(targetPoint.y).toBeLessThan(viewport!.y + viewport!.height - 8);
      if (scenario.kind === 'image') await installRevisionOneTileGate(page);
      await page.mouse.move(source.x, source.y);
      await page.mouse.down();
      await page.mouse.move(targetPoint.x, targetPoint.y, { steps: 16 });
      await startFrameWatch(page);
      await page.mouse.up();
      await Promise.race([expect.poll(() => page.evaluate(() =>
        Number((window as any).__fernworkPdfSession?.revision || 0)),
      { timeout: 30_000 }).toBe(1), fatalPageError]);
      if (scenario.kind === 'image') {
        const heldNative = (await inspect(page, 1)).objects.filter((object: any) =>
          object.typeName === 'image' && object.nested !== true);
        expect(heldNative).toHaveLength(1);
        await assertHeldRotatedImage(page, info, scenario, baseline.native,
          (heldNative[0].pageBounds || heldNative[0].bounds) as Bounds);
        const released = await releaseRevisionOneTileGate(page);
        writeFileSync(info.outputPath('held-native-tile-gates.json'), JSON.stringify(released, null, 2));
        expect(released.length).toBeGreaterThan(0);
      }
      await Promise.race([expect(second).toHaveAttribute('data-shown-revision', '1',
        { timeout: 30_000 }), fatalPageError]);
      const releaseFrames = await finishFrameWatch(page, info);
      expect(pageErrors, 'page errors during the real cross-page pointer move').toEqual([]);
      const [sourceAfter, destinationAfter] = await Promise.all([inspect(page, 0), inspect(page, 1)]);
      // Stable IDs can be page-scoped after an inter-page transform. These
      // fixtures contain exactly one object of the selected type, so require
      // its native disappearance/arrival and a real translated AABB.
      const onSource = sourceAfter.objects.filter((object: any) =>
        object.typeName === scenario.kind && object.nested !== true);
      const onDestination = destinationAfter.objects.filter((object: any) =>
        object.typeName === scenario.kind && object.nested !== true);
      writeFileSync(info.outputPath('cross-page-native-result.json'), JSON.stringify({
        sourceBefore: baseline, sourceAfter, destinationAfter,
        onSource, onDestination, source, targetPoint,
      }, null, 2));
      expect(onSource, 'moved native object must leave its source page').toHaveLength(0);
      expect(onDestination, 'the same native object must exist on the destination page')
        .toHaveLength(1);
      expect((onDestination[0].pageBounds || onDestination[0].bounds).left)
        .toBeGreaterThan(baseline.native.left + 60);
      const finalSource = await pageRaster(page, 0);
      const finalDestination = await pageRaster(page, 1);
      const movedBounds = (onDestination[0].pageBounds || onDestination[0].bounds) as Bounds;
      if (scenario.kind === 'image') {
        const p0Ink = orangeInk(sourceP0, baseline.native, scenario.viewBox);
        const sourceInk = orangeInk(finalSource, baseline.native, scenario.viewBox);
        const destinationInk = orangeInk(finalDestination, movedBounds, scenario.viewBox);
        writeFileSync(info.outputPath('oriented-image-ink.json'), JSON.stringify({
          p0Ink, sourceInk, destinationInk, baseline: baseline.native, movedBounds,
          releaseFrameCount: releaseFrames.length, pageErrors,
        }, null, 2));
        expect(p0Ink).toBeGreaterThan(150);
        expect(sourceInk, 'the original source must be clear after native paint').toBe(0);
        expect(destinationInk, 'the translated oriented image must be painted on page 2').toBeGreaterThan(150);
        const originalMatrix = baseline.object.matrix as Record<'a' | 'b' | 'c' | 'd', number>;
        const movedMatrix = onDestination[0].matrix as Record<'a' | 'b' | 'c' | 'd', number>;
        for (const component of ['a', 'b', 'c', 'd'] as const)
          expect(Math.abs(movedMatrix[component] - originalMatrix[component]),
            `native image orientation component ${component} must survive the cross-page MOVE`)
            .toBeLessThanOrEqual(0.5);
        if (name === 'right-angle-image') {
          const orientation = orientedTranslationPixels(sourceP0, finalDestination,
            baseline.native, movedBounds, scenario.viewBox);
          writeFileSync(info.outputPath('oriented-pixel-translation.json'),
            JSON.stringify(orientation, null, 2));
          expect(orientation.samples).toBeGreaterThan(250);
          expect(orientation.badRatio,
            'page-2 bitmap must contain the same rotated ink translated from independent P0')
            .toBeLessThanOrEqual(0.02);
        }
      }
      if (name === 'right-angle-image') {
        await verifyRightAngleContinuation(page, info, scenario, movedBounds, pageErrors);
      } else if (name === 'rotated-image') {
        await verifyRotatedCrossPageHistory(page, info, scenario, baseline, movedBounds, pageErrors);
      }
    });
}
