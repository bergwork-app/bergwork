// A click takes what is seen at that point: an object that lies hidden behind an opaque picture or an opaque area is not
// taken, although it is the smaller one. It stays reachable by Alt+click and the stack list. What shows through (a
// marker's area, the clear part of a picture) and the invisible text of a scan stay one click away.
import { expect, test, type Page } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { deflateSync } from 'node:zlib';
import { PDFDocument, StandardFonts, TextRenderingMode, rgb, setTextRenderingMode } from 'pdf-lib';
import { shippedDefaults } from './support/editor';
import { PAGE_H, PAGE_W, openEveryday, settle, toScreen } from './support/everyday';
import { openRealPdf } from './real-pdf-util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)) });
test.setTimeout(180_000);

type Box = { x: number; y: number; width: number; height: number };
// Page points, bottom left origin.
const PHOTO: Box = { x: 60, y: 600, width: 200, height: 160 };
const BEHIND_PHOTO: Box = { x: 120, y: 650, width: 60, height: 50 };
const PANEL: Box = { x: 320, y: 600, width: 200, height: 160 };
const BEHIND_PANEL: Box = { x: 380, y: 650, width: 60, height: 50 };
const LOGO: Box = { x: 60, y: 400, width: 200, height: 120 };
const BEHIND_CLEAR: Box = { x: 80, y: 430, width: 50, height: 50 };
const BEHIND_SOLID: Box = { x: 190, y: 430, width: 50, height: 50 };
const MARKER: Box = { x: 320, y: 400, width: 200, height: 120 };
const UNDER_MARKER: Box = { x: 380, y: 430, width: 60, height: 50 };
const SCAN: Box = { x: 60, y: 200, width: 200, height: 120 };
const middle = (box: Box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });

