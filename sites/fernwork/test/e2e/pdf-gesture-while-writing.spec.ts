import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import * as PDFLib from 'pdf-lib';
import { decodePng } from '../helpers/drag-composition-pixels';
import { gotoEditor, openPdf, recordToasts, shippedDefaults, waitIdle } from './support/editor';
import { installTransactionRejector } from './transaction-rejector';
import { clickAndDownload, openToolbarPopover, selectPdfTool } from './util';
import { readMeasureData } from '../../../../packages/pdf-editor/src/pdf-editor/engine/measure-annotations.js';

// Click test 2026-12-26 on a large plan: the grip in the middle of a chain's section, pulled away from the line, froze at its first step.
// The screen went on showing a point the file did not have, after clicks and Escape too. What is shown is what the file gets: for every
// gesture on measurements and shapes, also while the change before is still being written, and when a change is refused.
test.describe.configure({ mode: 'parallel' });
test.beforeEach(({ page }) => page.addInitScript(() =>
  Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined })));
test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!) as any), viewport: { width: 1280, height: 800 } });

type P = { x: number; y: number };
const SIZE = 1000; // square: a point of the page as shown is the same at every turn
const points = '.oo-pdf-measure-handle:not(.is-add)';

async function onScreen(page: Page, x: number, y: number) {
  const box = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
  return { x: box.x + box.width * x / SIZE, y: box.y + box.height * y / SIZE };
}
async function start(page: Page, info: TestInfo, rotation = 0) {
  const plan = await PDFLib.PDFDocument.create();
  plan.addPage([SIZE, SIZE]).setRotation(PDFLib.degrees(rotation));
  const path = info.outputPath('plan.pdf');
  writeFileSync(path, await plan.save({ useObjectStreams: false }));
  await installTransactionRejector(page);
  const recorder = await recordToasts(page);
  await gotoEditor(page);
  await openPdf(page, path);
  return recorder;
}
/** The mouse, in small steps, without snapping; `seen` runs before it lets go. */
async function drag(page: Page, from: P, to: P, seen?: () => Promise<unknown>) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.keyboard.down('Alt');
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 8 });
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await seen?.();
  await page.mouse.up();
  await page.keyboard.up('Alt');
}
async function measure(page: Page, tool: string, xs: number[], y = 400) {
  await (await openToolbarPopover(page, 'Markup')).getByRole('button', { name: tool, exact: true }).click();
  await page.keyboard.down('Alt');
  for (const x of xs) { const p = await onScreen(page, x, y); await page.mouse.move(p.x, p.y, { steps: 3 }); await page.mouse.click(p.x, p.y); }
  await page.keyboard.up('Alt');
  if (tool === 'Dimension chain') await page.keyboard.press('Enter');
  await waitIdle(page);
  await selectPdfTool(page, 'Select');
  const line = await onScreen(page, xs[0] + 20, y);
  await page.mouse.click(line.x, line.y);
  await expect(page.locator(points)).toHaveCount(xs.length);
}
const drawn = (page: Page) => page.locator('[data-measure-live] text').allTextContents();
/** The number behind a text of the page: "120 mm" reads 120. */
const numbers = (texts: string[]) => texts.map(text => Number(text.replace(/[^\d.]/gu, '')));
const slow = (page: Page, ms = 1500) => page.evaluate(delay => { (window as any).__pdfTransactionFault.delayNextApplyMs = delay; }, ms);
const refuse = (page: Page, ms = 1200) => page.evaluate(delay => Object.assign((window as any).__pdfTransactionFault, { remaining: 1, rejectionDelayMs: delay }), ms);
const written = (page: Page) => page.evaluate(() => (window as any).__fernworkPdfSession?.revision);

