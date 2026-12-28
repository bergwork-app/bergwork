// A text box with one word bold and larger, copied: the copy had the look of the box only, and what was cut out had lost it for good (hand test and
// a second finding, 2026-12-27). Pasted as it stands on the page, the file was right but the browser's plain text stood over it in
// another document. So the screen is looked at, too: at once, and after the page was drawn anew.
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import { decodePng } from '../helpers/drag-composition-pixels';
import { gotoEditor, openPdf, shippedDefaults, waitIdle } from './support/editor';
import { at, bar, BOX, boxes, content, H, listen, saved, settle, type, W, writeBox } from './support/text-box';
import { selectPdfTool } from './util';

test.describe.configure({ mode: 'parallel', timeout: 150_000 });
test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!) as any), viewport: { width: 1280, height: 900 } });
test.beforeEach(({ page }) => page.addInitScript(() => Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined })));

const TEXT = 'Meet in the yard', LOOK = '700 normal 30,400 normal 18', FREE = [300, 330] as const; // paper without anything
async function plan(info: TestInfo, name: string) {
  const doc = await PDFDocument.create(), path = info.outputPath(`${name}.pdf`);
  doc.addPage([W, H]);
  writeFileSync(path, await doc.save());
  return path;
}
/** The dark pixels in the box, column by column, without its frame. */
async function ink(page: Page, box: { x: number; y: number; width: number; height: number }) {
  const { rgba, width } = decodePng(await page.screenshot({ scale: 'css', clip: { x: Math.ceil(box.x) + 3, y: Math.ceil(box.y) + 3, width: Math.floor(box.width) - 6, height: Math.floor(box.height) - 6 } }));
  const columns: number[] = new Array(width).fill(0);
  for (let index = 0; index < rgba.length / 4; index += 1) if (rgba[index * 4] + rgba[index * 4 + 1] + rgba[index * 4 + 2] < 360) columns[index % width] += 1;
  return columns;
}
const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);
const inkOf = async (page: Page, index = 0) => ink(page, (await boxes(page).nth(index).boundingBox())!);
/** The box, its first word bold and at 30 pt; gives what is seen of it. */
async function start(page: Page, info: TestInfo) {
  const fine = await listen(page);
  await gotoEditor(page);
  await openPdf(page, await plan(info, 'first'));
  await writeBox(page, TEXT);
  await page.mouse.dblclick(...await at(page, ...BOX), { delay: 25 });
  await expect(page.locator('textarea:focus')).toHaveCount(1);
  await page.keyboard.press('Control+Home');
  for (let index = 0; index < 4; index += 1) await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('Control+b');
  await settle(page);
  const size = bar(page).getByRole('textbox', { name: 'Rich text size', exact: true });
  await size.click();
  await size.fill('30');
  await size.press('Enter');
  await settle(page);
  await page.keyboard.press('Escape');
  await settle(page);
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await content(page))[0]?.look).toBe(LOOK);
  await page.mouse.click(...await at(page, ...FREE));
  await page.waitForTimeout(600);
  const seen = await inkOf(page);
  expect(sum(seen)).toBeGreaterThan(200);
  await page.mouse.click(...await at(page, ...BOX));
  await expect(bar(page)).toBeVisible();
  return { fine, seen };
}
async function redraw(page: Page) {
  for (const steps of [-300, 300]) {
    await page.mouse.move(...await at(page, ...FREE));
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, steps);
    await page.keyboard.up('Control');
    await page.waitForTimeout(900);
  }
  await waitIdle(page);
}
/** The box `index` looks like the first one did, neither more nor less. */
async function same(page: Page, seen: number[], index: number, when: string) {
  const zoomed = (await boxes(page).nth(index).boundingBox())!.width / seen.length;
  if (zoomed > 1.15 || zoomed < 0.9) throw new Error(`${when}: the page has another zoom (${zoomed})`);
  await expect.poll(async () => { const now = await inkOf(page, index); return Math.abs(sum(now) - sum(seen)) / sum(seen); }, { message: when, timeout: 4_000 }).toBeLessThan(0.05);
  const now = await inkOf(page, index);
  expect(now.filter((count, column) => Math.abs(count - (seen[column] || 0)) > 3).length, `${when}: letters at another place`).toBeLessThan(6);
}

