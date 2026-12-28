import { expect, test, type Locator, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import {
  PDFDocument, StandardFonts, concatTransformationMatrix, drawObject, popGraphicsState, pushGraphicsState, rgb,
} from 'pdf-lib';
import { decodePng } from '../helpers/drag-composition-pixels';
import { appendReport, editorState } from './support/editor';
import { openPdfTools, selectAllObjects, uploadPdf, workerArtifacts } from './util';

// Sharpness of the preview while an object is moved or resized (PDF-F56, escape ESC-2026-11-11-DRAG-BLUR: Florian,
// "the previews while moving objects are much too blurry"). The oracle compares the preview frame during the drag with
// the committed page at the same place after the release, in device pixels:
//  - resolution: raster pixels of the moved bitmap per device pixel on screen (1 = as sharp as the page's own tiles);
//  - sharpness: gradient energy (mean squared luminance gradient) of the preview over that of the committed page in the
//    object's area. Blurring by k (an upscaled raster) divides it by about k; a step edge keeps its total variation, so
//    the squared measure is the one that sees blur.
// Each object is ~220 CSS pixels wide at every zoom (the fixture is drawn per zoom), so the crop stays about the size of
// the window and the check is about resolution, not about a huge object. The resized image is 600 CSS pixels wide, with
// 1600 × 1200 pixels of its own. Before PDF-F56 the move preview was rendered at min(4, zoom × min(DPR, 1.5)) pixels
// per point: 75 % at DPR 2, and 1/4 … 1/16 of the screen above 400 %; the resize preview of an image was at most 512
// pixels on its long edge at any zoom.
const PAGE = { width: 1200, height: 1200 };
const ZOOMS = [1, 4, 16, 64];
const SCREEN = 220; // object width on screen in CSS pixels
const KINDS = ['text', 'path', 'image', 'form'] as const;
type Kind = typeof KINDS[number];
// Top-left corner of each object, in CSS pixels at the zoom (divided by the zoom in the fixture).
const ORIGIN: Record<Kind, { x: number; y: number }> = {
  text: { x: 100, y: 100 }, path: { x: 460, y: 100 }, image: { x: 100, y: 400 }, form: { x: 460, y: 400 },
};
const LARGE = { x: 100, y: 700, width: 600, pixels: { width: 1600, height: 1200 } };
const MOVE = { dx: 40, dy: 24 };
const LIMITS = { resolution: 0.95, sharpness: 0.8 };
type Rect = { x: number; y: number; width: number; height: number };
type Result = { dpr: number; zoom: number; kind: string; gesture: 'move' | 'move (drag at once)' | 'resize';
  previewKind: string;
  reason: string; resolution: number | null; sharpness: number | null; meanDiff: number | null;
  readyMs: number | null; sharpMs: number | null; scale: number | null; rasterWidth: number | null;
  cssWidth: number | null };

const artifacts = workerArtifacts('drag-preview-sharpness');

/** An RGB PNG with hard edges: a checkerboard of 8-pixel squares under diagonal stripes and a frame. */
function patternPng(width: number, height: number) {
  const row = width * 3 + 1;
  const raw = Buffer.alloc(row * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * row] = 0;
    for (let x = 0; x < width; x += 1) {
      const checker = ((x >> 3) + (y >> 3)) % 2 === 0;
      const stripe = ((x + y) >> 4) % 6 === 0;
      const frame = x < 12 || y < 12 || x >= width - 12 || y >= height - 12;
      const [r, g, b] = frame ? [20, 20, 120] : stripe ? [200, 40, 30] : checker ? [245, 245, 235] : [40, 120, 60];
      raw.set([r, g, b], y * row + 1 + x * 3);
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4); length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4);
  header[8] = 8; header[9] = 2; header[10] = 0; header[11] = 0; header[12] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

async function fixture(file: string, zoom: number) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([PAGE.width, PAGE.height]);
  const unit = 1 / zoom;
  const top = (y: number, h: number) => PAGE.height - y * unit - h;
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const size = 40 * unit;
  page.drawText('Sharp 47', { x: ORIGIN.text.x * unit, y: top(ORIGIN.text.y, size * 0.75), size, font,
    color: rgb(0.05, 0.05, 0.1) });
  // One filled and stroked path: a zigzag band with thin edges.
  const w = SCREEN * unit;
  const points: string[] = [];
  for (let i = 0; i <= 10; i += 1) points.push(`${(i * SCREEN) / 10},${i % 2 ? 40 : 0}`);
  for (let i = 10; i >= 0; i -= 1) points.push(`${(i * SCREEN) / 10},${i % 2 ? 160 : 120}`);
  page.drawSvgPath(`M${points.join(' L')} Z`, { x: ORIGIN.path.x * unit, y: PAGE.height - ORIGIN.path.y * unit,
    scale: unit, color: rgb(0.95, 0.75, 0.2), borderColor: rgb(0.1, 0.1, 0.3), borderWidth: 1.5 });
  const photo = await pdf.embedPng(patternPng(LARGE.pixels.width, LARGE.pixels.height));
  page.drawImage(photo, { x: ORIGIN.image.x * unit, y: top(ORIGIN.image.y, SCREEN * 0.75 * unit),
    width: w, height: SCREEN * 0.75 * unit });
  page.drawImage(photo, { x: LARGE.x * unit, y: top(LARGE.y, LARGE.width * 0.75 * unit),
    width: LARGE.width * unit, height: LARGE.width * 0.75 * unit });
  // A Form XObject with a grid of thin lines and a filled triangle, 100 × 100 units, placed SCREEN px wide.
  const lines: string[] = [];
  for (let i = 0; i <= 100; i += 10) lines.push(`${i} 0 m ${i} 100 l ${0} ${i} m 100 ${i} l`);
  const form = pdf.context.register(pdf.context.stream(
    `0.2 0.45 0.8 rg 10 10 m 90 20 l 40 90 l f 0 0 0 RG 0.6 w ${lines.join(' ')} S`,
    { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 100, 100] }));
  const name = page.node.newXObject('FmGrid', form);
  const formScale = (SCREEN * unit) / 100;
  page.pushOperators(pushGraphicsState(),
    concatTransformationMatrix(formScale, 0, 0, formScale, ORIGIN.form.x * unit, top(ORIGIN.form.y, SCREEN * unit)),
    drawObject(name), popGraphicsState());
  writeFileSync(file, await pdf.save({ useObjectStreams: false }));
}

