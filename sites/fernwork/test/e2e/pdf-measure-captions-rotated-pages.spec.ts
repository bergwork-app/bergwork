import { expect, test, type Locator, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as PDFLib from 'pdf-lib';
import { availableCommand, clickAndDownload, openPdfTools, openToolbarPopover, resetAppState, rotatePage, switchTab, uploadPdf } from './util';
import { readMeasureData } from '../../../../packages/pdf-editor/src/pdf-editor/engine/measure-annotations.js';
import { measureCount } from './support/measure-ui';

// BW-MEAS-5: on a page with /Rotate 90, 180 or 270 a measurement's caption reads on screen, as in PDF-XChange and
// Acrobat: left to right, above its line as seen, never sideways or upside down. The value does not change. The
// saved file carries the turned caption in its appearance, so other viewers show it the same way.
//
// Readable is judged by pixels: the same three measurements (distance, perimeter, area) are drawn at the same screen
// spots of four pages turned 0°, 90°, 180° and 270°, and each caption is compared with the 0° page's, upright and
// turned half round. That runs on PDFium's picture in the app, after a cold reopen of the saved file (PDFium) and on
// MuPDF's rendering of the saved file (mutool), an independent reader.

const ROTATIONS = [0, 90, 180, 270];
const PAGE = { width: 420, height: 360 };
const FONT = 11; // the measure bar's caption size
const OFFSET = FONT * 0.9 + 1; // caption centre above its line (measurementAppearance)
// Display points (top left of the page as shown, pt); every page shows at least 360 × 360.
const DISTANCE = [{ x: 40, y: 70 }, { x: 240, y: 70 }];
const PERIMETER = [{ x: 40, y: 160 }, { x: 260, y: 160 }, { x: 260, y: 200 }];
const AREA = [{ x: 60, y: 230 }, { x: 220, y: 230 }, { x: 220, y: 340 }, { x: 60, y: 340 }];
const CAPTIONS = {
  distance: { x: 140, y: 70 - OFFSET },
  perimeter: { x: 150, y: 160 - OFFSET },
  area: { x: 140, y: 285 },
};
const CROP = { width: 110, height: 16 }; // pt around a caption centre

async function rotatedPlan(path: string) {
  const pdf = await PDFLib.PDFDocument.create();
  for (const rotation of ROTATIONS) {
    const page = pdf.addPage([PAGE.width, PAGE.height]);
    page.setRotation(PDFLib.degrees(rotation));
  }
  writeFileSync(path, await pdf.save({ useObjectStreams: false }));
}

const sheet = (page: Page, index: number) => page.locator(`.oo-pdf-sheet[data-page-index="${index}"]`);
const layerOf = (page: Page, index: number) => sheet(page, index).locator('.oo-pdf-measure-layer').first();
const displaySize = (rotation: number) => rotation % 180 ? { width: PAGE.height, height: PAGE.width } : PAGE;

async function openPlan(page: Page, path: string) {
  await resetAppState(page);
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
}

/** Opens a file that may carry tags or forms and so open without a live session; waits until the session state settles. */
async function openSettled(page: Page, path: string) {
  await resetAppState(page);
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  const viewport = page.locator('.oo-pdf-viewport');
  await expect(viewport).toHaveAttribute('data-pdf-session-status', /^(open|read-only|unavailable)$/u, { timeout: 60_000 });
  return viewport.getAttribute('data-pdf-session-status');
}

/** The page's box on screen and its zoom (screen px per pt), after scrolling it into view. */
async function pageBox(page: Page, index: number, size = displaySize(ROTATIONS[index] ?? 0)) {
  const layer = sheet(page, index);
  await layer.scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  const box = await layer.boundingBox();
  if (!box) throw new Error(`No sheet for page ${index + 1}.`);
  return { ...box, zoom: box.width / size.width };
}

const onScreen = (box: { x: number; y: number; zoom: number }, point: { x: number; y: number }) =>
  ({ x: box.x + point.x * box.zoom, y: box.y + point.y * box.zoom });

async function chooseTool(page: Page, name: 'Distance' | 'Perimeter' | 'Area') {
  const panel = await openToolbarPopover(page, 'Markup');
  await panel.getByRole('button', { name, exact: true }).click();
  await expect(page.locator('.oo-pdf-measure-layer.is-drawing').first()).toBeVisible();
}

async function draw(page: Page, index: number, points: { x: number; y: number }[], close: boolean, size?: { width: number; height: number }) {
  await expect(layerOf(page, index)).toBeVisible();
  const box = await pageBox(page, index, size);
  await page.keyboard.down('Control'); // no snapping
  for (const point of points) {
    const at = onScreen(box, point);
    await page.mouse.move(at.x, at.y, { steps: 6 });
    await page.mouse.click(at.x, at.y);
  }
  await page.keyboard.up('Control');
  if (close) await page.keyboard.press('Enter');
}

const settled = async (page: Page) => {
  await expect(page.getByText(/Applying (change|\d+ changes)/u)).toHaveCount(0, { timeout: 60_000 });
};

type Ink = { width: number; height: number; ink: number[] };

/** Ink of a pixel's lightness (0 black … 1 white): text and lines count, the area's light fill does not. */
const inkOf = (light: number) => Math.max(0, 0.9 - light) / 0.9;

/** A screen crop around a caption centre as ink (0 white … 1 dark), at the page's device pixels. */
async function appCaption(page: Page, index: number, centre: { x: number; y: number }, size?: { width: number; height: number }): Promise<Ink> {
  const box = await pageBox(page, index, size);
  const at = onScreen(box, centre);
  const clip = { x: at.x - CROP.width * box.zoom / 2, y: at.y - CROP.height * box.zoom / 2,
    width: CROP.width * box.zoom, height: CROP.height * box.zoom };
  const png = await page.screenshot({ clip });
  return page.evaluate(async base64 => {
    const blob = await (await fetch(`data:image/png;base64,${base64}`)).blob();
    const bitmap = await createImageBitmap(blob);
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext('2d')!;
    context.drawImage(bitmap, 0, 0);
    const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height);
    const ink: number[] = [];
    for (let offset = 0; offset < data.length; offset += 4) ink.push(Math.max(0, 0.9 - (data[offset] + data[offset + 1] + data[offset + 2]) / 765) / 0.9);
    return { width: bitmap.width, height: bitmap.height, ink };
  }, png.toString('base64'));
}

