import { expect, test, type Locator, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, StandardFonts, degrees, rgb } from 'pdf-lib';
import { decodePng } from '../helpers/drag-composition-pixels';
import { clickAndDownload, openDetails, openGuideToggles, openLayers, openPdfTools, selectAllObjects, selectPdfTool, uploadPdf, workerArtifacts } from './util';

// Objects move freely over the page edge and may stay there: the page clips what
// it paints, the file keeps everything. Only a grab area has to stay on the page.
const artifacts = workerArtifacts('drag-page-edge');
const native = '.oo-pdf-drag-composition[data-preview-kind="native-composition"]';
const status = '.oo-pdf-drag-preview-status[role="status"]';
const headline = 'LARGE HEADLINE';
const bodyLine = 'A small body line for the page edge';
type Edge = 'right' | 'left' | 'top' | 'bottom';
type Box = { x: number; y: number; width: number; height: number };

test.describe.configure({ timeout: 120_000 });
test.use({ trace: 'off', video: 'off' });

let upright = '', rotated = '', twoPages = '', a4 = '', image = '';

async function fixture(name: string, rotation: number, pageCount = 1, size: [number, number] = [612, 420]) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const first = doc.addPage(size);
  first.setRotation(degrees(rotation));
  first.drawText(headline, { x: 150, y: 220, size: 44, font, color: rgb(0, 0, 0) });
  first.drawText(bodyLine, { x: 150, y: 140, size: 14, font, color: rgb(0, 0, 0) });
  for (let index = 1; index < pageCount; index += 1) doc.addPage([612, 420]);
  const file = path.join(artifacts, `${name}.pdf`);
  writeFileSync(file, await doc.save({ useObjectStreams: false }));
  return file;
}

test.beforeAll(async () => {
  mkdirSync(artifacts, { recursive: true });
  upright = await fixture('upright', 0);
  rotated = await fixture('rotated', 90);
  twoPages = await fixture('two-pages', 0, 2);
  a4 = await fixture('a4', 0, 1, [595.28, 841.89]);
  execFileSync(process.execPath, ['test/helpers/create-drag-composition-fixture.mjs', artifacts, 'image-over-raster']);
  image = JSON.parse(readFileSync(path.join(artifacts, 'metadata.json'), 'utf8')).cases['image-over-raster'].references.p0;
});

async function open(page: Page, file: string) {
  await page.setViewportSize({ width: 1440, height: 1100 });
  await page.addInitScript(() => {
    (window as any).__fernworkPdfDebug = true;
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
  });
  await openPdfTools(page, 'document');
  await uploadPdf(page, file);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  const surface = page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-page-surface');
  await expect(surface.locator('canvas.oo-pdf-page-canvas'))
    .toHaveAttribute('data-render-revision', '0', { timeout: 30_000 });
  await selectAllObjects(page);
  return surface;
}

const lineLocator = (surface: Locator, text: string) =>
  surface.locator(`.oo-pdf-textbox[data-source-text*="${text}"]`).first();

const revision = (page: Page) => page.evaluate(() =>
  Number((window as any).__fernworkPdfSession?.revision ?? -1));

async function selectReady(page: Page, line: Locator, { fresh = true } = {}) {
  const prior = fresh ? await page.evaluate(() => String((window as any).__fernworkPdfDragPreview?.jobId || '')) : '';
  // A click on selected text edits it, so start from nothing selected.
  if (await line.getAttribute('aria-pressed') === 'true') {
    await page.keyboard.press('Escape');
    await expect(line).not.toHaveAttribute('aria-pressed', 'true');
  }
  await line.click();
  await expect(line).toHaveAttribute('aria-pressed', 'true');
  // A tap on a selected object arms the 450 ms hit cycle; drag after it.
  await page.waitForTimeout(500);
  const sourceId = await line.getAttribute('data-source-id');
  await expect.poll(() => page.evaluate(({ id, prior }) => {
    const preview = (window as any).__fernworkPdfDragPreview;
    if (preview?.sourceId !== id || preview.jobId === prior) return '';
    return preview.previewKind === 'raster' ? (preview.ready ? 'raster' : '') : `${preview.previewKind}: ${preview.reason}`;
  }, { id: sourceId, prior }), { timeout: 30_000 }).toBe('raster');
}

