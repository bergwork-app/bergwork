import { expect, test, type Locator, type Page } from '@playwright/test';
import { decodePng } from '../support/text-edit-measure.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { gateNextCommit } from './support/everyday';
import { shippedDefaults, waitIdle } from './support/editor';
import { openPdfTools, selectAllObjects, selectPdfTool, uploadPdf, workerArtifacts } from './util';

// A change that fails after it was written used to lock the document: no Undo, no saving ("Editing and export paused"). It
// is taken back now and refused, and the user goes on (refused-change-is-taken-back). The fault is made in the worker, after
// a real write. What counts afterwards: the page and the file say the same, also in the saved file, opened again.
const artifacts = workerArtifacts('refused-change-is-taken-back');
mkdirSync(artifacts, { recursive: true });
test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)) });
test.describe.configure({ timeout: 180_000 });
const LINES = ['Erste Zeile', 'Zweite Zeile', 'Dritte Zeile'];

async function openFile(page: Page, file: string) {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.addInitScript(() => { (window as any).__fernworkPdfDebug = true; localStorage.setItem('oo-cookie-dismissed-v1', '1'); });
  await openPdfTools(page, 'document');
  await uploadPdf(page, file);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
  await selectAllObjects(page);
  await waitIdle(page, 60_000);
}
async function open(page: Page) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const sheet = doc.addPage([612, 420]);
  LINES.forEach((line, at) => sheet.drawText(line, { x: 80, y: 330 - 100 * at, size: 24, font }));
  sheet.drawRectangle({ x: 400, y: 100, width: 90, height: 60, color: rgb(0.2, 0.5, 0.9) });
  const file = path.join(artifacts, 'zeilen.pdf');
  writeFileSync(file, await doc.save({ useObjectStreams: false }));
  await openFile(page, file);
  // A drawn rectangle: an annotation, known by its object number in the file.
  await selectPdfTool(page, 'Rect');
  const at = (await page.locator('.oo-pdf-sheet').first().boundingBox())!;
  await drag(page, { x: at.x + 420, y: at.y + 60 }, 90, 60);
  await settle(page);
  await page.keyboard.press('Escape');
  await selectPdfTool(page, 'Select');
  await expect(drawn(page)).toHaveCount(1);
}
const settle = async (page: Page) => { await waitIdle(page, 60_000); await page.waitForTimeout(900); await waitIdle(page, 60_000); };
const text = (page: Page, line: string) => page.locator(`.oo-pdf-textbox[data-source-text="${line}"]`);
const shape = (page: Page) => page.locator('.oo-pdf-native-object.type-path');
const drawn = (page: Page) => page.locator('.oo-pdf-sheet .oo-pdf-object.type-rect').first();
async function drag(page: Page, from: { x: number; y: number }, dx: number, dy: number) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + dx, from.y + dy, { steps: 8 });
  await page.mouse.up();
}
/** Drags the object, a drawn rectangle at its left edge (its middle is open). */
async function move(page: Page, target: Locator, dx: number, dy: number, atEdge = false) {
  const box = (await target.boundingBox())!;
  await drag(page, { x: atEdge ? box.x + 1 : box.x + box.width / 2, y: box.y + box.height / 2 }, dx, dy);
}
const failNext = async (page: Page, count = 1) => {
  for (const worker of page.workers().filter(worker => /pdfium-worker/u.test(worker.url()))) {
    await worker.evaluate(remaining => { (globalThis as any).__fernworkPdfTestFailWrites = { remaining, failed: 0 }; }, count).catch(() => {});
  }
};
const failures = (page: Page) => page.evaluate(() => ((window as any).__fernworkPdfTakenBackChanges || []).length);
const notices = (page: Page) => page.locator('.toast, [role="alert"], .oo-pdf-session-notice').allTextContents();
const locked = (page: Page) => page.locator('[data-pdf-paused-session="true"]');