async function setZoomPercent(page: Page, zoom: number) {
  const level = page.locator('.oo-pdf-zoom-level').filter({ visible: true }).first();
  if (await level.getAttribute('aria-expanded') !== 'true') await level.click();
  const field = page.getByLabel('Zoom percent', { exact: true }).filter({ visible: true }).first();
  await field.fill(String(Math.round(zoom * 100)));
  await field.press('Enter');
  await expect.poll(async () => Math.abs((await editorState(page)).zoom - zoom), { timeout: 10_000 }).toBeLessThan(0.005);
  if (await level.getAttribute('aria-expanded') === 'true') await level.click();
}

/** Scrolls so that the page point (CSS pixels at the zoom, from the page's top left) sits in the viewport's centre. */
async function centre(page: Page, point: { x: number; y: number }) {
  await page.evaluate(point => {
    const viewport = document.querySelector('.oo-pdf-viewport') as HTMLElement;
    const sheet = document.querySelector('.oo-pdf-sheet[data-page-index="0"]') as HTMLElement;
    const v = viewport.getBoundingClientRect();
    const s = sheet.getBoundingClientRect();
    viewport.scrollLeft += Math.round(s.left + point.x - (v.left + v.width / 2));
    viewport.scrollTop += Math.round(s.top + point.y - (v.top + v.height / 2));
  }, point);
}

const IMAGES = '.oo-pdf-imagebox, .oo-pdf-native-object.type-image';
// The two images share one XObject: the small one is SCREEN, the large one LARGE.width CSS pixels wide.
const locatorFor = (page: Page, kind: Kind | 'large'): Locator => kind === 'text'
  ? page.locator('.oo-pdf-textbox[data-source-text*="Sharp"]').first()
  : kind === 'image' || kind === 'large'
    ? page.locator(IMAGES.split(', ').map(selector => `${selector}[data-preview-size="${kind}"]`).join(', '))
    : page.locator(`.oo-pdf-native-object.type-${kind}`).first();

/** Marks the two images by their width on screen, so `locatorFor` can tell them apart. */
async function markImages(page: Page) {
  await expect.poll(() => page.locator(IMAGES).count(), { timeout: 30_000 }).toBe(2);
  await page.evaluate(({ selector, large }) => {
    for (const node of document.querySelectorAll<HTMLElement>(selector)) {
      node.dataset.previewSize = node.getBoundingClientRect().width > (large * 0.75) ? 'large' : 'image';
    }
  }, { selector: IMAGES, large: LARGE.width });
}

