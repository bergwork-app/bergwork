import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFArray, PDFDict, PDFDocument, PDFName, type PDFRawStream, decodePDFRawStream, rgb } from 'pdf-lib';
import { gotoEditor, openPdf, recordToasts, shippedDefaults, waitIdle } from './support/editor';
import { clickAndDownload, selectPdfTool } from './util';

// Click test 2026-12-26: after a copied group was undone and redone one shape was chosen, and dragging it tore the group apart, in the
// file too (B5). A right click on a chosen group left one shape, and "Send to back" moved only that one (B6). A group is one thing,
// however it was chosen; only who goes into it on purpose (a second click, a double click) works on one shape.
test.describe.configure({ mode: 'parallel' });
test.beforeEach(({ page }) => page.addInitScript(() =>
  Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined })));
test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!) as any), viewport: { width: 1280, height: 860 } });

type P = { x: number; y: number };
const SIZE = 900;
const shapes = (page: Page, type = '') => page.locator(`.oo-pdf-object${type ? `.type-${type}` : ':is(.type-rect, .type-ellipse)'}`);
const picked = (page: Page) => page.locator('.oo-pdf-object.is-selected');
async function onScreen(page: Page, x: number, y: number) {
  const box = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
  return { x: box.x + box.width * x / SIZE, y: box.y + box.height * y / SIZE };
}
async function drag(page: Page, from: P, to: P) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.keyboard.down('Alt');
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 6 });
  await page.mouse.move(to.x, to.y, { steps: 6 });
  await page.mouse.up();
  await page.keyboard.up('Alt');
  await waitIdle(page);
}
const FREE = [860, 700] as const;
/** A lone rectangle R, then the group: two rectangles and an ellipse in a row, 120 apart. */
async function start(page: Page, info: TestInfo) {
  const plan = await PDFDocument.create();
  plan.addPage([SIZE, SIZE]).drawRectangle({ x: 0, y: 0, width: 1, height: 1, color: rgb(1, 1, 1) });
  const path = info.outputPath('plan.pdf');
  writeFileSync(path, await plan.save({ useObjectStreams: false }));
  const recorder = await recordToasts(page);
  await gotoEditor(page);
  await openPdf(page, path);
  for (const [tool, x, y] of [['Rect', 600, 120], ['Rect', 100, 120], ['Ellipse', 220, 120], ['Rect', 340, 120]] as [string, number, number][]) {
    await selectPdfTool(page, tool);
    await drag(page, await onScreen(page, x, y), await onScreen(page, x + 90, y + 60));
  }
  await selectPdfTool(page, 'Select');
  await page.keyboard.press('Escape');
  for (const [index, x] of [100, 220, 340].entries()) {
    const p = await onScreen(page, x + 45, 120.5);
    if (index) await page.keyboard.down('Shift');
    await page.mouse.click(p.x, p.y);
    if (index) await page.keyboard.up('Shift');
  }
  await expect(picked(page)).toHaveCount(3);
  await page.keyboard.press('Control+g');
  await waitIdle(page);
  await away(page);
  return recorder;
}
async function away(page: Page) {
  const free = await onScreen(page, ...FREE);
  await page.mouse.click(free.x, free.y);
  await expect(picked(page)).toHaveCount(0);
}
/** A place on the shape drawn at x: on the ellipse the top of it, on a rectangle beside the grip in the middle of its edge. */
const member = (page: Page, x: number, y = 120.5) => onScreen(page, x + (x === 220 ? 45 : 22), y);
/** Every shape's place on the page, in page points, left to right. */
const places = (page: Page) => shapes(page).evaluateAll((nodes, size) => nodes.map(node => {
  const r = node.getBoundingClientRect(), s = node.closest('.oo-pdf-page-surface')!.getBoundingClientRect();
  return { x: Math.round((r.x - s.x) / s.width * size), y: Math.round((r.y - s.y) / s.height * size) };
}).sort((a, b) => a.x - b.x || a.y - b.y), SIZE);
/** The shapes of the saved file in their paint order: a letter for each, by the x they were drawn at, a small one for a copy. */
async function fileOrder(page: Page, name: string) {
  const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), name);
  const annots = (await PDFDocument.load(bytes, { updateMetadata: false })).getPages()[0].node.Annots()!;
  return Array.from({ length: annots.size() }, (_, index) => {
    const [x] = annots.lookup(index, PDFDict).lookup(PDFName.of('Rect'), PDFArray).asArray().map((value: any) => value.asNumber());
    return x > 550 ? 'R' : x > 300 ? 'c' : x > 180 ? 'b' : 'a';
  }).join('');
}
const history = (page: Page) => page.evaluate(() => (globalThis as any).__fernworkDebugLog?.snapshot?.()?.pdf?.history?.past);
async function menu(page: Page, at: P, entry: string) {
  await page.mouse.click(at.x, at.y, { button: 'right' });
  await expect(picked(page), 'the right click keeps what is chosen').toHaveCount(3);
  await page.getByRole('menuitem', { name: new RegExp(`^${entry}`) }).first().click();
  await waitIdle(page);
}