/** Texts and places on the page and in the file (points), and the length of the history in both. */
async function state(page: Page) {
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await settle(page);
  return page.evaluate(async () => {
    const w = window as any, sheet = document.querySelector('.oo-pdf-sheet .oo-pdf-page-surface')!.getBoundingClientRect(), scale = 612 / sheet.width;
    const engine = w.__fernworkPdfDebugRuntime.engine, middle = (box: DOMRect) => [(box.left + box.width / 2 - sheet.left) * scale, (box.top + box.height / 2 - sheet.top) * scale];
    const shown = [...document.querySelectorAll<HTMLElement>('.oo-pdf-sheet .oo-pdf-textbox[data-source-text], .oo-pdf-sheet .oo-pdf-native-object.type-path')]
      .map(node => ({ text: node.dataset.currentText ?? 'shape', at: middle(node.getBoundingClientRect()) }));
    const { objects } = await engine.inspectPage({ pageIndex: 0 });
    const filed = objects.map((object: any) => { const b = object.pageBounds || object.bounds; return { text: object.text || 'shape', at: [(b.left + b.right) / 2, 420 - (b.top + b.bottom) / 2] }; });
    const rects = (await engine.readAnnotations({ pageIndexes: [0], subtypes: [5] })).pages[0].annotations.map((item: any) => item.rect);
    const order = (a: any, b: any) => a.text.localeCompare(b.text);
    const drawn = document.querySelector('.oo-pdf-sheet .oo-pdf-object.type-rect');
    return { shown: shown.sort(order), filed: filed.sort(order), drawn: drawn ? middle(drawn.getBoundingClientRect()) : null,
      rect: rects.length ? [(rects[0][0] + rects[0][2]) / 2, 420 - (rects[0][1] + rects[0][3]) / 2] : null, rects: rects.length,
      steps: [Number(document.querySelector<HTMLElement>('.oo-pdf-shell')!.dataset.historyDepth), w.__fernworkPdfDebugRuntime.kernel.undoDepth] };
  });
}
type State = Awaited<ReturnType<typeof state>>;
/** Page and file say the same. */
function agree(now: State, what: string) {
  expect.soft(now.steps[0], `${what}: both histories`).toBe(now.steps[1]);
  expect.soft(now.shown.map(object => object.text), `${what}: texts on the page and in the file`).toEqual(now.filed.map(object => object.text));
  now.shown.forEach((object, at) => {
    const filed = now.filed[at];
    // The box of a line is a little higher than its letters.
    if (filed) expect.soft(Math.max(Math.abs(object.at[0] - filed.at[0]), Math.abs(object.at[1] - filed.at[1]) - 6), `${what}: "${object.text}" on the page ${object.at.map(Math.round)}, in the file ${filed.at.map(Math.round)}`).toBeLessThan(3);
  });
  expect.soft(Boolean(now.drawn), `${what}: the drawn rectangle on the page and in the file`).toBe(Boolean(now.rect));
  if (now.drawn && now.rect) expect.soft(Math.hypot(now.drawn[0] - now.rect[0], now.drawn[1] - now.rect[1]), `${what}: its place`).toBeLessThan(3);
}
const alike = (a: State, b: State) => a.filed.length === b.filed.length && a.filed.every((object, at) => object.text === b.filed[at].text && Math.hypot(object.at[0] - b.filed[at].at[0], object.at[1] - b.filed[at].at[1]) < 1);

test('a change fails in the write, the user goes on with every object; Undo, Redo, saving and opening agree', async ({ page, browser, baseURL }, info) => {
  await open(page);
  const start = await state(page);
  agree(start, 'start');
  await failNext(page);
  await move(page, text(page, 'Erste Zeile'), 61, 23);
  await expect.poll(() => failures(page), { timeout: 20_000, message: 'the fault is recorded' }).toBe(1);
  const after = await state(page);
  agree(after, 'taken back');
  expect(alike(after, start), 'the file is the one before').toBe(true);
  expect((await notices(page)).join(' '), 'the user is told').toMatch(/could not be written|taken back|not/i);
  await expect(locked(page)).toHaveCount(0);

  await move(page, text(page, 'Erste Zeile'), 47, 31);
  agree(await state(page), 'the same line');
  await move(page, text(page, 'Zweite Zeile'), 71, -19);
  agree(await state(page), 'another line');
  await move(page, shape(page), -43, 29);
  agree(await state(page), 'the shape');
  await move(page, drawn(page), -37, 41, true);
  const end = await state(page);
  agree(end, 'the drawn rectangle');
  expect(end.steps).toEqual([start.steps[0] + 4, start.steps[1] + 4]);

  for (let left = end.steps[0]; left > 0; left -= 1) { await page.keyboard.press('Control+z'); await settle(page); }
  const undone = await state(page);
  agree(undone, 'all undone');
  expect(undone.steps).toEqual([0, 0]);
  for (let step = 0; step < end.steps[0]; step += 1) { await page.keyboard.press('Control+y'); await settle(page); }
  const again = await state(page);
  agree(again, 'all done again');
  expect(again.steps).toEqual(end.steps);
  expect(alike(again, end), 'as before the Undo').toBe(true);

  const download = page.waitForEvent('download', { timeout: 60_000 });
  await page.getByRole('button', { name: 'Save PDF', exact: true }).first().click();
  const saved = info.outputPath('saved.pdf');
  await (await download).saveAs(saved);
  // In a browser of its own: the tab above still edits that file, a second one beside it would open it read-only.
  const elsewhere = await browser.newContext({ baseURL, storageState: shippedDefaults(baseURL!) });
  const other = await elsewhere.newPage();
  await openFile(other, saved);
  const opened = await state(other);
  agree(opened, 'opened again');
  expect(alike(opened, end), 'the saved file is what was on the page').toBe(true);
  expect(Math.hypot(opened.rect![0] - end.rect![0], opened.rect![1] - end.rect![1])).toBeLessThan(1);
  await elsewhere.close();
});

