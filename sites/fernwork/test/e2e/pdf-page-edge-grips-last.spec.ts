// Grips at the page edge, the last part (page-edge-grips-last), as the user meets them: shipped defaults, real mouse or
// touch. Every grip shown is whole on the page, no grip touches another:
// 1. While a move is held, the grips follow the object: half over the edge (the page still clips) they move in (a grip
//    was cut off until release), held far beside the page it waits at its grab area (PDF-A12: as the release puts
//    it), back on the page they are at their corners (they stayed moved in), and a small object's far corners go
//    and come back during the gesture (the set was
//    React's, read once). Mouse and touch.
// 2. Left and bottom edges, a turned page, and the grips of a PDF image and a PDF path (until now only the unit test).
// 3. A freehand stroke (Draw) past the edge stops at it, like a drawn shape; a PDF line's end moved past the edge keeps
//    its grip whole on the page and grabbable, like an arrow's end.
import { test, expect, type CDPSession, type Locator, type Page, type TestInfo } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';
import { openPdfTools, selectAllObjects, selectPdfTool, uploadPdf } from './util';
import { solidPng } from './geo-helpers';
import { shippedDefaults } from './support/editor';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)) });
test.describe.configure({ timeout: 120_000 });

const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision ?? -1));

type Setup = { turned?: boolean, objects?: boolean };

/** A page that fits the viewport whole (595 × 520), upright or turned by 90°; with `objects` a PDF image hanging over
 * the right edge, a PDF rectangle over the bottom edge and a PDF line in the right half. */
async function open(page: Page, info: TestInfo, { turned = false, objects = false }: Setup = {}) {
  const file = info.outputPath('edge.pdf');
  const doc = await PDFDocument.create();
  const sheet = turned ? doc.addPage([520, 595]) : doc.addPage([595, 520]);
  if (turned) sheet.setRotation(degrees(90));
  sheet.drawText('A line on the page', { x: 60, y: turned ? 60 : 470, size: 14,
    font: await doc.embedFont(StandardFonts.Helvetica), color: rgb(0, 0, 0) });
  if (objects) {
    sheet.drawImage(await doc.embedPng(solidPng([200, 70, 40], 64)), { x: 530, y: 330, width: 110, height: 80 });
    sheet.drawRectangle({ x: 90, y: -30, width: 110, height: 80, color: rgb(0.2, 0.45, 0.85) });
    sheet.drawLine({ start: { x: 380, y: 200 }, end: { x: 500, y: 200 }, thickness: 3, color: rgb(0.1, 0.5, 0.2) });
  }
  writeFileSync(file, await doc.save({ useObjectStreams: false }));
  await page.setViewportSize({ width: 1400, height: 1000 });
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document', { realRotateHandle: true });
  await uploadPdf(page, file);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  const surface = page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-page-surface');
  await expect(surface.locator('canvas.oo-pdf-page-canvas')).toHaveAttribute('data-render-revision', '0', { timeout: 30_000 });
  const box = (await surface.boundingBox())!;
  expect(box.y + box.height, 'the whole page is in the viewport').toBeLessThan(995);
  return surface;
}

type Box = { x: number, y: number, width: number, height: number };
type Point = { x: number, y: number };
type Grip = { name: string, box: Box, centre: Point, surface: Box, grabbable: string };

/** The grips a user sees on the object (resize, arrow and line ends, the rotate handle where it shows), viewport px. */
async function grips(object: Locator): Promise<Grip[]> {
  return object.evaluate((node) => {
    const surface = node.closest('.oo-pdf-page-surface')!.getBoundingClientRect();
    return [...node.children].filter(grip => grip.matches('.oo-pdf-resize, .oo-pdf-arrow-endpoint, .oo-pdf-rotate-handle'))
      .filter(grip => {
        const style = getComputedStyle(grip);
        const r = grip.getBoundingClientRect();
        return style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) > 0 &&
          style.pointerEvents !== 'none' && r.width > 0 && r.height > 0;
      })
      .map(grip => {
        const r = grip.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        const name = grip.getAttribute('aria-label') || grip.className.toString().trim();
        return {
          name,
          box: { x: r.left, y: r.top, width: r.width, height: r.height },
          centre: { x: r.left + r.width / 2, y: r.top + r.height / 2 },
          surface: { x: surface.left, y: surface.top, width: surface.width, height: surface.height },
          grabbable: !hit ? 'nothing' : hit === grip || grip.contains(hit) ? 'itself' : (hit.className?.toString?.() || hit.tagName),
        };
      });
  });
}

