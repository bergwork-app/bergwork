// Two "visible" release blockers with one oracle each, as the user meets them (shipped defaults, real mouse):
// 1. Insert › Image near the top of a page: the image lands whole on the page and every resize handle can be grabbed,
//    at the opening zoom and zoomed in (PDF-XChange and Acrobat keep a placed image on the page). Shift on a corner
//    keeps the proportions of a shape that resizes freely; an image keeps them anyway.
// 2. XC-7: a straight line keeps its 10 px hit zone while hovered or selected; only the drawn mark is thinner.
import { deflateSync } from 'node:zlib';
import { decodePng } from '../helpers/drag-composition-pixels';
import { writeFileSync } from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import { test, expect, Page } from '@playwright/test';
import { deviceOptions, gotoEditor, openPdf, editorState, planFixture, shippedDefaults, zoomTo } from './support/editor';
import { selectionFixture, SELECTION_OBJECTS } from './support/selection-fixtures.mjs';
import { openPdfTools, uploadPdf, selectAllObjects, openDetails, openLayers } from './util';

test.use({ ...deviceOptions('desktop') });

/** A solid `width × height` RGB PNG (no image library needed). */
function solidPng(width: number, height: number, [r, g, b]: number[]) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (bytes: Buffer) => {
    let c = 0xffffffff;
    for (const byte of bytes) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([length, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: width }, () => [r, g, b]).flat())]);
  const pixels = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
}

async function startEditPdf(page: Page) {
  const main = page.locator('.oo-pdf-tool-group-select > .oo-pdf-split-main, .oo-pdf-tool-group-select > .oo-pdf-chrome-button').filter({ visible: true }).first();
  await expect(main).toBeEnabled({ timeout: 60_000 });
  if (await main.getAttribute('aria-pressed') !== 'true') await main.click();
  await expect.poll(async () => (await editorState(page)).tool).toBe('select');
}

/** The image the user chose with Insert › Image (the editor then waits for a click on a page). */
async function chooseImage(page: Page, width = 400, height = 240) {
  await page.locator('.oo-pdf-shell input[type="file"][accept*="image/*"]').first()
    .setInputFiles({ name: 'photo.png', mimeType: 'image/png', buffer: solidPng(width, height, [200, 60, 40]) });
  await expect.poll(async () => (await editorState(page)).tool).toBe('image');
}

type Box = { x: number, y: number, width: number, height: number };

/** The selected inserted image's frame and its resize handles, and the page surface that clips them. */
async function placedImage(page: Page) {
  return page.evaluate(() => {
    const box = (node: Element) => { const r = node.getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height }; };
    const image = document.querySelector('.oo-pdf-viewport .oo-pdf-object.type-image.is-selected')
      || document.querySelector('.oo-pdf-viewport .oo-pdf-object.type-image');
    const surface = image?.closest('.oo-pdf-page-surface') || image?.closest('.oo-pdf-sheet');
    if (!image || !surface) return null;
    const handles = [...image.querySelectorAll('.oo-pdf-resize:not([data-page-edge="hidden"])')].map(node => {
      const r = node.getBoundingClientRect();
      const name = [...node.classList].find(c => /^(nw|n|ne|e|se|s|sw|w)$/.test(c)) || '';
      const centre = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      // What the user's pointer meets at the handle's centre.
      const top = document.elementFromPoint(centre.x, centre.y);
      return { name, centre, box: { x: r.left, y: r.top, width: r.width, height: r.height }, grabbable: top === node || node.contains(top) };
    });
    return { frame: box(image), surface: box(surface), handles };
  });
}

const inside = (inner: Box, outer: Box, slack = 0.5) => inner.x >= outer.x - slack && inner.y >= outer.y - slack &&
  inner.x + inner.width <= outer.x + outer.width + slack && inner.y + inner.height <= outer.y + outer.height + slack;