/** MuPDF's rendering of a saved page (it applies /Rotate) as ink, cropped around a caption centre. */
function mupdfCaption(pgm: Ink, scale: number, centre: { x: number; y: number }): Ink {
  const width = Math.round(CROP.width * scale), height = Math.round(CROP.height * scale);
  const left = Math.round(centre.x * scale - width / 2), top = Math.round(centre.y * scale - height / 2);
  const ink: number[] = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) ink.push(pgm.ink[(top + y) * pgm.width + left + x] ?? 0);
  }
  return { width, height, ink };
}

function readPgm(path: string): Ink {
  const bytes = readFileSync(path);
  const header = /^P5\s+(\d+)\s+(\d+)\s+(\d+)\s/u.exec(bytes.subarray(0, 64).toString('latin1'));
  if (!header) throw new Error(`Not a PGM: ${path}`);
  const [whole, w, h] = header;
  const width = Number(w), height = Number(h);
  const pixels = bytes.subarray(whole.length);
  return { width, height, ink: Array.from({ length: width * height }, (_, index) => inkOf(pixels[index] / 255)) };
}

/**
 * How far `crop` is from `template`: the share of ink that does not match (0 the same picture, 1 nothing in common),
 * at the best shift of up to 4 px either way. Measured 2026-12-01 at zoom 100 %: a readable caption 0.00–0.27 (PDFium
 * hints turned text a little differently), a sideways, upside-down or misplaced one 0.64–1.00; the bar sits between.
 */
function mismatch(crop: Ink, template: Ink, flip = false) {
  const width = Math.min(crop.width, template.width), height = Math.min(crop.height, template.height);
  const at = (image: Ink, x: number, y: number, turned: boolean) => {
    const px = turned ? image.width - 1 - x : x, py = turned ? image.height - 1 - y : y;
    return px >= 0 && py >= 0 && px < image.width && py < image.height ? image.ink[py * image.width + px] : 0;
  };
  let best = Infinity;
  for (let dy = -4; dy <= 4; dy += 1) {
    for (let dx = -4; dx <= 4; dx += 1) {
      let differ = 0, total = 0;
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const a = at(crop, x + dx, y + dy, false), b = at(template, x, y, flip);
          differ += Math.abs(a - b);
          total += a + b;
        }
      }
      best = Math.min(best, total ? differ / total : 1);
    }
  }
  return best;
}