async function picture(page: Page) {
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.mouse.move(3, 500);
  await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur?.(); document.querySelectorAll('.toast').forEach(node => node.remove()); });
  await waitIdle(page);
  const [a, b] = [await onScreen(page, 60, 130), await onScreen(page, 940, 560)];
  const shot = () => page.screenshot({ clip: { x: Math.round(a.x), y: Math.round(a.y), width: Math.round(b.x - a.x), height: Math.round(b.y - a.y) } });
  // Once it stands still: two pictures in a row are the same.
  let last = await shot();
  await expect.poll(async () => { const next = await shot(), same = next.equals(last); last = next; return same; }, { intervals: [300] }).toBe(true);
  return last;
}
function differing(a: Buffer, b: Buffer) {
  const [p, q] = [decodePng(a), decodePng(b)];
  let count = 0;
  for (let i = 0; i < p.rgba.length; i += 4) if (Math.max(...[0, 1, 2].map(c => Math.abs(p.rgba[i + c] - q.rgba[i + c]))) > 90) count += 1;
  return count;
}
/** Nothing of a gesture is left, and the page shows what the saved file shows once it is opened. */
async function screenIsFile(page: Page, info: TestInfo, name: string) {
  await expect(page.locator('[data-measure-live], [data-annotation-lift], [data-interaction-draft]')).toHaveCount(0, { timeout: 20_000 });
  const shown = await picture(page);
  writeFileSync(info.outputPath(`${name}-schirm.png`), shown);
  const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), name);
  const path = info.outputPath(`${name}.pdf`);
  writeFileSync(path, bytes);
  await openPdf(page, path);
  await selectPdfTool(page, 'Select');
  const file = await picture(page);
  writeFileSync(info.outputPath(`${name}-datei.png`), file);
  expect(differing(shown, file), 'pixels of the screen that are not in the file').toBeLessThan(40);
  return bytes;
}
const itemsOf = async (bytes: Uint8Array) => (await readMeasureData(PDFLib, new Uint8Array(bytes))).pages[0].items;
const offsetOf = (item: any) => Math.abs(item.dimension?.offset || 0);

for (const rotation of [0, 270]) for (const [kind, xs] of [['Dimension chain', [150, 350, 750]], ['Distance', [350, 750]]] as [string, number[]][]) {
  test(`a point put into a ${kind.toLowerCase()} follows the mouse far off the line, page turned ${rotation}°`, async ({ page }, info) => {
    test.setTimeout(120_000);
    const recorder = await start(page, info, rotation);
    await measure(page, kind, xs);
    const grip = (await page.locator('.oo-pdf-measure-handle.is-add').last().boundingBox())!;
    const from = { x: grip.x + grip.width / 2, y: grip.y + grip.height / 2 };
    // First hardly off the line, then well off it and sideways: every step is seen.
    const values: number[][] = [];
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.keyboard.down('Alt');
    for (const [dx, dy] of [[-5, 17], [40, 80], [-90, 130], [-120, -60], [90, 60]]) {
      await page.mouse.move(from.x + dx, from.y + dy, { steps: 6 });
      await expect.poll(async () => numbers(await drawn(page)).join('|'), `the numbers go on, ${dx},${dy} off the grip`).not.toBe((values.at(-1) || []).join('|'));
      values.push(numbers(await drawn(page)));
    }
    expect(new Set(values.map(value => value.join('|'))).size, `the numbers at the five places: ${JSON.stringify(values)}`).toBe(5);
    await page.screenshot({ path: info.outputPath('ziehen.png') });
    await page.mouse.up();
    await page.keyboard.up('Alt');
    await waitIdle(page);
    await expect(page.locator(points)).toHaveCount(xs.length + 1);
    const [item] = await itemsOf(await screenIsFile(page, info, 'punkt'));
    expect(item.points).toHaveLength(xs.length + 1);
    expect(item.kind).toBe('chain');
    expect(recorder.toasts.filter(toast => toast.type.includes('error'))).toEqual([]);
    expect(recorder.errors).toEqual([]);
  });
}

test('Escape while a measurement is dragged takes the change back, the measurement stays chosen', async ({ page }, info) => {
  await start(page, info);
  await measure(page, 'Dimension chain', [150, 350, 750]);
  const before = await written(page), from = await onScreen(page, 200, 400);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 10, from.y + 90, { steps: 8 });
  await expect(page.locator('[data-measure-live]')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-measure-live]')).toHaveCount(0);
  await page.mouse.move(from.x + 30, from.y + 120, { steps: 4 });
  await page.mouse.up();
  await expect(page.locator(points)).toHaveCount(3);
  expect(await written(page)).toBe(before);
  const [item] = await itemsOf(await screenIsFile(page, info, 'escape'));
  expect(offsetOf(item)).toBeLessThan(0.01);
});