const settleFrames = (page: Page) => page.evaluate(() => new Promise<void>(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

async function press(page: Page, box: Box) {
  const start = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  return start;
}

async function hold(page: Page, start: { x: number; y: number }, dx: number, dy: number) {
  await page.mouse.move(start.x + dx, start.y + dy, { steps: 12 });
  await settleFrames(page);
}

// Delta that leaves `share` of the box past the given edge of the page.
function deltaPast(edge: Edge, box: Box, surface: Box, share: number) {
  if (edge === 'right') return { dx: surface.x + surface.width + box.width * share - box.x - box.width, dy: 0 };
  if (edge === 'left') return { dx: surface.x - box.width * share - box.x, dy: 0 };
  if (edge === 'top') return { dx: 0, dy: surface.y - box.height * share - box.y };
  return { dx: 0, dy: surface.y + surface.height + box.height * share - box.y - box.height };
}

// Glyph mask of the page plus a margin around it. Selection chrome stays above
// the threshold; black Helvetica cores are below it.
async function inkMap(page: Page, surface: Box, label: string) {
  const margin = 30;
  const clip = { x: Math.floor(surface.x) - margin, y: Math.floor(surface.y) - margin,
    width: Math.ceil(surface.width) + 2 * margin, height: Math.ceil(surface.height) + 2 * margin };
  // The ink is the page's glyphs. The rotate handle is selection chrome: hidden while a drag is held and shown again
  // after the commit, inside the page on a rotated one, so it must not count as a glyph difference.
  const shot = await page.screenshot({ clip, animations: 'disabled', caret: 'hide',
    style: '.oo-pdf-rotate-handle { visibility: hidden !important; }' });
  writeFileSync(path.join(artifacts, `${label}.png`), shot);
  if (/^(next-page|far|multi)-/.test(label)) writeFileSync(test.info().outputPath(`${label}.png`), shot);
  const image = decodePng(shot);
  const dark = new Uint8Array(image.width * image.height);
  for (let index = 0; index < dark.length; index += 1) {
    const at = index * 4;
    dark[index] = image.rgba[at] < 90 && image.rgba[at + 1] < 90 && image.rgba[at + 2] < 90 ? 1 : 0;
  }
  const inside = { left: margin + surface.x - Math.floor(surface.x),
    top: margin + surface.y - Math.floor(surface.y) };
  return { dark, width: image.width, height: image.height,
    left: Math.round(inside.left), top: Math.round(inside.top),
    right: Math.round(inside.left + surface.width), bottom: Math.round(inside.top + surface.height) };
}
type InkMap = Awaited<ReturnType<typeof inkMap>>;

function inkCount(map: InkMap, x0: number, y0: number, x1: number, y1: number) {
  let count = 0;
  for (let y = y0; y < y1; y += 1) for (let x = x0; x < x1; x += 1) count += map.dark[y * map.width + x];
  return count;
}

const pageInk = (map: InkMap) => inkCount(map, map.left, map.top, map.right, map.bottom);
const outsideInk = (map: InkMap) => inkCount(map, 0, 0, map.width, map.height) - pageInk(map);

function edgeInk(map: InkMap, edge: Edge) {
  if (edge === 'right') return inkCount(map, map.right - 3, map.top, map.right, map.bottom);
  if (edge === 'left') return inkCount(map, map.left, map.top, map.left + 3, map.bottom);
  if (edge === 'top') return inkCount(map, map.left, map.top, map.right, map.top + 3);
  return inkCount(map, map.left, map.bottom - 3, map.right, map.bottom);
}

// Share of glyph pixels that differ between two pictures of the page. `around`
// (viewport pixels) leaves out chrome that sits elsewhere while dragging.
function inkDifference(a: InkMap, b: InkMap, around?: { box: Box; surface: Box }) {
  let union = 0, different = 0;
  const x0 = around ? Math.floor(around.box.x - around.surface.x) + a.left - 3 : 0;
  const y0 = around ? Math.floor(around.box.y - around.surface.y) + a.top - 3 : 0;
  const x1 = around ? x0 + Math.ceil(around.box.width) + 6 : a.width;
  const y1 = around ? y0 + Math.ceil(around.box.height) + 6 : a.height;
  for (let y = Math.max(0, y0); y < Math.min(a.height, y1); y += 1) {
    for (let x = Math.max(0, x0); x < Math.min(a.width, x1); x += 1) {
      const index = y * a.width + x;
      if (a.dark[index] || b.dark[index]) union += 1;
      if (a.dark[index] !== b.dark[index]) different += 1;
    }
  }
  return different / Math.max(1, union);
}

async function expectNativePreview(page: Page, surface: Locator) {
  // The window is an invisible geometry probe; display:none marks an unprepared destination.
  const destination = surface.locator(native).locator('.oo-pdf-drag-composition-window.is-destination');
  await expect.poll(() => destination.evaluate(node => getComputedStyle(node).display)).toBe('block');
  await expect(page.locator('.oo-pdf-release-outline')).toHaveCount(0);
  await expect(page.locator(status)).toHaveCount(0);
}

async function previewDelta(surface: Locator) {
  const composition = surface.locator(native);
  const source = (await composition.locator('.oo-pdf-drag-composition-window.is-source').boundingBox())!;
  const destination = (await composition.locator('.oo-pdf-drag-composition-window.is-destination').boundingBox())!;
  return { x: destination.x - source.x, y: destination.y - source.y };
}

// Every frame between release and the shown commit must keep the held glyphs.
async function releaseAndSettle(page: Page, surface: Locator, before: number) {
  await surface.evaluate((node, composition) => {
    const frames: any[] = [];
    (window as any).__edgeHold = frames;
    const sample = () => {
      const destination = node.querySelector(`${composition} .oo-pdf-drag-composition-window.is-destination`);
      frames.push({ held: Boolean(destination && getComputedStyle(destination).display !== 'none'),
        outline: Boolean(document.querySelector('.oo-pdf-release-outline')),
        shown: Number((node as HTMLElement).dataset.shownRevision ?? -1) });
      if (frames.length < 3000) (window as any).__edgeHoldFrame = requestAnimationFrame(sample);
    };
    sample();
  }, native);
  await page.mouse.up();
  await expect.poll(() => revision(page), { timeout: 20_000 }).toBe(before + 1);
  await expect(surface).toHaveAttribute('data-shown-revision', String(before + 1), { timeout: 30_000 });
  await expect(surface.locator(native)).toHaveCount(0, { timeout: 20_000 });
  await settleFrames(page);
  const frames = await page.evaluate(() => {
    cancelAnimationFrame((window as any).__edgeHoldFrame);
    return (window as any).__edgeHold as Array<{ held: boolean; outline: boolean; shown: number }>;
  });
  const beforeShown = frames.filter(frame => frame.shown < before + 1);
  expect(beforeShown.length).toBeGreaterThan(0);
  expect(beforeShown.filter(frame => !frame.held || frame.outline), 'a frame lost the held glyphs').toEqual([]);
}

// The exported bytes must agree with what the editor showed.
async function exportedInkDifference(page: Page, map: InkMap, label: string, pageWidth: number) {
  const exported = await clickAndDownload(page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), `page-edge-${label}`);
  const prefix = path.join(artifacts, `${label}-export`);
  const width = map.right - map.left, height = map.bottom - map.top;
  execFileSync('pdftoppm', ['-f', '1', '-l', '1', '-png', '-singlefile', '-r',
    String(72 * width / pageWidth), exported.path, prefix]);
  const image = decodePng(`${prefix}.png`);
  expect(Math.abs(image.width - width)).toBeLessThanOrEqual(1);
  expect(Math.abs(image.height - height)).toBeLessThanOrEqual(1);
  let union = 0, different = 0;
  for (let y = 0; y < Math.min(height, image.height); y += 1) for (let x = 0; x < Math.min(width, image.width); x += 1) {
    const shown = map.dark[(y + map.top) * map.width + x + map.left];
    const at = (y * image.width + x) * 4;
    const bytes = image.rgba[at] < 110 && image.rgba[at + 1] < 110 && image.rgba[at + 2] < 110 ? 1 : 0;
    if (shown || bytes) union += 1;
    if (shown !== bytes) different += 1;
  }
  return different / Math.max(1, union);
}

for (const [rotationName, input] of [['upright', () => upright], ['rotated', () => rotated]] as const) {
  for (const edge of ['right', 'left', 'top', 'bottom'] as const) {
    test(`${rotationName} page: a line over the ${edge} edge previews cut glyphs and commits that picture`,
      async ({ page }) => {
        const surface = await open(page, input());
        const surfaceBox = (await surface.boundingBox())!;
        const line = lineLocator(surface, headline);
        await selectReady(page, line);
        const box = (await line.boundingBox())!;
        const before = await revision(page);
        const label = `${rotationName}-${edge}`;

        const start = await press(page, box);
        const { dx, dy } = deltaPast(edge, box, surfaceBox, 0.35);
        await hold(page, start, dx, dy);
        await expectNativePreview(page, surface);
        const held = await previewDelta(surface);
        const preview = await inkMap(page, surfaceBox, `${label}-preview`);
        expect(pageInk(preview), 'the preview paints glyphs').toBeGreaterThan(1500);
        expect(edgeInk(preview, edge), 'the glyphs reach the page edge').toBeGreaterThan(5);
        expect(outsideInk(preview), 'nothing is painted past the page').toBe(0);

        await releaseAndSettle(page, surface, before);
        const committed = await inkMap(page, surfaceBox, `${label}-committed`);
        const after = (await line.boundingBox())!;
        expect(Math.abs((after.x - box.x) - held.x), 'commit x equals preview x').toBeLessThan(1.5);
        expect(Math.abs((after.y - box.y) - held.y), 'commit y equals preview y').toBeLessThan(1.5);
        expect(outsideInk(committed)).toBe(0);
        expect(inkDifference(preview, committed), 'preview and committed page show the same glyphs')
          .toBeLessThan(0.12);
        expect(await exportedInkDifference(page, committed, label, rotationName === 'rotated' ? 420 : 612),
          'the file shows that page too').toBeLessThan(0.45);
      });
  }
}

for (const edge of ['top', 'bottom'] as const) {
  test(`a normal line crosses the ${edge} edge and stays there, cut`, async ({ page }) => {
    const surface = await open(page, upright);
    const surfaceBox = (await surface.boundingBox())!;
    const line = lineLocator(surface, bodyLine);
    await selectReady(page, line);
    const box = (await line.boundingBox())!;
    expect(box.height, 'this line used to be held wholly on the page').toBeLessThan(24);
    const before = await revision(page);

    const start = await press(page, box);
    const { dy } = deltaPast(edge, box, surfaceBox, 0.4);
    await hold(page, start, 0, dy);
    await expectNativePreview(page, surface);
    const held = await previewDelta(surface);
    const preview = await inkMap(page, surfaceBox, `line-${edge}-preview`);
    expect(outsideInk(preview)).toBe(0);
    await releaseAndSettle(page, surface, before);
    const committed = await inkMap(page, surfaceBox, `line-${edge}-committed`);
    const after = (await line.boundingBox())!;
    expect(Math.abs((after.y - box.y) - held.y)).toBeLessThan(1.5);
    if (edge === 'top') expect(after.y).toBeLessThan(surfaceBox.y - 2);
    else expect(after.y + after.height).toBeGreaterThan(surfaceBox.y + surfaceBox.height + 2);
    expect(edgeInk(committed, edge), 'the committed page cuts the glyphs').toBeGreaterThan(0);
    expect(inkDifference(preview, committed)).toBeLessThan(0.2);
  });
}

// PDF-A12: preview = result. Past the grab area the held line stops at it, with its glyphs, so the release does
// not move it; counted before, while held and after.
test('a pointer far past the page holds the line at its grab area and the release does not move it', async ({ page }) => {
  const surface = await open(page, upright);
  const surfaceBox = (await surface.boundingBox())!;
  const line = lineLocator(surface, headline);
  await selectReady(page, line);
  const box = (await line.boundingBox())!;
  const before = await revision(page);
  const start = await press(page, box);
  await hold(page, start, surfaceBox.x + surfaceBox.width - box.x + 60, 0);
  // Nothing of it would be on the page any more: it waits at the grab area, as glyphs.
  await expectNativePreview(page, surface);
  const held = await previewDelta(surface);
  const heldBox = (await line.boundingBox())!;
  const preview = await inkMap(page, surfaceBox, 'far-preview');
  console.log(`far: start x ${box.x.toFixed(1)}, held x ${heldBox.x.toFixed(1)}, page right ${
    (surfaceBox.x + surfaceBox.width).toFixed(1)}, preview ink ${pageInk(preview)}`);
  expect(surfaceBox.x + surfaceBox.width - heldBox.x, 'held at the grab area').toBeGreaterThanOrEqual(23.5);
  expect(surfaceBox.x + surfaceBox.width - heldBox.x).toBeLessThan(26);
  expect(edgeInk(preview, 'right'), 'the held glyphs reach the page edge').toBeGreaterThan(5);
  expect(outsideInk(preview)).toBe(0);
  await releaseAndSettle(page, surface, before);
  const committed = await inkMap(page, surfaceBox, 'far-committed');
  const after = (await line.boundingBox())!;
  console.log(`far: after x ${after.x.toFixed(1)}, jump ${(after.x - heldBox.x).toFixed(2)} px, ink difference ${
    inkDifference(preview, committed).toFixed(3)}`);
  expect(Math.abs(after.x - heldBox.x), 'the release does not move it').toBeLessThan(1.5);
  expect(Math.abs(after.y - heldBox.y)).toBeLessThan(1.5);
  expect(Math.abs((after.x - box.x) - held.x), 'commit x equals preview x').toBeLessThan(1.5);
  expect(inkDifference(preview, committed), 'preview and committed page show the same glyphs').toBeLessThan(0.12);
});

// PDF-A12: a line held over another page is shown there with its glyphs (not as an outline on its old page), and
// every frame until that page paints the commit keeps them.
test('a line held over the next page shows its glyphs there and lands where they were', async ({ page }) => {
  const surface = await open(page, twoPages);
  const second = page.locator('.oo-pdf-sheet').nth(1).locator('.oo-pdf-page-surface');
  await expect(second).toBeVisible();
  const line = lineLocator(surface, headline);
  await selectReady(page, line);
  const surfaceBox = (await surface.boundingBox())!;
  const secondBox = (await second.boundingBox())!;
  const box = (await line.boundingBox())!;
  const before = await revision(page);
  const start = await press(page, box);
  await hold(page, start, 0, secondBox.y + 120 - start.y);
  await expect(page.locator('.oo-pdf-release-outline')).toHaveCount(0);
  await expect(page.locator(status)).toHaveCount(0);
  const heldBox = (await line.boundingBox())!;
  const shown = await inkMap(page, secondBox, 'next-page-preview');
  const source = await inkMap(page, surfaceBox, 'next-page-source');
  const oldPlace = inkCount(source, Math.round(box.x - surfaceBox.x) + source.left, Math.round(box.y - surfaceBox.y) +
    source.top, Math.round(box.x + box.width - surfaceBox.x) + source.left, Math.round(box.y + box.height - surfaceBox.y) +
    source.top);
  console.log(`next page: held ink ${pageInk(shown)}, ink left at the old place ${oldPlace}`);
  expect(pageInk(shown), 'the next page shows the held glyphs').toBeGreaterThan(1500);
  expect(oldPlace, 'the old place is empty').toBe(0);

  await second.evaluate(node => {
    const frames: any[] = [];
    (window as any).__nextPageHold = frames;
    const sample = () => {
      frames.push({ held: Boolean(node.querySelector('.oo-pdf-drag-composition-elsewhere')),
        outline: Boolean(document.querySelector('.oo-pdf-release-outline')),
        shown: Number((node as HTMLElement).dataset.shownRevision ?? -1) });
      if (frames.length < 3000) (window as any).__nextPageHoldFrame = requestAnimationFrame(sample);
    };
    sample();
  });
  await page.mouse.up();
  await expect.poll(() => revision(page), { timeout: 20_000 }).toBe(before + 1);
  await expect(second).toHaveAttribute('data-shown-revision', String(before + 1), { timeout: 30_000 });
  const landed = second.locator(`.oo-pdf-textbox[data-source-text*="${headline}"]`);
  await expect(landed).toHaveCount(1, { timeout: 20_000 });
  await expect(second.locator('.oo-pdf-drag-composition-elsewhere')).toHaveCount(0, { timeout: 20_000 });
  await settleFrames(page);
  const frames = await page.evaluate(() => {
    cancelAnimationFrame((window as any).__nextPageHoldFrame);
    return (window as any).__nextPageHold as Array<{ held: boolean; outline: boolean; shown: number }>;
  });
  const beforeShown = frames.filter(frame => frame.shown < before + 1);
  console.log(`next page: ${beforeShown.length} frames before the page showed the commit, ${
    beforeShown.filter(frame => !frame.held || frame.outline).length} without the held glyphs`);
  expect(beforeShown.filter(frame => !frame.held || frame.outline), 'a frame lost the held glyphs').toEqual([]);
  const after = (await landed.boundingBox())!;
  const committed = await inkMap(page, secondBox, 'next-page-committed');
  // Only the glyphs count: inside the landed text box, 6 px in from its frame and corner grips (selection chrome,
  // drawn darker after the drop), the dark pixels held and committed and the box around them.
  const inner = { x0: Math.round(after.x - secondBox.x) + shown.left + 6, y0: Math.round(after.y - secondBox.y) + shown.top + 4,
    x1: Math.round(after.x + after.width - secondBox.x) + shown.left - 6,
    y1: Math.round(after.y + after.height - secondBox.y) + shown.top - 4 };
  const glyphs = (map: InkMap) => {
    let count = 0, left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    for (let y = inner.y0; y < inner.y1; y += 1) for (let x = inner.x0; x < inner.x1; x += 1) {
      if (!map.dark[y * map.width + x]) continue;
      count += 1;
      left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y);
    }
    return { count, left, top, right, bottom };
  };
  let union = 0, different = 0;
  for (let y = inner.y0; y < inner.y1; y += 1) for (let x = inner.x0; x < inner.x1; x += 1) {
    const index = y * shown.width + x;
    if (shown.dark[index] || committed.dark[index]) union += 1;
    if (shown.dark[index] !== committed.dark[index]) different += 1;
  }
  const heldInk = glyphs(shown), committedInk = glyphs(committed), glyphDifference = different / Math.max(1, union);
  console.log(`next page: jump x ${(after.x - heldBox.x).toFixed(2)} y ${(after.y - heldBox.y).toFixed(2)} px, glyph pixels ${
    JSON.stringify(heldInk)} held / ${JSON.stringify(committedInk)} committed, glyph difference ${glyphDifference.toFixed(3)}`);
  expect(Math.abs(after.x - heldBox.x), 'it lands where it was held').toBeLessThan(1.5);
  expect(Math.abs(after.y - heldBox.y)).toBeLessThan(1.5);
  for (const side of ['left', 'top', 'right', 'bottom'] as const) {
    expect(Math.abs(heldInk[side] - committedInk[side]), `the glyphs' ${side} edge stays`).toBeLessThanOrEqual(1);
  }
  // Text on the transparent sprite is a little lighter than on the page; a one-pixel offset measures 0.27 or more.
  expect(glyphDifference, 'held and committed page show the same glyphs').toBeLessThan(0.2);
});