type Captions = Record<'distance' | 'perimeter' | 'area', Ink>;

/** Every caption of pages 2–4 reads like page 1's: close to it upright, closer than to it turned half round. */
function expectReadable(where: string, pages: Captions[]) {
  const report: string[] = [];
  for (let index = 1; index < pages.length; index += 1) {
    for (const kind of ['distance', 'perimeter', 'area'] as const) {
      const template = pages[0][kind];
      const ink = template.ink.reduce((sum, value) => sum + value, 0);
      expect(ink, `${where}: page 1 ${kind} caption has ink`).toBeGreaterThan(10);
      const upright = mismatch(pages[index][kind], template);
      const turned = mismatch(pages[index][kind], template, true);
      report.push(`${where} ${ROTATIONS[index]}° ${kind}: upright ${upright.toFixed(3)} turned ${turned.toFixed(3)}`);
    }
  }
  test.info().annotations.push({ type: 'captions', description: report.join('\n') });
  console.log(report.join('\n'));
  for (const line of report) {
    const [, upright, turned] = /upright ([\d.]+) turned ([\d.]+)/u.exec(line)!.map(Number);
    expect(upright, line).toBeLessThan(0.45);
    expect(upright, line).toBeLessThan(turned);
  }
}

async function appCaptions(page: Page): Promise<Captions[]> {
  const out: Captions[] = [];
  for (let index = 0; index < ROTATIONS.length; index += 1) {
    out.push({
      distance: await appCaption(page, index, CAPTIONS.distance),
      perimeter: await appCaption(page, index, CAPTIONS.perimeter),
      area: await appCaption(page, index, CAPTIONS.area),
    });
  }
  return out;
}

async function sheetShots(page: Page, prefix: string) {
  for (let index = 0; index < ROTATIONS.length; index += 1) {
    await pageBox(page, index);
    await sheet(page, index).screenshot({ path: test.info().outputPath(`${prefix}-rot${ROTATIONS[index]}.png`) });
  }
}

