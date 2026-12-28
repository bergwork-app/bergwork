// What a frame drawn with the mouse or Ctrl+A has selected moves with the arrow keys, as after a click (PowerPoint). The focus is outside the page
// then, and the key did nothing: 6 of 6 cases, 2026-12-26 (arrow-keys-after-marquee).
import { expect, test, type Page } from '@playwright/test';
import { gotoEditor, openPdf, recordToasts, shippedDefaults, waitIdle } from './support/editor';
import { selectPdfTool } from './util';
import { writeFileSync } from 'node:fs';
import { PDFDocument } from 'pdf-lib';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!) as any), viewport: { width: 1280, height: 860 } });
test.setTimeout(90_000);
const SIZE = 900;
const at = async (page: Page, x: number, y: number) => {
  const box = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
  return { x: box.x + box.width * x / SIZE, y: box.y + box.height * y / SIZE, scale: box.width / SIZE };
};
async function pull(page: Page, from: [number, number], to: [number, number]) {
  const a = await at(page, ...from), b = await at(page, ...to);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 8 });
  await page.mouse.up();
  await waitIdle(page);
}
const shapes = (page: Page) => page.locator('.oo-pdf-object.type-rect');
const places = async (page: Page) => (await Promise.all((await shapes(page).all()).map(one => one.boundingBox()))).map(box => ({ x: box!.x, y: box!.y })).sort((a, b) => a.x - b.x);

for (const [name, count, choose] of [
  ['a frame around two shapes', 2, (page: Page) => pull(page, [80, 100], [520, 300])],
  ['a frame around one shape', 1, (page: Page) => pull(page, [80, 100], [280, 300])],
  ['Ctrl+A', 2, async (page: Page) => { await page.keyboard.press('Control+a'); await waitIdle(page); }],
] as Array<[string, number, (page: Page) => Promise<void>]>) {
  test(`${name}, then the arrow keys: what is selected moves, Undo brings it back`, async ({ page }, info) => {
    const pdf = await PDFDocument.create(), path = info.outputPath('blank.pdf');
    pdf.addPage([SIZE, SIZE]);
    writeFileSync(path, await pdf.save());
    const recorder = await recordToasts(page);
    await gotoEditor(page);
    await openPdf(page, path);
    for (const x of [120, 320]) { await selectPdfTool(page, 'Rect'); await pull(page, [x, 140], [x + 120, 230]); }
    await selectPdfTool(page, 'Select');
    await page.keyboard.press('Escape');
    const free = await at(page, 700, 700);
    await page.mouse.click(free.x, free.y);
    const before = await places(page), view = page.locator('.oo-pdf-viewport'), top = await view.evaluate(node => [node.scrollLeft, node.scrollTop]);
    await choose(page);
    for (let press = 0; press < 3; press += 1) await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Shift+ArrowDown');
    await waitIdle(page);
    const { scale } = await at(page, 0, 0);
    const moved = async () => (await places(page)).map((box, index) => [Math.round((box.x - before[index].x) / scale), Math.round((box.y - before[index].y) / scale)]);
    await expect.poll(moved, { timeout: 15_000 }).toEqual([[3, 10], count > 1 ? [3, 10] : [0, 0]]);
    expect(await view.evaluate(node => [node.scrollLeft, node.scrollTop]), 'the view stays').toEqual(top);
    for (let step = 0; step < 6 && (await moved()).flat().some(Boolean); step += 1) { await page.keyboard.press('Control+z'); await waitIdle(page); }
    await expect.poll(moved, { timeout: 15_000 }).toEqual([[0, 0], [0, 0]]);
    expect(recorder.toasts.filter(toast => toast.type === 'error')).toEqual([]);
    expect(recorder.errors).toEqual([]);
  });
}

async function twoShapes(page: Page, path: string) {
  const pdf = await PDFDocument.create();
  pdf.addPage([SIZE, SIZE]);
  writeFileSync(path, await pdf.save());
  await gotoEditor(page);
  await openPdf(page, path);
  for (const x of [120, 320]) { await selectPdfTool(page, 'Rect'); await pull(page, [x, 140], [x + 120, 230]); }
  await selectPdfTool(page, 'Select');
  await page.keyboard.press('Escape');
  const free = await at(page, 700, 700);
  await page.mouse.click(free.x, free.y);
}