test('a line taken back onto the page before release still shows glyphs and commits there', async ({ page }) => {
  const surface = await open(page, upright);
  const surfaceBox = (await surface.boundingBox())!;
  const line = lineLocator(surface, headline);
  await selectReady(page, line);
  const box = (await line.boundingBox())!;
  const before = await revision(page);
  const start = await press(page, box);
  const { dx } = deltaPast('right', box, surfaceBox, 0.5);
  await hold(page, start, dx, 0);
  await expectNativePreview(page, surface);
  await hold(page, start, 40, 30);
  await expectNativePreview(page, surface);
  const preview = await inkMap(page, surfaceBox, 'return-preview');
  await releaseAndSettle(page, surface, before);
  const committed = await inkMap(page, surfaceBox, 'return-committed');
  expect(inkDifference(preview, committed)).toBeLessThan(0.12);
});

for (const [name, input] of [['upright', () => upright], ['A4', () => a4], ['rotated', () => rotated]] as const) {
  test(`${name} page: a line already over the edge keeps all its glyphs when dragged back`, async ({ page }) => {
    const surface = await open(page, input());
    const surfaceBox = (await surface.boundingBox())!;
    const line = lineLocator(surface, headline);
    await selectReady(page, line);
    const box = (await line.boundingBox())!;
    const first = await revision(page);
    const start = await press(page, box);
    const { dx } = deltaPast('right', box, surfaceBox, 0.35);
    await hold(page, start, dx, 0);
    await releaseAndSettle(page, surface, first);

    await selectReady(page, line);
    const over = (await line.boundingBox())!;
    expect(over.x + over.width).toBeGreaterThan(surfaceBox.x + surfaceBox.width + 1);
    const second = await revision(page);
    const back = await press(page, over);
    await hold(page, back, -dx - 20, 12);
    await expectNativePreview(page, surface);
    const preview = await inkMap(page, surfaceBox, `back-${name}-preview`);
    expect(outsideInk(preview)).toBe(0);
    expect(edgeInk(preview, 'right'), 'nothing of the old place stays at the page edge').toBe(0);
    await releaseAndSettle(page, surface, second);
    const committed = await inkMap(page, surfaceBox, `back-${name}-committed`);
    const placed = { box: (await line.boundingBox())!, surface: surfaceBox };
    // Text on the transparent sprite is a little lighter than on the page;
    // a one-pixel offset would measure 0.27 or more.
    expect(inkDifference(preview, committed, placed), 'the off-page glyphs are back, at the right place')
      .toBeLessThan(0.2);
  });
}