test('it fails while two more changes wait: each is done or refused with a word, page and file agree', async ({ page }) => {
  await open(page);
  const start = await state(page);
  const gate = await gateNextCommit(page);
  await failNext(page);
  await move(page, text(page, 'Erste Zeile'), 61, 23);
  await expect.poll(() => gate.held(), { timeout: 15_000 }).toBeGreaterThan(0);
  await move(page, text(page, 'Zweite Zeile'), 71, 19);
  await move(page, shape(page), -43, 29);
  await page.waitForTimeout(400);
  await gate.open();
  await expect.poll(() => failures(page), { timeout: 20_000 }).toBe(1);
  await page.waitForTimeout(600);
  const said = (await notices(page)).join(' | ');
  const now = await state(page);
  agree(now, 'after the failure');
  const done = now.steps[1] - start.steps[1];
  console.log(`waiting changes done: ${done} of 2; notices: ${said}`);
  if (done < 2) expect(said, 'the ones not done are named').toMatch(/not applied|could not|not/i);
  await move(page, text(page, 'Dritte Zeile'), 53, -27);
  agree(await state(page), 'the next change');
});

for (const step of ['Undo', 'Redo'] as const) test(`it fails in ${step} itself: nothing is lost, ${step} again works`, async ({ page }) => {
  await open(page);
  await move(page, text(page, 'Erste Zeile'), 61, 23);
  await move(page, text(page, 'Zweite Zeile'), 71, 19);
  const both = await state(page);
  agree(both, 'both moved');
  if (step === 'Redo') { await page.keyboard.press('Control+z'); await settle(page); }
  const before = await state(page);
  await failNext(page);
  await page.keyboard.press(step === 'Undo' ? 'Control+z' : 'Control+y');
  await expect.poll(() => failures(page), { timeout: 20_000 }).toBe(1);
  const refused = page.locator('.oo-pdf-history-blocked');
  await expect(refused).toContainText(`${step} did not work`);
  await expect(refused.getByRole('button', { name: `Retry ${step}`, exact: true })).toBeVisible();
  await expect(locked(page)).toHaveCount(0);
  await refused.getByRole('button', { name: `Retry ${step}`, exact: true }).click();
  await settle(page);
  const after = await state(page);
  agree(after, `${step} again`);
  expect(after.steps[0] - before.steps[0]).toBe(step === 'Undo' ? -1 : 1);
  for (let left = after.steps[0]; left > 0; left -= 1) { await page.keyboard.press('Control+z'); await settle(page); }
  const undone = await state(page);
  agree(undone, 'all undone');
  expect(undone.steps).toEqual([0, 0]);
});

/** The page as it is drawn, nothing selected and no bar over it. */
async function picture(page: Page) {
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.mouse.move(4, 500);
  await settle(page);
  return decodePng(await page.locator('.oo-pdf-sheet').first().screenshot({ animations: 'disabled' }));
}
function differing(a: any, b: any) {
  if (a.w !== b.w || a.h !== b.h) return Number.POSITIVE_INFINITY;
  let count = 0;
  for (let at = 0; at < a.g.length; at += 1) if (Math.abs(a.g[at] - b.g[at]) > 48) count += 1;
  return count;
}

