// Bring forward / Send backward keep the selection on the moved object for every kind of PDF object (release blocker
// bring-forward-drops-the-selection). Before 2026-12-03 a reorder dropped the selection, so a second Ctrl+] did
// nothing and Properties' Forward/Backward went grey. Each kind is checked by what the user sees: where two objects
// overlap, the colour on the page tells which one is in front; after each press it stays selected, each press is one
// Undo step, and Undo, Redo and a reload give the same order. Drawn rectangles (annotations) and the held keys are in
// pdf-rapid-sequences-keep-edits.spec.ts.
import { test, expect, type Page, type TestInfo } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { deflateSync, inflateSync } from 'node:zlib';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { openPdfTools, selectAllObjects, uploadPdf } from './util';
import { editorState, recordToasts, shippedDefaults, waitIdle } from './support/editor';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)) });
test.describe.configure({ timeout: 150_000 });

const PAGE = { w: 595, h: 520 };
type Box = { x: number; y: number; w: number; h: number };
// Paint order, back to front: red path, blue image, black text, green path. Each overlaps the next one.
const RED: Box = { x: 80, y: 260, w: 160, h: 120 };
const BLUE: Box = { x: 180, y: 220, w: 160, h: 120 };
const TEXT = { x: 300, y: 280, size: 48, text: 'HHHH' };
const GREEN: Box = { x: 380, y: 240, w: 140, h: 120 };

const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (bytes: Buffer) => {
  let c = 0xffffffff;
  for (const byte of bytes) c = CRC[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type: string, data: Buffer) => {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
};

/** A solid blue 8 × 8 PNG. */
function bluePng() {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(8, 0);
  header.writeUInt32BE(8, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.concat(Array.from({ length: 8 }, () => Buffer.from([0, ...Array.from({ length: 8 }, () => [20, 40, 220]).flat()])));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0))]);
}

/** RGBA pixels of a non-interlaced 8-bit RGB/RGBA PNG (what page.screenshot writes). */
function decodePng(png: Buffer) {
  let offset = 8;
  let width = 0, height = 0, channels = 4;
  const data: Buffer[] = [];
  while (offset < png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.toString('ascii', offset + 4, offset + 8);
    const body = png.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      channels = body[9] === 6 ? 4 : 3;
    } else if (type === 'IDAT') data.push(body);
    offset += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(data));
  const stride = width * channels;
  const out = Buffer.alloc(width * height * 4);
  let previous = Buffer.alloc(stride);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let x = 0; x < stride; x += 1) {
      const left = x >= channels ? line[x - channels] : 0;
      const up = previous[x];
      const upLeft = x >= channels ? previous[x - channels] : 0;
      const p = left + up - upLeft;
      const pa = Math.abs(p - left), pb = Math.abs(p - up), pc = Math.abs(p - upLeft);
      const paeth = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
      const add = filter === 1 ? left : filter === 2 ? up : filter === 3 ? (left + up) >> 1 : filter === 4 ? paeth : 0;
      line[x] = (line[x] + add) & 0xff;
    }
    for (let x = 0; x < width; x += 1) {
      out.set([line[x * channels], line[x * channels + 1], line[x * channels + 2], 255], (y * width + x) * 4);
    }
    previous = line;
  }
  return out;
}

const surfaceOf = (page: Page) => page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-page-surface');

/** The colour that covers most of a box of the page (PDF points, origin bottom left), as the user sees it. */
async function colourIn(page: Page, box: Box) {
  const surface = (await surfaceOf(page).boundingBox())!;
  const scale = surface.width / PAGE.w;
  const clip = { x: surface.x + box.x * scale, y: surface.y + (PAGE.h - box.y - box.h) * scale, width: box.w * scale, height: box.h * scale };
  const pixels = decodePng(await page.screenshot({ clip }));
  const counts = { red: 0, blue: 0, green: 0, black: 0, all: pixels.length / 4 };
  for (let index = 0; index < pixels.length; index += 4) {
    const [r, g, b] = [pixels[index], pixels[index + 1], pixels[index + 2]];
    if (r > 170 && g < 100 && b < 100) counts.red += 1;
    else if (b > 170 && r < 100 && g < 120) counts.blue += 1;
    else if (g > 120 && r < 100 && b < 100) counts.green += 1;
    else if (r < 80 && g < 80 && b < 80) counts.black += 1;
  }
  return counts;
}