const inside = (inner: Box, outer: Box, slack = 0.5) => inner.x >= outer.x - slack && inner.y >= outer.y - slack &&
  inner.x + inner.width <= outer.x + outer.width + slack && inner.y + inner.height <= outer.y + outer.height + slack;
const overlap = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const resizeGrips = (list: Grip[]) => list.filter(grip => grip.name.startsWith('oo-pdf-resize'));
const corner = (grip: Grip) => grip.name.split(' ')[1];

function expectGripsApartOnPage(list: Grip[], what: string, { grabbable = true } = {}) {
  for (const grip of list) {
    expect(inside(grip.box, grip.surface), `${what}: ${grip.name} whole on the page ${JSON.stringify(grip.box)}`).toBe(true);
    if (grabbable) expect(grip.grabbable, `${what}: what the pointer meets at the centre of ${grip.name}`).toBe('itself');
  }
  for (let i = 0; i < list.length; i += 1) {
    for (let j = i + 1; j < list.length; j += 1) {
      expect(overlap(list[i].box, list[j].box), `${what}: ${list[i].name} and ${list[j].name} apart`).toBe(false);
    }
  }
}

/** Distance of each named corner grip's centre from its corner of `frame`. */
function cornerDistances(list: Grip[], frame: Box) {
  const at = { nw: [0, 0], ne: [1, 0], se: [1, 1], sw: [0, 1] } as Record<string, [number, number]>;
  return Object.fromEntries(resizeGrips(list).filter(grip => at[corner(grip)]).map(grip => {
    const [fx, fy] = at[corner(grip)];
    return [corner(grip), Math.hypot(grip.centre.x - (frame.x + fx * frame.width), grip.centre.y - (frame.y + fy * frame.height))];
  }));
}

async function shoot(page: Page, info: TestInfo, name: string, around: Box, pad = 60) {
  await page.screenshot({ path: info.outputPath(name), clip: { x: around.x - pad, y: around.y - pad,
    width: around.width + 2 * pad, height: around.height + 2 * pad } });
}

/** A rectangle drawn with the Rect tool from `from` by `size` px (or to `to`), selected. */
async function drawRect(page: Page, surface: Locator, from: Point, to: Point) {
  await selectPdfTool(page, 'Rect');
  const before = await revision(page);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 10 });
  await page.mouse.up();
  await expect.poll(() => revision(page), { timeout: 20_000 }).toBeGreaterThan(before);
  const rect = surface.locator('.oo-pdf-object.type-rect').last();
  await expect(rect).toHaveClass(/is-selected/);
  await page.waitForTimeout(300);
  return rect;
}

type Pointer = { down(at: Point): Promise<void>, move(to: Point): Promise<void>, up(): Promise<void> };

/** Moves hold Ctrl (free move, no snapping), so the box lands where the test puts it. */
function mousePointer(page: Page): Pointer {
  return {
    async down(at) { await page.mouse.move(at.x, at.y, { steps: 3 }); await page.mouse.down(); },
    async move(to) {
      await page.keyboard.down('Alt');
      await page.mouse.move(to.x, to.y, { steps: 12 });
      await page.keyboard.up('Alt');
    },
    async up() { await page.mouse.up(); },
  };
}