// A refused Undo stayed next in line, and with it no step before it could be undone. The notice says which change it was and
// goes back with the ones before it: to the copy from before a deletion, or to the opened file. Then Redo has them.
for (const before of ['a deleted line', 'another move', 'the same line moved'] as const) {
  test(`Undo is refused again and again: it goes back with the steps before it, ${before}`, async ({ page, browser, baseURL }, info) => {
    await open(page);
    const states = [await state(page)], drawnThen = [await picture(page)];
    const did = async (change: Promise<unknown>) => {
      await change;
      await settle(page);
      states.push(await state(page));
      drawnThen.push(await picture(page));
      agree(states.at(-1)!, `step ${states.length - 1}`);
    };
    await did(move(page, text(page, 'Erste Zeile'), 61, 23));
    if (before === 'a deleted line') await did((async () => {
      const line = (await text(page, 'Dritte Zeile').boundingBox())!;
      await page.mouse.click(line.x + line.width / 2, line.y + line.height / 2);
      await page.waitForTimeout(500);
      await page.keyboard.press('Delete');
    })());
    const last = before === 'the same line moved' ? 'Erste Zeile' : 'Zweite Zeile';
    await did(move(page, text(page, last), 71, 19));
    const end = states.length - 1, depth = states[end].steps[0];
    // With the deletion its copy is the nearest; else the opened file, before the rectangle `open` has drawn.
    const together = before === 'a deleted line' ? 2 : depth;

    const refused = page.locator('.oo-pdf-history-blocked');
    for (let time = 1; time <= 2; time += 1) {
      await failNext(page);
      if (time === 1) await page.keyboard.press('Control+z');
      else await refused.getByRole('button', { name: 'Retry Undo', exact: true }).click();
      await expect.poll(() => failures(page), { timeout: 20_000 }).toBe(time);
      await expect(refused).toContainText(`Undo did not work for: Moved text “${last}” on page 1.`);
    }
    const button = refused.getByRole('button', { name: `Undo the last ${together} changes`, exact: true });
    await expect(button).toBeEnabled();
    const size = page.viewportSize()!;
    for (const width of [1280, 390, 320, size.width]) {
      await page.setViewportSize({ width, height: size.height });
      await page.waitForTimeout(400);
      await page.screenshot({ path: info.outputPath(`refused-${width}.png`) });
      const box = (await refused.boundingBox())!;
      expect(box.x >= 0 && box.x + box.width <= width, `the notice fits into ${width} px`).toBe(true);
      for (const one of await refused.getByRole('button').all()) {
        const own = (await one.boundingBox())!;
        expect(own.x >= box.x && own.x + own.width <= box.x + box.width, `its buttons, too, at ${width} px`).toBe(true);
        expect(own.height, `the buttons are of one height at ${width} px`).toBeCloseTo((await refused.getByRole('button').first().boundingBox())!.height, 0);
      }
    }
    await button.click();
    await settle(page);
    await expect(refused).toHaveCount(0);
    const back = await state(page);
    agree(back, 'gone back');
    expect(back.steps).toEqual([depth - together, depth - together]);
    if (together === 2) {
      expect(alike(back, states[end - 2]), 'as before both changes').toBe(true);
      expect(differing(await picture(page), drawnThen[end - 2]), 'and drawn so').toBeLessThan(200);
    }

    // Redo brings the earlier change back, without the one that was refused. That is what the file has, too: saved and opened
    // elsewhere, and after a reload, with the same steps to undo and to redo.
    for (let step = depth - together; step < depth - 1; step += 1) { await page.keyboard.press('Control+y'); await settle(page); }
    const without = await state(page);
    agree(without, 'the refused change is gone, the one before it is there');
    expect(alike(without, states[end - 1])).toBe(true);
    const shown = await picture(page);
    expect(differing(shown, drawnThen[end - 1]), 'drawn as before the refused change').toBeLessThan(200);
    const download = page.waitForEvent('download', { timeout: 60_000 });
    await page.getByRole('button', { name: 'Save PDF', exact: true }).first().click();
    const saved = info.outputPath('saved.pdf');
    await (await download).saveAs(saved);
    const elsewhere = await browser.newContext({ baseURL, storageState: shippedDefaults(baseURL!) });
    const other = await elsewhere.newPage();
    await openFile(other, saved);
    const opened = await state(other);
    agree(opened, 'the saved file');
    expect(alike(opened, without), 'the saved file is what was on the page').toBe(true);
    const drawnThere = differing(await picture(other), shown);
    await elsewhere.close();

    page.on('dialog', dialog => void dialog.accept());
    await page.reload();
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
    await selectAllObjects(page);
    await waitIdle(page, 60_000);
    const reloaded = await state(page);
    agree(reloaded, 'after a reload');
    expect(reloaded.steps).toEqual(without.steps);
    expect(alike(reloaded, without), 'after a reload the same').toBe(true);
    const drawnAgain = differing(await picture(page), shown);
    console.log('BILD', JSON.stringify({ before, drawnThere, drawnAgain }));
    expect(drawnThere, 'points drawn otherwise in the saved file').toBeLessThan(200);
    expect(drawnAgain, 'points drawn otherwise after a reload').toBeLessThan(200);

    await page.keyboard.press('Control+y');
    await settle(page);
    const again = await state(page);
    agree(again, 'done again');
    expect(alike(again, states[end]), 'Redo brings everything').toBe(true);
    expect(differing(await picture(page), drawnThen[end]), 'and draws it').toBeLessThan(200);
    for (let left = again.steps[0]; left > 0; left -= 1) { await page.keyboard.press('Control+z'); await settle(page); }
    const start = await state(page);
    agree(start, 'all undone');
    expect(start.steps).toEqual([0, 0]);
    expect(alike(start, states[0]), 'every text where the opened file has it').toBe(true);
    expect(start.rects, 'without the rectangle').toBe(0);
    await expect(refused).toHaveCount(0);
  });
}