async function open(page: Page, info: TestInfo) {
  const file = info.outputPath('layered.pdf');
  const doc = await PDFDocument.create();
  const sheet = doc.addPage([PAGE.w, PAGE.h]);
  sheet.drawRectangle({ x: RED.x, y: RED.y, width: RED.w, height: RED.h, color: rgb(0.9, 0.1, 0.1) });
  sheet.drawImage(await doc.embedPng(bluePng()), { x: BLUE.x, y: BLUE.y, width: BLUE.w, height: BLUE.h });
  sheet.drawText(TEXT.text, { x: TEXT.x, y: TEXT.y, size: TEXT.size, font: await doc.embedFont(StandardFonts.HelveticaBold), color: rgb(0, 0, 0) });
  sheet.drawRectangle({ x: GREEN.x, y: GREEN.y, width: GREEN.w, height: GREEN.h, color: rgb(0.1, 0.7, 0.2) });
  writeFileSync(file, await doc.save({ useObjectStreams: false }));
  await page.setViewportSize({ width: 1400, height: 1000 });
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document');
  await uploadPdf(page, file);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await expect(surfaceOf(page).locator('canvas.oo-pdf-page-canvas')).toHaveAttribute('data-render-revision', '0', { timeout: 30_000 });
  await selectAllObjects(page);
  await page.keyboard.press('Escape');
}

async function settle(page: Page) {
  await page.evaluate(() => (window as any).__fernworkPdfSession?.kernel?.idle?.());
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 60_000 });
  await waitIdle(page, 60_000);
  await page.waitForTimeout(1200);
}

const historyPast = async (page: Page) => Number((await editorState(page)).history?.past ?? 0);
/** What is selected: its kind, its id and its box on the page. A page object's source id names its current paint index
 * (`…:object:p0:o3`), so it changes when the object moves in the stack; such an object is told by its box. */
const selection = async (page: Page) => {
  const current = (await editorState(page)).selection;
  if (!current) return null;
  const id = String(current.sourceId ?? current.id ?? '');
  const box = await surfaceOf(page).locator('.is-selected').first().boundingBox().catch(() => null);
  return { type: current.type, sourceId: /:object:p\d+:o\d+$/u.test(id) ? 'page object' : id,
    box: box ? [box.x, box.y, box.width, box.height].map(value => Math.round(value / 4)) : null };
};

/** Clicks a PDF point (origin bottom left) of the page. */
async function clickAt(page: Page, x: number, y: number) {
  const surface = (await surfaceOf(page).boundingBox())!;
  const scale = surface.width / PAGE.w;
  await page.mouse.click(surface.x + x * scale, surface.y + (PAGE.h - y) * scale);
}

/** Who is in front where the object overlaps its front neighbour, read with nothing selected (no handles in the way). */
async function inFront(page: Page, region: Box, mine: 'red' | 'blue' | 'black', theirs: 'blue' | 'black' | 'green') {
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  const counts = await colourIn(page, region);
  // Letters cover a part of the box: a box with over 5 % of its pixels black has the text in front, one with almost none
  // has it behind.
  const black = counts.black / counts.all;
  if (mine === 'black') return black > 0.05 ? 'mine' : black < 0.005 && counts[theirs] > 0.6 * counts.all ? 'theirs' : JSON.stringify(counts);
  if (theirs === 'black') return black < 0.005 && counts[mine] > 0.6 * counts.all ? 'mine' : black > 0.05 ? 'theirs' : JSON.stringify(counts);
  return counts[mine] > counts[theirs] * 4 ? 'mine' : counts[theirs] > counts[mine] * 4 ? 'theirs' : JSON.stringify(counts);
}