test('a copied group undone and redone is chosen whole and moves as one', async ({ page }, info) => {
  const recorder = await start(page, info);
  const at = await member(page, 100);
  await page.mouse.click(at.x, at.y);
  await expect(picked(page)).toHaveCount(3);
  for (const keys of ['Control+d', 'Control+z', 'Control+y']) { await page.keyboard.press(keys); await waitIdle(page); }
  await expect(shapes(page)).toHaveCount(7);
  await expect(picked(page)).toHaveCount(3);
  await page.screenshot({ path: info.outputPath('wiederholt.png') });
  const before = await places(page), first = (await picked(page).first().boundingBox())!;
  await drag(page, { x: first.x + first.width / 2, y: first.y + 1 }, { x: first.x + first.width / 2 + 30, y: first.y + 200 });
  const now = await places(page);
  const moved = now.filter(one => !before.some(old => old.x === one.x && old.y === one.y));
  expect(moved, 'all three of the copy went').toHaveLength(3);
  expect(new Set(moved.map(one => one.y)).size, 'and stand in a row').toBe(1);
  expect(recorder.toasts.filter(toast => toast.type === 'error')).toEqual([]);
});

test('after steps back and forth, from the keyboard and from a frame around a part: a drag moves the whole group', async ({ page }, info) => {
  await start(page, info);
  const inRow = async (what: string) => {
    const ys = (await places(page)).filter(one => one.x < 500).map(one => one.y);
    expect(ys, what).toHaveLength(3);
    expect(Math.max(...ys) - Math.min(...ys), `${what}: ${ys.join(', ')}`).toBeLessThanOrEqual(1);
  };
  // Moved twice, one step back.
  await drag(page, await member(page, 100), await member(page, 100, 220.5));
  await drag(page, await member(page, 220, 220.5), await member(page, 220, 320.5));
  await page.keyboard.press('Control+z');
  await waitIdle(page);
  await expect(picked(page)).toHaveCount(3);
  await drag(page, await member(page, 340, 220.5), await member(page, 340, 260.5));
  await inRow('after a step back');
  // Chosen by the focus alone.
  await away(page);
  await shapes(page, 'ellipse').focus();
  await expect(picked(page)).toHaveCount(3);
  await drag(page, await member(page, 220, 260.5), await member(page, 220, 200.5));
  await inRow('chosen by the keyboard');
  // A frame drawn around the first two.
  await away(page);
  await drag(page, await onScreen(page, 60, 170), await onScreen(page, 330, 300));
  await expect(picked(page)).toHaveCount(3);
  await drag(page, await member(page, 100, 200.5), await member(page, 100, 300.5));
  await inRow('from a frame around a part');
});

test('a right click keeps the group: order, lock, copy and delete are for all of it', async ({ page }, info) => {
  test.setTimeout(120_000);
  const recorder = await start(page, info);
  const at = await member(page, 220);
  expect(await fileOrder(page, 'anfang')).toBe('Rabc');
  await page.mouse.click(at.x, at.y);
  const steps = await history(page);
  await menu(page, at, 'Send to back');
  await expect(picked(page)).toHaveCount(3);
  expect(await fileOrder(page, 'hinten')).toBe('abcR');
  expect(await history(page), 'one step to undo').toBe(steps + 1);
  await menu(page, at, 'Bring to front');
  expect(await fileOrder(page, 'vorne')).toBe('Rabc');
  await page.keyboard.press('Control+z');
  await waitIdle(page);
  expect(await fileOrder(page, 'zurueck')).toBe('abcR');
  await expect(picked(page)).toHaveCount(3);

  // Not chosen before: the right click takes the whole group.
  await away(page);
  await menu(page, await member(page, 340), 'Lock');
  await expect(page.locator('.oo-pdf-object.is-locked')).toHaveCount(3);
  await menu(page, at, 'Unlock');
  await expect(page.locator('.oo-pdf-object.is-locked')).toHaveCount(0);
  await menu(page, at, 'Duplicate');
  await expect(shapes(page)).toHaveCount(7);
  await page.keyboard.press('Control+z');
  await waitIdle(page);
  await away(page);
  await menu(page, at, 'Delete');
  await expect(shapes(page)).toHaveCount(1);
  expect(await fileOrder(page, 'geloescht')).toBe('R');
  expect(recorder.toasts.filter(toast => toast.type === 'error')).toEqual([]);
});

