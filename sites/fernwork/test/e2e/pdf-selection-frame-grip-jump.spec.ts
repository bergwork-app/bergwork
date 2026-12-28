// u4a1-review-leftovers (Florian: a jump is a blocker): the selection frame of a line turned into a frame (Underline)
// shows its glyphs (U4a1). It must stay that frame when the line is resized at a grip (before, while held, after the
// release, selected again), when the line is edited (double click, typing, done) and in a multi-selection. Before the
// fix the grip, the editor and the multi-selection drew the frame's own rectangle: 2.7 px higher and 15.5 px instead of
// 9 px high at 100 %. Shipped defaults, LibreOffice Writer export, real mouse; the frame is where its corner handles sit.
import { expect, test, type Page } from '@playwright/test';
import { shippedDefaults } from './support/editor';
import {
  clickBar, deselect, find, mouseClick, mouseDblclick, nativeObjects, note, openEveryday, pointOn, settle, snap,
} from './support/everyday';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), trace: 'off', video: 'off' });
test.setTimeout(240_000);

type Rect = [number, number, number, number];
const r1 = (v: number) => +v.toFixed(1);

/** The frame the user sees around the selected text: from the centre of its top-left to its bottom-right handle. */
async function shownFrame(page: Page): Promise<Rect | null> {
  return page.evaluate(() => {
    const box = document.querySelector('.oo-pdf-sheet .oo-pdf-textbox.is-selected, .oo-pdf-sheet .oo-pdf-textbox:has(> textarea)');
    const nw = box?.querySelector(':scope > .oo-pdf-resize.nw')?.getBoundingClientRect();
    const se = box?.querySelector(':scope > .oo-pdf-resize.se')?.getBoundingClientRect();
    if (!nw || !se || !nw.width || !se.width) return null;
    const x = nw.left + nw.width / 2, y = nw.top + nw.height / 2;
    return [x, y, se.left + se.width / 2 - x, se.top + se.height / 2 - y].map(v => +v.toFixed(1)) as [number, number, number, number];
  });
}
/** A short picture of the line and its frame. */
async function crop(page: Page, name: string, at: Rect | null) {
  if (!at) return snap(page, name);
  await page.screenshot({ path: test.info().outputPath(`${name}.png`),
    clip: { x: Math.max(0, at[0] - 40), y: Math.max(0, at[1] - 40), width: at[2] + 80, height: at[3] + 80 } });
}
const diff = (a: Rect | null, b: Rect | null) => a && b ? a.map((v, i) => r1(v - b[i])) : null;
/** Every edge within `tol` px. */
const same = (a: Rect | null, b: Rect | null, tol = 1) => !!a && !!b && a.every((v, i) => Math.abs(v - b[i]) <= tol);

async function underlinedAndSelected(page: Page, name: string) {
  const line = find(await nativeObjects(page), name);
  await mouseClick(page, await pointOn(page, line, 0.5), { wait: 900 });
  expect(await clickBar(page, 'Underline', { wait: 1500 }), `the bar of "${name}" has Underline`).toBeTruthy();
  await deselect(page);
  await mouseClick(page, await pointOn(page, line, 0.5), { wait: 900 });
  return line;
}

test('a grip resize of an underlined line keeps its selection frame: pressed, held, released, selected again', async ({ page }) => {
  await openEveryday(page, 'office-report');
  const name = 'Projektleitung';
  const line = await underlinedAndSelected(page, name);
  const before = await shownFrame(page);
  expect(before, 'the selected line shows its corner handles').toBeTruthy();
  await crop(page, 'grip-0-before', before);
  const handle = await page.locator('.oo-pdf-textbox.is-selected > .oo-pdf-resize.se').first().boundingBox();
  const h = { x: handle!.x + handle!.width / 2, y: handle!.y + handle!.height / 2 };
  await page.mouse.move(h.x, h.y, { steps: 5 });
  await page.waitForTimeout(80);
  await page.mouse.down();
  await page.waitForTimeout(250);
  const pressed = await shownFrame(page);
  await crop(page, 'grip-1-pressed', before);
  const [dx, dy] = [40, 12];
  await page.mouse.move(h.x + dx * 0.3, h.y + dy * 0.3, { steps: 5 });
  await page.mouse.move(h.x + dx, h.y + dy, { steps: 15 });
  await page.waitForTimeout(300);
  const held = await shownFrame(page);
  await crop(page, 'grip-2-held', held);
  await page.mouse.up();
  await page.waitForTimeout(120);
  const released = await shownFrame(page);
  await settle(page); await page.waitForTimeout(900);
  const settled = await shownFrame(page);
  await crop(page, 'grip-3-settled', settled);
  await deselect(page);
  await mouseClick(page, await pointOn(page, find(await nativeObjects(page), name), 0.3), { wait: 900 });
  const again = await shownFrame(page);
  await crop(page, 'grip-4-again', again);
  const expected: Rect | null = before && [before[0], before[1], before[2] + dx, before[3] + dy];
  const m = { before, pressed, held, released, settled, again, expected,
    pressedMinusBefore: diff(pressed, before), heldMinusExpected: diff(held, expected), settledMinusHeld: diff(settled, held),
    againMinusSettled: diff(again, settled), object: line.bounds };
  note('grip', m);
  expect({
    pressedStays: same(pressed, before),
    heldFollowsPointer: same(held, expected, 1.5),
    releaseStays: same(released, held),
    settledStays: same(settled, held),
    againStays: same(again, settled),
  }, JSON.stringify(m)).toEqual({ pressedStays: true, heldFollowsPointer: true, releaseStays: true, settledStays: true, againStays: true });
});

