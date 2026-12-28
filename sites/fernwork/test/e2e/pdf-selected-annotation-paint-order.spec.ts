// A selected drawn annotation shows its paint order as it is (selected-annotation-hides-new-paint-order). The selected
// annotation is raised in the DOM (zIndex 100000) so that its handles sit above every other object. Were its content
// raised with them, a selected shape would always look in front: Send backward (Ctrl+[) would show no change until the
// selection is dropped, and clicking a shape behind another would bring it to the front on the screen. A committed
// drawn shape is painted by the page canvas (its DOM content is hidden, only the handles show), so this holds; the test
// keeps it so. Each kind is checked by what the user sees: a green filled rectangle under a red shape of that kind, the
// colour where they overlap read from a screenshot with the selection kept, after each press, from the keyboard and the
// context menu. Green, not blue: the selection frame on the page is the selection blue (Rückmeldung 2026-12-18) and a
// line's frame runs through the overlap, so a blue rectangle could not be told from the frame. A new text box is page
// content, painted under every annotation (new-text-box-lands-behind-drawn-shapes);
// it is not part of this test.
import { test, expect, type Page, type TestInfo } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { openPdfTools, selectAllObjects, selectPdfTool, uploadPdf } from './util';
import { recordToasts, shippedDefaults, waitIdle } from './support/editor';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)) });
test.describe.configure({ timeout: 150_000 });

const RED = '#e01b1b';
const GREEN = '#1a9a3a';
type Box = { x: number; y: number; w: number; h: number };
type Pt = { x: number; y: number };

const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision ?? -1));
const surfaceOf = (page: Page) => page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-page-surface');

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

/** Red and green pixels in a box of the page (CSS px from the page's top left), as the user sees it. */
async function colours(page: Page, box: Box) {
  const surface = (await surfaceOf(page).boundingBox())!;
  const pixels = decodePng(await page.screenshot({ clip: { x: surface.x + box.x, y: surface.y + box.y, width: box.w, height: box.h } }));
  const counts = { red: 0, green: 0, all: pixels.length / 4 };
  for (let index = 0; index < pixels.length; index += 4) {
    const [r, g, b] = [pixels[index], pixels[index + 1], pixels[index + 2]];
    if (r > 170 && g < 110 && b < 110) counts.red += 1;
    else if (g > 120 && r < 110 && b < 110) counts.green += 1;
  }
  return counts;
}

