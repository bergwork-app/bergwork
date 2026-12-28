// A refused Undo goes back with the steps before it (refused-undo-goes-on), here with a dimension chain and a comment: they are
// annotations, named by object numbers that are others once the document is a copy again. After every step, in the saved
// file and after a reload the page shows what the file has, and both histories have the same length.
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import * as PDFLib from 'pdf-lib';
import { decodePng } from '../helpers/drag-composition-pixels';
import { gotoEditor, openPdf, shippedDefaults, waitIdle } from './support/editor';
import { openToolbarPopover, selectPdfTool } from './util';
import { readMeasureData } from '../../../../packages/pdf-editor/src/pdf-editor/engine/measure-annotations.js';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!) as any), viewport: { width: 1280, height: 800 }, trace: 'off', video: 'off' });
test.setTimeout(180_000);
const SIZE = 1000;
const field = (page: Page) => page.locator('.oo-pdf-comment-popover textarea');
const refused = (page: Page) => page.locator('.oo-pdf-history-blocked');

async function onScreen(page: Page, x: number, y: number) {
  const box = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
  return { x: box.x + box.width * x / SIZE, y: box.y + box.height * y / SIZE };
}
async function open(page: Page, path: string) {
  await page.addInitScript(() => { (window as any).__fernworkPdfDebug = true; Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined }); });
  await gotoEditor(page);
  await openPdf(page, path);
}
const settle = async (page: Page) => { await waitIdle(page); await page.waitForTimeout(700); await waitIdle(page); };

const steps = {
  async chain(page: Page) {
    await (await openToolbarPopover(page, 'Markup')).getByRole('button', { name: 'Dimension chain', exact: true }).click();
    await page.keyboard.down('Alt');
    for (const x of [150, 350, 750]) { const p = await onScreen(page, x, 400); await page.mouse.move(p.x, p.y, { steps: 3 }); await page.mouse.click(p.x, p.y); }
    await page.keyboard.up('Alt');
    await page.keyboard.press('Enter');
    await selectPdfTool(page, 'Select');
  },
  async 'a point more'(page: Page) {
    const line = await onScreen(page, 170, 400);
    await page.mouse.click(line.x, line.y);
    const grip = (await page.locator('.oo-pdf-measure-handle.is-add').last().boundingBox())!, at = { x: grip.x + grip.width / 2, y: grip.y + grip.height / 2 };
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.keyboard.down('Alt');
    await page.mouse.move(at.x + 40, at.y + 60, { steps: 10 });
    await page.mouse.up();
    await page.keyboard.up('Alt');
  },
  async comment(page: Page) {
    const at = await onScreen(page, 600, 250), beside = await onScreen(page, 300, 200);
    await selectPdfTool(page, 'Comment');
    await page.mouse.click(at.x, at.y);
    await expect(field(page).first()).toBeFocused({ timeout: 10_000 });
    await page.keyboard.type('Bitte messen');
    await page.mouse.click(beside.x, beside.y);
    await expect(field(page)).toHaveCount(0);
  },
};

/** What the file has: the measurements, the comments and their places. And how long both histories are. */
async function state(page: Page) {
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await settle(page);
  const { bytes, ...rest } = await page.evaluate(async () => {
    const { engine, kernel } = (window as any).__fernworkPdfDebugRuntime;
    const { annotations } = (await engine.readAnnotations({ pageIndexes: [0] })).pages[0];
    return { bytes: Array.from((await engine.export()).bytes as Uint8Array), steps: [Number(document.querySelector<HTMLElement>('.oo-pdf-shell')!.dataset.historyDepth), kernel.undoDepth],
      comments: annotations.filter((item: any) => item.subtypeName === 'text').map((item: any) => [item.entries.Contents, item.rect.map(Math.round)]) };
  });
  const { items } = (await readMeasureData(PDFLib, new Uint8Array(bytes))).pages[0];
  return { ...rest, measures: items.map((item: any) => [item.kind, item.points.map((point: any) => [Math.round(point.x), Math.round(point.y)])]) };
}
/** The page as it is drawn, once two pictures in a row are the same. */
async function picture(page: Page, info: TestInfo, name: string) {
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.mouse.move(3, 500);
  await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur?.(); document.querySelectorAll('.toast').forEach(node => node.remove()); });
  await settle(page);
  const [a, b] = [await onScreen(page, 60, 130), await onScreen(page, 940, 560)];
  const shot = () => page.screenshot({ clip: { x: Math.round(a.x), y: Math.round(a.y), width: Math.round(b.x - a.x), height: Math.round(b.y - a.y) } });
  let last = await shot();
  for (let turn = 0; turn < 20; turn += 1) { await page.waitForTimeout(200); const next = await shot(); if (next.equals(last)) break; last = next; }
  writeFileSync(info.outputPath(`${name}.png`), last);
  return last;
}
function differing(a: Buffer, b: Buffer) {
  const [p, q] = [decodePng(a), decodePng(b)];
  if (p.rgba.length !== q.rgba.length) return Number.POSITIVE_INFINITY;
  let count = 0;
  for (let i = 0; i < p.rgba.length; i += 4) if (Math.max(...[0, 1, 2].map(c => Math.abs(p.rgba[i + c] - q.rgba[i + c]))) > 90) count += 1;
  return count;
}

