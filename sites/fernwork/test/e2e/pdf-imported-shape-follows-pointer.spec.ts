import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, PDFHexString, PDFName, PDFString, StandardFonts } from 'pdf-lib';
import { openPdfTools, selectAllObjects, uploadPdf } from './util';
import { waitIdle } from './support/editor';
import { decodePng } from '../helpers/drag-composition-pixels';

// A shape another program put into the PDF was gone while it was dragged: it was lifted off the page, but the worker drew
// its picture for text boxes only. Every kind from a foreign file is dragged here, at once (not selected before) and again
// selected, and looked at in every picture: it is never gone, never left behind once it is let go, and what follows the
// pointer leaves nothing at its old place.
const RECT = [40, 170, 140, 240] as const, WIDTH = 100, HEIGHT = 70;
const MOVE = { x: 170, y: 95 };
// Red strokes and a red middle to take hold of; `extra`: what makes the annotation that kind.
const LOOK = 'q 0.9 0.1 0.1 RG 0.9 0.1 0.1 rg 5 w 6 6 m 94 64 l S 6 64 m 94 6 l S 35 22 30 26 re f Q';
const KINDS: Record<string, { subtype: string; extra?: Record<string, unknown>; follows?: boolean; image?: boolean; grab?: { x: number; y: number }; corners?: boolean }> = {
  rectangle: { subtype: 'Square', extra: { C: [0.9, 0.1, 0.1] } },
  ellipse: { subtype: 'Circle', extra: { C: [0.9, 0.1, 0.1] } },
  line: { subtype: 'Line', extra: { L: [46, 176, 134, 234], C: [0.9, 0.1, 0.1], BS: { W: 5 } } },
  arrow: { subtype: 'Line', extra: { L: [46, 176, 134, 234], LE: ['None', 'ClosedArrow'], C: [0.9, 0.1, 0.1], BS: { W: 5 } } },
  freehand: { subtype: 'Ink', extra: { InkList: [[46, 176, 90, 205, 134, 234]], C: [0.9, 0.1, 0.1], BS: { W: 5 } } },
  // An unfilled polygon is taken at its edge; inside it is what lies below. Beside the corners and the middle of an edge,
  // whose handles change the shape once it is selected; they lie over it, so its look is read with nothing selected.
  polygon: { subtype: 'Polygon', corners: true, grab: { x: 60, y: 124 }, extra: { Vertices: [46, 176, 134, 176, 90, 234], C: [0.9, 0.1, 0.1], BS: { W: 5 } } },
  polyline: { subtype: 'PolyLine', corners: true, grab: { x: 57, y: 117 }, extra: { Vertices: [46, 176, 90, 205, 134, 234], C: [0.9, 0.1, 0.1], BS: { W: 5 } } },
  stamp: { subtype: 'Stamp', extra: { Name: 'Approved' } },
  'image stamp': { subtype: 'Stamp', image: true },
  // Its outline moves and the text stays until the release, as for every text.
  'text box': { subtype: 'FreeText', follows: false, extra: { Contents: PDFHexString.fromText('Text'), DA: PDFString.of('/Helv 12 Tf 0.9 0.1 0.1 rg') } },
};

async function fixture(file: string, kinds: string[]) {
  const document = await PDFDocument.create(), sheet = document.addPage([420, 300]), { context } = document;
  sheet.drawText('Plan', { x: 300, y: 270, size: 14, font: await document.embedFont(StandardFonts.Helvetica) });
  const png = await document.embedPng('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==');
  await png.embed();
  const annotations = kinds.map((kind, index) => {
    const { subtype, extra = {}, image } = KINDS[kind], lower = index * 85;
    const shift = (values: number[]) => values.map((value, at) => (at % 2 ? value - lower : value));
    const moved = Object.fromEntries(Object.entries(extra).map(([key, value]) => [key, ['L', 'Vertices'].includes(key) ? shift(value as number[])
      : key === 'InkList' ? (value as number[][]).map(shift) : value]));
    const appearance = context.register(context.flateStream(image ? `q ${WIDTH} 0 0 ${HEIGHT} 0 0 cm /Im Do Q` : LOOK, { Type: 'XObject', Subtype: 'Form', FormType: 1,
      BBox: [0, 0, WIDTH, HEIGHT], Resources: image ? { XObject: { Im: png.ref } } : {} }));
    return context.register(context.obj({ Type: 'Annot', Subtype: subtype, Rect: shift([...RECT]), F: 4, NM: PDFString.of(`fremd-${index}`), AP: { N: appearance }, ...moved } as any));
  });
  sheet.node.set(PDFName.of('Annots'), context.obj(annotations));
  writeFileSync(file, await document.save({ useObjectStreams: false }));
}
type Box = { x: number; y: number; width: number; height: number };
/** Red pixels of a place, in one picture of the page for several places. */
async function redAt(page: Page, places: Box[]) {
  const image = decodePng(await page.screenshot({ scale: 'css' }));
  return places.map(place => {
    let count = 0;
    for (let y = Math.round(place.y); y < place.y + place.height; y += 1) for (let x = Math.round(place.x); x < place.x + place.width; x += 1) {
      const at = (y * image.width + x) * 4;
      if (image.rgba[at] > 150 && image.rgba[at + 1] < 110 && image.rgba[at + 2] < 110) count += 1;
    }
    return count;
  });
}
async function open(page: Page, file: string, grab = { x: 90, y: 95 }) {
  await page.addInitScript(() => localStorage.setItem('oo-pdf-snap', 'off'));
  await openPdfTools(page, 'document');
  await uploadPdf(page, file);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
  await selectAllObjects(page);
  const surface = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!, zoom = surface.width / 420;
  const place = (dx = 0, dy = 0): Box => ({ x: surface.x + (RECT[0] - 6) * zoom + dx, y: surface.y + (300 - RECT[3] - 6) * zoom + dy,
    width: (WIDTH + 12) * zoom, height: (HEIGHT + 12) * zoom });
  return { place, middle: { x: surface.x + grab.x * zoom, y: surface.y + grab.y * zoom } };
}
const lifted = (page: Page) => expect.poll(() => page.evaluate(() =>
  [...document.querySelectorAll('.oo-pdf-annotation-lift-picture canvas')].some(node => getComputedStyle(node.parentElement!.parentElement!).opacity === '1')),
{ message: 'the page is drawn without the shape' }).toBe(true);