async function quietTiles(page: Page) {
  await page.waitForTimeout(150);
  await expect.poll(() => page.evaluate(() => {
    const surface = document.querySelector<HTMLElement>('.oo-pdf-page-surface');
    const revision = Number((window as any).__fernworkPdfSession?.revision || 0);
    const shown = Number(surface?.dataset.shownRevision ?? revision);
    const tiles = [...document.querySelectorAll<HTMLCanvasElement>('canvas.oo-pdf-page-tile')];
    const pending = tiles.some(tile => tile.dataset.tilePrepared === 'false');
    return shown >= revision && !pending && !document.querySelector('.oo-pdf-drag-composition');
  }), { timeout: 30_000 }).toBe(true);
  await page.waitForTimeout(400);
}

function luminance(png: Buffer) {
  const image = decodePng(png);
  const values = new Float64Array(image.width * image.height);
  for (let i = 0; i < values.length; i += 1) {
    values[i] = 0.299 * image.rgba[i * 4] + 0.587 * image.rgba[i * 4 + 1] + 0.114 * image.rgba[i * 4 + 2];
  }
  return { width: image.width, height: image.height, values };
}

function gradientEnergy(image: ReturnType<typeof luminance>) {
  let sum = 0, count = 0;
  for (let y = 0; y < image.height - 1; y += 1) {
    for (let x = 0; x < image.width - 1; x += 1) {
      const at = y * image.width + x;
      const dx = image.values[at + 1] - image.values[at];
      const dy = image.values[at + image.width] - image.values[at];
      sum += dx * dx + dy * dy;
      count += 1;
    }
  }
  return count ? sum / count : 0;
}

function meanDiff(a: ReturnType<typeof luminance>, b: ReturnType<typeof luminance>) {
  const width = Math.min(a.width, b.width), height = Math.min(a.height, b.height);
  let sum = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) sum += Math.abs(a.values[y * a.width + x] - b.values[y * b.width + x]);
  }
  return width * height ? sum / (width * height) : 0;
}

/** The part of `rect` inside the PDF viewport, grown by 2 CSS pixels, rounded to whole pixels. */
async function visibleClip(page: Page, rect: Rect): Promise<Rect | null> {
  const view = await page.locator('.oo-pdf-viewport').boundingBox();
  if (!view) return null;
  const x = Math.max(view.x, rect.x - 2), y = Math.max(view.y, rect.y - 2);
  const right = Math.min(view.x + view.width, rect.x + rect.width + 2);
  const bottom = Math.min(view.y + view.height, rect.y + rect.height + 2);
  if (!(right - x > 8 && bottom - y > 8)) return null;
  return { x: Math.round(x), y: Math.round(y), width: Math.floor(right - x), height: Math.floor(bottom - y) };
}

const HIDE_CHROME = `
  .oo-pdf-textbox,.oo-pdf-native-object,.oo-pdf-imagebox { border-color: transparent !important; outline: none !important; box-shadow: none !important; }
  .oo-pdf-textbox::before,.oo-pdf-textbox::after,.oo-pdf-native-object::before,.oo-pdf-native-object::after,.oo-pdf-imagebox::before,.oo-pdf-imagebox::after { display: none !important; }
  .oo-pdf-native-path-outline { visibility: hidden !important; }
  .oo-pdf-native-path-hit path { stroke: transparent !important; fill: transparent !important; }
  .oo-pdf-resize,.oo-pdf-rotate-handle { opacity: 0 !important; }
  .oo-pdf-mini-stat,.oo-pdf-native-object-label,.oo-pdf-path-edit-trigger,.oo-pdf-stack-chip,.oo-pdf-hit-cycle-hint,.oo-pdf-selection-frame,.oo-pdf-alt-distances,.oo-pdf-snap-guides { visibility: hidden !important; }
`;

async function open(page: Page, zoom: number, file: string) {
  await page.addInitScript(() => {
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
    localStorage.setItem('oo-pdf-snap', 'off');
    localStorage.setItem('oo-pdf-mini-toolbar', 'off');
  });
  await openPdfTools(page, 'document');
  await uploadPdf(page, file);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await selectAllObjects(page);
  await page.evaluate(() => document.querySelectorAll('.toast, .oo-consent-notice').forEach(node => node.remove()));
  await setZoomPercent(page, zoom);
  await page.addStyleTag({ content: HIDE_CHROME });
}