type Step = (page: Page) => Promise<unknown>;
// The chain lies at y 400 with its points at x 150, 350, 750; moved, its line lies at y 340.
const chainSteps: Record<string, Step> = {
  'move the line': async page => drag(page, await onScreen(page, 200, 400), await onScreen(page, 210, 340)),
  'put a point in': async page => {
    // Taking a point out takes a handle away as well: measured in that very moment, the last one has no place.
    let box: Awaited<ReturnType<ReturnType<Page['locator']>['boundingBox']>> = null;
    await expect.poll(async () => { box = await page.locator('.oo-pdf-measure-handle.is-add').last().boundingBox(); return box !== null; }).toBe(true);
    const from = { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 };
    await drag(page, from, { x: from.x + 40, y: from.y + 70 });
  },
  'move the first point': async page => drag(page, await onScreen(page, 150, 400), await onScreen(page, 110, 400)),
  'take the first point out': async page => { const p = await onScreen(page, 150, 400); await page.mouse.click(p.x, p.y); await page.keyboard.press('Delete'); },
  'delete it': async page => { const line = await onScreen(page, 300, 400); await page.mouse.click(line.x, line.y); await page.keyboard.press('Delete'); },
};
const CHAIN_PAIRS: [string, string, (items: any[]) => void][] = [
  ['move the line', 'put a point in', ([item]) => { expect(item.points).toHaveLength(4); expect(offsetOf(item)).toBeGreaterThan(50); }],
  ['put a point in', 'move the first point', ([item]) => { expect(item.points).toHaveLength(4); expect(Math.min(...item.points.map((p: P) => p.x))).toBeLessThan(115); }],
  ['move the first point', 'move the line', ([item]) => { expect(Math.min(...item.points.map((p: P) => p.x))).toBeLessThan(115); expect(offsetOf(item)).toBeGreaterThan(50); }],
  ['move the line', 'take the first point out', ([item]) => { expect(item.points).toHaveLength(2); expect(item.kind).toBe('distance'); expect(offsetOf(item)).toBeGreaterThan(50); }],
  ['take the first point out', 'put a point in', ([item]) => { expect(item.points).toHaveLength(3); expect(item.kind).toBe('chain'); }],
  ['put a point in', 'delete it', items => expect(items).toHaveLength(0)],
];
for (const [first, second, check] of CHAIN_PAIRS) {
  test(`a chain: ${second}, while "${first}" is still being written`, async ({ page }, info) => {
    test.setTimeout(120_000);
    const recorder = await start(page, info);
    await measure(page, 'Dimension chain', [150, 350, 750]);
    const before = await written(page);
    await slow(page);
    await chainSteps[first](page);
    await chainSteps[second](page);
    expect(await written(page), 'the second came before the first was written').toBe(before);
    await page.screenshot({ path: info.outputPath('gleich.png') });
    await waitIdle(page);
    await expect.poll(() => written(page)).toBe(before + 2);
    await page.screenshot({ path: info.outputPath('danach.png') });
    check(await itemsOf(await screenIsFile(page, info, 'kette')));
    expect(recorder.toasts.filter(toast => toast.type.includes('error'))).toEqual([]);
    expect(recorder.errors).toEqual([]);
  });
}
for (const name of ['move the line', 'put a point in', 'take the first point out', 'delete it']) {
  test(`a chain: "${name}" is refused: the page says so and shows the file again`, async ({ page }, info) => {
    test.setTimeout(120_000);
    const recorder = await start(page, info);
    await measure(page, 'Dimension chain', [150, 350, 750]);
    await refuse(page);
    await chainSteps[name](page);
    await expect.poll(() => recorder.toasts.filter(toast => toast.type === 'error').length, { timeout: 20_000 }).toBeGreaterThan(0);
    const [item] = await itemsOf(await screenIsFile(page, info, 'abgelehnt'));
    expect(item.points).toHaveLength(3);
    expect(offsetOf(item)).toBeLessThan(0.01);
  });
}