test('measure captions read on screen on pages turned 90, 180 and 270 degrees, in the app, saved and reopened (BW-MEAS-5)', async ({ page }, testInfo) => {
  test.setTimeout(300_000);
  const fixture = testInfo.outputPath('rotated-plan.pdf');
  await rotatedPlan(fixture);
  await openPlan(page, fixture);

  const zooms: number[] = [];
  for (let index = 0; index < ROTATIONS.length; index += 1) zooms.push((await pageBox(page, index)).zoom);
  expect(Math.max(...zooms) / Math.min(...zooms), 'every page shows at the same zoom').toBeLessThan(1.005);

  for (const [tool, points, close] of [['Distance', DISTANCE, false], ['Perimeter', PERIMETER, true], ['Area', AREA, true]] as const) {
    await chooseTool(page, tool);
    for (let index = 0; index < ROTATIONS.length; index += 1) {
      await draw(page, index, [...points], close);
      await settled(page);
    }
  }
  await expect(measureCount(page)).toContainText('12 measurements', { timeout: 60_000 });
  await page.mouse.move(2, 2); // no hover mark on the pages
  await settled(page);
  await page.waitForTimeout(1500); // the tiles repaint with the written annotations
  await sheetShots(page, 'app');
  expectReadable('app', await appCaptions(page));

  // Undo takes the last area back, Redo writes it again (still readable).
  await page.keyboard.press('Control+z');
  await settled(page);
  await expect(measureCount(page)).toContainText('11 measurements', { timeout: 60_000 });
  await page.keyboard.press('Control+y');
  await settled(page);
  await expect(measureCount(page)).toContainText('12 measurements', { timeout: 60_000 });
  await page.waitForTimeout(1500);
  const afterRedo = await appCaptions(page);
  expectReadable('redo', afterRedo);

  // The saved file: the same values on every page, captions turned in their appearance.
  const saved = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'bw-meas-5');
  writeFileSync(testInfo.outputPath('saved.pdf'), saved.bytes);
  const data = await readMeasureData(PDFLib, new Uint8Array(saved.bytes));
  const values = data.pages.map(entry => entry.items.map(item => `${item.kind} ${item.value.toFixed(6)}`).sort());
  expect(values[0]).toHaveLength(3);
  for (const pageValues of values.slice(1)) expect(pageValues).toEqual(values[0]);

  // MuPDF (an independent reader) shows them readable too.
  test.skip(!availableCommand('mutool', ['-v']), 'mutool is not installed');
  const dir = testInfo.outputPath('mupdf');
  mkdirSync(dir, { recursive: true });
  const scale = 2;
  execFileSync('mutool', ['draw', '-q', '-r', String(72 * scale), '-c', 'gray', '-o', join(dir, 'page%d.pgm'), testInfo.outputPath('saved.pdf')]);
  execFileSync('mutool', ['draw', '-q', '-r', '96', '-o', testInfo.outputPath('mupdf-page%d.png'), testInfo.outputPath('saved.pdf')]);
  const rendered = ROTATIONS.map((_, index) => readPgm(join(dir, `page${index + 1}.pgm`)));
  expectReadable('mupdf', rendered.map(pgm => ({
    distance: mupdfCaption(pgm, scale, CAPTIONS.distance),
    perimeter: mupdfCaption(pgm, scale, CAPTIONS.perimeter),
    area: mupdfCaption(pgm, scale, CAPTIONS.area),
  })));

  // Cold reopen: PDFium draws the stored appearances.
  await page.goto('about:blank');
  await openPlan(page, testInfo.outputPath('saved.pdf'));
  await page.waitForTimeout(1500);
  await sheetShots(page, 'reopen');
  expectReadable('reopen', await appCaptions(page));
});

test('turning a page after measuring turns its captions with it, and Undo turns them back (BW-MEAS-5)', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  // A square page keeps its zoom when it turns, so the caption compares pixel for pixel.
  const side = 400;
  const pdf = await PDFLib.PDFDocument.create();
  pdf.addPage([side, side]);
  const fixture = testInfo.outputPath('square-plan.pdf');
  writeFileSync(fixture, await pdf.save({ useObjectStreams: false }));
  const square = { width: side, height: side };
  await openPlan(page, fixture);
  await chooseTool(page, 'Area');
  await draw(page, 0, [...AREA], true, square);
  await settled(page);
  await expect(measureCount(page)).toContainText('1 measurement', { timeout: 60_000 });
  await page.mouse.move(2, 2);
  await page.waitForTimeout(1500);

  // Where the area's centre shows once the page is turned 90° clockwise (display x = page height − y from top).
  const turned = { x: square.height - CAPTIONS.area.y, y: CAPTIONS.area.x };
  const capture = async (centre: { x: number; y: number }, name: string) => {
    await sheet(page, 0).screenshot({ path: testInfo.outputPath(`${name}.png`) });
    return appCaption(page, 0, centre, square);
  };
  const before = await capture(CAPTIONS.area, 'turn-before');
  const savedValue = async (name: string) => {
    const saved = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), name);
    const items = (await readMeasureData(PDFLib, new Uint8Array(saved.bytes))).pages[0].items;
    expect(items).toHaveLength(1);
    return items[0].value;
  };
  const valueBefore = await savedValue('bw-meas-5-turn-before');

  await rotatePage(page, 'right');
  await settled(page);
  await page.waitForTimeout(1500);
  const after = await capture(turned, 'turn-after');
  const afterReport = `turned 90°: upright ${mismatch(after, before).toFixed(3)} turned ${mismatch(after, before, true).toFixed(3)}`;
  expect(await savedValue('bw-meas-5-turn-after'), 'the value does not change').toBeCloseTo(valueBefore, 9);

  await page.keyboard.press('Control+z');
  await settled(page);
  await page.waitForTimeout(1500);
  const undone = await capture(CAPTIONS.area, 'turn-undone');
  const undoneReport = `undone: upright ${mismatch(undone, before).toFixed(3)} turned ${mismatch(undone, before, true).toFixed(3)}`;
  console.log(`${afterReport}\n${undoneReport}`);
  for (const line of [afterReport, undoneReport]) {
    const [, upright, flipped] = /upright ([\d.]+) turned ([\d.]+)/u.exec(line)!.map(Number);
    expect(upright, line).toBeLessThan(0.45);
    expect(upright, line).toBeLessThan(flipped);
  }
});

