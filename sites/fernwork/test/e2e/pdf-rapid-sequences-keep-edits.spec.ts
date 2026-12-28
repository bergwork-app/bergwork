// Rapid sequences other than arrow keys keep every edit (rapid-arrow-keys-recovery-bytes-unavailable, release blocker).
// Since 2026-11-28 the periodic checkpoint (every 20 commits) runs after `onCommit`; an Undo snapshot registered while it
// runs lost its bytes ("PDF recovery resource bytes are unavailable") or was pruned ("PDF transaction resource is
// unavailable"), and every edit queued after it was refused ("… the edit queued before it failed"). The arrow keys showed
// it first; here the other quick sequences that register a snapshot or run beside that checkpoint, each well past two
// checkpoints without a pause: drags of drawn rectangles one after another and of a mixed selection, style clicks on a
// rectangle and on a line of the PDF's text, Undo and Redo held after 40 moves, Forward/Backward and Paste held. No error
// toast may show, the result is the one the clicks ask for, and after a reload the journal brings back the same state.
import { test, expect, type Locator, type Page, type TestInfo } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { openPdfTools, selectAllObjects, selectPdfTool, uploadPdf } from './util';
import { editorState, recordToasts, shippedDefaults, waitIdle, type Recorder } from './support/editor';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)) });
test.describe.configure({ timeout: 180_000 });

const LINE = 'A line in the middle of the page';
const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision ?? -1));
const historyPast = async (page: Page) => Number((await editorState(page)).history?.past ?? 0);
const surfaceOf = (page: Page) => page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-page-surface');
const rects = (page: Page) => surfaceOf(page).locator('.oo-pdf-object.type-rect');
// A rectangle by its annotation id: the DOM order changes when the stack does.
const rectIds = (page: Page) => rects(page).evaluateAll(nodes => nodes.map(node => node.getAttribute('data-annotation-id')!));
const rectById = (page: Page, id: string) => surfaceOf(page).locator(`.oo-pdf-object.type-rect[data-annotation-id="${id}"]`);
const textLine = (page: Page) => surfaceOf(page).locator(`.oo-pdf-textbox[data-source-text*="middle of the page"]`).first();

async function open(page: Page, info: TestInfo) {
  const file = info.outputPath('rapid-sequences.pdf');
  const doc = await PDFDocument.create();
  const sheet = doc.addPage([595, 520]);
  sheet.drawText(LINE, { x: 90, y: 470, size: 14, font: await doc.embedFont(StandardFonts.Helvetica), color: rgb(0, 0, 0) });
  writeFileSync(file, await doc.save({ useObjectStreams: false }));
  await page.setViewportSize({ width: 1400, height: 1000 });
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document');
  await uploadPdf(page, file);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await expect(surfaceOf(page).locator('canvas.oo-pdf-page-canvas')).toHaveAttribute('data-render-revision', '0', { timeout: 30_000 });
  await selectAllObjects(page);
}

/** `count` rectangles drawn with the Rect tool (80 × 60 px), side by side and staggered; none selected afterwards. */
async function drawRects(page: Page, count: number) {
  const sheet = (await surfaceOf(page).boundingBox())!;
  for (let index = 0; index < count; index += 1) {
    await selectPdfTool(page, 'Rect');
    const before = await revision(page);
    const from = { x: sheet.x + 100 + index * 140, y: sheet.y + 170 + index * 37 };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 80, from.y + 60, { steps: 6 });
    await page.mouse.up();
    await expect.poll(() => revision(page), { timeout: 20_000 }).toBeGreaterThan(before);
  }
  await selectAllObjects(page);
  await expect(rects(page)).toHaveCount(count);
  await page.keyboard.press('Escape');
}

/** Every queued commit and the periodic checkpoint after it have settled. */
async function settle(page: Page) {
  await page.evaluate(() => (window as any).__fernworkPdfSession?.kernel?.idle?.());
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 60_000 });
  await waitIdle(page, 60_000);
  await page.evaluate(() => (window as any).__fernworkPdfSession?.kernel?.idle?.());
  await page.waitForTimeout(1500);
}

