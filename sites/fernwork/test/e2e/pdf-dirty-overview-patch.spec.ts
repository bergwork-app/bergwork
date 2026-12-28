import { expect, test, type Locator, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { degrees, PDFDocument, rgb } from 'pdf-lib';
import { waitIdle } from './support/editor';
import { clickZoom, openLayers, openPdfTools, selectAllObjects, selectPdfTool, uploadPdf } from './util';

// The fresh engine.render is deliberately outside the overview cache and the
// staging path. A successful patch must produce the same native page raster
// as a complete R1 render at the *identical* pixel grid and visibility key.
type Diagnostic = { revision: number; mode: 'patch' | 'full'; reason: string;
  cropPx?: { x: number; y: number; w: number; h: number } | null;
  renderMs: number; scale: number };
type Fixture = { cases: Record<string, { references: Record<string, string> }> };

let fixture: Fixture;

test.beforeAll(({}, info) => {
  const dir = info.outputPath('generated');
  mkdirSync(dir, { recursive: true });
  execFileSync(process.execPath, ['test/helpers/create-drag-composition-fixture.mjs', dir,
    'image-over-raster,text-over-raster,cross-page-image']);
  fixture = JSON.parse(readFileSync(path.join(dir, 'metadata.json'), 'utf8'));
});

async function openCase(page: Page, file: string) {
  await page.addInitScript(() => {
    (window as any).__fernworkPdfDebug = true;
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await openPdfTools(page, 'document');
  await uploadPdf(page, file);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  await selectAllObjects(page);
  const surface = page.locator('.oo-pdf-page-surface').first();
  await expect(surface.locator('canvas.oo-pdf-page-canvas'))
    .toHaveAttribute('data-render-revision', '0', { timeout: 30_000 });
  return surface;
}

async function nativeRevision(page: Page) {
  return page.evaluate(() => Number((window as any).__fernworkPdfDebugRuntime?.engine?.revision ?? -1));
}

async function diagnostics(page: Page, pageId: string): Promise<Diagnostic | null> {
  return page.evaluate(id =>
    (window as any).__fernworkPdfDebugRuntime?.atomicOverviewDiagnostics?.get(id) || null, pageId);
}

async function pageIdentity(surface: Locator) {
  const pageId = await surface.getAttribute('data-page-id') ||
    await surface.locator('xpath=..').getAttribute('data-page-id');
  expect(pageId, 'native page identity for overview and full reference').toBeTruthy();
  return pageId!;
}

async function rememberP0(page: Page, surface: Locator, hiddenNativeStableIds: string[] = []) {
  const id = await pageIdentity(surface);
  return page.evaluate(async ({ id, hidden }) => {
    const runtime = (window as any).__fernworkPdfDebugRuntime;
    const canvas = [...document.querySelectorAll<HTMLCanvasElement>('canvas.oo-pdf-page-canvas')]
      .find(node => node.closest('.oo-pdf-page-surface')?.getAttribute('data-page-id') === id ||
        node.closest('.oo-pdf-sheet')?.getAttribute('data-page-id') === id);
    if (!canvas?.width || !canvas.height) throw new Error('P0 native overview is not painted');
    const data = canvas.getContext('2d', { willReadFrequently: true })
      ?.getImageData(0, 0, canvas.width, canvas.height).data;
    if (!data) throw new Error('P0 native pixels unavailable');
    const captures = ((window as any).__overviewP0 ||= new Map());
    captures.set(id, { width: canvas.width, height: canvas.height, data: new Uint8ClampedArray(data) });
    const pageIndex = [...document.querySelectorAll('.oo-pdf-page-surface')]
      .findIndex(node => node.getAttribute('data-page-id') === id ||
        node.closest('.oo-pdf-sheet')?.getAttribute('data-page-id') === id);
    const scale = Number(runtime?.atomicOverviewDiagnostics?.get(id)?.scale || canvas.dataset.renderScale);
    const full = await runtime.engine.render({ pageId: id, pageIndex, scale,
      rotation: 0, annotationMode: 'semantic-overlays',
      hiddenNativeStableIds: hidden, hiddenAnnotationObjectNumbers: [], byteOrder: 'RGBA', priority: 0,
      jobId: `overview-p0-reference-${crypto.randomUUID()}` });
    const reference = full.pixels instanceof Uint8Array ? full.pixels : new Uint8Array(full.pixels);
    if (full.width !== canvas.width || full.height !== canvas.height || reference.byteLength !== data.byteLength)
      throw new Error('P0 full native reference has a different backing grid');
    let changed = 0, maxDelta = 0;
    for (let i = 0; i < data.byteLength; i++) {
      const delta = Math.abs(data[i] - reference[i]);
      if (delta) changed++;
      maxDelta = Math.max(maxDelta, delta);
    }
    return { revision: full.revision, scale, changedChannels: changed, maxDelta };
  }, { id, hidden: hiddenNativeStableIds });
}

async function assertFullNativeEquivalent(page: Page, surface: Locator, pageIndex: number,
  expectedMode: 'patch' | 'full' | null, hiddenNativeStableIds: string[] = [], artifactPath?: string) {
  const pageId = await pageIdentity(surface);
  const revision = await nativeRevision(page);
  expect(revision).toBeGreaterThan(0);
  await expect(surface).toHaveAttribute('data-shown-revision', String(revision), { timeout: 30_000 });
  await expect(surface.locator('canvas.oo-pdf-page-canvas'))
    .toHaveAttribute('data-render-revision', String(revision), { timeout: 30_000 });
  await expect.poll(() => diagnostics(page, pageId), { timeout: 30_000 })
    .toMatchObject({ revision, ...(expectedMode ? { mode: expectedMode } : {}) });
  const result = await page.evaluate(async ({ id, pageIndex, revision, hidden }) => {
    const runtime = (window as any).__fernworkPdfDebugRuntime;
    const canvas = [...document.querySelectorAll<HTMLCanvasElement>('canvas.oo-pdf-page-canvas')]
      .find(node => node.closest('.oo-pdf-page-surface')?.getAttribute('data-page-id') === id ||
        node.closest('.oo-pdf-sheet')?.getAttribute('data-page-id') === id);
    if (!canvas || !runtime?.engine?.render) throw new Error('Missing native shown overview or engine');
    const diagnostic = runtime.atomicOverviewDiagnostics.get(id);
    const scale = Number(diagnostic?.scale);
    if (!(scale > 0) || Math.abs(Number(canvas.dataset.renderScale) - scale) > 0.001)
      throw new Error('Overview/reference raster grids differ');
    const pixels = canvas.getContext('2d', { willReadFrequently: true })
      ?.getImageData(0, 0, canvas.width, canvas.height).data;
    if (!pixels) throw new Error('Shown overview has no pixel buffer');
    const full = await runtime.engine.render({ pageId: id, pageIndex, scale,
      rotation: 0, annotationMode: 'semantic-overlays', hiddenNativeStableIds: hidden,
      hiddenAnnotationObjectNumbers: [], byteOrder: 'RGBA', priority: 0,
      jobId: `overview-full-reference-${crypto.randomUUID()}` });
    const reference = full.pixels instanceof Uint8Array
      ? full.pixels : new Uint8Array(full.pixels);
    if (full.revision !== revision || full.width !== canvas.width || full.height !== canvas.height ||
        full.stride !== full.width * 4 || reference.byteLength !== pixels.byteLength)
      throw new Error('Independent full native R1 render has different revision or backing dimensions');
    let changed = 0, maxDelta = 0;
    const differences = { inside: 0, seam: 0, exterior: 0 };
    const crop = diagnostic.cropPx;
    const baseline = (window as any).__overviewP0?.get(id);
    if (!baseline || baseline.width !== canvas.width || baseline.height !== canvas.height)
      throw new Error('P0 and R1 overview have different backing grids');
    let changedFromP0 = 0;
    const first: Array<{ x: number; y: number; channel: number; shown: number; full: number }> = [];
    for (let offset = 0; offset < pixels.length; offset++) {
      if (pixels[offset] !== baseline.data[offset]) changedFromP0++;
      const delta = Math.abs(pixels[offset] - reference[offset]);
      if (!delta) continue;
      changed++;
      maxDelta = Math.max(maxDelta, delta);
      if (crop) {
        const x = Math.floor(offset / 4) % canvas.width;
        const y = Math.floor(offset / 4 / canvas.width);
        const inside = x >= crop.x && x < crop.x + crop.w && y >= crop.y && y < crop.y + crop.h;
        const seam = x >= crop.x - 2 && x < crop.x + crop.w + 2 &&
          y >= crop.y - 2 && y < crop.y + crop.h + 2 &&
          (x < crop.x + 2 || x >= crop.x + crop.w - 2 ||
            y < crop.y + 2 || y >= crop.y + crop.h - 2);
        if (seam) differences.seam++;
        else if (inside) differences.inside++;
        else differences.exterior++;
      }
      if (first.length < 12) first.push({ x: Math.floor(offset / 4) % canvas.width,
        y: Math.floor(offset / 4 / canvas.width), channel: offset % 4,
        shown: pixels[offset], full: reference[offset] });
    }
    let rawCrop: { width: number; height: number; changedChannels: number;
      maxDelta: number; gridMatches: boolean } | null = null;
    if (crop) {
      const tile = { x: crop.x / scale, y: crop.y / scale,
        width: crop.w / scale, height: crop.h / scale };
      const raster = await runtime.engine.render({ pageId: id, pageIndex, scale, tile,
        rotation: 0, annotationMode: 'semantic-overlays', hiddenNativeStableIds: hidden,
        hiddenAnnotationObjectNumbers: [], byteOrder: 'RGBA', priority: 0,
        jobId: `overview-raw-crop-reference-${crypto.randomUUID()}` });
      const raw = raster.pixels instanceof Uint8Array ? raster.pixels : new Uint8Array(raster.pixels);
      let mismatches = 0, max = 0;
      if (raster.width === crop.w && raster.height === crop.h && raw.byteLength === crop.w * crop.h * 4) {
        for (let y = 0; y < crop.h; y++) for (let x = 0; x < crop.w; x++) for (let c = 0; c < 4; c++) {
          const offset = (y * crop.w + x) * 4 + c;
          const fullOffset = ((y + crop.y) * canvas.width + x + crop.x) * 4 + c;
          const delta = Math.abs(raw[offset] - reference[fullOffset]);
          if (delta) mismatches++;
          max = Math.max(max, delta);
        }
      }
      rawCrop = { width: raster.width, height: raster.height, changedChannels: mismatches,
        maxDelta: max, gridMatches: raster.width === crop.w && raster.height === crop.h };
    }
    return { diagnostic, revision, width: canvas.width, height: canvas.height,
      changedFromP0, changedChannels: changed, maxDelta, differences, rawCrop, first };
  }, { id: pageId, pageIndex, revision, hidden: hiddenNativeStableIds });
  if (artifactPath) writeFileSync(artifactPath, JSON.stringify(result, null, 2));
  if (expectedMode) expect(result.diagnostic.mode).toBe(expectedMode);
  expect(result.changedChannels, JSON.stringify(result.first)).toBe(0);
  expect(result.maxDelta).toBe(0);
  expect(result.changedFromP0, 'the committed R1 overview must actually differ from P0').toBeGreaterThan(100);
  if (expectedMode === 'patch') {
    expect(result.diagnostic.cropPx?.w).toBeGreaterThan(0);
    expect(result.diagnostic.cropPx?.h).toBeGreaterThan(0);
    expect(result.diagnostic.cropPx!.w * result.diagnostic.cropPx!.h)
      .toBeLessThan(result.width * result.height);
  }
  return result;
}

async function smallestImage(surface: Locator) {
  const images = surface.locator('.oo-pdf-imagebox');
  await expect(images.first()).toBeAttached();
  let chosen = 0, area = Infinity;
  for (let i = 0; i < await images.count(); i++) {
    const box = await images.nth(i).boundingBox();
    if (box && box.width * box.height < area) { chosen = i; area = box.width * box.height; }
  }
  return images.nth(chosen);
}

async function moveImage(page: Page, image: Locator, surface: Locator) {
  await image.scrollIntoViewIfNeeded();
  await image.click();
  await expect(image).toHaveAttribute('aria-pressed', 'true');
  const imageBox = await image.boundingBox();
  const pageBox = await surface.boundingBox();
  expect(imageBox && pageBox).toBeTruthy();
  const from = { x: imageBox!.x + imageBox!.width / 2, y: imageBox!.y + imageBox!.height / 2 };
  const to = { x: from.x + Math.min(32, pageBox!.width * 0.06), y: from.y - 14 };
  expect(to.x).toBeLessThan(pageBox!.x + pageBox!.width - 10);
  expect(to.y).toBeGreaterThan(pageBox!.y + 10);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 7 });
  await page.mouse.up();
  await expect.poll(() => nativeRevision(page), { timeout: 30_000 }).toBeGreaterThan(0);
}

test.describe('real tiled DPR2 overview patches', () => {
test.use({ deviceScaleFactor: 2 });
for (const variant of ['translucent-upper', 'rotated-hidden-layer'] as const) {
  test(`dirty image overview is exact under ${variant}`, async ({ page }, info) => {
    test.setTimeout(120_000);
    const source = fixture.cases['image-over-raster'].references.p0;
    const pdf = await PDFDocument.load(readFileSync(source));
    const sheet = pdf.getPage(0);
    // An unchanged translucent upper path must still blend correctly where
    // the moved native image enters and leaves its region.
    sheet.drawRectangle({ x: 145, y: 98, width: 205, height: 104,
      color: rgb(0.12, 0.24, 0.88), opacity: 0.42 });
    if (variant === 'rotated-hidden-layer') sheet.setRotation(degrees(90));
    const file = info.outputPath(`${variant}.pdf`);
    writeFileSync(file, await pdf.save({ useObjectStreams: false }));
    const surface = await openCase(page, file);
    // This patch is used by an atomic tile generation, never by an
    // overview-only page. Verify the real tile-mode prerequisite before a
    // pointer gesture; the 460x330 PDF needs zoom >2.23 at browser DPR2.
    for (let attempt = 0; attempt < 12 && await surface.locator('canvas.oo-pdf-page-tile').count() === 0;
      attempt++) await clickZoom(page, 'in');
    await expect.poll(() => surface.locator('canvas.oo-pdf-page-tile').count(), { timeout: 30_000 })
      .toBeGreaterThan(0);
    await expect(surface.locator('canvas.oo-pdf-page-canvas'))
      .toHaveAttribute('data-tile-covered', 'true', { timeout: 30_000 });
    let hidden: string[] = [];
    if (variant === 'rotated-hidden-layer') {
      const images = surface.locator('.oo-pdf-imagebox');
      await expect(images).toHaveCount(2);
      let largest = 0, area = -1;
      for (let index = 0; index < 2; index++) {
        const box = await images.nth(index).boundingBox();
        if (box && box.width * box.height > area) { largest = index; area = box.width * box.height; }
      }
      const sourceId = await images.nth(largest).getAttribute('data-source-id');
      expect(sourceId).toBeTruthy();
      const inspection = await page.evaluate(async () => {
        const runtime = (window as any).__fernworkPdfDebugRuntime;
        return runtime.engine.inspectPage({ pageIndex: 0 });
      });
      const background = inspection.objects.filter((object: any) => object.typeName === 'image')
        .sort((a: any, b: any) => (b.pageBounds.right - b.pageBounds.left) *
          (b.pageBounds.top - b.pageBounds.bottom) -
          (a.pageBounds.right - a.pageBounds.left) * (a.pageBounds.top - a.pageBounds.bottom))[0];
      expect(background?.stableId).toBeTruthy();
      const inspector = await openLayers(page, 'Layers');
      // Layer keys use the same image source ID as the canvas hit target.
      const item = inspector.locator(`.oo-pdf-layer-item[data-layer-key=${JSON.stringify(`image:${sourceId}`)}]`);
      await expect(item).toHaveCount(1);
      const row = item.locator('.oo-pdf-layer-row');
      await row.click();
      await expect(row).toHaveAttribute('aria-expanded', 'true');
      await item.getByRole('button', { name: 'Hide layer in editor' }).click();
      hidden = [background.stableId];
      // Hiding a selected layer returns the inspector to Properties and
      // collapses its row. Reopen that same semantic layer before asserting
      // editor visibility changed; do not infer it from the click alone.
      await openLayers(page, 'Layers');
      if (await row.getAttribute('aria-expanded') !== 'true') await row.click();
      await expect(item.getByRole('button', { name: 'Show layer in editor' })).toBeVisible();
      await expect(surface.locator('canvas.oo-pdf-page-canvas'))
        .toHaveAttribute('data-render-revision', '0', { timeout: 30_000 });
    }
    // The overview follows the last zoom step after a pause. A reference taken before that has another size than the overview
    // after the move, and the check ended before it compared anything ("P0 and R1 overview have different backing grids").
    await waitIdle(page, 30_000);
    let width = -1;
    await expect.poll(async () => {
      const before = width;
      width = await surface.locator('canvas.oo-pdf-page-canvas').evaluate(node => (node as HTMLCanvasElement).width);
      return width === before;
    }, { intervals: [800], timeout: 30_000 }).toBe(true);
    const image = await smallestImage(surface);
    let p0: Awaited<ReturnType<typeof rememberP0>> | null = null;
    await expect.poll(async () => {
      // The last zoom step can still paint the page while the reference is rendered: then both are measured again.
      p0 = await rememberP0(page, surface, hidden).catch(error => {
        if (/different backing grid/.test(String(error))) return null;
        throw error;
      });
      return p0?.changedChannels;
    }, { timeout: 30_000 }).toBe(0);
    writeFileSync(info.outputPath('p0-full-native-control.json'), JSON.stringify(p0, null, 2));
    await moveImage(page, image, surface);
    await assertFullNativeEquivalent(page, surface, 0, 'patch', hidden,
      info.outputPath('overview-equivalence.json'));
  });
}
});

// Since PDF-A15 step 3 every object commit reports its dirty rectangles (text, annotations), except a page's first
// rewrite: the overview is patched from its own origin (requestPdfiumRaster), and must be exact.
test('ordinary text transformation patches the overview exactly', async ({ page }, info) => {
  const surface = await openCase(page, fixture.cases['text-over-raster'].references.p0);
  const text = surface.locator('.oo-pdf-textbox[data-source-text*="MOVE TEXT"]').first();
  await expect(text).toBeVisible();
  // The page's first rewrite repaints it whole; the second move is a patch.
  await rememberP0(page, surface);
  await text.focus();
  await page.keyboard.press('Shift+ArrowRight');
  await expect.poll(() => nativeRevision(page), { timeout: 30_000 }).toBeGreaterThan(0);
  await assertFullNativeEquivalent(page, surface, 0, 'full');
  await rememberP0(page, surface);
  await text.focus();
  await page.keyboard.press('Shift+ArrowRight');
  await expect.poll(() => nativeRevision(page), { timeout: 30_000 }).toBeGreaterThan(1);
  const result = await assertFullNativeEquivalent(page, surface, 0, 'patch');
  writeFileSync(info.outputPath('text-patch.json'), JSON.stringify(result, null, 2));
});

test('annotation transformation patches the overview exactly', async ({ page }, info) => {
  const surface = await openCase(page, fixture.cases['text-over-raster'].references.p0);
  await selectPdfTool(page, 'Rect');
  const box = await surface.boundingBox();
  expect(box).toBeTruthy();
  await page.mouse.move(box!.x + box!.width * 0.2, box!.y + box!.height * 0.2);
  await page.mouse.down();
  await page.mouse.move(box!.x + box!.width * 0.3, box!.y + box!.height * 0.32, { steps: 5 });
  await page.mouse.up();
  await expect.poll(() => nativeRevision(page), { timeout: 30_000 }).toBeGreaterThan(0);
  await selectAllObjects(page);
  const rect = surface.locator('.oo-pdf-object.type-rect').last();
  await expect(rect).toBeVisible();
  const before = await nativeRevision(page);
  await rememberP0(page, surface);
  await rect.focus();
  await page.keyboard.press('Shift+ArrowRight');
  await expect.poll(() => nativeRevision(page), { timeout: 30_000 }).toBeGreaterThan(before);
  const result = await assertFullNativeEquivalent(page, surface, 0, 'patch');
  writeFileSync(info.outputPath('annotation-patch.json'), JSON.stringify(result, null, 2));
});

// A move across pages rewrites the destination page (whole when it is that page's first rewrite): either way exact.
test('cross-page native image movement keeps the overview of both pages exact', async ({ page }, info) => {
  test.setTimeout(120_000);
  const source = await openCase(page, fixture.cases['cross-page-image'].references.p0);
  for (let index = 0; index < 5; index++) await clickZoom(page, 'out');
  const destination = page.locator('.oo-pdf-page-surface').nth(1);
  await expect(destination).toBeVisible();
  const image = await smallestImage(source);
  await image.click();
  await expect(image).toHaveAttribute('aria-pressed', 'true');
  const sourceBox = await image.boundingBox();
  const destinationBox = await destination.boundingBox();
  expect(sourceBox && destinationBox).toBeTruthy();
  const zoom = destinationBox!.width / 460;
  const from = { x: sourceBox!.x + sourceBox!.width / 2,
    y: sourceBox!.y + sourceBox!.height / 2 };
  const to = { x: destinationBox!.x + (185 + 94 / 2) * zoom,
    y: destinationBox!.y + (330 - 116 - 61 / 2) * zoom };
  await rememberP0(page, source);
  await rememberP0(page, destination);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 16 });
  await page.mouse.up();
  await expect.poll(() => nativeRevision(page), { timeout: 30_000 }).toBeGreaterThan(0);
  const [first, second] = await Promise.all([
    assertFullNativeEquivalent(page, source, 0, null),
    assertFullNativeEquivalent(page, destination, 1, null),
  ]);
  expect(first.revision).toBe(second.revision);
  writeFileSync(info.outputPath('cross-page-patch.json'),
    JSON.stringify({ first, second }, null, 2));
});
