// Grips at the page edge, the rest (page-edge-grips-rest), as the user meets them: shipped defaults, real mouse or
// touch. Every grip shown is whole on the page, no grip touches another, and each one takes the pointer at its centre:
// 1. A one-line text box at the right edge, zoomed out with a mouse: its side grips sat on its corners (NE over E).
// 2. The same text box with touch: a tap on NE, NW or SW went to the side grip below it, a tap on the rotate handle to N.
// 3. A rectangle and an arrow drawn past the right edge stop at it (Acrobat): grips at the real corners, the arrowhead
//    on the page. Moving past the edge stays free (Rückmeldung 2026-10-30).
// 4. A small rectangle moved as far past the edge as it goes: its far corners pulled onto the page sat on its near
//    ones; they go, the near ones stay at their corners.
import { test, expect, type Locator, type Page, type TestInfo } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { openPdfTools, selectAllObjects, selectPdfTool, uploadPdf } from './util';
import { shippedDefaults, zoomTo } from './support/editor';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)) });
test.describe.configure({ timeout: 120_000 });

const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision ?? -1));

async function open(page: Page, info: TestInfo) {
  const file = info.outputPath('edge.pdf');
  const doc = await PDFDocument.create();
  doc.addPage([595, 842]).drawText('A line in the middle of the page', { x: 90, y: 420, size: 14,
    font: await doc.embedFont(StandardFonts.Helvetica), color: rgb(0, 0, 0) });
  writeFileSync(file, await doc.save({ useObjectStreams: false }));
  await page.setViewportSize({ width: 1400, height: 1000 });
  await openPdfTools(page, 'document', { realRotateHandle: true });
  await uploadPdf(page, file);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  const surface = page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-page-surface');
  await expect(surface.locator('canvas.oo-pdf-page-canvas')).toHaveAttribute('data-render-revision', '0', { timeout: 30_000 });
  return surface;
}

type Box = { x: number, y: number, width: number, height: number };
type Grip = { name: string, box: Box, centre: { x: number, y: number }, surface: Box, grabbable: string };