const WAYS: Record<string, { act: (page: Page, info: TestInfo) => Promise<void>; left: number }> = {
  copied: { left: 1, act: async page => { await page.keyboard.press('Control+c'); await settle(page); await page.keyboard.press('Control+v'); } },
  cut: { left: 0, act: async page => { await page.keyboard.press('Control+x'); await settle(page); await expect(boxes(page)).toHaveCount(0); await page.keyboard.press('Control+v'); } },
  duplicated: { left: 1, act: page => page.keyboard.press('Control+d') },
  'copied by dragging': { left: 1, act: async page => {
    await page.mouse.move(...await at(page, ...BOX));
    await page.mouse.down();
    await page.mouse.move(...await at(page, BOX[0], BOX[1] + 40), { steps: 5 });
    await page.keyboard.down('Control');
    await page.mouse.move(...await at(page, BOX[0], BOX[1] + 90), { steps: 8 });
    await page.mouse.up();
    await page.keyboard.up('Control');
  } },
  'copied into another document': { left: 0, act: async (page, info) => {
    await page.keyboard.press('Control+c');
    await settle(page);
    await openPdf(page, await plan(info, 'second'));
    await selectPdfTool(page, 'Select');
    await page.mouse.click(...await at(page, 60, 300));
    await page.keyboard.press('Control+v');
  } },
};
for (const [name, { act, left }] of Object.entries(WAYS)) test(`${name}: the words keep their look, the text stands there once`, async ({ page }, info) => {
  const { fine, seen } = await start(page, info);
  await act(page, info);
  await expect(boxes(page)).toHaveCount(left + 1);
  // The browser's own text stands in only until the page has drawn the copy.
  await expect(page.locator('.oo-pdf-sheet .oo-pdf-object.type-text .oo-pdf-object-content')).toHaveCount(0, { timeout: 4_000 });
  await page.screenshot({ path: info.outputPath('at-once.png') });
  if (left && name !== 'copied by dragging') { // away from the first one, it lies on it
    const from = (await boxes(page).nth(1).boundingBox())!;
    await page.mouse.move(from.x + 60, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + 60, from.y + from.height / 2 + 90, { steps: 10 });
    await page.mouse.up();
    await settle(page);
  }
  await page.keyboard.press('Escape');
  await page.mouse.click(...await at(page, ...FREE));
  await same(page, seen, left, 'pasted');
  if (left) await same(page, seen, 0, 'the first one');
  await redraw(page);
  await page.screenshot({ path: info.outputPath('drawn-anew.png') });
  await same(page, seen, left, 'drawn anew');
  await fine();
  expect((await content(page)).map((item: any) => `${item.text}: ${item.look}`)).toEqual(new Array(left + 1).fill(`${TEXT}: ${LOOK}`));

  // Written on, taken back, saved and opened again.
  const box = (await boxes(page).nth(left).boundingBox())!, sheet = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
  await type(page, ' at six', (box.x + 100 - sheet.x) / sheet.width * W, (box.y + box.height / 2 - sheet.y) / sheet.height * H);
  await expect.poll(async () => (await content(page)).map((item: any) => `${item.text}: ${item.look}`).at(-1)).toBe(`${TEXT} at six: ${LOOK}`);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+z');
  await settle(page);
  expect((await content(page)).map((item: any) => item.text)).toEqual(new Array(left + 1).fill(TEXT));
  const { file, fonts, text } = await saved(page, info, 'saved');
  expect(text.split(TEXT).length - 1).toBe(left + 1);
  expect(fonts).toMatch(/Bold/u);
  const heights = [...String(spawnSync('pdftotext', ['-bbox', file, '-']).stdout).matchAll(/yMin="([\d.]+)" xMax="[\d.]+" yMax="([\d.]+)">Meet</gu)].map(([, top, bottom]) => Number(bottom) - Number(top));
  expect(heights).toHaveLength(left + 1);
  for (const height of heights) expect(height, 'the first word is the large one').toBeGreaterThan(26);
  expect((await PDFDocument.load(readFileSync(file))).getPageCount()).toBe(1);
  await openPdf(page, file);
  await page.waitForTimeout(1_000);
  await page.screenshot({ path: info.outputPath('opened-again.png') });
  await fine();
});
