import { expect, test, type Page, type Request, type TestInfo } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { busyNotices, gotoEditor, openPdf, planFixture, shippedDefaults, waitIdle } from './support/editor';
import { clickAndDownload, openToolbarPopover, selectPdfTool } from './util';

// On fernwork.net "Eingang West" in a rectangle was still being applied after 60 s, and nothing of it was to be seen
// (2026-12-23): every first text waited for all bundled fonts, 12 MB with Chinese. Here the fonts come slowly or not at all.
test.beforeEach(({ page }) => page.addInitScript(() =>
  Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined })));
test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!) as any) });
test.describe.configure({ timeout: 120_000 });
const FONTS = /\/fallback-fonts\//u;
const PLAIN = 'Größe, Übergänge, € „Zitat“ – …', POLISH = 'Brama Łódź', MIXED = 'Halle Ωμέγα 入口 West';

const at = async (page: Page, fx: number, fy: number) => {
  const box = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
  return { x: box.x + box.width * fx, y: box.y + box.height * fy };
};
/** Every way a text new to the page is typed; the text stands in this part of the page. */
const PLACE = { left: 0.5, top: 0.08, right: 0.86, bottom: 0.21 };
const WAYS: Record<string, (page: Page, text: string) => Promise<void>> = {
  'a drawn shape': async (page, text) => {
    await selectPdfTool(page, 'Rect');
    const [a, b] = [await at(page, PLACE.left, PLACE.top), await at(page, PLACE.right, PLACE.bottom)];
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 6 });
    await page.mouse.up();
    await waitIdle(page);
    await page.keyboard.type(text);
    await page.keyboard.press('Escape');
  },
  'a new text': async (page, text) => {
    await selectPdfTool(page, 'Text');
    const point = await at(page, PLACE.left + 0.02, PLACE.top + 0.04);
    await page.mouse.click(point.x, point.y);
    await page.waitForTimeout(500);
    await page.keyboard.type(text);
    await page.keyboard.press('Control+Enter');
  },
  'a text box': async (page, text) => {
    await (await openToolbarPopover(page, 'Markup')).getByRole('button', { name: 'Text box', exact: true }).click();
    await page.getByRole('radiogroup', { name: 'Text box style' }).getByRole('radio', { name: 'Box' }).click();
    const point = await at(page, PLACE.left + 0.02, PLACE.top + 0.04);
    await page.mouse.click(point.x, point.y);
    await page.waitForTimeout(500);
    await page.keyboard.type(text);
    await page.keyboard.press('Control+Enter');
  },
};
async function start(page: Page) {
  await gotoEditor(page);
  await openPdf(page, await planFixture());
}
/** What another program (Poppler) reads in the saved file, annotations drawn into the page first. */
async function saved(page: Page, info: TestInfo) {
  const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'schrift');
  const file = info.outputPath('gespeichert.pdf'), flat = info.outputPath('flach.pdf');
  writeFileSync(file, bytes);
  execFileSync('qpdf', ['--warning-exit-0', '--flatten-annotations=all', file, flat]);
  execFileSync('pdftoppm', ['-r', '110', '-f', '1', '-l', '1', '-png', '-singlefile', file, info.outputPath('poppler')]);
  return execFileSync('pdftotext', ['-layout', '-l', '1', flat, '-'], { encoding: 'utf8' }).replace(/\s+/gu, ' ');
}
/** Dark pixels where the text stands, away from the edge of a shape around it. */
async function ink(page: Page) {
  const [a, b] = [await at(page, PLACE.left, PLACE.top), await at(page, PLACE.right, PLACE.bottom)];
  const picture = (await page.screenshot({ clip: { x: a.x + 8, y: a.y + 8, width: b.x - a.x - 16, height: b.y - a.y - 16 } })).toString('base64');
  return page.evaluate(async data => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
    context.drawImage(bitmap, 0, 0);
    const { data: pixels } = context.getImageData(0, 0, bitmap.width, bitmap.height);
    let count = 0;
    for (let index = 0; index < pixels.length; index += 4) if (Math.max(pixels[index], pixels[index + 1], pixels[index + 2]) < 120) count += 1;
    return count;
  }, picture);
}
const fileName = (url: string) => url.split('/').at(-1)!;
/** Asked by the writer in the worker. The browser itself fetches a face to show the file's own text; no text waits for that. */
const byWriter = (request: Request) => request.resourceType() !== 'font';