/** A PNG of one colour; `alpha(x)` per column (0..1 across), null: without an alpha channel. */
function png(width: number, height: number, colour: number[], alpha: ((x: number) => number) | null) {
  const channels = alpha ? 4 : 3;
  const raw = Buffer.alloc(height * (1 + width * channels));
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const at = y * (1 + width * channels) + 1 + x * channels;
      raw.set(colour, at);
      if (alpha) raw[at + 3] = alpha((x + 0.5) / width);
    }
  }
  const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (bytes: Buffer) => { let c = 0xffffffff; for (const byte of bytes) c = table[(c ^ byte) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (name: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(name, 'latin1'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head.set([8, alpha ? 6 : 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** `dense`: with as many lines as a plan has, and one line that runs behind the logo from side to side. */
async function writeFixture(file: string, dense = false) {
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([PAGE_W, PAGE_H]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const photo = await pdf.embedPng(png(80, 64, [60, 90, 140], null));
  const logo = await pdf.embedPng(png(80, 48, [170, 60, 40], x => (x < 0.5 ? 0 : 255)));
  const grey = rgb(0.4, 0.4, 0.4);
  sheet.drawRectangle({ ...BEHIND_PHOTO, color: grey });
  sheet.drawImage(photo, PHOTO);
  sheet.drawRectangle({ ...BEHIND_PANEL, color: grey });
  sheet.drawRectangle({ ...PANEL, color: rgb(0.2, 0.5, 0.35) });
  sheet.drawRectangle({ ...BEHIND_CLEAR, color: grey });
  sheet.drawRectangle({ ...BEHIND_SOLID, color: grey });
  if (dense) {
    for (let at = 0; at < 1700; at += 1) sheet.drawLine({ start: { x: 4 + (at % 100) * 3, y: 4 + Math.floor(at / 100) * 1.2 }, end: { x: 6 + (at % 100) * 3, y: 4 + Math.floor(at / 100) * 1.2 }, thickness: 0.2 });
    const y = LOGO.y + LOGO.height * 0.3;
    sheet.drawLine({ start: { x: LOGO.x - 20, y }, end: { x: LOGO.x + LOGO.width + 20, y }, thickness: 1 });
  }
  sheet.drawImage(logo, LOGO);
  // A line over the picture, all the way across.
  if (dense) sheet.drawLine({ start: { x: LOGO.x - 30, y: LOGO.y + LOGO.height * 0.85 }, end: { x: LOGO.x + LOGO.width + 30, y: LOGO.y + LOGO.height * 0.85 }, thickness: 1 });
  sheet.drawRectangle({ ...UNDER_MARKER, color: grey });
  sheet.drawRectangle({ ...MARKER, color: rgb(1, 0.9, 0.1), opacity: 0.4 });
  sheet.pushOperators(setTextRenderingMode(TextRenderingMode.Invisible));
  sheet.drawText('Words of the scan', { x: SCAN.x + 20, y: SCAN.y + 55, size: 16, font });
  sheet.pushOperators(setTextRenderingMode(TextRenderingMode.Fill));
  sheet.drawImage(photo, SCAN);
  writeFileSync(file, await pdf.save({ useObjectStreams: false }));
}

/** The selected object: its kind and its box in page points (null: nothing). */
function selected(page: Page) {
  return page.evaluate(([width]) => {
    const nodes = [...document.querySelectorAll('.oo-pdf-sheet [data-selection-key].is-selected')];
    if (!nodes.length) return null;
    const node = nodes[0], sheet = node.closest('.oo-pdf-sheet')!.getBoundingClientRect(), box = node.getBoundingClientRect();
    const kind = node.classList.contains('oo-pdf-imagebox') ? 'image' : node.classList.contains('oo-pdf-textbox') ? 'text' : 'area';
    return `${nodes.length} ${kind} ${Math.round(box.width / sheet.width * width)}`;
  }, [PAGE_W]);
}

async function open(page: Page, file: string, pictures = 3) {
  await openEveryday(page, 'office-report');
  await openRealPdf(page, file);
  await expect(page.locator('.oo-pdf-sheet .oo-pdf-imagebox')).toHaveCount(pictures, { timeout: 30_000 });
  await settle(page);
}

async function click(page: Page, point: { x: number; y: number }, alt = false) {
  await page.keyboard.press('Escape');
  await expect.poll(() => selected(page)).toBeNull();
  const at = await toScreen(page, point.x, point.y);
  // A hand arrives before it presses.
  await page.mouse.move(at.x - 6, at.y - 4, { steps: 3 });
  await page.mouse.move(at.x, at.y, { steps: 3 });
  await page.waitForTimeout(400);
  if (alt) await page.keyboard.down('Alt');
  await page.mouse.click(at.x, at.y);
  if (alt) await page.keyboard.up('Alt');
}

/** The boxes of the page's areas and pictures, page points from the top left. */
const boxes = (page: Page, selector: string) => page.locator(`.oo-pdf-sheet ${selector}`).evaluateAll((nodes, width) => nodes.map(node => {
  const sheet = node.closest('.oo-pdf-sheet')!.getBoundingClientRect(), box = node.getBoundingClientRect(), scale = width / sheet.width;
  return { x: Math.round((box.x - sheet.x) * scale), y: Math.round((box.y - sheet.y) * scale) };
}).sort((a, b) => a.x - b.x || a.y - b.y), PAGE_W);
async function drag(page: Page, from: { x: number; y: number }, dx: number, dy: number) {
  const start = await toScreen(page, from.x, from.y), end = await toScreen(page, from.x + dx, from.y - dy);
  await page.mouse.move(start.x, start.y, { steps: 3 });
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 12 });
  await page.mouse.up();
}

test('a click on a photo takes the photo, not the area hidden behind it', { tag: '@critical' }, async ({ page }, info) => {
  const file = info.outputPath('what-you-see.pdf');
  await writeFixture(file);
  await open(page, file);
  await click(page, middle(BEHIND_PHOTO));
  await expect.poll(() => selected(page)).toBe('1 image 200');

  await test.step('Alt+click still goes down to the hidden area', async () => {
    const at = await toScreen(page, middle(BEHIND_PHOTO).x, middle(BEHIND_PHOTO).y);
    await page.keyboard.down('Alt');
    await page.mouse.click(at.x, at.y);
    await page.keyboard.up('Alt');
    await expect.poll(() => selected(page)).toBe('1 area 60');
  });

  await test.step('selected, the hidden area is what a drag moves', async () => {
    const pictures = await boxes(page, '.oo-pdf-imagebox');
    const before = (await boxes(page, '[data-selection-key].is-selected'))[0];
    await page.waitForTimeout(500);
    await drag(page, middle(BEHIND_PHOTO), 40, 90);
    await expect.poll(async () => { const now = (await boxes(page, '[data-selection-key].is-selected'))[0];
      return now && [Math.abs(now.x - before.x - 40) <= 2, Math.abs(now.y - before.y - 90) <= 2]; }).toEqual([true, true]);
    await settle(page);
    expect(await boxes(page, '.oo-pdf-imagebox')).toEqual(pictures);
  });
});

test('a click on an opaque area takes that area, not the smaller one hidden behind it', async ({ page }, info) => {
  const file = info.outputPath('what-you-see.pdf');
  await writeFixture(file);
  await open(page, file);
  await click(page, middle(BEHIND_PANEL));
  await expect.poll(() => selected(page)).toBe('1 area 200');
});

test('what shows through stays one click away: clear part of a picture, marker, words of a scan', async ({ page }, info) => {
  const file = info.outputPath('what-you-see.pdf');
  await writeFixture(file);
  await open(page, file);
  await click(page, middle(BEHIND_CLEAR));
  await expect.poll(() => selected(page), { message: 'the clear half of the picture' }).toBe('1 area 50');
  await click(page, middle(BEHIND_SOLID));
  await expect.poll(() => selected(page), { message: 'the solid half of the picture' }).toBe('1 image 200');
  await click(page, middle(UNDER_MARKER));
  await expect.poll(() => selected(page), { message: 'the area under the marker' }).toBe('1 area 60');
  await click(page, { x: SCAN.x + 60, y: SCAN.y + 60 });
  await expect.poll(async () => (await selected(page))?.slice(0, 6), { message: 'the invisible words of the scan' }).toBe('1 text');
});

test('on a page as dense as a plan a line that runs behind a sign is not taken through it', async ({ page }, info) => {
  const file = info.outputPath('dense.pdf');
  await writeFixture(file, true);
  await open(page, file);
  // The clear parts of the pictures are looked up while the page is idle.
  await page.waitForTimeout(2500);
  const y = LOGO.y + LOGO.height * 0.3;
  await click(page, { x: LOGO.x + LOGO.width * 0.75, y });
  await expect.poll(() => selected(page), { message: 'the solid half hides the line' }).toBe('1 image 200');
  await click(page, { x: LOGO.x + 6, y });
  await expect.poll(() => selected(page), { message: 'through the clear half the line is seen' }).toMatch(/^1 area 24\d$/);
  await click(page, { x: LOGO.x + LOGO.width * 0.75, y: LOGO.y + LOGO.height * 0.85 });
  await expect.poll(() => selected(page), { message: 'a line that lies over the picture is still taken' }).toMatch(/^1 area 26\d$/);
});

test('a photo written as strips is taken and moved as one', async ({ page }, info) => {
  const file = info.outputPath('strips.pdf');
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([PAGE_W, PAGE_H]);
  const strip = await pdf.embedPng(png(20, 90, [60, 90, 140], null));
  for (let index = 0; index < 4; index += 1) {
    sheet.drawRectangle({ x: 100 + index * 60, y: 450, width: 60, height: 300, color: rgb(0.4, 0.4, 0.4) });
    sheet.drawImage(strip, { x: 100 + index * 60 - 1, y: 449, width: 62, height: 302 });
  }
  writeFileSync(file, await pdf.save({ useObjectStreams: false }));
  await open(page, file, 4);
  const before = await boxes(page, '.oo-pdf-imagebox');
  await click(page, { x: 190, y: 600 });
  await expect.poll(async () => (await selected(page))?.slice(0, 7)).toBe('4 image');
  await page.waitForTimeout(500);
  await drag(page, { x: 190, y: 600 }, 50, 80);
  await expect.poll(async () => (await boxes(page, '.oo-pdf-imagebox')).every((box, index) =>
    Math.abs(box.x - before[index].x - 50) <= 2 && Math.abs(box.y - before[index].y - 80) <= 2)).toBe(true);
});

/** A photo inside a form of the file, with an area hidden behind it; `whole`: the form fills the page. */
async function nestedPhoto(file: string, whole: boolean) {
  const inner = await PDFDocument.create();
  const stamp = inner.addPage([PAGE_W, PAGE_H]);
  stamp.drawImage(await inner.embedJpg(readFileSync(resolve('test/fixtures/smoke/photo.jpg'))), PHOTO);
  if (whole) stamp.drawRectangle({ x: 6, y: 6, width: PAGE_W - 12, height: PAGE_H - 12, borderColor: rgb(0.4, 0.4, 0.4), borderWidth: 1 });
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([PAGE_W, PAGE_H]);
  const [form] = await pdf.embedPdf(await inner.save());
  sheet.drawRectangle({ ...BEHIND_PHOTO, color: rgb(0.4, 0.4, 0.4) });
  sheet.drawPage(form, { x: 0, y: 0, width: PAGE_W, height: PAGE_H });
  writeFileSync(file, await pdf.save({ useObjectStreams: false }));
}
const NOT_ALONE = "This image is part of a group in the file and can't be moved on its own yet.";

test('a photo that is a group of the file: a click takes the group, not the area behind it', async ({ page }, info) => {
  const file = info.outputPath('group.pdf');
  await nestedPhoto(file, false);
  await open(page, file, 0);
  await click(page, middle(PHOTO));
  await expect.poll(() => selected(page)).toBe('1 area 200');
  await expect(page.getByText(NOT_ALONE)).toHaveCount(0);
});

test('a photo in a group as large as the page: a click takes nothing behind it and says why', async ({ page }, info) => {
  const file = info.outputPath('nested.pdf');
  await nestedPhoto(file, true);
  await open(page, file, 0);
  await click(page, middle(PHOTO));
  await expect(page.getByText(NOT_ALONE)).toBeVisible();
  expect(await selected(page)).toBeNull();
});