test('editing an underlined line keeps its selection frame: double click, typing, done', async ({ page }) => {
  await openEveryday(page, 'office-report');
  const name = 'Projektleitung';
  const line = await underlinedAndSelected(page, name);
  const before = await shownFrame(page);
  expect(before, 'the selected line shows its corner handles').toBeTruthy();
  await crop(page, 'edit-0-before', before);
  await mouseDblclick(page, await pointOn(page, line, 0.5), { wait: 900 });
  const editing = await shownFrame(page);
  await crop(page, 'edit-1-editing', editing);
  await page.keyboard.press('End');
  await page.keyboard.type(' X', { delay: 60 });
  await page.waitForTimeout(700);
  const typed = await shownFrame(page);
  await crop(page, 'edit-2-typed', typed);
  await page.keyboard.press('Escape');
  await settle(page); await page.waitForTimeout(900);
  const done = await shownFrame(page);
  await crop(page, 'edit-3-done', done);
  const m = { before, editing, typed, done, editingMinusBefore: diff(editing, before), typedMinusBefore: diff(typed, before),
    doneMinusBefore: diff(done, before) };
  note('edit', m);
  // Typing makes the line longer (the right edge moves); its left, top and height stay.
  const keeps = (a: Rect | null) => !!a && !!before && [0, 1, 3].every(i => Math.abs(a[i] - before[i]) <= 1);
  expect({
    editingStays: same(editing, before),
    typedKeepsLeftTopHeight: keeps(typed),
    typedGrows: !!typed && !!before && typed[2] > before[2] + 3,
    doneKeepsLeftTopHeight: keeps(done),
    doneAsTyped: !!done && !!typed && Math.abs(done[2] - typed[2]) <= 1.5,
  }, JSON.stringify(m)).toEqual({ editingStays: true, typedKeepsLeftTopHeight: true, typedGrows: true,
    doneKeepsLeftTopHeight: true, doneAsTyped: true });
});

test('a multi-selection of two underlined lines frames their glyph frames, not their larger frame rectangles', async ({ page }) => {
  await openEveryday(page, 'office-report');
  const names = ['Zusammengestellt', 'Stand: 1. November'];
  const singles: Rect[] = [];
  for (const name of names) {
    await underlinedAndSelected(page, name);
    const box = await page.locator('.oo-pdf-sheet .oo-pdf-textbox.is-selected').first().boundingBox();
    singles.push([box!.x, box!.y, box!.width, box!.height].map(r1) as Rect);
    await deselect(page);
  }
  const lines = names.map(async name => find(await nativeObjects(page), name));
  await mouseClick(page, await pointOn(page, await lines[0], 0.5), { wait: 700 });
  await page.keyboard.down('Shift');
  await mouseClick(page, await pointOn(page, await lines[1], 0.5), { wait: 900 });
  await page.keyboard.up('Shift');
  const multi = await page.locator('.oo-pdf-sheet .oo-pdf-multi-selection').first().boundingBox();
  const shown: Rect | null = multi && [multi.x, multi.y, multi.width, multi.height].map(r1) as Rect;
  await crop(page, 'multi', shown);
  const left = Math.min(...singles.map(s => s[0])), top = Math.min(...singles.map(s => s[1]));
  const union: Rect = [left, top, Math.max(...singles.map(s => s[0] + s[2])) - left, Math.max(...singles.map(s => s[1] + s[3])) - top].map(r1) as Rect;
  const m = { singles, union, shown, shownMinusUnion: diff(shown, union) };
  note('multi', m);
  expect(same(shown, union), JSON.stringify(m)).toBe(true);
});
