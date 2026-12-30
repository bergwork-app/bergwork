import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { PDFDocument, degrees } from 'pdf-lib';
import { assertDragArtwork, staticPagePixels } from './support/drag-artwork';
import { compareCompositionPng, type Rect } from '../helpers/drag-composition-pixels';
import { openPdfTools, selectAllObjects, uploadPdf } from './util';

// Independent Poppler P0/P1 renders make a shared UI coordinate mistake unable
// to pass by comparing one in-app screenshot against another.
let artifacts: string;
const pageSize = { width: 460, height: 330 };
const variants = [
  { name: 'rotate-90', angle: 90, crop: null },
  { name: 'rotate-180', angle: 180, crop: null },
  { name: 'rotate-270', angle: 270, crop: null },
  { name: 'rotate-90-shifted-cropbox', angle: 90,
    crop: { x: 17, y: 11, width: 428, height: 300 } },
] as const;
// The selection chrome, hidden: since the two-tone frames (selection-frame-white-on-page-in-dark-theme, 2026-12-01) a
// selected line's light hem is the ::before of its text box or of its oriented hit surface (turned text).
const quietChrome = `
  .toast-success,.toast-info,.oo-pdf-hit-cycle-hint,.oo-pdf-mini-stat,
  .oo-pdf-toolbar,.oo-pdf-inspector,.oo-pdf-selection-actions { visibility: hidden !important; }
  .oo-pdf-textbox,.oo-pdf-textbox::before,.oo-pdf-oriented-hit-surface,.oo-pdf-oriented-hit-surface::before,
  .oo-pdf-imagebox,.oo-pdf-native-object {
    border-color: transparent !important; outline: none !important; box-shadow: none !important;
  }
  .oo-pdf-resize,.oo-pdf-rotate-handle { visibility: hidden !important; }
`;
type Crop = { x: number; y: number; width: number; height: number };
type Variant = (typeof variants)[number];
let fixture: { phases: { p1: { x: number; y: number } }; cases: Record<string, {
  references: Record<'p0' | 'p1', string>;
  zones: Record<'p0' | 'p1', { source: Rect; target: Rect }>;
}> };
const files = new Map<string, Record<'p0' | 'p1', string>>();

function displayPage(crop: Crop, angle: number) {
  return angle % 180 ? { width: crop.height, height: crop.width }
    : { width: crop.width, height: crop.height };
}

function displayRect(rect: Rect, crop: Crop, angle: number): Rect {
  const x = rect.x - crop.x, y = rect.y - crop.y;
  if (angle === 90) return { x: y, y: crop.width - x - rect.width,
    width: rect.height, height: rect.width };
  if (angle === 180) return { x: crop.width - x - rect.width, y,
    width: rect.width, height: rect.height };
  if (angle === 270) return { x: crop.height - y - rect.height, y: x,
    width: rect.height, height: rect.width };
  throw new Error(`Unexpected test rotation ${angle}`);
}

function displayDelta(delta: { x: number; y: number }, angle: number) {
  // PDF /Rotate is clockwise; DOM y increases downward.
  if (angle === 90) return { x: delta.y, y: delta.x };
  if (angle === 180) return { x: -delta.x, y: delta.y };
  if (angle === 270) return { x: -delta.y, y: -delta.x };
  throw new Error(`Unexpected test rotation ${angle}`);
}

function popplerReference(file: string, variant: Variant, phase: 'p0' | 'p1',
  surface: { width: number; height: number }) {
  const prefix = path.join(artifacts, `${variant.name}-${phase}-poppler`);
  const swapsAxes = variant.angle % 180 !== 0;
  execFileSync('pdftoppm', ['-f', '1', '-singlefile', ...(variant.crop ? ['-cropbox'] : []),
    // Poppler applies these scale axes before /Rotate and swaps output axes for 90/270.
    '-scale-to-x', String(Math.round(swapsAxes ? surface.height : surface.width)),
    '-scale-to-y', String(Math.round(swapsAxes ? surface.width : surface.height)),
    '-png', file, prefix]);
  return readFileSync(`${prefix}.png`);
}

test.beforeAll(async ({}, info) => {
  artifacts = path.resolve('test/artifacts/drag-composition-coordinates', `worker-${info.workerIndex}`);
  mkdirSync(artifacts, { recursive: true });
  execFileSync(process.execPath, [
    'test/helpers/create-drag-composition-fixture.mjs', artifacts, 'text-over-raster',
  ]);
  fixture = JSON.parse(readFileSync(path.join(artifacts, 'metadata.json'), 'utf8'));
  for (const variant of variants) {
    const output = {} as Record<'p0' | 'p1', string>;
    for (const phase of ['p0', 'p1'] as const) {
      const pdf = await PDFDocument.load(readFileSync(fixture.cases['text-over-raster'].references[phase]));
      const page = pdf.getPage(0);
      page.setRotation(degrees(variant.angle));
      if (variant.crop) page.setCropBox(variant.crop.x, variant.crop.y,
        variant.crop.width, variant.crop.height);
      output[phase] = path.join(artifacts, `${variant.name}-${phase}.pdf`);
      writeFileSync(output[phase], await pdf.save());
    }
    files.set(variant.name, output);
  }
});