test.describe('Insert › Image near the page edge', () => {
  test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)) });

  for (const zoomIn of [false, true]) {
    test(`the image lands whole on the page, every handle grabbable${zoomIn ? ' (zoomed in)' : ''}`, async ({ page }) => {
      await gotoEditor(page);
      await openPdf(page, await planFixture());
      if (zoomIn) await zoomTo(page, 2);
      const sheet = page.locator('.oo-pdf-sheet').first();
      await sheet.scrollIntoViewIfNeeded();
      // The page's top edge below the floating bars (as far as the scroll allows), then a click 4 px below it.
      await page.evaluate(() => {
        const view = document.querySelector('.oo-pdf-viewport')!;
        const sheet = document.querySelector('.oo-pdf-sheet')!;
        view.scrollTop += sheet.getBoundingClientRect().top - view.getBoundingClientRect().top - 180;
      });
      await page.waitForTimeout(300);
      const top = (await sheet.boundingBox())!;
      expect(top.y, 'page top edge below the bars').toBeGreaterThan(115);
      await chooseImage(page);
      const at = { x: top.x + Math.min(top.width, 1440 - top.x) * 0.55, y: top.y + 4 };
      await page.mouse.move(at.x, at.y, { steps: 4 });
      await page.mouse.click(at.x, at.y);
      await expect.poll(async () => (await placedImage(page))?.handles.length ?? 0, { timeout: 10_000 }).toBe(4);
      const placed = (await placedImage(page))!;
      await page.screenshot({ path: test.info().outputPath(`placed${zoomIn ? '-zoomed' : ''}.png`) });
      expect(inside(placed.frame, placed.surface), `image on the page: ${JSON.stringify(placed.frame)} in ${JSON.stringify(placed.surface)}`).toBe(true);
      for (const handle of placed.handles) {
        expect(inside(handle.box, placed.surface), `handle ${handle.name} inside the page surface`).toBe(true);
        expect(handle.grabbable, `handle ${handle.name} is what the pointer meets`).toBe(true);
      }
      // Grab the top-left handle and pull it: the image grows up and left, it does not move.
      const nw = placed.handles.find(handle => handle.name === 'nw')!;
      await page.mouse.move(placed.frame.x + placed.frame.width / 2, placed.frame.y + placed.frame.height / 2, { steps: 3 });
      await page.mouse.move(nw.centre.x, nw.centre.y, { steps: 4 });
      await page.mouse.down();
      await page.mouse.move(nw.centre.x + 30, nw.centre.y + 18, { steps: 8 });
      await page.mouse.up();
      await expect.poll(async () => Math.round((await placedImage(page))!.frame.width)).toBeLessThan(Math.round(placed.frame.width) - 10);
    });
  }

  test('an inserted image keeps its proportions at a corner, with or without Shift', async ({ page }) => {
    await gotoEditor(page);
    await openPdf(page, await planFixture());
    const sheet = (await page.locator('.oo-pdf-sheet').first().boundingBox())!;
    await chooseImage(page, 400, 200);
    await page.mouse.click(sheet.x + sheet.width / 2, sheet.y + sheet.height / 2);
    await expect.poll(async () => (await placedImage(page))?.handles.length ?? 0, { timeout: 10_000 }).toBe(4);
    for (const shift of [false, true]) {
      const before = (await placedImage(page))!;
      await dragCorner(page, before.handles.find(handle => handle.name === 'se')!.centre, 60, 5, shift);
      await expect.poll(async () => Math.round((await placedImage(page))!.frame.width)).toBeGreaterThan(Math.round(before.frame.width) + 20);
      const after = (await placedImage(page))!;
      expect(Math.abs(ratio(after.frame) - ratio(before.frame)), `image keeps 2:1 ${shift ? 'with' : 'without'} Shift`).toBeLessThan(0.05);
    }
  });
});

const ratio = (b: Box) => b.width / b.height;

async function dragCorner(page: Page, at: { x: number, y: number }, dx: number, dy: number, shift: boolean) {
  await page.mouse.move(at.x, at.y, { steps: 3 });
  if (shift) await page.keyboard.down('Shift');
  await page.mouse.down();
  await page.mouse.move(at.x + dx, at.y + dy, { steps: 8 });
  await page.mouse.up();
  if (shift) await page.keyboard.up('Shift');
}

