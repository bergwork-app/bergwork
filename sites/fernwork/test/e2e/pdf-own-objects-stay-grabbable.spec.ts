// Objects the user moves in the editor never leave the page entirely (page-edge-grips-last, blocker part): every way
// the editor itself places an object keeps the same grab area a mouse move keeps (24 px, half a smaller object) on the
// page. Without it one slip and the object is gone: the page surface clips everything beyond the sheet, so nothing of it
// can be pressed again. Objects that already lie beside the page in a file are not part of this (release: after).
// Ways: mouse, touch, arrow keys (also Shift, repeated), the X and Y fields of one object and of a multi-selection,
// Paste here at the page corner. Kinds: a drawn shape, a PDF path and a
// PDF image; PDF text lines are covered by pdf-drag-page-edge.spec.ts.
import { test, expect, type Locator, type Page, type TestInfo } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { openLayers, openPdfTools, selectAllObjects, selectPdfTool, uploadPdf } from './util';
import { solidPng } from './geo-helpers';
import { shippedDefaults } from './support/editor';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)) });
test.describe.configure({ timeout: 120_000 });

type Box = { x: number, y: number, width: number, height: number };
const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision ?? -1));

async function open(page: Page, info: TestInfo) {
  const file = info.outputPath('own-objects.pdf');
  const doc = await PDFDocument.create();
  const sheet = doc.addPage([595, 520]);
  sheet.drawText('A line in the middle of the page', { x: 90, y: 470, size: 14,
    font: await doc.embedFont(StandardFonts.Helvetica), color: rgb(0, 0, 0) });
  sheet.drawRectangle({ x: 90, y: 300, width: 110, height: 80, color: rgb(0.2, 0.45, 0.85) });
  sheet.drawImage(await doc.embedPng(solidPng([200, 70, 40], 64)), { x: 300, y: 300, width: 110, height: 80 });
  writeFileSync(file, await doc.save({ useObjectStreams: false }));
  await page.setViewportSize({ width: 1400, height: 1000 });
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document');
  await uploadPdf(page, file);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  const surface = page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-page-surface');
  await expect(surface.locator('canvas.oo-pdf-page-canvas')).toHaveAttribute('data-render-revision', '0', { timeout: 30_000 });
  await selectAllObjects(page);
  return surface;
}

/** A rectangle drawn with the Rect tool, about 100 × 80 px, selected. */
async function drawRect(page: Page, surface: Locator, at = { x: 120, y: 60 }) {
  const sheet = (await surface.boundingBox())!;
  await selectPdfTool(page, 'Rect');
  const before = await revision(page);
  const from = { x: sheet.x + at.x, y: sheet.y + at.y };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 100, from.y + 80, { steps: 8 });
  await page.mouse.up();
  await expect.poll(() => revision(page), { timeout: 20_000 }).toBeGreaterThan(before);
  const rect = surface.locator('.oo-pdf-object.type-rect').last();
  await expect(rect).toHaveClass(/is-selected/);
  await selectAllObjects(page);
  await expect(rect).toHaveClass(/is-selected/);
  return rect;
}

const kinds = {
  'a drawn rectangle': async (page: Page, surface: Locator) => drawRect(page, surface),
  'a PDF rectangle': async (_page: Page, surface: Locator) => surface.locator('.oo-pdf-native-object[data-object-type="path"]').first(),
  'a PDF image': async (_page: Page, surface: Locator) => surface.locator('.oo-pdf-imagebox').first(),
} as const;

/** How much of the object lies on the page, in viewport px, per axis. */
async function onPage(object: Locator, surface: Locator) {
  const [box, sheet] = [(await object.boundingBox())!, (await surface.boundingBox())!];
  return {
    x: Math.min(box.x + box.width, sheet.x + sheet.width) - Math.max(box.x, sheet.x),
    y: Math.min(box.y + box.height, sheet.y + sheet.height) - Math.max(box.y, sheet.y),
  };
}

async function expectGrabbable(object: Locator, surface: Locator, what: string) {
  // The grab area is 24 px for objects of 48 px and more; all objects here are larger.
  await expect.poll(async () => Math.min(...Object.values(await onPage(object, surface))), { message: `${what}: on the page`,
    timeout: 10_000 }).toBeGreaterThanOrEqual(23.5);
}

async function select(page: Page, object: Locator) {
  await page.keyboard.press('Escape');
  await object.click();
  await expect(object).toHaveClass(/is-selected/);
  // A press on a selected object arms the hit cycle; drag after it.
  await page.waitForTimeout(500);
}

async function shoot(page: Page, info: TestInfo, name: string, surface: Locator) {
  const sheet = (await surface.boundingBox())!;
  await page.screenshot({ path: info.outputPath(name), clip: { x: sheet.x + sheet.width - 360, y: Math.max(0, sheet.y - 20),
    width: 420, height: Math.min(980, sheet.height + 40) } });
}

for (const [kind, make] of Object.entries(kinds)) {
  test(`mouse: ${kind} pulled far past the right edge keeps its grab area on the page`, async ({ page }, info) => {
    const surface = await open(page, info);
    const object = await make(page, surface);
    await select(page, object);
    const box = (await object.boundingBox())!;
    const before = await revision(page);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 1600, box.y + box.height / 2 + 40, { steps: 16 });
    await page.mouse.up();
    await expect.poll(() => revision(page), { timeout: 20_000 }).toBeGreaterThan(before);
    await expectGrabbable(object, surface, kind);
    await shoot(page, info, `mouse-${kind.replace(/ /g, '-')}.png`, surface);
  });
}