for (const variant of variants) {
  test(`${variant.name}: UI drag matches native rotation and Poppler P1`, async ({ page }) => {
    test.setTimeout(180_000);
    const crop: Crop = variant.crop || { x: 0, y: 0, ...pageSize };
    const display = displayPage(crop, variant.angle);
    const refs = files.get(variant.name)!;
    const zones = fixture.cases['text-over-raster'].zones;
    const startPixels = await staticPagePixels(page, refs.p0);
    const movedPixels = await staticPagePixels(page, refs.p1);
    await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
    await openPdfTools(page, 'document');
    await uploadPdf(page, refs.p0);
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
    await selectAllObjects(page);
    await page.addStyleTag({ content: quietChrome });
    const surface = page.locator('.oo-pdf-page-surface').last();
    const target = surface.locator('.oo-pdf-textbox[data-source-text*="MOVE TEXT"]').first();
    await expect(target).toBeVisible();
    await expect.poll(() => surface.evaluate(node =>
      [...node.querySelectorAll('canvas,img')].some(layer => layer instanceof HTMLImageElement
        ? layer.complete && layer.naturalWidth > 0
        : layer instanceof HTMLCanvasElement && layer.width > 0 && layer.height > 0)),
    { timeout: 30_000 }).toBe(true);
    await expect(surface.locator('.oo-pdf-page-canvas')).toHaveAttribute('data-render-engine', 'pdfium-session');
    const surfaceBox = await surface.boundingBox();
    const targetBox = await target.boundingBox();
    expect(surfaceBox && targetBox).toBeTruthy();
    const zoom = surfaceBox!.width / display.width;
    expect(Math.abs(surfaceBox!.height - display.height * zoom)).toBeLessThan(3);
    const source = { x: targetBox!.x + targetBox!.width / 2,
      y: targetBox!.y + targetBox!.height / 2 };
    const screenDelta = displayDelta(fixture.phases.p1, variant.angle);
    const destination = { x: source.x + screenDelta.x * zoom,
      y: source.y + screenDelta.y * zoom };
    expect(destination.x).toBeGreaterThan(surfaceBox!.x);
    expect(destination.x).toBeLessThan(surfaceBox!.x + surfaceBox!.width);
    expect(destination.y).toBeGreaterThan(surfaceBox!.y);
    expect(destination.y).toBeLessThan(surfaceBox!.y + surfaceBox!.height);
    const comparison = {
      page: display,
      regions: [
        { name: 'source', bounds: displayRect(zones.p0.source, crop, variant.angle) },
        { name: 'target', bounds: displayRect(zones.p1.target, crop, variant.angle) },
      ],
      channelTolerance: 24, neighborhoodRadius: 1,
      maxPageBadPixelRatio: 0.02, maxRegionBadPixelRatio: 0.08,
    };
    const initial = await surface.screenshot();
    writeFileSync(path.join(artifacts, `${variant.name}-p0-ui.png`), initial);
    assertDragArtwork({ actual: initial,
      expected: popplerReference(refs.p0, variant, 'p0', surfaceBox!), ...comparison }, startPixels);
    const movedReference = popplerReference(refs.p1, variant, 'p1', surfaceBox!);
    const wrongPhase = compareCompositionPng({ actual: initial, expected: movedPixels,
      ...comparison });
    expect(wrongPhase.pass, 'the same tolerance must reject unchanged P0 as moved P1').toBe(false);
    await page.mouse.move(source.x, source.y);
    await page.mouse.down();
    await page.mouse.move(destination.x, destination.y, { steps: 6 });
    await expect(surface.locator('.oo-pdf-drag-composition[data-preview-kind="native-composition"]'))
      .toBeVisible({ timeout: 20_000 });
    const held = await surface.screenshot();
    writeFileSync(path.join(artifacts, `${variant.name}-held-ui.png`), held);
    assertDragArtwork({ actual: held,
      expected: movedReference, ...comparison }, movedPixels);
    await page.mouse.up();
    await expect.poll(() => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)),
      { timeout: 30_000 }).toBeGreaterThan(0);
    await expect(surface.locator('.oo-pdf-drag-composition')).toHaveCount(0, { timeout: 30_000 });
    const committed = await surface.screenshot();
    writeFileSync(path.join(artifacts, `${variant.name}-committed-ui.png`), committed);
    assertDragArtwork({ actual: committed, expected: movedReference, ...comparison }, movedPixels);
  });
}