async function select(page: Page, target: Locator) {
  const box = await target.boundingBox();
  expect(box).toBeTruthy();
  // Whole CSS pixels: pointer events report fractional positions differently on move and up at DPR 2, which would
  // put the committed object a fraction of a device pixel away from the preview's last position.
  const point = { x: Math.round(box!.x + box!.width / 2), y: Math.round(box!.y + box!.height / 2) };
  await page.mouse.click(point.x, point.y);
  await expect(target).toHaveAttribute('aria-pressed', 'true', { timeout: 10_000 });
  return { box: box!, point };
}

/**
 * Moves one object and compares the preview with the committed page. `early`: the drag starts right after the click,
 * before the sharp stage is ready, so the sharp raster has to replace the quick one in the shown overlay.
 */
type Place = { centre: { x: number; y: number }; target: (page: Page) => Locator; label: string;
  move: { dx: number; dy: number } };

async function measureMove(page: Page, kind: Kind, zoom: number, dpr: number, early = false,
  place?: Place): Promise<Result> {
  const origin = ORIGIN[kind];
  const move = place?.move ?? MOVE;
  await centre(page, place?.centre ?? { x: origin.x + SCREEN / 2 + MOVE.dx / 2, y: origin.y + 80 + MOVE.dy / 2 });
  await quietTiles(page);
  if (kind === 'image' && !place) await markImages(page);
  const target = place ? place.target(page) : locatorFor(page, kind);
  await expect(target).toBeVisible({ timeout: 30_000 });
  const clickedAt = Date.now();
  let point: { x: number; y: number };
  if (early) {
    // Press on the unselected object and drag in one gesture: it is selected by the press, prepared by the drag.
    const box = (await target.boundingBox())!;
    point = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
  } else point = (await select(page, target)).point;
  const sourceId = await target.getAttribute('data-source-id');
  // The composition is prepared for the selection (prewarm); a drag uses it at once. Since PDF-F56 a quick raster
  // comes first where the sharp one costs more; the sharp one follows (`sharpPending`) and replaces it in place.
  // If the previous gesture still holds the raster budget, the drag can retry only on a move.
  // Take the same eight steps as below, starting the early drag while the raster is being prepared.
  let steps = 0;
  await expect.poll(async () => {
    if (early && steps < 7) {
      steps += 1;
      await page.mouse.move(point.x + move.dx * steps / 8, point.y + move.dy * steps / 8);
    }
    return page.evaluate(id => {
      const preview = (window as any).__fernworkPdfDragPreview;
      return preview?.sourceId === id && (preview.previewKind === 'outline' || preview.ready === true);
    }, sourceId);
  }, { timeout: 30_000 }).toBe(true);
  const readyMs = Date.now() - clickedAt;
  const sharpStage = () => expect.poll(() => page.evaluate(id => {
    const preview = (window as any).__fernworkPdfDragPreview;
    return preview?.sourceId === id && preview.sharpPending !== true;
  }, sourceId), { timeout: 30_000 }).toBe(true);
  if (!early) {
    await sharpStage();
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
  }
  await page.mouse.move(point.x + move.dx, point.y + move.dy, { steps: 8 - steps });
  const overlay = page.locator('.oo-pdf-drag-composition[data-preview-kind="native-composition"]');
  const shown = await overlay.waitFor({ state: 'visible', timeout: 10_000 }).then(() => true, () => false);
  if (early) await sharpStage();
  const sharpMs = await page.evaluate(() => (window as any).__fernworkPdfDragPreview?.stage === 'sharp' &&
    (window as any).__fernworkPdfDragPreview?.sharpTiming
    ? Number((window as any).__fernworkPdfDragPreview.sharpTiming.readyMs) : null);
  const diagnostic = await page.evaluate(() => {
    const preview = (window as any).__fernworkPdfDragPreview || {};
    return { previewKind: String(preview.previewKind || ''), reason: String(preview.reason || '') };
  });
  let result: Result = { dpr, zoom, kind: place?.label ?? kind, gesture: 'move', previewKind: shown ? 'raster' : diagnostic.previewKind,
    reason: diagnostic.reason, resolution: null, sharpness: null, meanDiff: null, readyMs, sharpMs, scale: null,
    rasterWidth: null, cssWidth: null };
  if (!shown) {
    await page.mouse.up();
    await quietTiles(page);
    return result;
  }
  await page.waitForTimeout(250);
  // The overlay shown during the drag has the sharp pixels (an early drag gets them in place).
  if (early) {
    await expect.poll(() => overlay.evaluate(root => Number((root as HTMLElement).dataset.previewScale || 0)),
      { timeout: 10_000 }).toBeGreaterThanOrEqual(zoom * Math.min(dpr, 2) * LIMITS.resolution);
  }
  const geometry = await overlay.evaluate(root => {
    // The topmost shown sprite: an object larger than the view gets a sharp inset over the view (PDF-F56).
    const sprite = [...root.querySelectorAll<HTMLCanvasElement>('.oo-pdf-drag-composition-layer.is-sprite')]
      .filter(node => node.checkVisibility({ visibilityProperty: true })).at(-1)!;
    const destination = root.querySelector<HTMLElement>('.oo-pdf-drag-composition-window.is-destination')!;
    const css = sprite.getBoundingClientRect();
    const rect = destination.getBoundingClientRect();
    // Where the layers land in device pixels (a fractional part means the browser resamples them).
    const dpr = window.devicePixelRatio;
    const surface = root.closest('.oo-pdf-page-surface')!.getBoundingClientRect();
    const tile = [...root.closest('.oo-pdf-page-surface')!.querySelectorAll<HTMLCanvasElement>(
      'canvas.oo-pdf-page-tile.is-painted, canvas.oo-pdf-page-canvas')][0]?.getBoundingClientRect();
    const transform = new DOMMatrixReadOnly(getComputedStyle(sprite).transform);
    const device = (value: number) => Math.round(value * dpr * 1000) / 1000;
    return { rasterWidth: sprite.width, cssWidth: css.width,
      destination: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      placement: { surface: [device(surface.x), device(surface.y)], root: [device(root.getBoundingClientRect().x),
        device(root.getBoundingClientRect().y)], sprite: [device(css.x), device(css.y)],
      translate: [device(transform.m41), device(transform.m42)], tile: tile ? [device(tile.x), device(tile.y)] : null } };
  });
  console.log(`DRAG_PREVIEW_PLACEMENT ${JSON.stringify({ dpr, zoom, kind: result.kind, ...geometry.placement })}`);
  result = { ...result, rasterWidth: geometry.rasterWidth, cssWidth: geometry.cssWidth,
    resolution: geometry.rasterWidth / (geometry.cssWidth * dpr),
    scale: geometry.rasterWidth / Math.max(1e-6, geometry.cssWidth / zoom) };
  const clip = await visibleClip(page, geometry.destination);
  expect(clip, `${kind} at ${zoom * 100} %: destination on screen`).toBeTruthy();
  const preview = await page.screenshot({ clip: clip! });
  const before = Number(await page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0));
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)),
    { timeout: 30_000 }).toBeGreaterThan(before);
  await quietTiles(page);
  const committed = await page.screenshot({ clip: clip! });
  const name = `dpr${dpr}-zoom${zoom * 100}-${result.kind}-move${place && move !== MOVE ? '-far' : ''}`;
  writeFileSync(path.join(artifacts, `${name}-preview.png`), preview);
  writeFileSync(path.join(artifacts, `${name}-committed.png`), committed);
  const a = luminance(preview), b = luminance(committed);
  const energy = gradientEnergy(b);
  result.sharpness = energy > 0 ? gradientEnergy(a) / energy : null;
  result.meanDiff = meanDiff(a, b);
  return result;
}