const KINDS: { name: string; click: { x: number; y: number }; region: Box;
  mine: 'red' | 'blue' | 'black'; theirs: 'blue' | 'black' | 'green'; type: string }[] = [
  // The path behind the image: where they overlap, red shows once it is in front.
  { name: 'a path', click: { x: 110, y: 365 }, region: { x: 195, y: 275, w: 30, h: 50 }, mine: 'red', theirs: 'blue', type: 'nativeObject' },
  // The image behind the text: the letters vanish under it once it is in front.
  { name: 'an image', click: { x: 260, y: 235 }, region: { x: 304, y: 284, w: 30, h: 26 }, mine: 'blue', theirs: 'black', type: 'imageRegion' },
  // The text behind the green path: the letters show on green once it is in front.
  { name: 'a line of text', click: { x: 352, y: 296 }, region: { x: 386, y: 284, w: 40, h: 26 }, mine: 'black', theirs: 'green', type: 'text' },
];

for (const kind of KINDS) {
  test(`Bring forward and Send backward keep ${kind.name} selected, one step each`, async ({ page }, info) => {
    const recorder = await recordToasts(page);
    await open(page, info);
    expect(await inFront(page, kind.region, kind.mine, kind.theirs), 'at the start it is behind its neighbour').toBe('theirs');
    await clickAt(page, kind.click.x, kind.click.y);
    await page.waitForTimeout(400);
    const picked = await selection(page);
    expect(picked?.type, `the click selects ${kind.name}`).toBe(kind.type);
    const past0 = await historyPast(page);
    const steps: Record<string, unknown>[] = [];
    // Forward, back, forward: each press from the order the one before left, without selecting again.
    for (const key of ['Control+BracketRight', 'Control+BracketLeft', 'Control+BracketRight']) {
      await page.keyboard.press(key);
      await settle(page);
      steps.push({ key, selection: await selection(page), steps: await historyPast(page) - past0 });
    }
    info.annotations.push({ type: 'steps', description: JSON.stringify({ picked, steps }) });
    info.annotations.push({ type: 'moves', description: JSON.stringify(await page.evaluate(() => ({
      moves: (window as any).__fernworkLayerMoves, error: (window as any).__fernworkLastLivePdfError ?? null,
    }))) });
    info.annotations.push({ type: 'toasts', description: JSON.stringify(recorder.toasts) });
    expect(steps.map(step => step.selection), `${kind.name} stays selected after each press`).toEqual(steps.map(() => picked));
    expect(steps.map(step => step.steps), 'one Undo step per press').toEqual([1, 2, 3]);
    await page.screenshot({ path: info.outputPath('forward-selected.png') });
    expect(await inFront(page, kind.region, kind.mine, kind.theirs), 'two steps forward, one back: in front').toBe('mine');
    await page.screenshot({ path: info.outputPath('forward.png') });
    await page.keyboard.press('Control+z');
    await settle(page);
    expect(await inFront(page, kind.region, kind.mine, kind.theirs), 'Undo takes the last step back').toBe('theirs');
    await page.keyboard.press('Control+y');
    await settle(page);
    expect(await inFront(page, kind.region, kind.mine, kind.theirs), 'Redo brings it forward again').toBe('mine');
    const errors = recorder.toasts.filter(toast => toast.type === 'error');
    expect(errors.map(toast => toast.text), 'no error toast').toEqual([]);
    await page.waitForTimeout(2_000);
    await page.reload();
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
    await waitIdle(page, 60_000);
    await page.waitForTimeout(1_500);
    await page.screenshot({ path: info.outputPath('after-reload.png') });
    expect(await inFront(page, kind.region, kind.mine, kind.theirs), 'after a reload it is still in front').toBe('mine');
  });
}
