import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { gateNextCommit } from './support/everyday';
import { shippedDefaults, waitIdle } from './support/editor';
import { openPdfTools, selectAllObjects, uploadPdf, workerArtifacts } from './util';

// The next change is made while an Undo or Redo is still under way (seconds on a large plan, a moment everywhere). The step
// used to take that change's entry out of the history instead of its own: the page kept showing what the file had no longer
// (undo-while-the-next-change-is-made). Here the step is held at the engine while the user goes on. Every action has to end
// as it does without the wait, on the page and in the file, and both histories have the same length.
const artifacts = workerArtifacts('undo-while-working');
mkdirSync(artifacts, { recursive: true });
test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)) });
test.describe.configure({ timeout: 180_000 });
const LINES = ['Erste Zeile', 'Zweite Zeile', 'Dritte Zeile'];

async function open(page: Page) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const sheet = doc.addPage([612, 420]);
  LINES.forEach((line, at) => sheet.drawText(line, { x: 80, y: 330 - 100 * at, size: 24, font }));
  sheet.drawRectangle({ x: 400, y: 100, width: 90, height: 60, color: rgb(0.2, 0.5, 0.9) });
  const file = path.join(artifacts, 'zeilen.pdf');
  writeFileSync(file, await doc.save({ useObjectStreams: false }));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.addInitScript(() => { (window as any).__fernworkPdfDebug = true; localStorage.setItem('oo-cookie-dismissed-v1', '1'); });
  await openPdfTools(page, 'document');
  await uploadPdf(page, file);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
  await selectAllObjects(page);
  await waitIdle(page, 60_000);
}
const settle = async (page: Page) => { await waitIdle(page, 60_000); await page.waitForTimeout(900); await waitIdle(page, 60_000); };
const text = (page: Page, line: string) => page.locator(`.oo-pdf-textbox[data-source-text="${line}"]`);
const shape = (page: Page) => page.locator('.oo-pdf-native-object.type-path');
type Place = { x: number; y: number };
const middle = async (target: ReturnType<typeof text>): Promise<Place> => {
  const box = (await target.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};
async function drag(page: Page, from: Place, dx: number, dy: number) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + dx, from.y + dy, { steps: 8 });
  await page.mouse.up();
}
const pick = async (page: Page, target: ReturnType<typeof text>) => {
  const at = await middle(target);
  await page.mouse.click(at.x, at.y);
  await page.waitForTimeout(650);
  return at;
};
const handle = async (page: Page, name: string) => {
  const box = (await page.locator(name).filter({ visible: true }).first().boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};

/** What a user does next. `line`: the text it is done to. */
const ACTIONS: Record<string, (page: Page, line: string) => Promise<void>> = {
  drag: async (page, line) => { await drag(page, await middle(text(page, line)), 47, 31); },
  // One press: several within 75 ms are one step, on a busy machine they were two, and the run without the wait is the measure.
  'arrow key': async (page, line) => { await pick(page, text(page, line)); await page.keyboard.press('Shift+ArrowRight'); },
  'arrow keys': async (page, line) => { await pick(page, text(page, line)); for (let i = 0; i < 3; i += 1) await page.keyboard.press('Shift+ArrowRight'); },
  type: async (page, line) => {
    const at = await pick(page, text(page, line));
    await page.mouse.dblclick(at.x, at.y);
    await expect(page.locator('textarea:focus, [contenteditable="true"]:focus')).toHaveCount(1, { timeout: 10_000 });
    await page.keyboard.press('End');
    await page.keyboard.type(' mehr', { delay: 30 });
    await page.keyboard.press('Control+Enter');
  },
  style: async (page, line) => { await pick(page, text(page, line)); await page.keyboard.press('Control+b'); },
  delete: async (page, line) => { await pick(page, text(page, line)); await page.keyboard.press('Delete'); },
  'drag a shape': async page => { await drag(page, await middle(shape(page)), -47, 31); },
  'resize a shape': async page => { await pick(page, shape(page)); await drag(page, await handle(page, '.oo-pdf-native-object.is-selected .oo-pdf-resize.se'), 40, 30); },
  'turn a shape': async page => { await pick(page, shape(page)); await drag(page, await handle(page, '.oo-pdf-native-object.is-selected .oo-pdf-rotate-handle'), 60, 40); },
};

/** The objects on the page and in the file (points, left and top), and the length of the history in both. A line in the file is measured at its
 * letters: made bold it can be a text frame, whose box is larger than its letters, or stay a line, and both look the same. */
async function state(page: Page) {
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await settle(page);
  return page.evaluate(async () => {
    const w = window as any, sheet = document.querySelector('.oo-pdf-sheet .oo-pdf-page-surface')!.getBoundingClientRect(), scale = 612 / sheet.width;
    const shown = [...document.querySelectorAll<HTMLElement>('.oo-pdf-sheet .oo-pdf-textbox[data-source-text], .oo-pdf-sheet .oo-pdf-native-object.type-path')].map(node => {
      const box = node.getBoundingClientRect();
      return { text: node.dataset.currentText ?? 'shape', x: (box.left + box.width / 2 - sheet.left) * scale, y: (box.top + box.height / 2 - sheet.top) * scale, w: box.width * scale };
    });
    const { engine } = w.__fernworkPdfDebugRuntime, { objects } = await engine.inspectPage({ pageIndex: 0 });
    const { codes, boxes, flags } = await engine.pageTextGlyphs({ pageIndex: 0 }), all = [...codes].map((code: number) => String.fromCharCode(code || 32)).join('');
    const letters = (text: string) => {
      const from = all.indexOf(text), at = [...text].map((_, index) => from + index).filter(index => !(flags[index] & 4));
      if (from < 0 || !at.length) throw new Error(`"${text}" is not in the text of the file: ${all}`);
      const side = (offset: number, pick: (...values: number[]) => number) => pick(...at.map(index => boxes[index * 4 + offset]));
      return { left: side(0, Math.min), bottom: side(1, Math.min), right: side(2, Math.max), top: side(3, Math.max) };
    };
    const filed = objects.map((object: any) => {
      const b = object.text ? letters(object.text.trim()) : object.pageBounds || object.bounds;
      return { text: object.text || 'shape', x: (b.left + b.right) / 2, y: 420 - (b.top + b.bottom) / 2, w: b.right - b.left, font: `${object.fontWeight || ''}${object.fontName || object.fontBaseName || ''}` };
    });
    let steps = 0;
    for (const entry of w.__fernworkPdfDebugRuntime.kernel.entries) if (entry.status === 'committed') steps += entry.historyMode === 'undo' ? -1 : 1;
    const order = (a: any, b: any) => a.text.localeCompare(b.text);
    return { shown: shown.sort(order), filed: filed.sort(order), steps: [Number(document.querySelector<HTMLElement>('.oo-pdf-shell')!.dataset.historyDepth), steps] };
  });
}
type State = Awaited<ReturnType<typeof state>>;
/** Same objects within a point and a half (a drag also catches on guides), the same histories. */
function same(now: State, wanted: State, what: string) {
  expect.soft(now.steps, `${what}: both histories`).toEqual(wanted.steps);
  for (const side of ['shown', 'filed'] as const) {
    expect.soft(now[side].map(object => object.text), `${what}: ${side === 'filed' ? 'texts in the file' : 'texts on the page'}`).toEqual(wanted[side].map(object => object.text));
    now[side].forEach((object, at) => {
      const should = wanted[side][at];
      const off = should ? Math.max(Math.abs(object.x - should.x), Math.abs(object.y - should.y), Math.abs(object.w - should.w)) : NaN;
      expect.soft(off, `${what}: "${object.text}" ${side === 'filed' ? 'in the file' : 'on the page'} at ${object.x.toFixed(0)}, ${object.y.toFixed(0)}, should be ${should?.x.toFixed(0)}, ${should?.y.toFixed(0)}`).toBeLessThan(1.5);
    });
  }
  expect.soft(now.filed.map(object => (object as any).font), `${what}: fonts in the file`).toEqual(wanted.filed.map(object => (object as any).font));
}

for (const step of ['Undo', 'Redo'] as const) for (const [name, act] of Object.entries(ACTIONS)) {
  if (name === 'arrow keys') continue; // below, where page and file are compared with each other
  test(`${step} is under way, the user goes on: ${name}`, async ({ page, context }) => {
    // The first line moved; for a Redo the move is taken back first. Then the step, then the action: `held` in its wait.
    const run = async (on: Page, held: boolean) => {
      await open(on);
      await drag(on, await middle(text(on, 'Erste Zeile')), 53, 17);
      await settle(on);
      if (step === 'Redo') { await on.keyboard.press('Escape'); await on.keyboard.press('Control+z'); await settle(on); }
      await on.keyboard.press('Escape');
      await on.keyboard.press('Escape');
      const gate = held ? await gateNextCommit(on) : null;
      await on.keyboard.press(step === 'Undo' ? 'Control+z' : 'Control+y');
      if (gate) await expect.poll(() => gate.held(), { timeout: 15_000 }).toBeGreaterThan(0);
      else await settle(on);
      await act(on, 'Zweite Zeile');
      await on.waitForTimeout(400);
      await gate?.open();
      const done = await state(on);
      await on.keyboard.press('Control+z');
      const back = await state(on);
      await on.keyboard.press('Control+y');
      return { done, back, again: await state(on) };
    };
    const wanted = await run(await context.newPage(), false);
    const now = await run(page, true);
    same(now.done, wanted.done, name);
    same(now.back, wanted.back, `${name}, undone`);
    same(now.again, wanted.again, `${name}, done again`);
  });
}

// The very line the step is about, touched again where it still stands. Where it ends is the user's drop on a picture that
// was about to change; what counts: page and file say the same, and so do the histories, also after Undo.
for (const step of ['Undo', 'Redo'] as const) for (const name of ['drag', 'arrow keys', 'type', 'style', 'delete']) {
  test(`${step} is under way for a line, the same line is touched: ${name}`, async ({ page }) => {
    await open(page);
    const start = await state(page);
    const line = (from: State, side: 'shown' | 'filed') => from[side].find(object => object.text.startsWith('Erste Zeile'));
    const gap = { x: line(start, 'shown')!.x - line(start, 'filed')!.x, y: line(start, 'shown')!.y - line(start, 'filed')!.y };
    const agree = (now: State, what: string) => {
      expect.soft(now.steps[0], `${what}: both histories`).toBe(now.steps[1]);
      expect.soft(now.shown.map(object => object.text), `${what}: page and file have the same texts`).toEqual(now.filed.map(object => object.text));
      const shown = line(now, 'shown'), filed = line(now, 'filed');
      // A longer line grows to the right on both sides; its left edge is compared through the middle and the width.
      if (shown && filed && name !== 'type' && name !== 'style') {
        expect.soft(Math.hypot(shown.x - filed.x - gap.x, shown.y - filed.y - gap.y), `${what}: the line stands where the file has it`).toBeLessThan(2);
      }
    };
    await drag(page, await middle(text(page, 'Erste Zeile')), 53, 17);
    await settle(page);
    if (step === 'Redo') { await page.keyboard.press('Escape'); await page.keyboard.press('Control+z'); await settle(page); }
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    const gate = await gateNextCommit(page);
    await page.keyboard.press(step === 'Undo' ? 'Control+z' : 'Control+y');
    await expect.poll(() => gate.held(), { timeout: 15_000 }).toBeGreaterThan(0);
    await ACTIONS[name](page, 'Erste Zeile');
    await page.waitForTimeout(400);
    await gate.open();
    agree(await state(page), name);
    await page.keyboard.press('Control+z');
    agree(await state(page), `${name}, undone`);
  });
}
