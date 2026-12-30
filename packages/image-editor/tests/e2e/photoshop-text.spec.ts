import { expect, test, type Page } from '@playwright/test';
import { mountForTest } from './helpers';

const idle = (page: Page) => page.evaluate(() => (window as any).__editorForTests.whenFullyResolved());
/** Bounds of everything opaque in the finished picture, as the canvas shows it and the exports write it. */
const ink = (page: Page) => page.evaluate(async () => {
  const editor = (window as any).__editorForTests, { document } = editor.session, { width, height } = document;
  await editor.whenFullyResolved();
  const pixels = editor.canvas.readRegion(document, 0, 0, width, height);
  let left = width, top = height, right = -1, bottom = -1;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (pixels[(y * width + x) * 4 + 3] > 127) {
    left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y);
  }
  return { left, top, right, bottom };
});
const frame = (page: Page) => page.evaluate(() => { const { origin, size } = (window as any).__editorForTests.session.activeLayer.transform; return { x: origin.x, y: origin.y, width: size.width, height: size.height }; });
/** Screen position of a document point. */
async function at(page: Page, x: number, y: number) {
  const pane = (await page.getByTestId('canvas-pane').boundingBox())!;
  const point = await page.evaluate(({ x, y }) => { const { session } = (window as any).__editorForTests; return session.viewport.viewPoint({ x, y }, session.document); }, { x, y });
  return { x: pane.x + point.x, y: pane.y + point.y };
}
type Box = Awaited<ReturnType<typeof ink>>;
const near = (box: Box, wanted: Box, by: number) => {
  for (const side of ['left', 'top', 'right', 'bottom'] as const) expect(Math.abs(box[side] - wanted[side]), `${side}: ${JSON.stringify(box)} for ${JSON.stringify(wanted)}`).toBeLessThanOrEqual(by);
};
const moved = (box: Box, dx: number, dy: number): Box => ({ left: box.left + dx, right: box.right + dx, top: box.top + dy, bottom: box.bottom + dy });

for (const weight of [400, 700]) test(`text of a Photoshop file (weight ${weight}) goes along when it is dragged, stays there after saving, and does not jump when it is edited`, async ({ page }) => {
  test.slow();
  await mountForTest(page, { fileTargets: true });
  await page.waitForFunction(() => !!(window as any).__editorForTests.canvas);
  await page.evaluate((weight) => {
    const { session } = (window as any).__editorForTests;
    session.createNewProject(500, 400, 'Plakat');
    session.createPointText({ x: 90, y: 180 }, 'Samstag', { schemaVersion: 1, fontFamily: 'Noto Sans', fontStyle: 'normal', fontWeight: weight, fontSize: 48,
      color: { red: 0, green: 0, blue: 0, alpha: 1 }, tracking: 0, kerning: 'metric', leading: null, baselineShift: 0, features: {}, axes: { wght: weight } }); // as the style menu sets it
    (window as any).__pickerAnswer = 'Plakat.psd';
  }, weight);
  await expect.poll(async () => (await ink(page)).right, { timeout: 60_000 }).toBeGreaterThan(200);
  const made = await ink(page), madeFrame = await frame(page);
  await page.getByTestId('compositor-editor').press('ControlOrMeta+Shift+s');
  await expect.poll(() => page.evaluate(() => (window as any).__targetWrites.at(-1)?.name)).toBe('Plakat.psd');
  await page.evaluate(async () => {
    const load = (path: string): Promise<any> => import(/* @vite-ignore */ path);
    const { readPsdDocumentManaged } = await load('/src/io/psd/reader.ts'), editor = (window as any).__editorForTests;
    editor.openPsd(await readPsdDocumentManaged(new Uint8Array(await (window as any).__targetWrites.at(-1).blob.arrayBuffer())), 'Plakat.psd', null);
    editor.session.selectLayer(editor.session.document.layers.find((layer: any) => layer.kind === 'text').id);
  });
  await idle(page);
  near(await ink(page), made, 0);
  // The frame hangs on the first baseline. It used to come back one line too high.
  const opened = await frame(page);
  expect(Math.abs(opened.x - madeFrame.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(opened.y - madeFrame.y)).toBeLessThanOrEqual(1);

  await page.getByTestId('tool-move').click();
  const from = await at(page, (made.left + made.right) / 2, (made.top + made.bottom) / 2);
  const to = await at(page, (made.left + made.right) / 2 + 60, (made.top + made.bottom) / 2 - 70);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 6 });
  await page.mouse.up();
  await idle(page);
  const box = await frame(page), dx = Math.round(box.x - opened.x), dy = Math.round(box.y - opened.y);
  expect(Math.abs(dx - 60)).toBeLessThanOrEqual(10); // guides may catch it
  expect(Math.abs(dy + 70)).toBeLessThanOrEqual(10);
  near(await ink(page), moved(made, dx, dy), 1);
  // Only moved: neither scaled by the rounding of its frame (201.6 px wide) nor drawn anew, perhaps in another font.
  expect({ width: box.width, height: box.height }).toEqual({ width: opened.width, height: opened.height });
  // The frame of regular text is an estimate (201.6); bold text is wider than that and has the whole pixels of its picture.
  if (weight === 400) expect(opened.width % 1).not.toBe(0);
  expect(await page.evaluate(() => !!(window as any).__editorForTests.session.activeLayer.raster)).toBe(true);

  await page.evaluate(async () => { const editor = (window as any).__editorForTests; await editor.openArchive(await editor.archive(), 'Again.fwimg'); });
  await idle(page);
  near(await ink(page), moved(made, dx, dy), 1);

  // Typing draws the text anew from its description.
  await page.getByTestId('tool-move').click();
  await page.getByTestId('text-thumb').dblclick();
  await expect(page.getByTestId('text-commit')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type('s');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Escape');
  await expect.poll(() => page.evaluate(() => (window as any).__editorForTests.session.document.layers.find((layer: any) => layer.kind === 'text').raster)).toBeNull();
  await idle(page);
  await expect.poll(async () => (await ink(page)).right).toBeGreaterThan(0);
  near(await ink(page), moved(made, dx, dy), 2);
});