test('one shape sent to the back, then the other deleted: the right one is gone from the file', async ({ page }, info) => {
  await start(page, info);
  await page.keyboard.press('Control+z'); // no group
  await waitIdle(page);
  await away(page);
  const at = await member(page, 340);
  await page.mouse.click(at.x, at.y);
  await page.keyboard.press('Control+Shift+BracketLeft');
  await waitIdle(page);
  expect(await fileOrder(page, 'hinten')).toBe('cRab');
  await away(page);
  const lone = await member(page, 600);
  await page.mouse.click(lone.x, lone.y);
  await expect(picked(page)).toHaveCount(1);
  await page.keyboard.press('Delete');
  await waitIdle(page);
  expect(await fileOrder(page, 'geloescht')).toBe('cab');
});

test('who goes into the group works on one shape; Shift takes the whole group out', async ({ page }, info) => {
  await start(page, info);
  const at = await member(page, 100), other = await member(page, 340);
  await page.mouse.click(at.x, at.y);
  await expect(picked(page)).toHaveCount(3);
  await page.mouse.dblclick(at.x, at.y);
  await expect(page.getByRole('textbox', { name: 'Text in the shape' })).toBeFocused();
  await page.keyboard.type('Tor');
  await page.keyboard.press('Escape');
  await waitIdle(page);
  await expect(picked(page), 'still inside').toHaveCount(1);
  await drag(page, at, { x: at.x, y: at.y + 90 });
  await expect(picked(page), 'and after a drag').toHaveCount(1);
  const ys = (await places(page)).filter(one => one.x < 500).map(one => one.y);
  expect(ys[0] - ys[1]).toBeGreaterThan(60);
  expect(ys[1]).toBe(ys[2]);
  await page.mouse.click(other.x, other.y);
  await expect(picked(page), 'the next one inside').toHaveCount(1);
  await away(page);
  await page.mouse.click(other.x, other.y);
  await expect(picked(page), 'outside again: the group').toHaveCount(3);
  const lone = await member(page, 600);
  await page.keyboard.down('Shift');
  await page.mouse.click(lone.x, lone.y);
  await expect(picked(page)).toHaveCount(4);
  await page.mouse.click(other.x, other.y);
  await page.keyboard.up('Shift');
  await expect(picked(page), 'Shift+click on one of them').toHaveCount(1);
});

test('a group scaled at its corner: its frame does not jump when it is let go', async ({ page }, info) => {
  await start(page, info);
  const at = await member(page, 100);
  await page.mouse.click(at.x, at.y);
  const frame = page.locator('.oo-pdf-multi-selection'), box = (await frame.boundingBox())!;
  const from = { x: box.x + box.width, y: box.y + box.height };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 130, from.y + 90, { steps: 10 });
  const held = (await frame.boundingBox())!;
  await page.evaluate(() => {
    const seen: number[][] = (window as any).__frames = [];
    const look = () => { const r = document.querySelector('.oo-pdf-multi-selection')?.getBoundingClientRect(); if (r) seen.push([r.width, r.height]); if (seen.length < 90) requestAnimationFrame(look); };
    look();
  });
  await page.mouse.up();
  await waitIdle(page);
  await expect.poll(() => page.evaluate(() => (window as any).__frames.length)).toBeGreaterThanOrEqual(90);
  const seen: number[][] = await page.evaluate(() => (window as any).__frames), end = (await frame.boundingBox())!;
  expect(Math.max(...seen.map(([width]) => width)), `widths ${[...new Set(seen.map(([width]) => Math.round(width)))]}`).toBeLessThan(Math.max(held.width, end.width) + 3);
  expect(Math.max(...seen.map(([, height]) => height))).toBeLessThan(Math.max(held.height, end.height) + 3);
  expect(Math.abs(end.width - held.width)).toBeLessThan(6);
});

test('the width set in the bar right after a freehand line is that line\'s, and the next one\'s', async ({ page }, info) => {
  await start(page, info);
  await selectPdfTool(page, 'Draw');
  await drag(page, await onScreen(page, 120, 400), await onScreen(page, 300, 460));
  await expect(page.locator('.oo-pdf-object.type-draw.is-selected')).toHaveCount(1);
  const width = page.getByRole('toolbar', { name: 'Draw options' }).getByRole('textbox', { name: 'Stroke width' });
  await width.fill('7');
  await width.press('Enter');
  await waitIdle(page);
  await drag(page, await onScreen(page, 420, 400), await onScreen(page, 600, 460));
  const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'striche');
  const annots = (await PDFDocument.load(bytes, { updateMetadata: false })).getPages()[0].node.Annots()!;
  const widths = Array.from({ length: annots.size() }, (_, index) => annots.lookup(index, PDFDict)).filter(dict => String(dict.get(PDFName.of('Subtype'))) === '/Ink')
    .map(dict => {
      const look = dict.lookup(PDFName.of('AP'), PDFDict).lookup(PDFName.of('N')) as PDFRawStream;
      return Number(/([\d.]+) w\b/u.exec(new TextDecoder().decode(decodePDFRawStream(look).decode()))?.[1]);
    });
  expect(widths).toEqual([7, 7]);
});