async function measureImageResize(page: Page, zoom: number, dpr: number): Promise<Result> {
  await centre(page, { x: LARGE.x + LARGE.width / 2 + 30, y: LARGE.y + LARGE.width * 0.375 + 22 });
  await quietTiles(page);
  await markImages(page);
  const target = locatorFor(page, 'large');
  await select(page, target);
  const handle = target.locator('.oo-pdf-resize.se');
  const box = await handle.boundingBox();
  expect(box).toBeTruthy();
  const start = { x: Math.round(box!.x + box!.width / 2), y: Math.round(box!.y + box!.height / 2) };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 60, start.y + 45, { steps: 8 });
  const canvas = target.locator('canvas.oo-pdf-image-preview');
  const shown = await canvas.waitFor({ state: 'visible', timeout: 10_000 }).then(() => true, () => false);
  let result: Result = { dpr, zoom, kind: 'image', gesture: 'resize', previewKind: shown ? 'bitmap' : 'none',
    reason: '', resolution: null, sharpness: null, meanDiff: null, readyMs: null, sharpMs: null, scale: null,
    rasterWidth: null, cssWidth: null };
  if (!shown) {
    await page.mouse.up();
    await quietTiles(page);
    return result;
  }
  // Since PDF-F56 the 512-pixel preview of the selection shows at once and the one at the image's size on screen
  // replaces it when it arrives (requested when the handle is dragged): wait for the canvas to stop changing.
  const shownAt = Date.now();
  const measure = () => canvas.evaluate(node => {
    const element = node as HTMLCanvasElement;
    const rect = element.getBoundingClientRect();
    return { rasterWidth: element.width, cssWidth: rect.width,
      rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } };
  });
  await expect.poll(async () => {
    const { rasterWidth, cssWidth } = await measure();
    return rasterWidth >= Math.min(LARGE.pixels.width, cssWidth * dpr) * LIMITS.resolution;
  }, { timeout: 10_000 }).toBe(true).catch(() => {});
  const sharpMs = Date.now() - shownAt;
  await page.waitForTimeout(150);
  const geometry = await measure();
  // The image has 1600 pixels across: nothing sharper than that exists to show.
  const wanted = Math.min(LARGE.pixels.width, geometry.cssWidth * dpr);
  result = { ...result, rasterWidth: geometry.rasterWidth, cssWidth: geometry.cssWidth,
    resolution: geometry.rasterWidth / wanted, sharpMs };
  const clip = await visibleClip(page, geometry.rect);
  expect(clip).toBeTruthy();
  const preview = await page.screenshot({ clip: clip! });
  const before = Number(await page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0));
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)),
    { timeout: 30_000 }).toBeGreaterThan(before);
  await quietTiles(page);
  const committed = await page.screenshot({ clip: clip! });
  const name = `dpr${dpr}-zoom${zoom * 100}-image-resize`;
  writeFileSync(path.join(artifacts, `${name}-preview.png`), preview);
  writeFileSync(path.join(artifacts, `${name}-committed.png`), committed);
  const a = luminance(preview), b = luminance(committed);
  const energy = gradientEnergy(b);
  result.sharpness = energy > 0 ? gradientEnergy(a) / energy : null;
  result.meanDiff = meanDiff(a, b);
  return result;
}