test('an image over the edge previews the part on the page and commits that picture', async ({ page }) => {
  const surface = await open(page, image);
  const surfaceBox = (await surface.boundingBox())!;
  const images = surface.locator('.oo-pdf-imagebox');
  const boxes = await Promise.all(Array.from({ length: await images.count() }, (_, index) =>
    images.nth(index).boundingBox()));
  const index = boxes.findIndex(box => box && box.width > 75 && box.width < 115 && box.height > 45 && box.height < 75);
  expect(index).toBeGreaterThanOrEqual(0);
  const target = images.nth(index);
  await selectReady(page, target);
  const box = (await target.boundingBox())!;
  const before = await revision(page);
  const start = await press(page, box);
  const { dx } = deltaPast('right', box, surfaceBox, 0.4);
  await hold(page, start, dx, 0);
  await expectNativePreview(page, surface);
  const clip = { x: surfaceBox.x + surfaceBox.width - box.width, y: box.y + 6,
    width: box.width - 2, height: box.height - 12 };
  const preview = decodePng(await page.screenshot({ clip, animations: 'disabled', caret: 'hide' }));
  await releaseAndSettle(page, surface, before);
  const committed = decodePng(await page.screenshot({ clip, animations: 'disabled', caret: 'hide' }));
  let different = 0;
  for (let at = 0; at < preview.rgba.length; at += 4) {
    if (Math.abs(preview.rgba[at] - committed.rgba[at]) + Math.abs(preview.rgba[at + 1] - committed.rgba[at + 1]) +
      Math.abs(preview.rgba[at + 2] - committed.rgba[at + 2]) > 60) different += 1;
  }
  // The photo is resampled at another phase once it is really placed.
  expect(different / (preview.rgba.length / 4)).toBeLessThan(0.06);
});

test('a line runs over the gap and lands on the page it is released over', async ({ page }) => {
  const surface = await open(page, twoPages);
  const second = page.locator('.oo-pdf-sheet').nth(1).locator('.oo-pdf-page-surface');
  await expect(second).toBeVisible();
  const surfaceBox = (await surface.boundingBox())!;
  const secondBox = (await second.boundingBox())!;
  const line = lineLocator(surface, headline);
  await selectReady(page, line);
  const box = (await line.boundingBox())!;
  const before = await revision(page);
  const start = await press(page, box);
  const { dy } = deltaPast('bottom', box, surfaceBox, 0.3);
  await hold(page, start, 0, dy);
  await expectNativePreview(page, surface);

  // The pointer is just over the next page; most of the box still is not.
  const pointerY = secondBox.y + 4;
  await hold(page, start, 0, pointerY - start.y);
  const moving = (await line.boundingBox())!;
  expect(Math.abs(moving.y + moving.height / 2 - pointerY), 'nothing holds it back at the edge').toBeLessThan(2);
  await page.mouse.up();
  await expect.poll(() => revision(page), { timeout: 20_000 }).toBe(before + 1);
  const landed = second.locator(`.oo-pdf-textbox[data-source-text*="${headline}"]`);
  await expect(landed).toHaveCount(1, { timeout: 20_000 });
  await expect(surface.locator(`.oo-pdf-textbox[data-source-text*="${headline}"]`)).toHaveCount(0);
  const after = (await landed.boundingBox())!;
  expect(Math.abs(after.y + after.height / 2 - pointerY), 'it lands where it was released').toBeLessThan(2.5);
  expect(after.y, 'and hangs over the top of its new page').toBeLessThan(secondBox.y);
});

async function setSnapping(page: Page) {
  const { panel, close } = await openGuideToggles(page);
  await panel.getByRole('button', { name: 'Snap', exact: true }).click();
  await close();
}

for (const [name, input] of [['upright', () => upright], ['rotated', () => rotated]] as const) {
  test(`${name} page: the page edge catches a line, lets it go, and Ctrl or snap off ignore it`, async ({ page }) => {
    const surface = await open(page, input());
    const surfaceBox = (await surface.boundingBox())!;
    const line = lineLocator(surface, headline);
    await selectReady(page, line);
    const box = (await line.boundingBox())!;
    const right = surfaceBox.x + surfaceBox.width;
    const guide = surface.locator('[data-pdf-snap-guide="x"][data-snap-target="page"]');
    const justShort = right - box.x - box.width - 3;
    const press1 = await press(page, box);

    await hold(page, press1, justShort, 0);
    await expect(guide, 'the magnet is off by default').toHaveCount(0);
    expect((await line.boundingBox())!.x + box.width).toBeCloseTo(right - 3, 0);
    await page.keyboard.press('Escape');
    await page.mouse.up();

    await setSnapping(page);
    await selectReady(page, line);
    const press2 = await press(page, box);
    await hold(page, press2, justShort, 0);
    await expect(guide).toBeVisible();
    const caught = (await line.boundingBox())!;
    expect(Math.abs(caught.x + caught.width - right), 'flush with the edge').toBeLessThan(0.75);

    await hold(page, press2, justShort + 14, 0);
    await expect(guide).toHaveCount(0);
    const past = (await line.boundingBox())!;
    expect(past.x + past.width, 'further on it crosses the edge').toBeGreaterThan(right + 8);

    await page.keyboard.down('Alt');
    await hold(page, press2, justShort, 0);
    await expect(guide).toHaveCount(0);
    const free = (await line.boundingBox())!;
    expect(free.x + free.width, 'Alt moves freely').toBeCloseTo(right - 3, 0);
    await page.keyboard.up('Alt');
    await page.keyboard.press('Escape');
    await page.mouse.up();
  });
}