async function open(page: Page, info: TestInfo) {
  const file = info.outputPath('blank.pdf');
  const doc = await PDFDocument.create();
  const sheet = doc.addPage([595, 520]);
  sheet.drawText('Paint order', { x: 400, y: 480, size: 12, font: await doc.embedFont(StandardFonts.Helvetica), color: rgb(0, 0, 0) });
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

/** Picks a colour in a native colour well (as the system picker does: input, then change). */
async function pickColour(page: Page, bar: string, label: string, value: string) {
  await page.getByLabel(bar).getByLabel(label, { exact: true }).evaluate((input: HTMLInputElement, colour) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, colour);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
}

async function setNumber(page: Page, bar: string, label: string, value: number) {
  const field = page.getByLabel(bar).locator(`input[aria-label="${label}"]`).first();
  await field.fill(String(value));
  await field.press('Enter');
}

async function stroke(page: Page, from: Pt, to: Pt, steps = 8) {
  const surface = (await surfaceOf(page).boundingBox())!;
  await page.mouse.move(surface.x + from.x, surface.y + from.y);
  await page.mouse.down();
  await page.mouse.move(surface.x + to.x, surface.y + to.y, { steps });
  await page.mouse.up();
}

async function clickAt(page: Page, at: Pt, button: 'left' | 'right' = 'left') {
  const surface = (await surfaceOf(page).boundingBox())!;
  await page.mouse.click(surface.x + at.x, surface.y + at.y, { button });
}

// The green rectangle, drawn first (behind), and where the red shape covers it.
const BACK = { from: { x: 100, y: 100 }, to: { x: 260, y: 220 }, click: { x: 120, y: 120 } };

type Kind = {
  name: string; tool: string; type: string;
  draw: (page: Page) => Promise<void>;
  /** Where the red shape covers the green one (away from both outlines and handles). */
  region: Box;
  /** A point of the red shape outside the green one. */
  click: Pt;
};

const drawClosed = (tool: 'Rect' | 'Ellipse') => async (page: Page) => {
  await selectPdfTool(page, tool);
  await pickColour(page, `${tool} options`, 'Fill color', RED);
  await pickColour(page, `${tool} options`, 'Stroke color', RED);
  await stroke(page, { x: 200, y: 160 }, { x: 360, y: 280 });
};
const drawLine = (tool: 'Arrow' | 'Draw') => async (page: Page) => {
  await selectPdfTool(page, tool);
  await pickColour(page, `${tool} options`, 'Color', RED);
  await setNumber(page, `${tool} options`, 'Stroke width', 14);
  await stroke(page, { x: 60, y: 160 }, { x: 340, y: 162 }, 20);
};

const KINDS: Kind[] = [
  { name: 'rectangle', tool: 'Rect', type: 'rect', draw: drawClosed('Rect'), region: { x: 232, y: 190, w: 20, h: 20 }, click: { x: 320, y: 250 } },
  { name: 'ellipse', tool: 'Ellipse', type: 'ellipse', draw: drawClosed('Ellipse'), region: { x: 232, y: 190, w: 20, h: 20 }, click: { x: 320, y: 250 } },
  { name: 'arrow', tool: 'Arrow', type: 'arrow', draw: drawLine('Arrow'), region: { x: 170, y: 158, w: 30, h: 5 }, click: { x: 290, y: 161 } },
  { name: 'freehand line', tool: 'Draw', type: 'draw', draw: drawLine('Draw'), region: { x: 170, y: 158, w: 30, h: 5 }, click: { x: 290, y: 161 } },
];

for (const kind of KINDS) {
  test(`a selected ${kind.name} shows its paint order while it stays selected`, async ({ page }, info) => {
    const recorder = await recordToasts(page);
    await open(page, info);
    let before = await revision(page);
    await selectPdfTool(page, 'Rect');
    await pickColour(page, 'Rect options', 'Fill color', GREEN);
    await pickColour(page, 'Rect options', 'Stroke color', GREEN);
    await setNumber(page, 'Rect options', 'Stroke width', 2);
    await stroke(page, BACK.from, BACK.to);
    await expect.poll(() => revision(page), { timeout: 20_000 }).toBeGreaterThan(before);
    before = await revision(page);
    await kind.draw(page);
    await expect.poll(() => revision(page), { timeout: 20_000 }).toBeGreaterThan(before);
    await selectAllObjects(page);
    await page.keyboard.press('Escape');
    await settle(page);
    const mine = surfaceOf(page).locator(`.oo-pdf-object.type-${kind.type}`).last();
    const click = kind.click;

    const readings: Record<string, unknown>[] = [];
    /** Which colour is in front where they overlap, as the user sees it now. */
    const read = async (step: string, expected: 'red' | 'green') => {
      await page.waitForTimeout(300);
      const counts = await colours(page, kind.region);
      const seen = counts.red > 4 * counts.green ? 'red' : counts.green > 4 * counts.red ? 'green' : 'unclear';
      const selected = await mine.evaluate(node => node.classList.contains('is-selected'));
      const zIndex = await mine.evaluate(node => getComputedStyle(node).zIndex);
      readings.push({ step, expected, seen, selected, zIndex, counts });
      await page.screenshot({ path: info.outputPath(`${readings.length.toString().padStart(2, '0')}-${step}.png`),
        clip: { ...(await surfaceOf(page).boundingBox())!, width: 420, height: 320 } });
      expect.soft(seen, `${step}: ${expected} in front where they overlap`).toBe(expected);
    };

    await read('drawn, nothing selected', 'red');
    await clickAt(page, click);
    await expect(mine).toHaveClass(/is-selected/);
    await read('red selected', 'red');
    await mine.focus().catch(() => {});
    await page.keyboard.press('Control+BracketLeft');
    await settle(page);
    await read('Ctrl+[ still selected', 'green');
    await page.keyboard.press('Escape');
    await read('Ctrl+[ after Escape', 'green');
    await clickAt(page, click);
    await expect(mine).toHaveClass(/is-selected/);
    await read('behind, red selected', 'green');
    await mine.focus().catch(() => {});
    await page.keyboard.press('Control+BracketRight');
    await settle(page);
    await read('Ctrl+] still selected', 'red');
    await page.keyboard.press('Escape');
    await read('Ctrl+] after Escape', 'red');
    // The green one selected, under the red one: the red one stays in front.
    await clickAt(page, BACK.click);
    await page.waitForTimeout(300);
    await read('green selected', 'red');
    await page.keyboard.press('Escape');
    // The context menu: Send backward on the red one.
    await clickAt(page, click, 'right');
    await page.getByRole('menu', { name: 'Object actions' }).getByRole('menuitem', { name: /^Send backward/ }).click();
    await settle(page);
    await read('menu Send backward still selected', 'green');
    await page.keyboard.press('Escape');
    await read('menu Send backward after Escape', 'green');

    info.annotations.push({ type: 'readings', description: JSON.stringify(readings) });
    console.log(`PAINT ORDER ${kind.name}: ${JSON.stringify(readings.map(r => [r.step, r.expected, r.seen, r.selected, r.zIndex]))}`);
    const errors = recorder.toasts.filter(toast => toast.type === 'error');
    expect(errors.map(toast => toast.text), 'no error toast').toEqual([]);
  });
}