function touchPointer(client: CDPSession): Pointer {
  let last: Point = { x: 0, y: 0 };
  return {
    async down(at) {
      last = at;
      await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...at, id: 1 }] });
    },
    async move(to) {
      const from = last;
      for (let step = 1; step <= 12; step += 1) {
        await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ id: 1,
          x: from.x + (to.x - from.x) * step / 12, y: from.y + (to.y - from.y) * step / 12 }] });
      }
      last = to;
    },
    async up() { await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); },
  };
}

/**
 * The edge values per gesture: a rectangle of `size` px, moved (held) half over the right edge, far beside the page
 * (where it waits at its grab area, half of it on the page, as the release puts it: PDF-A12), back into the page;
 * released far beside the page, then pressed again and moved (held) back into the page. Held half over the edge
 * every grip shown is whole on the page and the near corners are at their corners; held back on the page every
 * corner grip is at its corner, the four equally far.
 */
async function edgeValuesPerGesture(page: Page, info: TestInfo, pointer: Pointer, size: number, tag: string) {
  const surface = await open(page, info);
  const sheet = (await surface.boundingBox())!;
  const start = { x: sheet.x + sheet.width - 200, y: sheet.y + 240 };
  const rect = await drawRect(page, surface, start, { x: start.x + size, y: start.y + size });
  const frame0 = (await rect.boundingBox())!;
  const middle = { x: frame0.x + frame0.width / 2, y: frame0.y + frame0.height / 2 };
  const far = { x: middle.x + 320, y: middle.y };
  // The box's middle on the page edge: half of it over the edge, the page still clips.
  const overEdge = { x: sheet.x + sheet.width, y: middle.y };

  const heldAtEdge = async (shot: string) => {
    await page.waitForTimeout(150);
    const frame = (await rect.boundingBox())!;
    expect(frame.x + frame.width, `${shot}: the rectangle hangs past the edge while held`).toBeGreaterThan(sheet.x + sheet.width + 4);
    expect(frame.x, `${shot}: part of it is still on the page`).toBeLessThan(sheet.x + sheet.width - 4);
    await shoot(page, info, `${tag}-${shot}.png`, { x: sheet.x + sheet.width - 60, y: frame.y, width: 80, height: frame.height });
    const list = resizeGrips(await grips(rect));
    expectGripsApartOnPage(list, shot, { grabbable: false });
    const distances = cornerDistances(list, frame);
    for (const name of ['nw', 'sw']) {
      expect(distances[name], `${shot}: ${name} shows at its corner (${JSON.stringify(distances)})`).toBeLessThan(8);
    }
  };
  const heldOnPage = async (shot: string, beside = false) => {
    await page.waitForTimeout(150);
    const frame = (await rect.boundingBox())!;
    if (beside) expect(frame.x, `${shot}: the rectangle is wholly beside the page while held`).toBeGreaterThan(sheet.x + sheet.width);
    else expect(frame.x + frame.width, `${shot}: the rectangle is on the page while held`).toBeLessThan(sheet.x + sheet.width - 20);
    await shoot(page, info, `${tag}-${shot}.png`, frame);
    const list = resizeGrips(await grips(rect));
    // Beside the page nothing clips: the grips stand by the rectangle, off the page like it.
    if (!beside) expectGripsApartOnPage(list, shot, { grabbable: false });
    const distances = cornerDistances(list, frame);
    expect(Object.keys(distances).sort(), `${shot}: the four corner grips show`).toEqual(['ne', 'nw', 'se', 'sw']);
    const values = Object.values(distances);
    expect(Math.max(...values) - Math.min(...values), `${shot}: each corner grip at its corner (${JSON.stringify(distances)})`)
      .toBeLessThan(1.5);
  };

  // First gesture: from the middle of the page half over the edge, beside the page and back, held.
  const moved = await revision(page);
  await pointer.down(middle);
  await pointer.move(overEdge);
  await heldAtEdge('1-held-over-edge');
  await pointer.move(far);
  await heldAtEdge('2-held-at-grab-area');
  const heldFar = (await rect.boundingBox())!;
  await pointer.move({ x: middle.x - 80, y: middle.y });
  await heldOnPage('3-held-back');
  // Released at the edge.
  await pointer.move(far);
  await pointer.up();
  await expect.poll(() => revision(page), { timeout: 20_000 }).toBeGreaterThan(moved);
  await expect(rect).toHaveClass(/is-selected/);
  await page.waitForTimeout(400);
  const atEdge = (await rect.boundingBox())!;
  expect(Math.abs(atEdge.x - heldFar.x), 'released where it was held far beside the page').toBeLessThan(1.5);
  await shoot(page, info, `${tag}-4-released-at-edge.png`, { x: sheet.x + sheet.width - 60, y: atEdge.y, width: 80, height: atEdge.height });
  expectGripsApartOnPage(resizeGrips(await grips(rect)), 'released at the edge');

  // Second gesture: pressed on the part on the page, moved back into the page, held.
  const onPageLeft = atEdge.x;
  const onPageRight = sheet.x + sheet.width;
  const press = { x: (onPageLeft + onPageRight) / 2, y: atEdge.y + atEdge.height / 2 };
  await pointer.down(press);
  await pointer.move({ x: press.x - 220, y: press.y });
  await heldOnPage('5-held-back-from-edge');
  await pointer.up();
  await expect.poll(() => revision(page), { timeout: 20_000 }).toBeGreaterThan(moved + 1);
}