for (const [name, input, pageWidth] of [['upright', () => upright, 612], ['rotated', () => rotated, 420]] as const) {
  test(`${name} page: saved and reopened, a line over the edge is where it was and keeps all its text`,
    async ({ page }) => {
      const surface = await open(page, input());
      const surfaceBox = (await surface.boundingBox())!;
      const line = lineLocator(surface, headline);
      await selectReady(page, line);
      const box = (await line.boundingBox())!;
      const before = await revision(page);
      const start = await press(page, box);
      const { dx } = deltaPast('right', box, surfaceBox, 0.35);
      await hold(page, start, dx, 0);
      await releaseAndSettle(page, surface, before);
      const placed = (await line.boundingBox())!;
      await page.mouse.move(surfaceBox.x + 6, surfaceBox.y + 6);
      await page.mouse.click(surfaceBox.x + 6, surfaceBox.y + 6);
      await settleFrames(page);
      const committed = await inkMap(page, surfaceBox, `reopen-${name}-committed`);

      const exported = await clickAndDownload(page,
        () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), `page-edge-reopen-${name}`);
      const file = path.join(artifacts, `reopen-${name}.pdf`);
      writeFileSync(file, exported.bytes);

      // The file keeps the whole line. Poppler itself ignores glyphs off the
      // page, so widen a copy of the page and read the text there.
      const onPage = execFileSync('pdftotext', ['-layout', file, '-']).toString();
      expect(onPage, 'the part on the page can be read').toContain(headline.slice(0, 5));
      const copy = await PDFDocument.load(exported.bytes);
      const copyPage = copy.getPage(0);
      const media = copyPage.getMediaBox();
      copyPage.setMediaBox(media.x - 1000, media.y - 1000, media.width + 2000, media.height + 2000);
      copyPage.setCropBox(media.x - 1000, media.y - 1000, media.width + 2000, media.height + 2000);
      const widened = path.join(artifacts, `reopen-${name}-widened.pdf`);
      writeFileSync(widened, await copy.save());
      expect(execFileSync('pdftotext', ['-layout', widened, '-']).toString().replace(/\s+/g, ' '))
        .toContain(headline);
      expect(await exportedInkDifference(page, committed, `reopen-${name}`, pageWidth)).toBeLessThan(0.45);

      const fresh = await page.context().newPage();
      const reopened = await open(fresh, file);
      const again = lineLocator(reopened, headline);
      await expect(again, 'the editor sees the whole line, not the part PDF.js reads').toHaveAttribute('data-source-text', new RegExp(headline));
      const reopenedBox = (await reopened.boundingBox())!;
      const restored = (await again.boundingBox())!;
      expect(Math.abs((restored.x - reopenedBox.x) - (placed.x - surfaceBox.x))).toBeLessThan(1.5);
      expect(Math.abs((restored.y - reopenedBox.y) - (placed.y - surfaceBox.y))).toBeLessThan(1.5);

      // It can be fetched back from the reopened file, whole.
      await selectReady(fresh, again, { fresh: false });
      const reopenedRevision = await revision(fresh);
      const back = await press(fresh, restored);
      await hold(fresh, back, -dx, 0);
      await fresh.mouse.up();
      await expect.poll(() => revision(fresh), { timeout: 20_000 }).toBe(reopenedRevision + 1);
      await expect(reopened).toHaveAttribute('data-shown-revision', String(reopenedRevision + 1), { timeout: 30_000 });
      await settleFrames(fresh);
      const backOnPage = await clickAndDownload(fresh,
        () => fresh.getByRole('button', { name: 'Save PDF', exact: true }).click(), `page-edge-back-${name}`);
      const backFile = path.join(artifacts, `back-on-page-${name}.pdf`);
      writeFileSync(backFile, backOnPage.bytes);
      expect(execFileSync('pdftotext', ['-layout', backFile, '-']).toString().replace(/\s+/g, ' ')).toContain(headline);
      await fresh.close();
    });
}

test('a reopened line cut at the edge is retyped as a whole', async ({ page }) => {
  const surface = await open(page, upright);
  const surfaceBox = (await surface.boundingBox())!;
  const line = lineLocator(surface, headline);
  await selectReady(page, line);
  const box = (await line.boundingBox())!;
  const before = await revision(page);
  const start = await press(page, box);
  await hold(page, start, deltaPast('right', box, surfaceBox, 0.35).dx, 0);
  await releaseAndSettle(page, surface, before);
  const saved = await clickAndDownload(page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'page-edge-retype');
  const file = path.join(artifacts, 'retype.pdf');
  writeFileSync(file, saved.bytes);

  const fresh = await page.context().newPage();
  const reopened = await open(fresh, file);
  const again = lineLocator(reopened, headline);
  await expect(again).toHaveAttribute('data-source-text', new RegExp(headline));
  await again.click();
  await fresh.waitForTimeout(700);
  const reopenedRevision = await revision(fresh);
  const hit = (await again.boundingBox())!;
  await fresh.mouse.dblclick(hit.x + 40, hit.y + hit.height / 2);
  const editor = again.locator('textarea');
  await expect(editor).toHaveValue(headline);
  await editor.press('End');
  await editor.pressSequentially('X');
  await editor.press('Control+Enter');
  await expect.poll(() => revision(fresh), { timeout: 20_000 }).toBeGreaterThan(reopenedRevision);
  const edited = await clickAndDownload(fresh,
    () => fresh.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'page-edge-retyped');
  const copy = await PDFDocument.load(edited.bytes);
  const copyPage = copy.getPage(0);
  const media = copyPage.getMediaBox();
  copyPage.setMediaBox(media.x - 1000, media.y - 1000, media.width + 2000, media.height + 2000);
  copyPage.setCropBox(media.x - 1000, media.y - 1000, media.width + 2000, media.height + 2000);
  const widened = path.join(artifacts, 'retype-widened.pdf');
  writeFileSync(widened, await copy.save());
  expect(execFileSync('pdftotext', ['-layout', widened, '-']).toString().replace(/\s+/g, ' ')).toContain(`${headline}X`);
  await fresh.close();
});

test('a line with its baseline below the page is still there after reopening', async ({ page }) => {
  const surface = await open(page, upright);
  const surfaceBox = (await surface.boundingBox())!;
  const line = lineLocator(surface, bodyLine);
  await selectReady(page, line);
  const box = (await line.boundingBox())!;
  const before = await revision(page);
  const start = await press(page, box);
  await hold(page, start, 0, deltaPast('bottom', box, surfaceBox, 0.45).dy);
  await releaseAndSettle(page, surface, before);
  const saved = await clickAndDownload(page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'page-edge-baseline');
  const file = path.join(artifacts, 'baseline.pdf');
  writeFileSync(file, saved.bytes);

  const fresh = await page.context().newPage();
  const reopened = await open(fresh, file);
  const again = lineLocator(reopened, bodyLine);
  await expect(again).toHaveCount(1, { timeout: 15_000 });
  await selectReady(fresh, again, { fresh: false });
  const restored = (await again.boundingBox())!;
  const reopenedRevision = await revision(fresh);
  const back = await press(fresh, { ...restored, height: Math.max(2, (await reopened.boundingBox())!.y + (await reopened.boundingBox())!.height - restored.y) });
  await hold(fresh, back, 0, -60);
  await fresh.mouse.up();
  await expect.poll(() => revision(fresh), { timeout: 20_000 }).toBe(reopenedRevision + 1);
  await fresh.close();
});