test.describe('with touch', () => {
  test.use({ hasTouch: true });

  for (const kind of ['a drawn rectangle', 'a PDF image'] as const) {
    test(`touch: ${kind} pulled far past the bottom edge keeps its grab area on the page`, async ({ page }, info) => {
      const surface = await open(page, info);
      const object = await kinds[kind](page, surface);
      const box = (await object.boundingBox())!;
      const centre = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      await page.keyboard.press('Escape');
      await page.touchscreen.tap(centre.x, centre.y);
      await expect(object).toHaveClass(/is-selected/);
      await page.waitForTimeout(500);
      const sheet = (await surface.boundingBox())!;
      const client = await page.context().newCDPSession(page);
      const before = await revision(page);
      // Released right of and below the page: the whole page fits the 1000 px viewport.
      const end = { x: sheet.x + sheet.width + 500, y: Math.min(995, sheet.y + sheet.height + 600) };
      await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...centre, id: 1 }] });
      for (let step = 1; step <= 16; step += 1) {
        await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ id: 1,
          x: centre.x + (end.x - centre.x) * step / 16, y: centre.y + (end.y - centre.y) * step / 16 }] });
      }
      await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await expect.poll(() => revision(page), { timeout: 20_000 }).toBeGreaterThan(before);
      await expectGrabbable(object, surface, kind);
      await shoot(page, info, `touch-${kind.replace(/ /g, '-')}.png`, surface);
    });
  }
});

test('arrow keys: Shift+Arrow held right and down stops at the grab area for a shape and a PDF image', async ({ page }, info) => {
  const surface = await open(page, info);
  for (const kind of ['a drawn rectangle', 'a PDF image'] as const) {
    const object = await kinds[kind](page, surface);
    await select(page, object);
    await object.focus();
    for (const key of ['Shift+ArrowRight', 'Shift+ArrowDown']) {
      for (let step = 0; step < 90; step += 1) await page.keyboard.press(key);
    }
    await page.waitForTimeout(600);
    await expectGrabbable(object, surface, kind);
  }
  await shoot(page, info, 'keys.png', surface);
});

test('the X and Y fields of one object stop at the grab area and show the value they kept', async ({ page }, info) => {
  const surface = await open(page, info);
  for (const kind of ['a drawn rectangle', 'a PDF rectangle'] as const) {
    const object = await kinds[kind](page, surface);
    await select(page, object);
    const panel = await openLayers(page, 'Properties');
    const group = panel.getByRole('group', { name: 'Position and size', exact: true });
    for (const [label, value] of [['X', '5000'], ['Y', '-5000']] as const) {
      const field = group.getByLabel(label, { exact: true });
      const before = await revision(page);
      await field.fill(value);
      await field.press('Enter');
      await expect.poll(() => revision(page), { timeout: 20_000 }).toBeGreaterThan(before);
      await expectGrabbable(object, surface, `${kind}, ${label} ${value}`);
      await expect(field, `${kind}: the ${label} field shows the kept value`).not.toHaveValue(value);
    }
  }
  await shoot(page, info, 'fields.png', surface);
});

test('the shared X and Y fields of a multi-selection stop each object at its grab area', async ({ page }, info) => {
  const surface = await open(page, info);
  const drawn = await drawRect(page, surface, { x: 120, y: 360 });
  const objects = { 'the drawn rectangle': drawn, ...Object.fromEntries(await Promise.all((['a PDF rectangle', 'a PDF image'] as const)
    .map(async kind => [kind, await kinds[kind](page, surface)]))) } as Record<string, Locator>;
  // Ctrl+A on the page: the text line, the PDF rectangle and image and the drawn one.
  const sheet = (await surface.boundingBox())!;
  await page.mouse.click(sheet.x + sheet.width - 40, sheet.y + sheet.height - 40);
  await page.keyboard.press('Control+a');
  await expect(page.locator('.oo-pdf-multi-selection')).toBeVisible();
  const panel = await openLayers(page, 'Properties');
  const group = panel.getByRole('group', { name: 'Position and size of all selected objects' });
  for (const [label, value] of [['X', '5000'], ['Y', '5000']] as const) {
    const field = group.getByLabel(label, { exact: true });
    const before = await revision(page);
    await field.fill(value);
    await field.press('Enter');
    await expect.poll(() => revision(page), { timeout: 20_000 }).toBeGreaterThan(before);
    for (const [kind, object] of Object.entries(objects)) await expectGrabbable(object, surface, `${kind}, ${label} ${value}`);
  }
  await shoot(page, info, 'shared-fields.png', surface);
});

test('Paste here at the bottom right corner of the page keeps the grab area on the page', async ({ page }, info) => {
  const surface = await open(page, info);
  const original = await drawRect(page, surface);
  await select(page, original);
  await page.keyboard.press('Control+c');
  await page.keyboard.press('Escape');
  const sheet = (await surface.boundingBox())!;
  const corner = { x: sheet.x + sheet.width - 4, y: sheet.y + sheet.height - 4 };
  await page.mouse.click(corner.x, corner.y, { button: 'right' });
  const menu = page.getByRole('menu');
  const before = await revision(page);
  await menu.getByRole('menuitem', { name: 'Paste here' }).click();
  await expect.poll(() => revision(page), { timeout: 20_000 }).toBeGreaterThan(before);
  const rects = surface.locator('.oo-pdf-object.type-rect');
  await expect(rects).toHaveCount(2);
  await expectGrabbable(rects.last(), surface, 'the pasted copy');
  await shoot(page, info, 'paste-here.png', surface);
});