test('with the focus in a field of Properties or in a colour choice the arrow keys move neither the shapes nor the view', async ({ page }, info) => {
  await twoShapes(page, info.outputPath('blank.pdf'));
  await pull(page, [80, 100], [520, 300]);
  const trigger = page.getByRole('button', { name: 'Properties', exact: true }).first(), panel = page.locator('.oo-pdf-inspector').filter({ visible: true }).first();
  if (!await panel.count()) await trigger.click();
  await expect(panel).toBeVisible();
  const view = page.locator('.oo-pdf-viewport'), before = await places(page), scroll = () => view.evaluate(node => [node.scrollLeft, node.scrollTop]), top = await scroll();
  const press = async (where: string) => {
    for (const key of ['ArrowRight', 'ArrowLeft', 'ArrowRight', 'Shift+ArrowRight', 'ArrowRight']) await page.keyboard.press(key);
    await waitIdle(page);
    expect(await places(page), `${where}: the shapes stay`).toEqual(before);
    expect(await scroll(), `${where}: the view stays`).toEqual(top);
  };
  const fields = panel.locator('input:not([type="color"]):not([type="range"]):not([type="checkbox"]):not([type="radio"]):enabled').filter({ visible: true });
  await fields.first().focus();
  expect(await page.evaluate(() => Boolean(document.activeElement?.closest('.oo-pdf-inspector') && document.activeElement.matches('input')))).toBe(true);
  await press('a field of Properties');
  await page.keyboard.press('Escape');
  const edge = await at(page, 121, 185);
  await page.mouse.click(edge.x, edge.y); // one shape: its colours stand in the panel
  const well = panel.locator('input[type="color"]').filter({ visible: true }).first();
  await well.focus();
  expect(await page.evaluate(() => (document.activeElement as HTMLInputElement | null)?.type)).toBe('color');
  await press('the colour well of Properties');
  await page.locator('.oo-pdf-mini-toolbar').getByRole('button', { name: 'Fill colour', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Fill colour' })).toBeVisible();
  await press('the open colour choice of the bar');
});

test('held arrow keys on a frame selection make as many Undo steps as on one shape that was clicked', async ({ page }, info) => {
  await twoShapes(page, info.outputPath('blank.pdf'));
  const { scale } = await at(page, 0, 0), start = await places(page);
  const undoSteps = async () => {
    for (let press = 0; press < 12; press += 1) await page.keyboard.down('ArrowRight'); // from the second on as a held key repeats
    await page.keyboard.up('ArrowRight');
    await waitIdle(page);
    await expect.poll(async () => Math.round(((await places(page))[0].x - start[0].x) / scale), { timeout: 15_000 }).toBe(12);
    let steps = 0;
    while (Math.round(((await places(page))[0].x - start[0].x) / scale) > 0 && steps < 20) { await page.keyboard.press('Control+z'); await waitIdle(page); await page.waitForTimeout(150); steps += 1; }
    return steps;
  };
  const first = await at(page, 121, 185);
  await page.mouse.click(first.x, first.y);
  const clicked = await undoSteps();
  await page.keyboard.press('Escape');
  await pull(page, [80, 100], [520, 300]);
  const framed = await undoSteps();
  console.log(`ERG held arrow keys: ${clicked} Undo steps after a click, ${framed} after a frame`);
  expect(framed).toBe(clicked);
});

for (const [name, keys] of [['Ctrl+C and Ctrl+V', ['Control+c', 'Control+v']], ['Ctrl+D', ['Control+d']]] as const) {
  test(`${name}, then the arrow keys: the copy moves, the original stays`, async ({ page }, info) => {
    await twoShapes(page, info.outputPath('blank.pdf'));
    const { scale } = await at(page, 0, 0), before = await places(page), edge = await at(page, 121, 185);
    await page.mouse.click(edge.x, edge.y);
    await waitIdle(page);
    for (const key of keys) await page.keyboard.press(key);
    await expect(shapes(page)).toHaveCount(3);
    await waitIdle(page);
    const fresh = (now: Awaited<ReturnType<typeof places>>) => now.filter(one => !before.some(other => Math.hypot(one.x - other.x, one.y - other.y) < 2));
    const [copy] = fresh(await places(page));
    for (let press = 0; press < 6; press += 1) await page.keyboard.press('Shift+ArrowDown');
    await waitIdle(page);
    await expect.poll(async () => {
      const now = await places(page), [moved, ...more] = fresh(now);
      return [more.length, Math.round((moved.y - copy.y) / scale), Math.round((moved.x - copy.x) / scale)];
    }, { timeout: 15_000 }).toEqual([0, 60, 0]);
  });
}