const fmt = (value: number | null, digits = 2) => value == null ? '–' : value.toFixed(digits);

function report(results: Result[]) {
  for (const r of results) {
    appendReport('drag-preview-sharpness', `DPR ${r.dpr}, ${r.zoom * 100} %, ${r.kind} ${r.gesture}: ${r.previewKind}` +
      `${r.reason ? ` (${r.reason})` : ''}, resolution ${fmt(r.resolution)}, sharpness ${fmt(r.sharpness)}, ` +
      `mean diff ${fmt(r.meanDiff, 1)}, raster ${r.rasterWidth ?? '–'} px for ${fmt(r.cssWidth, 0)} CSS px, ` +
      `prepared after selection ${r.readyMs ?? '–'} ms${r.sharpMs != null ? `, sharp stage ${Math.round(r.sharpMs)} ms later` : ''}`);
  }
  console.log(`DRAG_PREVIEW_SHARPNESS=${JSON.stringify(results)}`);
}

function check(results: Result[]) {
  for (const r of results) {
    const label = `DPR ${r.dpr}, ${r.zoom * 100} %, ${r.kind} ${r.gesture}`;
    expect.soft(r.previewKind, `${label}: a raster preview, not an outline (${r.reason})`).not.toMatch(/outline|none/);
    expect.soft(r.resolution ?? 0, `${label}: preview pixels per device pixel`).toBeGreaterThanOrEqual(LIMITS.resolution);
    expect.soft(r.sharpness ?? 0, `${label}: gradient energy of the preview against the committed page`)
      .toBeGreaterThanOrEqual(LIMITS.sharpness);
  }
}