/** Style clicks that wait in their rows or for their font (debug flag). On a loaded machine the rows need seconds, with quiet moments between two steps, so
 *  `settle` alone read a state in between: 3 to 13 clicks still waited in every red run up to 2026-12-24. */
const waitingClicks = (page: Page) => page.evaluate(() => (window as any).__fernworkTextWaiting?.() as number | undefined);
async function settleStyleClicks(page: Page) {
  for (let quiet = 0; quiet < 2; quiet += 1) {
    await expect.poll(() => waitingClicks(page), { timeout: 90_000 }).toBe(0);
    await settle(page);
  }
  expect(await waitingClicks(page), 'no style click waits any more').toBe(0);
}

// A click refused at once, with its notice, while several changes to the same text wait: the user sees it and repeats
// it. Counted, not a lost edit.
const WAITING = /changes to this text are still waiting/i;

/** The error toasts of the burst, counted by kind; none may show (a refused click with its notice is counted apart). */
async function expectNoLostEdits(page: Page, recorder: Recorder, info: TestInfo, name: string) {
  const waiting = recorder.toasts.filter(toast => WAITING.test(toast.text)).length;
  const errors = recorder.toasts.filter(toast => !WAITING.test(toast.text) &&
    (toast.type === 'error' || /unavailable|not applied/i.test(toast.text)));
  const lost = errors.filter(toast => /recovery resource bytes are unavailable/i.test(toast.text)).length;
  const pruned = errors.filter(toast => /transaction resource is unavailable/i.test(toast.text)).length;
  const refused = errors.filter(toast => /queued before it failed/i.test(toast.text)).length;
  const recovery = await page.evaluate(() => {
    const state = (window as any).__fernworkPdfRecovery;
    return { editingBlocked: !!state?.editingBlocked, error: state?.error ? String(state.error.message || state.error) : null };
  });
  const line = `lost=${lost} pruned=${pruned} refused=${refused} errors=${errors.length} waiting=${waiting} pageErrors=${recorder.errors.length} ` +
    `blocked=${recovery.editingBlocked}`;
  info.annotations.push({ type: 'rapid-sequence', description: line });
  console.log(`RAPID ${name}: ${line} ${JSON.stringify(errors.slice(0, 2).map(toast => toast.text))}`);
  await page.screenshot({ path: info.outputPath('after.png') });
  expect(errors.map(toast => toast.text).slice(0, 3), `${name}: error toasts (${errors.length})`).toEqual([]);
  expect(recovery, `${name}: editing stays on`).toEqual({ editingBlocked: false, error: null });
  return { waiting };
}

const rounded = (box: { x: number; y: number; width: number; height: number }, origin: { x: number; y: number }) =>
  ({ x: Math.round(box.x - origin.x), y: Math.round(box.y - origin.y), w: Math.round(box.width), h: Math.round(box.height) });

/** Boxes of the rectangles (and the text line) relative to the page, in reading order. */
async function layout(page: Page) {
  const origin = (await surfaceOf(page).boundingBox())!;
  const boxes: Array<{ x: number; y: number; w: number; h: number }> = [];
  for (const rect of await rects(page).all()) boxes.push(rounded((await rect.boundingBox())!, origin));
  boxes.sort((a, b) => a.y - b.y || a.x - b.x);
  const line = await textLine(page).boundingBox();
  return { rects: boxes, line: line ? rounded(line, origin) : null };
}

/** Boxes of the rectangles relative to the page, by annotation id. */
async function boxesById(page: Page) {
  const origin = (await surfaceOf(page).boundingBox())!;
  const boxes: Record<string, ReturnType<typeof rounded>> = {};
  for (const id of await rectIds(page)) boxes[id] = rounded((await rectById(page, id).boundingBox())!, origin);
  return boxes;
}

const near = (a: unknown, b: unknown, slack = 2) => JSON.stringify(a, (_key, value) =>
  typeof value === 'number' ? Math.round(value / slack) : value) === JSON.stringify(b, (_key, value) =>
  typeof value === 'number' ? Math.round(value / slack) : value);