for (const [last, order, named] of [
  ['a dimension chain', ['comment', 'chain', 'a point more'], /dimension chain/u],
  ['a comment', ['chain', 'a point more', 'comment'], /comment “Bitte messen”/u],
] as const) test(`Undo of ${last} is refused: back with the steps before it, Redo, saved and reloaded`, async ({ page, browser, baseURL }, info) => {
  const plan = await PDFLib.PDFDocument.create();
  plan.addPage([SIZE, SIZE]);
  const path = info.outputPath('plan.pdf');
  writeFileSync(path, await plan.save({ useObjectStreams: false }));
  await open(page, path);
  const at = new Map<number, { file: Awaited<ReturnType<typeof state>>; drawn: Buffer }>();
  const look = async (name: string) => { const file = await state(page); return { file, drawn: await picture(page, info, name) }; };
  at.set(0, await look('schritt-0'));
  for (const step of order) { await steps[step](page); await settle(page); const now = await look(step); at.set(now.file.steps[0], now); expect(now.file.steps[0], step).toBe(now.file.steps[1]); }
  const end = Math.max(...at.keys());

  for (const worker of page.workers().filter(one => /pdfium-worker/u.test(one.url()))) {
    await worker.evaluate(() => { (globalThis as any).__fernworkPdfTestFailWrites = { remaining: 1, failed: 0 }; }).catch(() => {});
  }
  await page.keyboard.press('Control+z');
  await expect(refused(page)).toContainText('Undo did not work for: ', { timeout: 30_000 });
  await expect(refused(page)).toContainText(named);
  await page.screenshot({ path: info.outputPath('meldung.png') });
  await refused(page).getByRole('button', { name: `Undo the last ${end} changes`, exact: true }).click();
  await settle(page);
  await expect(refused(page)).toHaveCount(0);
  const same = async (depth: number, name: string) => {
    const now = await look(name), then = at.get(depth);
    expect(now.file.steps, `${name}: both histories`).toEqual([depth, depth]);
    if (!then) return now; // between two steps of one change
    expect(now.file, `${name}: the file`).toEqual(then.file);
    expect(differing(now.drawn, then.drawn), `${name}: points drawn otherwise`).toBeLessThan(40);
    return now;
  };
  await same(0, 'zurueck');
  for (let depth = 1; depth < end; depth += 1) { await page.keyboard.press('Control+y'); await settle(page); await same(depth, `vor-${depth}`); }

  // The refused change is gone, the ones before it are there: in the saved file and after a reload as well.
  const shown = await look('vor-der-verweigerten');
  const download = page.waitForEvent('download', { timeout: 60_000 });
  await page.getByRole('button', { name: 'Save PDF', exact: true }).first().click();
  const saved = info.outputPath('gespeichert.pdf');
  await (await download).saveAs(saved);
  const elsewhere = await browser.newContext({ baseURL, storageState: shippedDefaults(baseURL!) as any, viewport: { width: 1280, height: 800 } });
  const other = await elsewhere.newPage();
  await open(other, saved);
  await selectPdfTool(other, 'Select');
  const there = { file: await state(other), drawn: await picture(other, info, 'gespeichert') };
  expect(there.file.measures).toEqual(shown.file.measures);
  expect(there.file.comments).toEqual(shown.file.comments);
  expect(differing(there.drawn, shown.drawn), 'points drawn otherwise in the saved file').toBeLessThan(40);
  await elsewhere.close();
  page.on('dialog', dialog => void dialog.accept());
  await page.reload();
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
  await selectPdfTool(page, 'Select');
  const again = await look('neu-geladen');
  expect(again.file).toEqual(shown.file);
  expect(differing(again.drawn, shown.drawn), 'points drawn otherwise after a reload').toBeLessThan(40);
  await page.keyboard.press('Control+y');
  await settle(page);
  await same(end, 'alles-vor');
  for (let depth = end - 1; depth >= 0; depth -= 1) { await page.keyboard.press('Control+z'); await settle(page); }
  await same(0, 'alles-zurueck');
});