test('edge values per gesture with a mouse: a small rectangle held at the edge and back keeps its grips at its corners', async ({ page }, info) => {
  await edgeValuesPerGesture(page, info, mousePointer(page), 20, 'mouse');
});

test.describe('with touch', () => {
  test.use({ hasTouch: true });

  test('edge values per gesture: a rectangle held at the edge and back keeps its grips at its corners', async ({ page }, info) => {
    await page.setViewportSize({ width: 1400, height: 1000 });
    const client = await page.context().newCDPSession(page);
    await edgeValuesPerGesture(page, info, touchPointer(client), 48, 'touch');
  });
});

/** A rectangle drawn past an edge stops at it; a small one moved as far past it as it goes keeps its near grips. */
async function edgeOf(page: Page, info: TestInfo, surface: Locator, edge: 'left' | 'bottom' | 'right', tag: string) {
  const sheet = (await surface.boundingBox())!;
  const surfaceBox = sheet;
  const inner = edge === 'left' ? { x: sheet.x + 120, y: sheet.y + 120 }
    : edge === 'bottom' ? { x: sheet.x + 300, y: sheet.y + sheet.height - 100 }
      : { x: sheet.x + sheet.width - 120, y: sheet.y + 120 };
  const past = edge === 'left' ? { x: sheet.x - 150, y: inner.y + 80 }
    : edge === 'bottom' ? { x: inner.x + 80, y: sheet.y + sheet.height + 150 }
      : { x: sheet.x + sheet.width + 150, y: inner.y + 80 };
  const drawn = await drawRect(page, surface, inner, past);
  const frame = (await drawn.boundingBox())!;
  await shoot(page, info, `${tag}-drawn-${edge}.png`, frame);
  expect(inside(frame, surfaceBox, 1.5), `drawn past the ${edge} edge, the rectangle stays on the page: ${JSON.stringify(frame)}`).toBe(true);
  const list = resizeGrips(await grips(drawn));
  expect(list.length, `drawn past the ${edge} edge: the four corner grips`).toBeGreaterThanOrEqual(4);
  expectGripsApartOnPage(list, `drawn past the ${edge} edge`);
  for (const [name, distance] of Object.entries(cornerDistances(list, frame))) {
    expect(distance, `drawn past the ${edge} edge: ${name} at its corner`).toBeLessThan(8);
  }

  const from = edge === 'left' ? { x: sheet.x + 160, y: sheet.y + 300 }
    : edge === 'bottom' ? { x: sheet.x + 160, y: sheet.y + sheet.height - 160 }
      : { x: sheet.x + sheet.width - 160, y: sheet.y + 300 };
  const small = await drawRect(page, surface, from, { x: from.x + 20, y: from.y + 20 });
  const start = (await small.boundingBox())!;
  const moved = await revision(page);
  const grab = { x: start.x + 10, y: start.y + 10 };
  const shift = edge === 'left' ? { x: -320, y: 0 } : edge === 'bottom' ? { x: 0, y: 320 } : { x: 320, y: 0 };
  await page.mouse.move(grab.x, grab.y, { steps: 3 });
  await page.mouse.down();
  await page.mouse.move(grab.x + shift.x, grab.y + shift.y, { steps: 12 });
  await page.mouse.up();
  await expect.poll(() => revision(page), { timeout: 20_000 }).toBeGreaterThan(moved);
  await page.waitForTimeout(400);
  const after = (await small.boundingBox())!;
  await shoot(page, info, `${tag}-moved-${edge}.png`, after);
  expect(inside(after, surfaceBox), `the small rectangle hangs past the ${edge} edge (free move)`).toBe(false);
  const near = edge === 'left' ? ['ne', 'se'] : edge === 'bottom' ? ['nw', 'ne'] : ['nw', 'sw'];
  const smallGrips = resizeGrips(await grips(small));
  expectGripsApartOnPage(smallGrips, `moved past the ${edge} edge`);
  const distances = cornerDistances(smallGrips, after);
  for (const name of near) {
    expect(distances[name], `moved past the ${edge} edge: ${name} at its corner (${JSON.stringify(distances)})`).toBeLessThan(8);
  }
}