/** After a reload the journal brings back what the page showed: `read` gives the same before and after. */
async function expectSameAfterReload<T>(page: Page, info: TestInfo, name: string, read: () => Promise<T>) {
  await settle(page);
  const before = await read();
  await page.waitForTimeout(2_000); // the workspace writes its record, as a user who reloads a moment later
  await page.reload();
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
  await waitIdle(page, 60_000);
  await page.waitForTimeout(1_500);
  await selectAllObjects(page);
  const after = await read();
  info.annotations.push({ type: 'reload', description: JSON.stringify({ before, after }) });
  await page.screenshot({ path: info.outputPath('after-reload.png') });
  expect((near(after, before) ? before : after) as unknown, `${name}: the journal brings back the same state after a reload`).toEqual(before);
}

/** A drag with Alt held after the press (free move: snapping does not pull it), so it lands exactly. Ctrl drops a copy. */
async function drag(page: Page, object: Locator, dx: number, dy: number) {
  const box = (await object.boundingBox())!;
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.keyboard.down('Alt');
  await page.mouse.move(at.x + dx, at.y + dy, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.up('Alt');
}

/** Within 3 px of where the drags put it. */
function expectMoved(name: string, from: { x: number; y: number }, to: { x: number; y: number }, by: { x: number; y: number }) {
  const moved = { x: to.x - from.x, y: to.y - from.y };
  expect(Math.abs(moved.x - by.x) <= 3 && Math.abs(moved.y - by.y) <= 3 ? by : moved, `${name} moved as dragged`).toEqual(by);
}

test('rapid drags of single rectangles one after another keep every edit', async ({ page }, info) => {
  const recorder = await recordToasts(page);
  await open(page, info);
  await drawRects(page, 3);
  const start = await boxesById(page);
  const ids = Object.keys(start);
  recorder.toasts.splice(0);
  // 42 drags without a pause, the three rectangles in turn, right and down by turns: each moves 7 × 15 px right and
  // 7 × 12 px down.
  for (let index = 0; index < 42; index += 1) {
    const right = Math.floor(index / 3) % 2 === 0;
    await drag(page, rectById(page, ids[index % 3]), right ? 15 : 0, right ? 0 : 12);
  }
  await settle(page);
  await expectNoLostEdits(page, recorder, info, 'single drags');
  const end = await boxesById(page);
  for (const id of ids) expectMoved(`rectangle ${id}`, start[id], end[id], { x: 105, y: 84 });
  await expectSameAfterReload(page, info, 'single drags', () => layout(page));
});

test('rapid drags of a mixed selection keep every edit', async ({ page }, info) => {
  const recorder = await recordToasts(page);
  await open(page, info);
  await drawRects(page, 3);
  const start = await layout(page);
  const startById = await boxesById(page);
  const ids = Object.keys(startById);
  const [first, second] = [rectById(page, ids[0]), rectById(page, ids[1])];
  await first.click();
  await second.click({ modifiers: ['Shift'] });
  await textLine(page).click({ modifiers: ['Shift'] });
  await expect(surfaceOf(page).locator('.is-selected')).toHaveCount(3);
  recorder.toasts.splice(0);
  // 40 drags without a pause: 20 right, 20 down, 8 px each.
  for (let index = 0; index < 40; index += 1) await drag(page, first, index < 20 ? 8 : 0, index < 20 ? 0 : 8);
  await settle(page);
  await expectNoLostEdits(page, recorder, info, 'selection drags');
  const end = await layout(page);
  const endById = await boxesById(page);
  for (const id of ids.slice(0, 2)) expectMoved(`rectangle ${id}`, startById[id], endById[id], { x: 160, y: 160 });
  expect(endById[ids[2]], 'the third, unselected rectangle stays').toEqual(startById[ids[2]]);
  expectMoved('the text line', start.line!, end.line!, { x: 160, y: 160 });
  await expectSameAfterReload(page, info, 'selection drags', () => layout(page));
});

/** The Properties panel of the selection, opened if it is not. */
async function properties(page: Page) {
  const panel = page.locator('.oo-pdf-inspector.is-tab-properties').filter({ visible: true });
  if (!await panel.count()) await page.getByRole('button', { name: 'Properties', exact: true }).first().click();
  await expect(panel.first()).toBeVisible();
  return panel.first();
}

/** Picks a colour in a native colour well (as the system picker does: input, then change). */
async function pickColour(well: Locator, value: string) {
  await well.evaluate((input: HTMLInputElement, colour) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, colour);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
}

/** Stroke width and fill as the inspector shows them for the (only) rectangle. */
async function rectStyle(page: Page) {
  await page.keyboard.press('Escape');
  await rects(page).first().click();
  const inspector = await properties(page);
  return {
    strokeWidth: await inspector.locator('input[aria-label="Stroke width"]').first().inputValue(),
    fill: await inspector.locator('input[type="color"][aria-label="Fill"]').first().inputValue(),
  };
}

test('rapid style clicks on a drawn rectangle keep every edit', async ({ page }, info) => {
  const recorder = await recordToasts(page);
  await open(page, info);
  await drawRects(page, 1);
  const initial = await rectStyle(page);
  const panel = await properties(page);
  const fill = panel.locator('input[type="color"][aria-label="Fill"]').first();
  const width = panel.locator('input[aria-label="Stroke width"]').first();
  recorder.toasts.splice(0);
  // 44 changes without a pause: a stroke width typed 22 times (the last 7.5), a fill colour 22 times (the last red).
  const colours = ['#1f77b4', '#2ca02c', '#9467bd', '#ff7f0e'];
  for (let index = 0; index < 22; index += 1) {
    await width.fill(index === 21 ? '7.5' : String(1 + (index % 6)));
    await width.press('Enter');
    await pickColour(fill, index === 21 ? '#d62728' : colours[index % colours.length]);
  }
  await settle(page);
  await expectNoLostEdits(page, recorder, info, 'rectangle styles');
  const end = await rectStyle(page);
  expect(end.fill, 'the last fill colour').toBe('#d62728');
  expect(Number(end.strokeWidth), `the last stroke width (was ${initial.strokeWidth})`).toBe(7.5);
  await expectSameAfterReload(page, info, 'rectangle styles', () => rectStyle(page));
});

/** Bold, Italic and size of the line of PDF text, as the mini toolbar shows them. */
async function lineStyle(page: Page) {
  await page.keyboard.press('Escape');
  const line = surfaceOf(page).locator('.oo-pdf-textbox').filter({ hasText: 'middle of the page' })
    .or(textLine(page)).first();
  await line.click();
  const bar = page.locator('.oo-pdf-mini-toolbar').first();
  await expect(bar).toBeVisible({ timeout: 30_000 });
  return {
    bold: await bar.getByRole('button', { name: 'Bold', exact: true }).getAttribute('aria-pressed'),
    italic: await bar.getByRole('button', { name: 'Italic', exact: true }).getAttribute('aria-pressed'),
    size: await bar.locator('input[aria-label="Size"]').first().inputValue(),
  };
}

/** The style trace and the text row's waits of the burst (debug flag), kept with the test's output. */
async function keepStyleTrace(page: Page, info: TestInfo) {
  const trace = await page.evaluate(() => ({
    style: ((window as any).__fernworkStyleTrace || []).filter((each: any) =>
      /property|queued|refused|field|unchanged|run/.test(String(each.step))),
    waits: (window as any).__fernworkTextWaits || [],
  }));
  writeFileSync(info.outputPath('style-trace.json'), JSON.stringify(trace, null, 1));
  return trace;
}

// groessenklick (2026-12-03): no click on the same text is lost. 39 clicks without a pause queue behind each other
// instead of being refused: Bold and Italic 13 times each end on, the size ends exactly 13 points up. No notice that
// a change was not applied may show. Undo takes the burst back to the start (one step per Bold/Italic click; a size
// step after another click is one too, "+" clicks within the field's pause stay one change), Redo brings the end back.
test('rapid style clicks on a line of PDF text keep every edit', async ({ page }, info) => {
  const recorder = await recordToasts(page);
  await page.addInitScript(() => { (window as any).__fernworkPdfDebug = true; });
  await open(page, info);
  const initial = await lineStyle(page);
  const past = await historyPast(page);
  const bar = page.locator('.oo-pdf-mini-toolbar').first();
  recorder.toasts.splice(0);
  await page.evaluate(() => { (window as any).__fernworkStyleTrace = []; (window as any).__fernworkTextWaits = []; });
  // 39 clicks without a pause: Bold 13 times, Italic 13 times (both end on), the size up 13 times.
  const ROUNDS = 13;
  for (let index = 0; index < ROUNDS; index += 1) {
    await bar.getByRole('button', { name: 'Bold', exact: true }).click();
    await bar.getByRole('button', { name: 'Italic', exact: true }).click();
    await bar.getByRole('button', { name: 'Increase', exact: true }).first().click();
  }
  await settleStyleClicks(page);
  const trace = await keepStyleTrace(page, info);
  const refusedClicks = trace.waits.filter((each: any) => /^refused/.test(String(each.at))).length;
  const droppedClicks = trace.waits.filter((each: any) => /^dropped/.test(String(each.at))).length;
  const { waiting } = await expectNoLostEdits(page, recorder, info, 'text styles');
  const end = await lineStyle(page);
  await page.screenshot({ path: info.outputPath('end.png') }); // the mini toolbar with the size after the burst
  const steps = await historyPast(page) - past;
  const line = `initial=${JSON.stringify(initial)} end=${JSON.stringify(end)} waiting=${waiting} refusedClicks=${refusedClicks} ` +
    `droppedClicks=${droppedClicks} steps=${steps}`;
  info.annotations.push({ type: 'text-styles', description: line });
  console.log(`RAPID text styles: ${line}`);
  expect({ waiting, refusedClicks, droppedClicks }, 'no click refused or dropped').toEqual({ waiting: 0, refusedClicks: 0, droppedClicks: 0 });
  expect({ bold: end.bold, italic: end.italic, size: Number(end.size) }, 'Bold and Italic end on, the size 13 points up')
    .toEqual({ bold: 'true', italic: 'true', size: Number(initial.size) + ROUNDS });
  // One Undo step per Bold/Italic click, the size in one or more steps (never more than one per click).
  expect(steps >= 2 * ROUNDS + 1 && steps <= 3 * ROUNDS ? 'in range' : steps, `Undo steps of the burst (${steps})`).toBe('in range');
  // Undo held back to the start, then Redo held to the end.
  await bar.getByRole('button', { name: 'Bold', exact: true }).focus();
  await page.keyboard.press('Escape');
  for (let press = 0; press < steps; press += 1) await page.keyboard.press('Control+z');
  await settle(page);
  const undone = await lineStyle(page);
  await page.keyboard.press('Escape');
  for (let press = 0; press < steps; press += 1) await page.keyboard.press('Control+y');
  await settle(page);
  const redone = await lineStyle(page);
  console.log(`RAPID text styles undo/redo: undone=${JSON.stringify(undone)} redone=${JSON.stringify(redone)}`);
  expect(undone, 'Undo takes the burst back to the start').toEqual(initial);
  expect(redone, 'Redo brings the end back').toEqual(end);
  await expectSameAfterReload(page, info, 'text styles', () => lineStyle(page));
});

test('Undo and Redo held after 40 moves keep every edit', async ({ page }, info) => {
  const recorder = await recordToasts(page);
  await open(page, info);
  await drawRects(page, 1);
  const rect = rects(page).first();
  await rect.click();
  await expect(rect).toHaveClass(/is-selected/);
  await page.waitForTimeout(500);
  await rect.focus();
  const start = await layout(page);
  const past = await historyPast(page);
  for (const key of ['Shift+ArrowRight', 'Shift+ArrowDown']) {
    for (let press = 0; press < 20; press += 1) await page.keyboard.press(key);
  }
  await settle(page);
  const moved = await layout(page);
  const steps = await historyPast(page) - past;
  expect(moved.rects[0].x - start.rects[0].x, 'the presses moved it').toBeGreaterThan(100);
  expect(steps, 'the moves are in the history').toBeGreaterThan(0);
  recorder.toasts.splice(0);
  // Held Ctrl+Z back to the start, then held Redo (Ctrl+Y and Ctrl+Shift+Z) to the end, without a pause.
  await rect.focus();
  for (let press = 0; press < steps; press += 1) await page.keyboard.press('Control+z');
  await settle(page);
  const undone = await layout(page);
  for (let press = 0; press < steps; press += 1) await page.keyboard.press(press % 2 ? 'Control+Shift+z' : 'Control+y');
  await settle(page);
  const redone = await layout(page);
  console.log(`RAPID undo/redo: steps=${steps} start=${JSON.stringify(start.rects[0])} moved=${JSON.stringify(moved.rects[0])} ` +
    `undone=${JSON.stringify(undone.rects[0])} redone=${JSON.stringify(redone.rects[0])}`);
  await expectNoLostEdits(page, recorder, info, 'undo/redo held');
  expect(near(undone.rects[0], start.rects[0]) ? start.rects[0] : undone.rects[0], 'Undo held goes back to the start').toEqual(start.rects[0]);
  expect(near(redone.rects[0], moved.rects[0]) ? moved.rects[0] : redone.rects[0], 'Redo held comes back to the end').toEqual(moved.rects[0]);
  await expectSameAfterReload(page, info, 'undo/redo held', () => layout(page));
});

/** The stacking order of the rectangles (each named by its place on the page, which a reload keeps), as the DOM has them. */
async function stacking(page: Page) {
  return rects(page).evaluateAll(nodes => nodes
    .map(node => ({ left: Math.round(node.getBoundingClientRect().left), z: Number(getComputedStyle(node).zIndex) || 0,
      order: [...node.parentElement!.children].indexOf(node) }))
    .sort((a, b) => a.z - b.z || a.order - b.order).map(item => item.left));
}
const idAtLeft = (page: Page, left: number) => rects(page).evaluateAll((nodes, at) => nodes
  .find(node => Math.round(node.getBoundingClientRect().left) === at)!.getAttribute('data-annotation-id')!, left);

test('Bring forward and Send backward held keep every edit', async ({ page }, info) => {
  const recorder = await recordToasts(page);
  await open(page, info);
  await drawRects(page, 3);
  const before = await stacking(page);
  // The middle of the stack, so that both directions can move it.
  const middle = rectById(page, await idAtLeft(page, before[1]));
  await middle.click();
  await expect(middle).toHaveClass(/is-selected/);
  await middle.focus();
  // One press each way first, settled: Ctrl+] brings it one step forward, Ctrl+[ takes it back, and it stays selected
  // (bring-forward-drops-the-selection: before, a reorder dropped the selection).
  const selected = () => middle.evaluate(node => node.classList.contains('is-selected'));
  // The order as painted, read with nothing selected: a selected annotation is raised above the others for its handles
  // (zIndex 100000), so with the selection kept it would always read as in front. Then the middle one is selected
  // again, after its selection was checked.
  const order = async ({ reselect = true } = {}) => {
    await page.keyboard.press('Escape');
    await expect(middle).not.toHaveClass(/is-selected/);
    const read = await stacking(page);
    if (reselect) {
      await middle.click();
      await expect(middle).toHaveClass(/is-selected/);
      await middle.focus();
    }
    return read;
  };
  const stepForward = [before[0], before[2], before[1]];
  const past0 = await historyPast(page);
  await page.keyboard.press('Control+BracketRight');
  await settle(page);
  const afterForward = { selected: await selected(), steps: await historyPast(page) - past0 };
  // A second press with the selection kept, then both orders are read.
  await page.keyboard.press('Control+BracketLeft');
  await settle(page);
  const afterBack = { selected: await selected(), steps: await historyPast(page) - past0 };
  const back = await order();
  await page.keyboard.press('Control+z');
  await settle(page);
  const forward = await order();
  await page.keyboard.press('Control+y');
  await settle(page);
  const redone = await order();
  console.log(`RAPID forward/backward calibration: before=${JSON.stringify(before)} forward=${JSON.stringify(forward)} ` +
    `${JSON.stringify(afterForward)} back=${JSON.stringify(back)} ${JSON.stringify(afterBack)}`);
  info.annotations.push({ type: 'moves', description: JSON.stringify(await page.evaluate(() => ({
    moves: (window as any).__fernworkLayerMoves, error: (window as any).__fernworkLastLivePdfError ?? null,
  }))) });
  expect(forward, 'Ctrl+] brings it one step forward (read after the Undo of Ctrl+[)').toEqual(stepForward);
  expect(afterForward, 'Ctrl+]: it stays selected, one Undo step').toEqual({ selected: true, steps: 1 });
  expect(back, 'Ctrl+[ takes it one step back').toEqual(before);
  expect(afterBack, 'Ctrl+[: it stays selected, one Undo step').toEqual({ selected: true, steps: 2 });
  expect(redone, 'Redo of Ctrl+[').toEqual(before);
  // The context menu twice in a row, without selecting again: each from the order the one before left.
  const menu = page.getByRole('menu', { name: 'Object actions' });
  for (const item of [/^Bring forward/, /^Send backward/]) {
    await middle.click({ button: 'right' });
    await menu.getByRole('menuitem', { name: item }).click();
    await settle(page);
    expect(await selected(), `context menu ${item}: it stays selected`).toBe(true);
  }
  expect(await order(), 'context menu Bring forward, then Send backward').toEqual(before);
  await middle.focus();
  const pastBurst = await historyPast(page);
  recorder.toasts.splice(0);
  // 41 presses without a pause, Bring forward (Ctrl+]) first: each step goes from the order the one before left, so the
  // burst ends one step forward, with one Undo step per press.
  for (let index = 0; index < 41; index += 1) await page.keyboard.press(index % 2 ? 'Control+BracketLeft' : 'Control+BracketRight');
  await settle(page);
  await expectNoLostEdits(page, recorder, info, 'forward/backward');
  const burst = { selected: await selected(), steps: await historyPast(page) - pastBurst };
  const after = await order();
  console.log(`RAPID forward/backward: before=${JSON.stringify(before)} forward=${JSON.stringify(forward)} after=${JSON.stringify(after)} ` +
    `${JSON.stringify(burst)}`);
  info.annotations.push({ type: 'burst-order', description: JSON.stringify({ before, forward, after, ...burst }) });
  expect(after, 'the held keys end one step forward').toEqual(stepForward);
  expect(burst, 'it stays selected, one Undo step per press').toEqual({ selected: true, steps: 41 });
  // Undo takes back the last press (Ctrl+]), Redo brings it again.
  await page.keyboard.press('Control+z');
  await settle(page);
  expect(await order(), 'Undo takes back the last press').toEqual(before);
  await page.keyboard.press('Control+y');
  await settle(page);
  expect(await order({ reselect: false }), 'Redo brings it again').toEqual(stepForward);
  await expectSameAfterReload(page, info, 'forward/backward', async () => {
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    return stacking(page);
  });
});

test('Paste held keeps every edit', async ({ page }, info) => {
  const recorder = await recordToasts(page);
  await open(page, info);
  await drawRects(page, 1);
  const rect = rects(page).first();
  await rect.click();
  await rect.focus();
  await page.keyboard.press('Control+c');
  await page.waitForTimeout(500);
  recorder.toasts.splice(0);
  for (let press = 0; press < 26; press += 1) await page.keyboard.press('Control+v');
  await settle(page);
  await expectNoLostEdits(page, recorder, info, 'paste held');
  await selectAllObjects(page);
  await expect(rects(page), 'every paste added a rectangle').toHaveCount(27);
  await expectSameAfterReload(page, info, 'paste held', () => layout(page));
});