// Without a live session the turn is a page-model property: the page is drawn from its source bytes and the
// page-copying export writes /Rotate. Appending a tagged PDF (any Writer or Word export) cannot go native: its
// structure tree would be lost, so the pages are appended in the page model and the session retires; duplicating,
// deleting or reordering then go that way too. A page turned afterwards must still turn its own measurements'
// captions (decision 2026-12-01). Every judgement is checked where it is made (soft), so one red step does not hide
// the others. The saved file carries the tagged cover's structure and may reopen without a live session, so the
// reopen waits for the editor to settle on any session state and draws whatever the user sees.
test('after appending a tagged PDF retires the native session, turning a page still turns its captions; Undo, Redo, saved and reopened (BW-MEAS-5)', async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  // Portrait pages: a turned page shows landscape, so it is plain which page turned.
  const portrait = { width: 300, height: 400 };
  const landscape = { width: 400, height: 300 };
  const pdf = await PDFLib.PDFDocument.create();
  pdf.addPage([portrait.width, portrait.height]);
  const fixture = testInfo.outputPath('plan.pdf');
  writeFileSync(fixture, await pdf.save({ useObjectStreams: false }));
  const tagged = await PDFLib.PDFDocument.create();
  tagged.addPage([portrait.width, portrait.height]);
  tagged.catalog.set(PDFLib.PDFName.of('StructTreeRoot'), tagged.context.register(tagged.context.obj({ Type: 'StructTreeRoot' })));
  tagged.catalog.set(PDFLib.PDFName.of('MarkInfo'), tagged.context.obj({ Marked: true }));
  const cover = testInfo.outputPath('tagged-cover.pdf');
  writeFileSync(cover, await tagged.save({ useObjectStreams: false }));
  await openPlan(page, fixture);
  await chooseTool(page, 'Area');
  await draw(page, 0, [...AREA], true, portrait);
  await settled(page);
  await expect(measureCount(page)).toContainText('1 measurement', { timeout: 60_000 });
  await page.keyboard.press('Escape');
  await page.mouse.move(2, 2);
  await page.waitForTimeout(1500);
  const before = await appCaption(page, 0, CAPTIONS.area, portrait);

  await switchTab(page, 'document');
  await page.getByRole('button', { name: 'Append PDF or image' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add pages' });
  const chooser = page.waitForEvent('filechooser');
  await dialog.getByRole('button', { name: 'Open PDF or image', exact: true }).click();
  await (await chooser).setFiles(cover);
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(2, { timeout: 60_000 });
  await settled(page);
  // Only the page-model fallback asks this (the native import would have kept the order and the session).
  await expect(page.getByText('Page order needs a choice'), 'the append fell back to the page model').toBeVisible();
  // The turned page stands in the middle of the window, under this notice: it would hide the caption in the pictures below.
  await page.addStyleTag({ content: '.oo-pdf-session-notice { visibility: hidden !important; }' });
  // Duplicate the measured page. The page model selects the copy just like the native session.
  await switchTab(page, 'document');
  await page.getByRole('button', { name: /^Duplicate$/ }).first().click();
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(3, { timeout: 60_000 });
  await settled(page);
  await page.waitForTimeout(1500);
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(3);

  const current = page.locator('.oo-pdf-thumb.is-active');
  await expect(current).toHaveAttribute('data-page-index', '1');
  await page.locator('.oo-pdf-thumb[data-page-index="0"]').click();
  await expect(current).toHaveAttribute('data-page-index', '0');

  // Page 1 turns 90° clockwise; the area's centre shows at (height − y, x). Its copy (page 2) stays as it was.
  const turned = { x: portrait.height - CAPTIONS.area.y, y: CAPTIONS.area.x };
  const capture = async (index: number, centre: { x: number; y: number }, name: string, size = landscape) => {
    await page.mouse.move(2, 2);
    await pageBox(page, index, size);
    await sheet(page, index).screenshot({ path: testInfo.outputPath(`${name}.png`) });
    return appCaption(page, index, centre, size);
  };
  const isLandscape = async (index: number) => {
    const box = await sheet(page, index).boundingBox();
    return box ? box.width > box.height : null;
  };
  const report: string[] = [];
  const judge = (where: string, crop: Ink, template = before) => {
    const upright = mismatch(crop, template), flipped = mismatch(crop, template, true);
    const line = `${where}: upright ${upright.toFixed(3)} turned ${flipped.toFixed(3)}`;
    report.push(line);
    console.log(line);
    expect.soft(upright, line).toBeLessThan(0.45);
    expect.soft(upright, line).toBeLessThan(flipped);
  };
  await rotatePage(page, 'right');
  await settled(page);
  await expect.poll(() => isLandscape(0), { message: 'page 1 turned' }).toBe(true);
  expect(await isLandscape(1), 'the copy did not turn').toBe(false);
  await page.waitForTimeout(2000);
  judge('app turned page', await capture(0, turned, 'page-turned'));
  judge('app copy', await capture(1, CAPTIONS.area, 'copy-unturned', portrait));

  await page.keyboard.press('Control+z');
  await settled(page);
  await expect.poll(() => isLandscape(0), { message: 'Undo turned page 1 back' }).toBe(false);
  await page.waitForTimeout(2000);
  judge('undo', await capture(0, CAPTIONS.area, 'page-undone', portrait));
  await page.keyboard.press('Control+y');
  await settled(page);
  await expect.poll(() => isLandscape(0), { message: 'Redo turned page 1 again' }).toBe(true);
  await page.waitForTimeout(2000);
  judge('redo', await capture(0, turned, 'page-redone'));

  const saved = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'seitendreh');
  writeFileSync(testInfo.outputPath('saved.pdf'), saved.bytes);
  const data = await readMeasureData(PDFLib, new Uint8Array(saved.bytes));
  expect(data.pages.map(entry => entry.items.length), 'source page and copy keep their measurement').toEqual([1, 1, 0]);
  expect(data.pages[0].items[0].value, 'the value does not change').toBeCloseTo(data.pages[1].items[0].value, 9);
  const savedRotations = (await PDFLib.PDFDocument.load(saved.bytes)).getPages().map(entry => entry.getRotation().angle);
  expect(savedRotations).toEqual([90, 0, 0]);

  // MuPDF (an independent reader): the turned page's caption reads like the unturned copy's.
  expect(availableCommand('mutool', ['-v']), 'mutool is installed').toBe(true);
  const dir = testInfo.outputPath('mupdf');
  mkdirSync(dir, { recursive: true });
  const scale = 2;
  execFileSync('mutool', ['draw', '-q', '-r', String(72 * scale), '-c', 'gray', '-o', join(dir, 'page%d.pgm'), testInfo.outputPath('saved.pdf')]);
  execFileSync('mutool', ['draw', '-q', '-r', '96', '-o', testInfo.outputPath('mupdf-page%d.png'), testInfo.outputPath('saved.pdf')]);
  const mupdfCopy = mupdfCaption(readPgm(join(dir, 'page2.pgm')), scale, CAPTIONS.area);
  judge('mupdf turned page', mupdfCaption(readPgm(join(dir, 'page1.pgm')), scale, turned), mupdfCopy);

  test.info().annotations.push({ type: 'captions', description: report.join('\n') });

  // Cold reopen of the saved file: page 1 shows turned, its caption reads like the one drawn before the turn.
  await page.goto('about:blank');
  const status = await openSettled(page, testInfo.outputPath('saved.pdf'));
  test.info().annotations.push({ type: 'reopen session', description: status ?? '' });
  console.log(`reopen session: ${status}`);
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(3, { timeout: 60_000 });
  await expect.poll(() => isLandscape(0), { message: 'the reopened page 1 shows turned' }).toBe(true);
  await page.waitForTimeout(1500);
  judge('reopen turned page', await capture(0, turned, 'reopen-page'));
  test.info().annotations.push({ type: 'captions', description: report.join('\n') });
});