test('Shift on a corner keeps the proportions of an image whose "Keep proportions" is off', async ({ page }, info) => {
  const source = info.outputPath('shift.pdf');
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([600, 480]);
  sheet.drawImage(await pdf.embedPng(solidPng(60, 40, [40, 90, 200])), { x: 100, y: 160, width: 120, height: 80 });
  writeFileSync(source, await pdf.save({ useObjectStreams: false }));
  await page.addInitScript(() => { try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {} });
  await openPdfTools(page, 'document');
  await uploadPdf(page, source);
  await selectAllObjects(page);
  const image = page.locator('.oo-pdf-imagebox').first();
  await image.dblclick();
  const layer = page.locator('.oo-pdf-layer-item.is-active').first();
  await expect(layer).toContainText('Image');
  await openDetails(layer.locator('.oo-pdf-geometry-section'));
  await layer.getByRole('checkbox', { name: 'Keep proportions' }).uncheck();
  await image.click();
  const handleAt = async () => {
    const box = (await image.locator('.oo-pdf-resize.se').boundingBox())!;
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  // Without Shift the frame follows the pointer freely.
  let before = (await image.boundingBox())!;
  await dragCorner(page, await handleAt(), 50, 4, false);
  await expect.poll(async () => Math.round((await image.boundingBox())!.width)).toBeGreaterThan(Math.round(before.width) + 20);
  expect(Math.abs(ratio((await image.boundingBox())!) - ratio(before)), 'free without Shift').toBeGreaterThan(0.2);
  // With Shift it keeps the proportions it has.
  before = (await image.boundingBox())!;
  await dragCorner(page, await handleAt(), 50, 4, true);
  await expect.poll(async () => Math.round((await image.boundingBox())!.width)).toBeGreaterThan(Math.round(before.width) + 20);
  expect(Math.abs(ratio((await image.boundingBox())!) - ratio(before)), 'Shift keeps the proportions').toBeLessThan(0.05);
});

test.describe('XC-7: a hovered or selected line keeps its 10 px hit zone', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => { try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {} });
    await gotoEditor(page);
    await openPdf(page, await selectionFixture());
    await startEditPdf(page);
  });

  /** Fixture point (842 × 595 pt landscape, origin bottom left) on screen. */
  async function toScreen(page: Page, point: { x: number, y: number }) {
    const box = (await page.locator('.oo-pdf-sheet').first().boundingBox())!;
    const scale = box.width / 842;
    return { x: box.x + point.x * scale, y: box.y + (595 - point.y) * scale };
  }

  /** The line's two ends on screen (as its hit line is drawn), and the unit normal to it. */
  async function lineOnScreen(page: Page) {
    const [a, b] = SELECTION_OBJECTS.line.outline;
    const centre = await toScreen(page, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
    await page.mouse.move(centre.x, centre.y, { steps: 3 });
    const { p, q } = await page.evaluate(([cx, cy]) => {
      const ends = [...document.querySelectorAll<SVGLineElement>('.oo-pdf-native-object.type-path > .oo-pdf-line-hit line:first-child')].map(line => {
        const box = line.ownerSVGElement!.getBoundingClientRect();
        const at = (name: string) => Number(line.getAttribute(name));
        return { p: { x: box.left + at('x1'), y: box.top + at('y1') }, q: { x: box.left + at('x2'), y: box.top + at('y2') } };
      });
      const off = (e: typeof ends[number]) => Math.hypot((e.p.x + e.q.x) / 2 - cx, (e.p.y + e.q.y) / 2 - cy);
      return ends.sort((a, b) => off(a) - off(b))[0];
    }, [centre.x, centre.y]);
    const length = Math.hypot(q.x - p.x, q.y - p.y);
    return { p, q, mid: { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 }, normal: { x: -(q.y - p.y) / length, y: (q.x - p.x) / length } };
  }

  /** Is the line's own hit stroke what the browser finds at this point (the press and the stack read it)? */
  const lineHitAt = (page: Page, x: number, y: number) => page.evaluate(([px, py]) => document.elementsFromPoint(px, py)
    .some(node => node.matches('.oo-pdf-line-hit line') && node.closest('.oo-pdf-native-object.type-path')), [x, y]);

  test('2-4.5 px beside a hovered line, the browser still finds it', async ({ page }) => {
    const line = await lineOnScreen(page);
    for (const offset of [2, 3, 4, 4.5]) {
      for (const side of [1, -1]) {
        await page.mouse.move(line.mid.x, line.mid.y, { steps: 3 });
        await expect.poll(() => page.evaluate(() => !!document.querySelector('.oo-pdf-native-object.type-path:hover'))).toBe(true);
        const at = { x: line.mid.x + line.normal.x * offset * side, y: line.mid.y + line.normal.y * offset * side };
        // The hover stays on the line while the pointer rests: the hit test runs with the hover style.
        expect(await lineHitAt(page, at.x, at.y), `${offset * side} px beside the hovered line`).toBe(true);
      }
    }
  });

  test('a click 3-4.5 px beside a selected line still takes the line', async ({ page }) => {
    const first = await lineOnScreen(page);
    await page.mouse.click(first.mid.x, first.mid.y);
    await expect.poll(async () => (await editorState(page)).selection?.sourceId || (await editorState(page)).selection?.id || '').not.toBe('');
    await expect.poll(() => page.locator('.oo-pdf-native-object.type-path.is-selected').count()).toBe(1);
    const selected = JSON.stringify((await editorState(page)).selection);
    const line = await lineOnScreen(page);
    for (const offset of [3, -4, 4.5]) {
      const at = { x: line.mid.x + line.normal.x * offset, y: line.mid.y + line.normal.y * offset };
      expect(await lineHitAt(page, at.x, at.y), `${offset} px beside the selected line`).toBe(true);
      await page.mouse.move(at.x, at.y, { steps: 3 });
      await page.mouse.click(at.x, at.y);
      await page.waitForTimeout(150);
      expect(JSON.stringify((await editorState(page)).selection), `click ${offset} px beside keeps the line`).toBe(selected);
    }
  });
});