test('the text of a shape changed while its font comes slowly: only the new one is in sight', async ({ page }, info) => {
  await start(page);
  await WAYS['a drawn shape'](page, 'MMMMMMMMMMMMMMMM');
  await waitIdle(page);
  const before = await ink(page);
  await page.route(FONTS, async route => { await new Promise(resolve => setTimeout(resolve, 12_000)); await route.continue().catch(() => {}); });
  const [a, b] = [await at(page, PLACE.left, PLACE.top), await at(page, PLACE.right, PLACE.bottom)];
  await page.mouse.dblclick((a.x + b.x) / 2, (a.y + b.y) / 2);
  await expect(page.getByRole('textbox', { name: 'Text in the shape' })).toHaveValue('MMMMMMMMMMMMMMMM');
  await page.keyboard.type('Łi');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(2_500);
  await page.screenshot({ path: info.outputPath('geaendert.png') });
  const now = await ink(page);
  expect(now, 'the new text is there').toBeGreaterThan(8);
  expect(now, 'the old one is gone').toBeLessThan(before * 0.4);
  await waitIdle(page);
  expect(await ink(page)).toBeLessThan(before * 0.4);
  expect(await saved(page, info)).toContain('Łi');
});

for (const [way, write] of Object.entries(WAYS)) {
  test(`${way}: a German text loads no font at all`, async ({ page }, info) => {
    const asked: string[] = [];
    await page.route(FONTS, route => { if (byWriter(route.request())) asked.push(fileName(route.request().url())); return route.abort(); });
    await start(page);
    await write(page, PLAIN);
    await waitIdle(page, 15_000);
    expect(await ink(page)).toBeGreaterThan(80);
    expect(await saved(page, info)).toContain(PLAIN);
    expect(asked).toEqual([]);
  });

  test(`${way}: while its font comes slowly the text stays in sight, and saving waits for it`, async ({ page }, info) => {
    const asked: string[] = [], times: number[] = [], seen = new Set<string>(), SLOW = 8_000;
    await page.route(FONTS, async route => {
      const file = fileName(route.request().url());
      if (byWriter(route.request()) && !asked.includes(file)) { asked.push(file); times.push(Date.now()); }
      // The browser keeps a file: asked for again it only checks that it is still the same.
      const again = seen.has(file);
      seen.add(file);
      await new Promise(resolve => setTimeout(resolve, again ? 300 : SLOW));
      await route.continue().catch(() => {});
    });
    await start(page);
    await write(page, POLISH);
    for (const second of [2, 4, 6]) {
      await page.waitForTimeout(2_000);
      expect(asked, `a font is on its way after ${second} s`).not.toEqual([]);
      expect(await busyNotices(page), `still waiting after ${second} s`).not.toEqual([]);
      expect(await ink(page), `the text is in sight after ${second} s`).toBeGreaterThan(40);
      if (second === 2) {
        await expect(page.locator('.toast').filter({ hasText: 'Loading a font for the letters of this text' })).toBeVisible();
        await page.screenshot({ path: info.outputPath('wartet.png') });
      }
    }
    expect(await saved(page, info)).toContain(POLISH);
    expect(asked.filter(file => /SC|Arabic|Hebrew|Devanagari/u.test(file)), 'fonts of other scripts').toEqual([]);
    // Each round costs the whole wait again: what a text needs is asked for side by side.
    const rounds = times.reduce((starts: number[], time) => (starts.length && time - starts.at(-1)! < SLOW / 2 ? starts : [...starts, time]), []);
    info.annotations.push({ type: 'fonts', description: asked.map((file, index) => `${times[index] - times[0]} ms ${file}`).join(', ') });
    console.log(`SCHRIFTEN ${way}: ${asked.map((file, index) => `${times[index] - times[0]} ms ${file}`).join(', ')}`);
    expect(rounds.length, `rounds of loading: ${asked.join(', ')}`).toBeLessThanOrEqual(1);
    expect(await ink(page)).toBeGreaterThan(40);
  });

  test(`${way}: when its font does not come the text is kept, and Try again writes it`, async ({ page }, info) => {
    let online = false;
    await page.route(FONTS, route => (online ? route.continue() : route.abort()));
    await start(page);
    await write(page, POLISH);
    const notice = page.locator('.oo-pdf-session-notice, [role="alert"], [role="status"]').filter({ hasText: 'is kept. Until you decide' }).first();
    await expect(notice).toBeVisible({ timeout: 20_000 });
    await expect(notice).toContainText(POLISH);
    await page.screenshot({ path: info.outputPath('aufgehoben.png') });
    online = true;
    await page.getByRole('button', { name: 'Try again', exact: true }).click();
    await expect(notice).toHaveCount(0);
    await waitIdle(page);
    expect(await ink(page)).toBeGreaterThan(40);
    expect(await saved(page, info)).toContain(POLISH);
  });

  test(`${way}: German, Greek and Chinese in one text are all in the file`, async ({ page }, info) => {
    await start(page);
    await write(page, MIXED);
    await waitIdle(page);
    await page.screenshot({ path: info.outputPath('gemischt.png') });
    expect((await saved(page, info)).replaceAll(' ', '')).toContain(MIXED.replaceAll(' ', ''));
  });
}