for (const [kind, { follows = true, grab, corners }] of Object.entries(KINDS)) {
  test(`${kind} from a foreign PDF: seen in every moment of a drag, and it follows the pointer`, async ({ page }, info) => {
    const file = info.outputPath('fremd.pdf');
    await fixture(file, [kind]);
    const { place, middle } = await open(page, file, grab);
    const [there] = await redAt(page, [place()]);
    expect(there, 'the shape is on the page').toBeGreaterThan(300);
    let from = { x: 0, y: 0 };
    for (const round of ['at once', 'selected']) {
      const to = round === 'at once' ? MOVE : { x: 0, y: 0 }, old = place(from.x, from.y), target = place(to.x, to.y);
      const start = { x: middle.x + from.x, y: middle.y + from.y }, end = { x: middle.x + to.x, y: middle.y + to.y };
      const seen = async (when: string) => {
        const [left, arrived] = await redAt(page, [old, target]);
        expect(left + arrived, `${round}, ${when}: the shape is not gone (${left} at its old place, ${arrived} at the new one)`).toBeGreaterThan(there * 0.7);
        return { left, arrived };
      };
      if (corners && round === 'selected') {
        await page.mouse.click(start.x, start.y);
        await expect(page.locator('.oo-pdf-measure-item.is-selected')).toHaveCount(1);
        await page.waitForTimeout(600); // the press that follows is no double click
      }
      await page.mouse.move(start.x, start.y);
      await page.mouse.down();
      await page.mouse.move(end.x, end.y, { steps: 6 });
      for (const when of ['held 1', 'held 2', 'held 3']) await seen(when);
      if (follows) {
        await lifted(page);
        const { left, arrived } = await seen('held, page drawn without it');
        await page.screenshot({ path: info.outputPath(`${round.replace(' ', '-')}-gehalten.png`) });
        expect(left, `${round}: nothing at the old place`).toBeLessThan(there * 0.05);
        expect(arrived, `${round}: it is at the pointer`).toBeGreaterThan(there * 0.7);
      }
      await page.mouse.up();
      for (const when of ['let go 1', 'let go 2', 'let go 3']) await seen(when);
      await waitIdle(page);
      await expect(page.locator('.oo-pdf-annotation-lift-picture')).toHaveCount(0);
      if (corners) {
        await page.mouse.click(place().x - 8, place().y - 20);
        await expect(page.locator('.oo-pdf-measure-item.is-selected')).toHaveCount(0);
      }
      const { left, arrived } = await seen('written');
      expect(left, `${round}: nothing left behind`).toBeLessThan(there * 0.05);
      expect(arrived, `${round}: it keeps the look its program gave it`).toBeGreaterThan(there * 0.9);
      from = to;
    }
    await page.screenshot({ path: info.outputPath('danach.png') });
  });
}

test('several foreign shapes together: none is gone while they move', async ({ page }, info) => {
  const file = info.outputPath('fremd-mehrere.pdf');
  await fixture(file, ['rectangle', 'ellipse', 'freehand']);
  const { middle, place } = await open(page, file);
  const zoom = place().height / (HEIGHT + 12), rows = [0, 1, 2].map(index => index * 85 * zoom);
  const before = await redAt(page, rows.map(dy => place(0, dy)));
  // A frame drawn around the three.
  const first = place(), last = place(0, rows[2]);
  await page.mouse.move(first.x - 12, first.y - 8);
  await page.mouse.down();
  await page.mouse.move(last.x + last.width + 20, last.y + last.height - 2, { steps: 6 });
  await page.mouse.up();
  await expect(page.locator('.oo-pdf-multi-selection')).toBeVisible();
  await expect(page.locator('.oo-pdf-object.is-selected')).toHaveCount(3);
  await page.mouse.move(middle.x, middle.y);
  await page.mouse.down();
  await page.mouse.move(middle.x + 180, middle.y + 8, { steps: 8 });
  const check = async (when: string) => {
    const [left, arrived] = [await redAt(page, rows.map(dy => place(0, dy))), await redAt(page, rows.map(dy => place(180, dy + 8)))];
    before.forEach((count, index) => expect(left[index] + arrived[index], `${when}, shape ${index + 1}`).toBeGreaterThan(count * 0.7));
    return { left, arrived };
  };
  await check('held');
  await lifted(page);
  const held = await check('held, page drawn without them');
  await page.screenshot({ path: info.outputPath('mehrere-gehalten.png') });
  before.forEach((count, index) => {
    expect(held.left[index], `shape ${index + 1}: nothing at the old place`).toBeLessThan(count * 0.05);
    expect(held.arrived[index], `shape ${index + 1}: at the pointer`).toBeGreaterThan(count * 0.7);
  });
  await page.mouse.up();
  await check('let go');
  await waitIdle(page);
  const { left, arrived } = await check('written');
  await page.screenshot({ path: info.outputPath('mehrere-danach.png') });
  before.forEach((count, index) => {
    expect(left[index]).toBeLessThan(count * 0.05);
    expect(arrived[index], `shape ${index + 1} keeps the look its program gave it`).toBeGreaterThan(count * 0.9);
  });
});