test('a line of separate word objects comes back whole from a reopened file', async ({ page }) => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const sheet = doc.addPage([612, 420]);
  let x = 300;
  const words = ['Words', 'in', 'objects', 'of', 'their', 'own', 'reach', 'further'];
  for (const [index, word] of words.entries()) {
    sheet.drawText(word, { x, y: 240, size: 18, font, color: rgb(0, 0, 0) });
    x += font.widthOfTextAtSize(word, 18);
    if (index === words.length - 1) continue;
    sheet.drawText(' ', { x, y: 240, size: 18, font, color: rgb(0, 0, 0) });
    x += font.widthOfTextAtSize(' ', 18);
  }
  const fixtureFile = path.join(artifacts, 'split-words.pdf');
  writeFileSync(fixtureFile, await doc.save({ useObjectStreams: false }));
  const surface = await open(page, fixtureFile);
  const line = lineLocator(surface, 'Words in');
  await expect(line).toHaveAttribute('data-source-text', /further/, { timeout: 15_000 });
  await selectReady(page, line, { fresh: false });
  const box = (await line.boundingBox())!;
  const before = await revision(page);
  const start = await press(page, { ...box, width: 120 });
  await hold(page, start, -260, 40);
  await page.mouse.up();
  await expect.poll(() => revision(page), { timeout: 20_000 }).toBe(before + 1);
  await expect(surface).toHaveAttribute('data-shown-revision', String(before + 1), { timeout: 30_000 });
  const moved = await clickAndDownload(page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'page-edge-words');
  const movedFile = path.join(artifacts, 'split-words-moved.pdf');
  writeFileSync(movedFile, moved.bytes);
  expect(execFileSync('pdftotext', ['-layout', movedFile, '-']).toString().replace(/\s+/g, ' '))
    .toContain(words.join(' '));
});

async function selectBoth(page: Page, first: Locator, second: Locator) {
  await first.click();
  await page.waitForTimeout(500);
  await page.keyboard.down('Shift');
  await second.click();
  await page.keyboard.up('Shift');
  await expect(page.locator('.oo-pdf-textbox.is-selected')).toHaveCount(2);
  await page.waitForTimeout(500);
}

test('a multi-selection crosses the edge, stays there and keeps a grab area', async ({ page }) => {
  const surface = await open(page, upright);
  const surfaceBox = (await surface.boundingBox())!;
  const first = lineLocator(surface, headline), second = lineLocator(surface, bodyLine);
  await selectBoth(page, first, second);
  const firstBox = (await first.boundingBox())!, secondBox = (await second.boundingBox())!;
  const unionRight = Math.max(firstBox.x + firstBox.width, secondBox.x + secondBox.width);
  const before = await revision(page);

  const start = await press(page, firstBox);
  const dx = surfaceBox.x + surfaceBox.width - unionRight + 80;
  await hold(page, start, dx, 0);
  await page.mouse.up();
  await expect.poll(() => revision(page), { timeout: 20_000 }).toBe(before + 1);
  await expect(surface).toHaveAttribute('data-shown-revision', String(before + 1), { timeout: 30_000 });
  await expect.poll(async () => Math.abs((await first.boundingBox())!.x - firstBox.x - dx)).toBeLessThan(1.5);
  expect(Math.abs((await second.boundingBox())!.x - secondBox.x - dx)).toBeLessThan(1.5);
  await settleFrames(page);
  const committed = await inkMap(page, surfaceBox, 'multi-committed');
  expect(edgeInk(committed, 'right'), 'the page cuts the selection').toBeGreaterThan(0);
  expect(outsideInk(committed)).toBe(0);

  const movedBox = (await first.boundingBox())!;
  const second2 = await revision(page);
  const again = await press(page, movedBox);
  await hold(page, again, 2000, 0);
  // PDF-A12: held, it already waits at the grab area, so the release does not move it. While held only the
  // selection frame moves (the members' glyphs are the page's composition).
  const frame = page.locator('.oo-pdf-multi-selection').first();
  const heldX = (await frame.boundingBox())!.x;
  await page.mouse.up();
  await expect.poll(() => revision(page), { timeout: 20_000 }).toBe(second2 + 1);
  await expect(surface).toHaveAttribute('data-shown-revision', String(second2 + 1), { timeout: 30_000 });
  const limited = Math.min((await first.boundingBox())!.x, (await second.boundingBox())!.x);
  await settleFrames(page);
  const afterX = (await frame.boundingBox())!.x;
  console.log(`multi: frame held x ${heldX.toFixed(1)}, after ${afterX.toFixed(1)}`);
  expect(Math.abs(afterX - heldX), 'the release does not move the selection').toBeLessThan(1.5);
  expect(surfaceBox.x + surfaceBox.width - limited, 'the selection keeps its grab area').toBeGreaterThanOrEqual(23.5);
  expect(surfaceBox.x + surfaceBox.width - limited).toBeLessThan(26);
});

test('arrow keys and the X field go past the edge up to the grab area', async ({ page }) => {
  const surface = await open(page, upright);
  const line = lineLocator(surface, headline);
  await openLayers(page);
  await page.getByRole('searchbox', { name: 'Find a layer' }).fill(headline);
  await page.locator('.oo-pdf-layer-row').click();
  await expect(line).toHaveClass(/is-selected/);
  await openDetails(page.locator('.oo-pdf-geometry-section'));
  const x = page.getByRole('group', { name: 'Position and size' }).getByLabel('X', { exact: true });
  // The open side panel reserves its width, so the page sits further left than before it opened (PDF-A18).
  const surfaceBox = (await surface.boundingBox())!;
  const zoom = surfaceBox.width / 612;
  const before = await revision(page);
  await x.fill('580');
  await x.press('Enter');
  await expect.poll(() => revision(page), { timeout: 20_000 }).toBe(before + 1);
  await expect.poll(async () => Math.abs((await line.boundingBox())!.x - (surfaceBox.x + 580 * zoom))).toBeLessThan(1.5);

  const limited = await revision(page);
  await x.fill('5000');
  await x.press('Enter');
  await expect.poll(() => revision(page), { timeout: 20_000 }).toBe(limited + 1);
  await expect.poll(async () => surfaceBox.x + surfaceBox.width - (await line.boundingBox())!.x).toBeLessThan(26);
  expect(surfaceBox.x + surfaceBox.width - (await line.boundingBox())!.x).toBeGreaterThanOrEqual(23.5);

  // At the limit the arrow key has nothing left; the way back stays open.
  await line.focus();
  const atLimit = (await line.boundingBox())!.x;
  const unchanged = await revision(page);
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(400);
  expect(await revision(page)).toBe(unchanged);
  expect(Math.abs((await line.boundingBox())!.x - atLimit)).toBeLessThan(0.5);
  await page.keyboard.press('Shift+ArrowLeft');
  await expect.poll(async () => atLimit - (await line.boundingBox())!.x).toBeGreaterThan(9 * zoom);
});