async function run(page: Page, testInfo: { outputPath: (name: string) => string }, dpr: number, zoom: number,
  kinds: readonly Kind[], resize: boolean, early: readonly Kind[] = []) {
  test.setTimeout(180_000);
  mkdirSync(artifacts, { recursive: true });
  const file = testInfo.outputPath(`sharpness-${zoom * 100}.pdf`);
  await fixture(file, zoom);
  await open(page, zoom, file);
  const results: Result[] = [];
  for (const kind of kinds) {
    results.push({ ...await measureMove(page, kind, zoom, dpr, early.includes(kind)),
      ...(early.includes(kind) ? { gesture: 'move (drag at once)' as Result['gesture'] } : {}) });
  }
  if (resize) results.push(await measureImageResize(page, zoom, dpr));
  report(results);
  check(results);
}

// An object much larger than the view at a high zoom (PDF-F56 rest: dense plan A's building at 1600 %). The crop
// held the whole object, so the budget left ~0.14 preview pixels per device pixel. A path of rooms ~3 × 3 views large:
// a short move is measured like the others; a farther one (past the sharp inset's margin of a tenth of the view, inside
// the 8 pt the crop holds around the object) must still show a raster, not an outline.
const BUILDING = { x: 200, y: 200, width: 3000, height: 2000 };

async function buildingFixture(file: string, zoom: number) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([PAGE.width, PAGE.height]);
  const unit = 1 / zoom;
  const parts = [`M0,0 H${BUILDING.width} V${BUILDING.height} H0 Z`];
  for (let y = 40; y + 180 < BUILDING.height; y += 230) {
    for (let x = 40; x + 260 < BUILDING.width; x += 310) parts.push(`M${x},${y} h260 v180 h-260 Z`);
  }
  for (let x = 60; x < BUILDING.width; x += 155) parts.push(`M${x},${BUILDING.height - 30} L${x + 90},30`);
  page.drawSvgPath(parts.join(' '), { x: BUILDING.x * unit, y: PAGE.height - BUILDING.y * unit, scale: unit,
    color: rgb(0.93, 0.88, 0.7), borderColor: rgb(0.1, 0.1, 0.3), borderWidth: 1.5 });
  writeFileSync(file, await pdf.save({ useObjectStreams: false }));
}

test.describe('drag preview sharpness of an object larger than the view', () => {
  test.use({ deviceScaleFactor: 2 });
  test('move a building ~3 × 3 views large at 1600 %, a short and a far move', async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    mkdirSync(artifacts, { recursive: true });
    const zoom = 16, dpr = 2;
    const file = testInfo.outputPath('sharpness-building.pdf');
    await buildingFixture(file, zoom);
    await open(page, zoom, file);
    const place = (move: { dx: number; dy: number }): Place => ({
      centre: { x: BUILDING.x + BUILDING.width / 2 + 27, y: BUILDING.y + BUILDING.height / 2 + 13 },
      target: page => page.locator('.oo-pdf-native-object.type-path').first(), label: 'building', move });
    const short = await measureMove(page, 'path', zoom, dpr, false, place(MOVE));
    console.log(`DRAG_PREVIEW_SHARPNESS_SHORT=${JSON.stringify(short)}`);
    const far = await measureMove(page, 'path', zoom, dpr, false, place({ dx: 0, dy: 90 }));
    report([short, far]);
    check([short]);
    expect.soft(far.previewKind, `far move of the building: a raster preview (${far.reason})`).toBe('raster');
  });
});

for (const dpr of [1, 2]) {
  test.describe(`drag preview sharpness at DPR ${dpr}`, () => {
    test.use({ deviceScaleFactor: dpr });
    for (const zoom of ZOOMS) {
      if (dpr === 2 && zoom === 4) {
        // The critical set (everyday flow, escape ESC-2026-11-11-DRAG-BLUR) moves text and a path at DPR 2, 400 %.
        test(`move text and a path at ${zoom * 100} %`, { tag: '@critical' },
          async ({ page }, testInfo) => run(page, testInfo, dpr, zoom, ['text', 'path'], false, ['path']));
        test(`move an image and a form, resize an image at ${zoom * 100} %`,
          async ({ page }, testInfo) => run(page, testInfo, dpr, zoom, ['image', 'form'], true));
        continue;
      }
      test(`move text, path, image and form, resize an image at ${zoom * 100} %`,
        async ({ page }, testInfo) => run(page, testInfo, dpr, zoom, KINDS, true));
    }
  });
}