/** The grips a user sees on the object (resize, arrow ends, the rotate handle where it shows), in viewport px. */
async function grips(object: Locator): Promise<Grip[]> {
  return object.evaluate((node) => {
    const surface = node.closest('.oo-pdf-page-surface')!.getBoundingClientRect();
    return [...node.children].filter(grip => grip.matches('.oo-pdf-resize, .oo-pdf-arrow-endpoint, .oo-pdf-rotate-handle'))
      .filter(grip => {
        const style = getComputedStyle(grip);
        return style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) > 0 && style.pointerEvents !== 'none';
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

function expectGripsApartOnPageAndGrabbable(list: Grip[]) {
  for (const grip of list) {
    expect(inside(grip.box, grip.surface), `${grip.name}: whole on the page`).toBe(true);
    expect(grip.grabbable, `${grip.name}: what the pointer meets at its centre`).toBe('itself');
  }
  for (let i = 0; i < list.length; i += 1) {
    for (let j = i + 1; j < list.length; j += 1) {
      expect(overlap(list[i].box, list[j].box), `${list[i].name} and ${list[j].name} apart`).toBe(false);
    }
  }
}

async function textBoxAtRightEdge(page: Page, surface: Locator, touch: boolean) {
  const sheet = (await surface.boundingBox())!;
  await selectPdfTool(page, 'Text');
  const before = await revision(page);
  const at = { x: sheet.x + sheet.width - 24, y: sheet.y + 200 };
  if (touch) await page.touchscreen.tap(at.x, at.y);
  else { await page.mouse.move(at.x, at.y, { steps: 4 }); await page.mouse.click(at.x, at.y); }
  const editor = surface.locator('.oo-pdf-object.type-text textarea').last();
  await expect(editor).toBeVisible();
  await page.keyboard.type('Edge', { delay: 20 });
  await editor.press('Control+Enter');
  await expect.poll(() => revision(page), { timeout: 20_000 }).toBeGreaterThan(before);
  await selectAllObjects(page);
  const box = surface.locator('.oo-pdf-object.type-text').last();
  if (!(await box.getAttribute('class'))?.includes('is-selected')) {
    if (touch) await box.tap(); else await box.click();
  }
  await expect(box).toHaveClass(/is-selected/);
  return box;
}

async function shoot(page: Page, info: TestInfo, name: string, around: Box, pad = 60) {
  await page.screenshot({ path: info.outputPath(name), clip: { x: around.x - pad, y: around.y - pad,
    width: around.width + 2 * pad, height: around.height + 2 * pad } });
}

test('a one-line text box at the right edge, zoomed out with a mouse: no grip on another, each takes the pointer', async ({ page }, info) => {
  const surface = await open(page, info);
  const box = await textBoxAtRightEdge(page, surface, false);
  await zoomTo(page, 0.6);
  await expect(box).toHaveClass(/is-selected/);
  await page.waitForTimeout(400);
  const frame = (await box.boundingBox())!;
  expect(frame.height, 'the box is shorter than its corners need for side grips').toBeLessThan(22);
  await shoot(page, info, 'text-mouse.png', frame);
  const list = await grips(box);
  for (const corner of ['nw', 'ne', 'se', 'sw']) {
    expect(list.map(grip => grip.name), `corner ${corner} shows`).toContain(`oo-pdf-resize ${corner}`);
  }
  expectGripsApartOnPageAndGrabbable(list);
  // The NE corner still pulls the right edge in.
  const ne = list.find(grip => grip.name === 'oo-pdf-resize ne')!;
  const resized = await revision(page);
  await page.mouse.move(ne.centre.x, ne.centre.y, { steps: 3 });
  await page.mouse.down();
  await page.mouse.move(ne.centre.x - 15, ne.centre.y, { steps: 8 });
  await page.mouse.up();
  await expect.poll(() => revision(page), { timeout: 20_000 }).toBeGreaterThan(resized);
  await expect.poll(async () => (await box.boundingBox())!.width).toBeLessThan(frame.width - 8);
});

test.describe('with touch', () => {
  test.use({ hasTouch: true });

  test('a one-line text box at the right edge: each grip and the rotate handle take a tap at their centre', async ({ page }, info) => {
    const surface = await open(page, info);
    expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
    const box = await textBoxAtRightEdge(page, surface, true);
    await page.waitForTimeout(400);
    const frame = (await box.boundingBox())!;
    await shoot(page, info, 'text-touch.png', frame);
    const list = await grips(box);
    expect(list.map(grip => grip.name)).toContain('oo-pdf-resize ne');
    expect(list.some(grip => /^Rotate /.test(grip.name)), 'the rotate handle shows on touch').toBe(true);
    expectGripsApartOnPageAndGrabbable(list);
  });
});

test('a rectangle and an arrow drawn past the right edge stop at it: grips at the corners, the arrowhead on the page', async ({ page }, info) => {
  const surface = await open(page, info);
  const sheet = (await surface.boundingBox())!;
  const draw = async (tool: string, type: string, y: number) => {
    await selectPdfTool(page, tool);
    const before = await revision(page);
    const from = { x: sheet.x + sheet.width - 120, y: sheet.y + y };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(sheet.x + sheet.width + 150, sheet.y + y + 80, { steps: 10 });
    await page.mouse.up();
    await expect.poll(() => revision(page), { timeout: 20_000 }).toBeGreaterThan(before);
    const object = surface.locator(`.oo-pdf-object.type-${type}`).last();
    // A drawn shape is selected when it lands.
    await expect(object).toHaveClass(/is-selected/);
    await page.waitForTimeout(400);
    return object;
  };

  const rect = await draw('Rect', 'rect', 200);
  const surfaceBox = (await surface.boundingBox())!;
  const frame = (await rect.boundingBox())!;
  await shoot(page, info, 'drawn-rect.png', frame);
  expect(inside(frame, surfaceBox, 1.5), `rectangle on the page: ${JSON.stringify(frame)}`).toBe(true);
  const rectGrips = (await grips(rect)).filter(grip => grip.name.startsWith('oo-pdf-resize'));
  // A drawn shape has the middles of its long sides too, as in PowerPoint.
  expect(rectGrips.map(grip => grip.name.split(' ')[1]).filter(name => name.length === 2).sort()).toEqual(['ne', 'nw', 'se', 'sw']);
  expectGripsApartOnPageAndGrabbable(rectGrips);
  const corner = { nw: [0, 0], n: [0.5, 0], ne: [1, 0], e: [1, 0.5], se: [1, 1], s: [0.5, 1], sw: [0, 1], w: [0, 0.5] } as const;
  for (const grip of rectGrips) {
    const [fx, fy] = corner[grip.name.split(' ')[1] as keyof typeof corner];
    const at = { x: frame.x + fx * frame.width, y: frame.y + fy * frame.height };
    expect(Math.hypot(grip.centre.x - at.x, grip.centre.y - at.y), `${grip.name} at its place`).toBeLessThan(8);
  }

  const arrow = await draw('Arrow', 'arrow', 450);
  const end = (await grips(arrow)).find(grip => grip.name === 'Move arrow end')!;
  await shoot(page, info, 'drawn-arrow.png', { x: end.centre.x - 120, y: end.centre.y - 90, width: 140, height: 110 });
  // The head is 8 stroke widths (2 pt at 100 %) long and wide: its tip 8 px inside the edge keeps it whole.
  expect(end.centre.x, 'the arrow end lies inside the right edge, far enough for its head')
    .toBeLessThanOrEqual(surfaceBox.x + surfaceBox.width - 7.5);
  expect(end.grabbable).toBe('itself');
});

test('a small rectangle moved as far past the right edge as it goes keeps its near grips at their corners, none on another', async ({ page }, info) => {
  const surface = await open(page, info);
  const sheet = (await surface.boundingBox())!;
  await selectPdfTool(page, 'Rect');
  const before = await revision(page);
  const from = { x: sheet.x + sheet.width - 160, y: sheet.y + 300 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 20, from.y + 20, { steps: 6 });
  await page.mouse.up();
  await expect.poll(() => revision(page), { timeout: 20_000 }).toBeGreaterThan(before);
  const rect = surface.locator('.oo-pdf-object.type-rect').last();
  await expect(rect).toHaveClass(/is-selected/);
  const start = (await rect.boundingBox())!;
  const moved = await revision(page);
  await page.mouse.move(start.x + 10, start.y + 10, { steps: 3 });
  await page.mouse.down();
  await page.mouse.move(start.x + 10 + 260, start.y + 10, { steps: 12 });
  await page.mouse.up();
  await expect.poll(() => revision(page), { timeout: 20_000 }).toBeGreaterThan(moved);
  await expect(rect).toHaveClass(/is-selected/);
  await page.waitForTimeout(400);
  const frame = (await rect.boundingBox())!;
  const surfaceBox = (await surface.boundingBox())!;
  await shoot(page, info, 'moved-rect.png', { x: surfaceBox.x + surfaceBox.width - 40, y: frame.y, width: 60, height: frame.height });
  expect(frame.x + frame.width, 'the rectangle hangs past the edge (free move, 2026-10-30)').toBeGreaterThan(surfaceBox.x + surfaceBox.width + 4);
  const list = await grips(rect);
  expectGripsApartOnPageAndGrabbable(list);
  for (const name of ['oo-pdf-resize nw', 'oo-pdf-resize sw']) {
    const grip = list.find(item => item.name === name);
    expect(grip, `${name} shows`).toBeTruthy();
    const at = { x: frame.x, y: name.endsWith('nw') ? frame.y : frame.y + frame.height };
    expect(Math.hypot(grip!.centre.x - at.x, grip!.centre.y - at.y), `${name} at its corner`).toBeLessThan(8);
  }
});