test('the left and bottom edges: a rectangle drawn past them stops at them, a small one moved past keeps its near grips', async ({ page }, info) => {
  const surface = await open(page, info);
  await edgeOf(page, info, surface, 'left', 'upright');
  await edgeOf(page, info, surface, 'bottom', 'upright');
});

test('a turned page: a rectangle drawn past the right and bottom edges stops at them, a small one moved past keeps its near grips', async ({ page }, info) => {
  const surface = await open(page, info, { turned: true });
  const sheet = (await surface.boundingBox())!;
  expect(sheet.width, 'the turned page is shown landscape').toBeGreaterThan(sheet.height);
  await edgeOf(page, info, surface, 'right', 'turned');
  await edgeOf(page, info, surface, 'bottom', 'turned');
});

test('a PDF image over the right edge and a PDF rectangle over the bottom edge: their grips are whole on the page and grabbable', async ({ page }, info) => {
  const surface = await open(page, info, { objects: true });
  await selectAllObjects(page);
  const sheet = (await surface.boundingBox())!;
  const image = surface.locator('.oo-pdf-imagebox').first();
  const paths = surface.locator('.oo-pdf-native-object[data-object-type="path"]');
  await expect(paths).toHaveCount(2);
  // The rectangle is the path that hangs over the bottom edge (the other one is the line).
  const bottoms = await paths.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().bottom));
  const path = paths.nth(bottoms[0] > bottoms[1] ? 0 : 1);
  for (const [what, object, near] of [
    ['a PDF image over the right edge', image, ['nw', 'sw']],
    ['a PDF rectangle over the bottom edge', path, ['nw', 'ne']],
  ] as const) {
    const box = (await object.boundingBox())!;
    expect(inside(box, sheet), `${what} hangs over the page edge`).toBe(false);
    const visible = { x: Math.max(box.x, sheet.x), y: Math.max(box.y, sheet.y),
      right: Math.min(box.x + box.width, sheet.x + sheet.width), bottom: Math.min(box.y + box.height, sheet.y + sheet.height) };
    await page.mouse.click((visible.x + visible.right) / 2, (visible.y + visible.bottom) / 2);
    await expect(object).toHaveClass(/is-selected/);
    await page.waitForTimeout(300);
    await shoot(page, info, `object-${what.split(' ').slice(1, 3).join('-')}.png`, box);
    const list = resizeGrips(await grips(object));
    expectGripsApartOnPage(list, what);
    const distances = cornerDistances(list, box);
    for (const name of near) expect(distances[name], `${what}: ${name} at its corner (${JSON.stringify(distances)})`).toBeLessThan(8);
    await page.keyboard.press('Escape');
  }
});