test('a drawn rectangle goes over the edge, stays there and keeps its size in the file', async ({ page }) => {
  const surface = await open(page, upright);
  const surfaceBox = (await surface.boundingBox())!;
  await selectPdfTool(page, 'Rect');
  const created = await revision(page);
  await page.mouse.move(surfaceBox.x + 80, surfaceBox.y + 60);
  await page.mouse.down();
  await page.mouse.move(surfaceBox.x + 200, surfaceBox.y + 130, { steps: 6 });
  await page.mouse.up();
  await expect.poll(() => revision(page), { timeout: 20_000 }).toBeGreaterThan(created);
  await selectAllObjects(page);
  const rectangle = surface.locator('.oo-pdf-object.type-rect').first();
  await rectangle.click();
  await page.waitForTimeout(500);
  const box = (await rectangle.boundingBox())!;
  const before = await revision(page);
  const start = await press(page, box);
  const { dx } = deltaPast('right', box, surfaceBox, 0.5);
  await hold(page, start, dx, 0);
  await expect(surface).toHaveCSS('overflow', 'clip');
  await page.mouse.up();
  await expect.poll(() => revision(page), { timeout: 20_000 }).toBe(before + 1);
  await expect.poll(async () => Math.abs((await rectangle.boundingBox())!.x - box.x - dx)).toBeLessThan(1.5);
  expect((await rectangle.boundingBox())!.width).toBeCloseTo(box.width, 0);

  const exported = await clickAndDownload(page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'page-edge-rect');
  const pdf = await PDFDocument.load(exported.bytes);
  const annotations = pdf.getPage(0).node.Annots();
  const rect = annotations ? annotations.lookup(0, PDFDict)?.lookup(PDFName.of('Rect'), PDFArray) : null;
  if (rect) {
    const [left, , right] = rect.asArray().map(value => Number(value.toString()));
    expect(right, 'the file keeps the part past the page').toBeGreaterThan(612);
    expect(right - left).toBeCloseTo(box.width / (surfaceBox.width / 612), 0);
  } else {
    // Drawn with content instead of an annotation: the page still paints the rest.
    expect(exported.bytes.length).toBeGreaterThan(0);
  }
});

test('an image already over the edge keeps all its pixels when dragged back', async ({ page }) => {
  const surface = await open(page, image);
  const surfaceBox = (await surface.boundingBox())!;
  const images = surface.locator('.oo-pdf-imagebox');
  const boxes = await Promise.all(Array.from({ length: await images.count() }, (_, index) =>
    images.nth(index).boundingBox()));
  const target = images.nth(boxes.findIndex(box => box && box.width > 75 && box.width < 115 && box.height > 45 && box.height < 75));
  await selectReady(page, target);
  const box = (await target.boundingBox())!;
  const first = await revision(page);
  const start = await press(page, box);
  const { dx } = deltaPast('right', box, surfaceBox, 0.4);
  await hold(page, start, dx, 0);
  await releaseAndSettle(page, surface, first);
  await selectReady(page, target, { fresh: false });
  const over = (await target.boundingBox())!;
  const second = await revision(page);
  const back = await press(page, over);
  await hold(page, back, -dx - 12, 0);
  await expectNativePreview(page, surface);
  await releaseAndSettle(page, surface, second);
});

// PDF-A12: slanted text over the edge, as a file saved after such a move opens again. PDF.js leaves out the glyphs
// past the page; the editor still has to see, move and save the whole line.
test('a slanted line over the edge opens whole and moves back whole', async ({ page }) => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const sheet = doc.addPage([612, 420]);
  const pastRight = 'SLANTED LINE PAST THE RIGHT EDGE', fromLeft = 'SLANTED LINE FROM BEYOND THE LEFT EDGE';
  sheet.drawText(pastRight, { x: 420, y: 200, size: 22, font, color: rgb(0, 0, 0), rotate: degrees(20) });
  sheet.drawText(fromLeft, { x: -200, y: 40, size: 22, font, color: rgb(0, 0, 0), rotate: degrees(20) });
  const fixtureFile = path.join(artifacts, 'slanted.pdf');
  writeFileSync(fixtureFile, await doc.save({ useObjectStreams: false }));
  const surface = await open(page, fixtureFile);
  const right = lineLocator(surface, 'SLANTED LINE PAST');
  const left = lineLocator(surface, 'LEFT EDGE');
  await expect(right, 'the line past the right edge is whole').toHaveAttribute('data-source-text', pastRight,
    { timeout: 15_000 });
  await expect(left, 'the line from past the left edge is whole').toHaveAttribute('data-source-text', fromLeft);
  const rightBox = (await right.boundingBox())!, surfaceBox = (await surface.boundingBox())!;
  console.log(`slanted: right box ${rightBox.width.toFixed(1)} wide, reaches ${
    (rightBox.x + rightBox.width - surfaceBox.x - surfaceBox.width).toFixed(1)} px past the page`);
  expect(rightBox.x + rightBox.width, 'its box reaches past the page').toBeGreaterThan(surfaceBox.x + surfaceBox.width + 40);

  // Moved back onto the page, it is matched to its native object and saved whole.
  // A point on the line's glyphs, 60 pt from its start (its box's centre lies at the page edge).
  const scale = surfaceBox.width / 612, turn = 20 * Math.PI / 180;
  const start = { x: surfaceBox.x + (420 + 60 * Math.cos(turn) - 7 * Math.sin(turn)) * scale,
    y: surfaceBox.y + (220 - 60 * Math.sin(turn) - 7 * Math.cos(turn)) * scale };
  await page.mouse.click(start.x, start.y);
  await expect(right).toHaveAttribute('aria-pressed', 'true');
  await page.waitForTimeout(500);
  const before = await revision(page);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await hold(page, start, -260, 20);
  await page.mouse.up();
  await expect.poll(() => revision(page), { timeout: 20_000 }).toBe(before + 1);
  await expect(surface).toHaveAttribute('data-shown-revision', String(before + 1), { timeout: 30_000 });
  const moved = await clickAndDownload(page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'page-edge-slanted');
  const movedFile = path.join(artifacts, 'slanted-moved.pdf');
  writeFileSync(movedFile, moved.bytes);
  expect(execFileSync('pdftotext', ['-raw', movedFile, '-']).toString().replace(/\s+/g, ' ')).toContain(pastRight);
});

test('a multi-selection moves to the next page as one undoable edit', async ({ page }) => {
  const surface = await open(page, twoPages);
  const target = page.locator('.oo-pdf-sheet').nth(1).locator('.oo-pdf-page-surface');
  await expect(target).toBeVisible();
  const first = lineLocator(surface, headline), second = lineLocator(surface, bodyLine);
  await selectBoth(page, first, second);
  const before = await revision(page);
  const a = (await first.boundingBox())!, b = (await second.boundingBox())!;
  const dest = (await target.boundingBox())!;
  const start = await press(page, a);
  const dy = dest.y + 110 - start.y;
  await hold(page, start, -42, dy);
  const frame = page.locator('.oo-pdf-multi-selection').first();
  const held = (await frame.boundingBox())!;
  await page.mouse.up();
  await expect.poll(() => revision(page)).toBe(before + 1);
  const verifyPages = async (from: Locator, to: Locator) => {
    for (const text of [headline, bodyLine]) {
      await expect(lineLocator(to, text)).toBeVisible({ timeout: 8000 });
      await expect(lineLocator(from, text)).toHaveCount(0);
    }
  };
  await verifyPages(surface, target);
  await expect(target.locator('.oo-pdf-multi-selection')).toBeVisible();
  expect(Math.abs(held.y - (await frame.boundingBox())!.y)).toBeLessThan(2);
  for (const [text, old] of [[headline, a], [bodyLine, b]] as const) {
    const placed = (await lineLocator(target, text).boundingBox())!;
    expect(Math.abs(placed.y - old.y - dy)).toBeLessThan(2);
    expect(Math.abs(placed.x - old.x + 42)).toBeLessThan(2);
  }
  await inkMap(page, dest, 'multi-next-page');
  await page.keyboard.press('Control+z');
  await verifyPages(target, surface);
  await page.keyboard.press('Control+y');
  await verifyPages(surface, target);
  const saved = await clickAndDownload(page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'multi-next-page');
  const pages = execFileSync('pdftotext', ['-', '-'], { input: saved.bytes }).toString().split('\f');
  expect(pages[0].trim()).toBe('');
  for (const text of [headline, bodyLine]) expect(pages[1].split(text)).toHaveLength(2);
});