// The Undo of a deleted or changed text brings the whole document back. Right after it the copy to go back to was missing:
// the Redo or the next change that failed there still locked the document (take-back-after-undo).
test('it fails right after an Undo that brings the whole document back: the Redo and the next change are taken back', async ({ page, browser, baseURL }, info) => {
  await open(page);
  const start = await state(page);
  const line = (await text(page, 'Zweite Zeile').boundingBox())!;
  await page.mouse.click(line.x + line.width / 2, line.y + line.height / 2);
  await page.waitForTimeout(500);
  await page.keyboard.press('Delete');
  const deleted = await state(page);
  expect(deleted.filed.map(object => object.text)).not.toContain('Zweite Zeile');
  await page.keyboard.press('Control+z');
  const undone = await state(page);
  expect(alike(undone, start), 'the line is back').toBe(true);

  await failNext(page);
  await page.keyboard.press('Control+y');
  await expect.poll(() => failures(page), { timeout: 20_000 }).toBe(1);
  const refused = page.locator('.oo-pdf-history-blocked');
  await expect(refused).toContainText('Redo did not work');
  await expect(locked(page)).toHaveCount(0);
  await refused.getByRole('button', { name: 'Retry Redo', exact: true }).click();
  const redone = await state(page);
  agree(redone, 'Redo again');
  expect(alike(redone, deleted), 'the line is gone again').toBe(true);

  await page.keyboard.press('Control+z');
  agree(await state(page), 'undone again');
  await failNext(page);
  await move(page, text(page, 'Erste Zeile'), 61, 23);
  await expect.poll(() => failures(page), { timeout: 20_000 }).toBe(2);
  const after = await state(page);
  agree(after, 'the next change taken back');
  expect(alike(after, start), 'the file is the one before').toBe(true);
  await expect(locked(page)).toHaveCount(0);
  await move(page, text(page, 'Erste Zeile'), 47, 31);
  const end = await state(page);
  agree(end, 'the next change');

  const download = page.waitForEvent('download', { timeout: 60_000 });
  await page.getByRole('button', { name: 'Save PDF', exact: true }).first().click();
  const saved = info.outputPath('saved.pdf');
  await (await download).saveAs(saved);
  const elsewhere = await browser.newContext({ baseURL, storageState: shippedDefaults(baseURL!) });
  const other = await elsewhere.newPage();
  await openFile(other, saved);
  const opened = await state(other);
  agree(opened, 'opened again');
  expect(alike(opened, end), 'the saved file is what was on the page').toBe(true);
  await elsewhere.close();
});

test('typed text of the failed change is kept, and Try again writes it', async ({ page }) => {
  await open(page);
  await failNext(page);
  const line = text(page, 'Erste Zeile');
  const at = (await line.boundingBox())!;
  await page.mouse.click(at.x + 30, at.y + at.height / 2);
  await page.waitForTimeout(650);
  await page.mouse.dblclick(at.x + 30, at.y + at.height / 2);
  await page.keyboard.press('End');
  await page.keyboard.type(' bleibt', { delay: 30 });
  await page.keyboard.press('Control+Enter');
  await expect.poll(() => failures(page), { timeout: 20_000 }).toBe(1);
  const notice = page.getByRole('alert', { name: 'Text not applied' });
  await expect(notice).toContainText('Erste Zeile bleibt');
  await notice.getByRole('button', { name: 'Try again' }).click();
  await expect(notice).toHaveCount(0);
  const now = await state(page);
  agree(now, 'written after all');
  expect(now.filed.map(object => object.text)).toContain('Erste Zeile bleibt');
});