test('a freehand stroke drawn past the right edge stops at it, like a drawn shape', async ({ page }, info) => {
  const surface = await open(page, info);
  const sheet = (await surface.boundingBox())!;
  await selectPdfTool(page, 'Draw');
  const before = await revision(page);
  const from = { x: sheet.x + sheet.width - 140, y: sheet.y + 200 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(sheet.x + sheet.width + 120, from.y + 40, { steps: 16 });
  await page.mouse.move(sheet.x + sheet.width - 60, from.y + 90, { steps: 16 });
  await page.mouse.up();
  await expect.poll(() => revision(page), { timeout: 20_000 }).toBeGreaterThan(before);
  await selectAllObjects(page);
  const drawing = surface.locator('.oo-pdf-object.type-draw').last();
  await expect(drawing).toBeVisible();
  const box = (await drawing.boundingBox())!;
  await shoot(page, info, 'draw-past-edge.png', { x: sheet.x + sheet.width - 160, y: box.y, width: 180, height: box.height });
  expect(box.x + box.width, `the stroke ends at the page edge: ${JSON.stringify(box)}`).toBeLessThanOrEqual(sheet.x + sheet.width + 1);
});

test('a PDF line whose end is moved past the right edge keeps that end grip whole on the page and grabbable', async ({ page }, info) => {
  const surface = await open(page, info, { objects: true });
  await selectAllObjects(page);
  const sheet = (await surface.boundingBox())!;
  const line = surface.locator('.oo-pdf-native-object').filter({ has: page.locator('.oo-pdf-line-end') });
  const lineBox = async () => (await surface.locator('.oo-pdf-native-object[data-object-type="path"]').evaluateAll(nodes =>
    nodes.map(node => node.getBoundingClientRect()).map(r => ({ x: r.left, y: r.top, width: r.width, height: r.height }))));
  // The line is the path whose box is flat (3 pt stroke), in the right half of the page.
  const flat = (await lineBox()).find(box => box.height < 12 && box.width > 60)!;
  expect(flat, 'the PDF line is on the page').toBeTruthy();
  await page.mouse.click(flat.x + flat.width / 2, flat.y + flat.height / 2);
  await expect(line).toHaveCount(1);
  const endGrip = async () => (await grips(line)).find(grip => grip.name === 'Move line end')!;
  const end = await endGrip();
  expect(end, 'the line end grip shows').toBeTruthy();
  const before = await revision(page);
  await page.mouse.move(end.centre.x, end.centre.y, { steps: 3 });
  await page.mouse.down();
  await page.mouse.move(end.centre.x + 180, end.centre.y + 30, { steps: 12 });
  await page.mouse.up();
  await expect.poll(() => revision(page), { timeout: 20_000 }).toBeGreaterThan(before);
  await page.waitForTimeout(400);
  const moved = await endGrip();
  await shoot(page, info, 'line-end-past-edge.png', { x: sheet.x + sheet.width - 200, y: moved.centre.y - 60, width: 220, height: 120 });
  expectGripsApartOnPage([moved], 'the moved line end');
  // It still moves the end by the pointer's way: back onto the page.
  const back = await revision(page);
  await page.mouse.move(moved.centre.x, moved.centre.y, { steps: 3 });
  await page.mouse.down();
  await page.mouse.move(moved.centre.x - 120, moved.centre.y, { steps: 12 });
  await page.mouse.up();
  await expect.poll(() => revision(page), { timeout: 20_000 }).toBeGreaterThan(back);
  const lineNow = (await line.boundingBox())!;
  expect(lineNow.x + lineNow.width, 'the line end is back on the page').toBeLessThan(sheet.x + sheet.width);
});