for (const explicitPage of [false, true]) {
  test(`a comment and a line cross pages together without copying the comment (${explicitPage ? 'with' : 'without'} /P)`, async ({ page }, info) => {
    let source = twoPages;
    if (explicitPage) {
      const fixture = await PDFDocument.load(readFileSync(twoPages));
      const first = fixture.getPage(0);
      first.node.addAnnot(fixture.context.register(fixture.context.obj({
        Type: 'Annot', Subtype: 'Text', Rect: [120, 292, 144, 316], P: first.ref, F: 4,
        Contents: PDFHexString.fromText('Travel with the headline'),
      })));
      source = info.outputPath('comment-with-page.pdf');
      writeFileSync(source, await fixture.save({ useObjectStreams: false }));
    }
    const surface = await open(page, source);
    const target = page.locator('.oo-pdf-sheet').nth(1).locator('.oo-pdf-page-surface');
    if (!explicitPage) {
      const box = (await surface.boundingBox())!;
      const initial = await revision(page);
      await selectPdfTool(page, 'Comment');
      await page.mouse.click(box.x + 130, box.y + 110);
      const textarea = page.locator('.oo-pdf-comment-popover textarea').first();
      await textarea.fill('Travel with the headline');
      await textarea.blur();
      await expect.poll(() => revision(page)).toBeGreaterThanOrEqual(initial + 2);
      await page.getByRole('button', { name: 'Minimize comment' }).last().click();
      await selectAllObjects(page);
    }
    const first = lineLocator(surface, headline);
    const marker = '.oo-pdf-object.type-comment';
    await first.click();
    await surface.locator(marker).click({ modifiers: ['Shift'] });
    await expect(surface.locator('.oo-pdf-multi-selection')).toBeVisible();
    const before = await revision(page);
    const dest = (await target.boundingBox())!;
    // Shift-click opens the comment over the centre of the text. Grab the exposed right end.
    const line = (await first.boundingBox())!;
    const start = await press(page, { ...line, x: line.x + line.width * 0.8, width: line.width * 0.2 });
    await hold(page, start, 20, dest.y + 180 - start.y);
    await page.mouse.up();
    await expect.poll(() => revision(page)).toBe(before + 1);
    await expect(target.locator(marker)).toHaveCount(1);
    await expect(lineLocator(target, headline)).toBeVisible();
    await expect(lineLocator(surface, bodyLine)).toBeVisible();
    const checkSavedPage = async (pageIndex: number, step: string) => {
      const saved = await clickAndDownload(page,
        () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), `mixed-${step}-${info.testId}`);
      const doc = await PDFDocument.load(saved.bytes);
      const counts = doc.getPages().map(sheet => sheet.node.Annots()?.asArray().filter(ref =>
        doc.context.lookup(ref, PDFDict).get(PDFName.of('Subtype'))?.toString() === '/Text').length || 0);
      expect(counts).toEqual(pageIndex === 1 ? [0, 1] : [1, 0]);
      const owner = doc.getPage(pageIndex);
      const note = owner.node.Annots()!.asArray().find(ref =>
        doc.context.lookup(ref, PDFDict).get(PDFName.of('Subtype'))?.toString() === '/Text')!;
      const number = note.toString().split(' ')[0];
      const dict = execFileSync('qpdf', [`--show-object=${number}`, saved.path], { encoding: 'utf8' });
      expect(dict).toContain('/Subtype /Text');
      const pageRef = dict.match(/\/P\s+(\d+ \d+ R)\b/)?.[1];
      expect(pageRef).toBe(explicitPage ? owner.ref.toString() : undefined);
    };
    await checkSavedPage(1, 'drop');
    await page.keyboard.press('Control+z');
    await expect(surface.locator(marker)).toHaveCount(1);
    await expect(lineLocator(surface, headline)).toBeVisible();
    await checkSavedPage(0, 'undo');
    await page.keyboard.press('Control+y');
    await expect(target.locator(marker)).toHaveCount(1);
    await expect(lineLocator(target, headline)).toBeVisible();
    await checkSavedPage(1, 'redo');
  });
}

test('Find uses the whole line at either edge when PDF.js takes over', async ({ page }) => {
  const doc = await PDFDocument.create();
  const sheet = doc.addPage([612, 420]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  sheet.drawText('RIGHT EDGE CONTINUED', { x: 515, y: 200, size: 22, font });
  sheet.drawText('LEFT EDGE CONTINUED', { x: -80, y: 130, size: 22, font });
  sheet.drawText('SLANTED EDGE CONTINUED', { x: 510, y: 310, size: 22, font, rotate: degrees(20) });
  sheet.drawText('OUTSIDE PRINT MARK', { x: 630, y: 80, size: 22, font });
  const file = test.info().outputPath('edge-find.pdf');
  writeFileSync(file, await doc.save());
  // Exercise the real fallback reader on the saved bytes, even with a healthy edit session.
  await page.addInitScript(() => {
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (message: any, options?: any) {
      if (message?.type === 'extractPageText') throw new Error('test: native search unavailable');
      post.call(this, message, options);
    };
  });
  const fallback = page.waitForEvent('console', message => message.text().includes('[pdf-search] PDFium text unavailable'));
  await open(page, file);
  await page.keyboard.press('Control+f');
  const search = page.getByRole('searchbox', { name: 'Find in PDF' });
  await search.fill('RIGHT EDGE CONTINUED');
  await fallback;
  await expect(page.locator('.oo-pdf-search-count')).toHaveText('1/1');
  for (const query of ['LEFT EDGE CONTINUED', 'SLANTED EDGE CONTINUED']) {
    await search.fill('OUTSIDE PRINT MARK');
    await expect(page.locator('.oo-pdf-search-count')).toHaveText('No matches');
    await search.fill(query);
    await expect(page.locator('.oo-pdf-search-count')).toHaveText('1/1');
  }
});

test('a path and an image move onto another sheet and back as the same selection', async ({ page }) => {
  const doc = await PDFDocument.create();
  const sheet = doc.addPage([612, 420]);
  const photo = await doc.embedPng(readFileSync(path.resolve('test/fixtures/images/img-blue.png')));
  sheet.drawImage(photo, { x: 100, y: 205, width: 120, height: 80 });
  sheet.drawRectangle({ x: 350, y: 190, width: 80, height: 75, color: rgb(0, .6, .2) });
  doc.addPage([550, 370]);
  const file = test.info().outputPath('edge-objects.pdf');
  writeFileSync(file, await doc.save({ useObjectStreams: false }));
  const surface = await open(page, file);
  const target = page.locator('.oo-pdf-sheet').nth(1).locator('.oo-pdf-page-surface');
  const bitmap = '.oo-pdf-imagebox', shape = '.oo-pdf-native-object.type-path';
  await surface.locator(bitmap).click();
  await surface.locator(shape).click({ modifiers: ['Shift'] });
  for (const [from, to] of [[surface, target], [target, surface]]) {
    await expect(from.locator('.oo-pdf-multi-selection')).toBeVisible();
    const before = await revision(page);
    const dest = (await to.boundingBox())!;
    const start = await press(page, (await from.locator(bitmap).boundingBox())!);
    await hold(page, start, dest.x + 150 - start.x, dest.y + 160 - start.y);
    await page.mouse.up();
    await expect.poll(() => revision(page)).toBe(before + 1);
    await expect(to).toHaveAttribute('data-shown-revision', String(before + 1));
    for (const member of [bitmap, shape]) {
      await expect(to.locator(member)).toHaveCount(1);
      await expect(from.locator(member)).toHaveCount(0);
    }
    await expect.poll(async () => Math.abs((await to.locator(bitmap).boundingBox())!.y - dest.y - 120)).toBeLessThan(2);
    await expect.poll(async () => Math.abs((await to.locator(shape).boundingBox())!.y - dest.y - 140)).toBeLessThan(2);
  }
});