test.describe('A picture just inserted', () => {
  test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)) });

  async function insert(page: Page) {
    await openPdfTools(page, 'edit');
    await uploadPdf(page, 'text-basic.pdf');
    await startEditPdf(page);
    await openLayers(page, 'Layers');
    const sheet = (await page.locator('.oo-pdf-sheet').first().boundingBox())!;
    await chooseImage(page, 180, 90);
    await page.mouse.click(sheet.x + sheet.width * 0.28, sheet.y + sheet.height * 0.45);
    await expect(page.locator('.oo-pdf-object.type-image')).toBeVisible();
    await expect(page.locator('.oo-pdf-layer-item', { hasText: 'photo.png' })).toHaveCount(1);
    const { frame } = (await placedImage(page))!;
    return { x: frame.x + frame.width / 2, y: frame.y + frame.height / 2 };
  }

  test('the layer eye really hides and shows its pixels', async ({ page }, info) => {
    const center = await insert(page);
    const layer = page.locator('.oo-pdf-layer-item', { hasText: 'photo.png' });
    const pixel = async () => {
      const data = decodePng(await page.screenshot({ clip: { ...center, width: 3, height: 3 } }));
      return Array.from(data.rgba.slice(0, 3));
    };
    await expect.poll(pixel).toEqual([200, 60, 40]);
    await page.screenshot({ path: info.outputPath('visible.png') });
    await layer.getByRole('button', { name: 'Hide layer in editor' }).first().click();
    await expect(page.locator('.oo-pdf-object.type-image')).toHaveCount(0);
    await expect.poll(pixel).toEqual([255, 255, 255]);
    await page.screenshot({ path: info.outputPath('hidden.png') });
    await layer.getByRole('button', { name: 'Show layer in editor' }).first().click();
    await expect.poll(pixel).toEqual([200, 60, 40]);
  });

  test('one picture on an empty spot is one hit', async ({ page }, info) => {
    const center = await insert(page);
    await page.mouse.click(center.x, center.y, { button: 'right' });
    await expect(page.getByText('Duplicate', { exact: true }).first()).toBeVisible();
    await page.screenshot({ path: info.outputPath('hits.png') });
    await expect(page.getByText(/Objects here \(/)).toHaveCount(0);
  });
});