// --- shapes: a rectangle at 200…400 × 200…300, an ellipse at 600…760 × 420…500 ---------------------------------------------
const box = async (page: Page, type: string) => (await page.locator(`.oo-pdf-object.type-${type}`).boundingBox())!;
/** A place on the upper edge of the shape, turned with it. */
const edge = (page: Page, type: string) => page.locator(`.oo-pdf-object.type-${type}`).evaluate((node, along) => {
  const r = node.getBoundingClientRect(), m = new DOMMatrix(getComputedStyle(node).transform), { offsetWidth: w, offsetHeight: h } = node as HTMLElement;
  const p = new DOMMatrix([m.a, m.b, m.c, m.d, 0, 0]).transformPoint(new DOMPoint(w * along, 1 - h / 2));
  return { x: r.x + r.width / 2 + p.x, y: r.y + r.height / 2 + p.y };
}, type === 'rect' ? -0.2 : 0);
const settled = (page: Page) => expect(page.locator('[data-annotation-lift], [data-interaction-draft]')).toHaveCount(0, { timeout: 20_000 });
const shapeSteps: Record<string, Step> = {
  move: async page => { const e = await edge(page, 'rect'); await drag(page, e, { x: e.x + 60, y: e.y + 50 }); },
  resize: async page => {
    const r = (await page.locator('.oo-pdf-object.type-rect.is-selected > .oo-pdf-resize.se').boundingBox())!, from = { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    await drag(page, from, { x: from.x + 70, y: from.y + 40 });
  },
  turn: async page => { const r = await box(page, 'rect'); await drag(page, { x: r.x + r.width + 12, y: r.y - 12 }, { x: r.x + r.width + 50, y: r.y + 60 }); },
  'the group moves': async page => { const e = await edge(page, 'rect'); await drag(page, e, { x: e.x + 40, y: e.y + 45 }); },
  group: async page => {
    const [a, b] = [await edge(page, 'rect'), await edge(page, 'ellipse')];
    await page.mouse.click(a.x, a.y);
    await page.keyboard.down('Shift');
    await page.mouse.click(b.x, b.y);
    await page.keyboard.up('Shift');
    await page.keyboard.press('Control+g');
  },
};
async function shapes(page: Page) {
  for (const [tool, a, b] of [['Ellipse', [600, 420], [760, 500]], ['Rect', [200, 200], [400, 300]]] as [string, [number, number], [number, number]][]) {
    await selectPdfTool(page, tool);
    await drag(page, await onScreen(page, ...a), await onScreen(page, ...b));
    await waitIdle(page);
  }
  await selectPdfTool(page, 'Select');
  await page.keyboard.press('Escape');
  const e = await edge(page, 'rect');
  await page.mouse.click(e.x, e.y);
  await expect(page.locator('.oo-pdf-object.type-rect.is-selected')).toHaveCount(1);
}
const geometry = (page: Page) => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.oo-pdf-object')].map(node => {
  const m = new DOMMatrix(getComputedStyle(node).transform), r = node.getBoundingClientRect(), s = node.closest('.oo-pdf-page-surface')!.getBoundingClientRect();
  return { x: Math.round(r.x + r.width / 2 - s.x), y: Math.round(r.y + r.height / 2 - s.y), w: node.offsetWidth, h: node.offsetHeight, turn: Math.round(Math.atan2(m.b, m.a) * 180 / Math.PI) };
}).sort((a, b) => a.x - b.x));
for (const [first, second] of [['move', 'resize'], ['resize', 'turn'], ['turn', 'move'], ['move', 'move'], ['group', 'the group moves']]) {
  test(`a shape: ${second}, while "${first}" is still being written`, async ({ page }, info) => {
    test.setTimeout(120_000);
    const recorder = await start(page, info);
    await shapes(page);
    // The same two with time in between are the measure.
    await shapeSteps[first](page);
    await waitIdle(page);
    await shapeSteps[second](page);
    await waitIdle(page);
    await settled(page);
    const calm = await geometry(page);
    await page.keyboard.press('Control+z');
    await waitIdle(page);
    await page.keyboard.press('Control+z');
    await waitIdle(page);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    const e = await edge(page, 'rect');
    await page.mouse.click(e.x, e.y);
    await expect(page.locator('.oo-pdf-object.type-rect.is-selected')).toHaveCount(1);
    await settled(page);
    await slow(page);
    await shapeSteps[first](page);
    await shapeSteps[second](page);
    await page.screenshot({ path: info.outputPath('gleich.png') });
    await waitIdle(page);
    await expect.poll(async () => {
      const now = await geometry(page);
      return now.length === calm.length && now.every((one, index) => (['x', 'y', 'w', 'h', 'turn'] as const).every(key => Math.abs(one[key] - calm[index][key]) <= 2)) ? 'as with time' : JSON.stringify({ now, calm });
    }, { timeout: 20_000 }).toBe('as with time');
    await screenIsFile(page, info, 'form');
    expect(recorder.toasts.filter(toast => toast.type.includes('error'))).toEqual([]);
    expect(recorder.errors).toEqual([]);
  });
}
for (const name of ['move', 'resize', 'turn', 'group']) {
  test(`a shape: "${name}" is refused: the page says so and shows the file again`, async ({ page }, info) => {
    test.setTimeout(120_000);
    const recorder = await start(page, info);
    await shapes(page);
    const before = await geometry(page);
    await refuse(page);
    await shapeSteps[name](page);
    await expect.poll(() => recorder.toasts.filter(toast => toast.type === 'error').length, { timeout: 20_000 }).toBeGreaterThan(0);
    await expect.poll(() => geometry(page)).toEqual(before);
    await screenIsFile(page, info, 'abgelehnt');
  });
}
