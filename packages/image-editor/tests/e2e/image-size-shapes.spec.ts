import { expect, test, type Page } from '@playwright/test';
import { mountForTest } from './helpers';

/**
 * Image Size with a star and a text (click test 2026-12-26: the star stayed small in its grown frame). The picture afterwards is the
 * picture before at the new size, also after Undo, Redo, and saved and opened again.
 */
test.use({ viewport: { width: 1440, height: 900 } });
test.setTimeout(240_000);

async function at(page: Page, x: number, y: number): Promise<{ x: number; y: number }> {
  return page.evaluate(({ x, y }) => {
    const controller = (window as any).__editorForTests, session = controller.session;
    const view = session.viewport.viewPoint({ x, y }, session.document), rect = controller.canvasView.element.getBoundingClientRect();
    return { x: rect.left + view.x, y: rect.top + view.y };
  }, { x, y });
}
/** One digit per pixel of the export: 2 dark and solid, 1 there at all, 0 empty. The bytes themselves take a minute to hand over. */
interface Picture { width: number; height: number; pixels: string }
const picture = (page: Page): Promise<Picture> => page.evaluate(async () => {
  const bitmap = await createImageBitmap(await (window as any).__handle.exportImage({ format: 'png' }) as Blob);
  const canvas = Object.assign(document.createElement('canvas'), { width: bitmap.width, height: bitmap.height });
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  context.drawImage(bitmap, 0, 0);
  const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height), rows: string[] = [];
  for (let y = 0; y < bitmap.height; y++) {
    let row = '';
    for (let at = y * bitmap.width * 4; at < (y + 1) * bitmap.width * 4; at += 4) {
      row += data[at + 3]! > 127 && data[at]! + data[at + 1]! + data[at + 2]! < 380 ? 2 : data[at + 3]! >= 90 ? 1 : 0;
    }
    rows.push(row);
  }
  return { width: bitmap.width, height: bitmap.height, pixels: rows.join('') };
});
const dark = ({ width, height, pixels }: Picture, x: number, y: number) => pixels[Math.floor(y * height) * width + Math.floor(x * width)] === '2';
/** The area dark in both pictures over the area dark in either, at the same place of the whole; per half of the picture. */
function agreement(one: Picture, two: Picture, from: number, to: number): number {
  let both = 0, either = 0;
  for (let y = 0; y < 420; y++) for (let x = Math.floor(from * 640); x < to * 640; x++) {
    const a = dark(one, (x + 0.5) / 640, (y + 0.5) / 420), b = dark(two, (x + 0.5) / 640, (y + 0.5) / 420);
    if (a && b) both++;
    if (a || b) either++;
  }
  expect(either).toBeGreaterThan(300);
  return both / either;
}
/** Where the letters in the right half lie, in thousandths of the picture: left, top, right, bottom. */
function letters({ width, height, pixels }: Picture): number[] {
  let left = Infinity, top = Infinity, right = -1, bottom = -1;
  for (let y = 0; y < height; y++) for (let x = Math.ceil(width / 2); x < width; x++) {
    if (pixels[y * width + x] === '0') continue;
    left = Math.min(left, x); right = Math.max(right, x + 1); top = Math.min(top, y); bottom = Math.max(bottom, y + 1);
  }
  return [left / width, top / height, right / width, bottom / height].map((part) => part * 1000);
}
async function resize(page: Page, width: number): Promise<void> {
  await page.keyboard.press('Control+Alt+i');
  await page.getByTestId('imageSizeWidth').fill(String(width));
  await page.getByTestId('imageSizeOK').click();
  await expect(page.getByTestId('canvasDimensions')).toHaveText(`${width.toLocaleString('en')} × ${Math.round(width * 420 / 640)} px`);
  await page.waitForTimeout(1_000);
}

for (const width of [1280, 960, 320]) {
  test(`a star and a text at ${width} px look like the picture before`, async ({ page }, info) => {
    await mountForTest(page);
    await page.getByTestId('widthInput').fill('640');
    await page.getByTestId('heightInput').fill('420');
    await page.getByTestId('createCanvas').click();
    await expect(page.getByTestId('layer-row')).toHaveCount(1);
    await page.getByTestId('tool-shape').click();
    await page.getByTestId('vector-kind-Star').click();
    const from = await at(page, 60, 80), to = await at(page, 260, 300);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 6 });
    await page.mouse.up();
    await page.getByTestId('tool-text').click();
    await expect(page.locator('[data-testid="text-bar"][data-engine="ready"]')).toBeVisible({ timeout: 90_000 });
    const text = await at(page, 340, 220);
    await page.mouse.click(text.x, text.y);
    await expect(page.getByTestId('text-commit')).toBeVisible();
    await page.keyboard.type('Hallo Welt');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('text-commit')).toHaveCount(0);
    await page.waitForTimeout(1_000);
    const before = await picture(page);
    await page.screenshot({ path: info.outputPath('vorher.png') });

    // Thin letters cover little of each other at another size: their place and extent are compared, to a pixel and a half of the
    // smaller picture.
    const slack = 1500 / Math.min(width, 640) * 640 / 420;
    const same = async (what: string) => {
      const now = await picture(page);
      expect.soft(agreement(before, now, 0, 0.5), `${what}: the star`).toBeGreaterThan(0.95);
      const wanted = letters(before), got = letters(now);
      expect.soft(got.every((edge, side) => Math.abs(edge - wanted[side]!) <= slack), `${what}: the text at ${got.map(Math.round)}, wanted ${wanted.map(Math.round)}`).toBe(true);
    };
    await resize(page, width);
    await page.screenshot({ path: info.outputPath('nachher.png') });
    await same('resized');
    await page.keyboard.press('Control+z');
    await expect(page.getByTestId('canvasDimensions')).toHaveText('640 × 420 px');
    await page.waitForTimeout(1_000);
    await same('Undo');
    await page.keyboard.press('Control+Shift+z');
    await expect(page.getByTestId('canvasDimensions')).toHaveText(`${width.toLocaleString('en')} × ${Math.round(width * 420 / 640)} px`);
    await page.waitForTimeout(1_000);
    await same('Redo');
    await page.evaluate(async () => { const h = (window as any).__handle; await h.openProject(await h.saveProject()); });
    await page.waitForTimeout(2_000);
    await same('saved and opened');
  });
}
