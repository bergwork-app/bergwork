// Caret and marks in the on-page text editor (blockers "visible"): a word double click inside the open editor, Ctrl+V,
// a double click on a deselected line or low in a frame, Ctrl+B on characters marked while typing in a frame.
// Shipped defaults, LibreOffice Writer export (test/fixtures/office-report.fodt), real mouse and keyboard.
import { expect, test, type Page } from '@playwright/test';
import { recordToasts, shippedDefaults } from './support/editor';
import {
  TAG, clickBar, deselect, faceOf, find, mouseClick, mouseDblclick, nativeObjects, note, openEveryday, pointOn, settle, snap,
  toScreen,
} from './support/everyday';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), trace: 'off', video: 'off' });
test.setTimeout(180_000);

const field = (page: Page) => page.evaluate(() => {
  const e = document.activeElement as HTMLTextAreaElement | null;
  return e && e.tagName === 'TEXTAREA'
    ? { value: e.value, start: e.selectionStart, end: e.selectionEnd, marked: e.value.slice(e.selectionStart, e.selectionEnd) }
    : { active: `${e?.tagName}.${String(e?.className || '').slice(0, 60)}` } as any;
});

test('caret: a word double click inside the open editor, then End and typing: the letters land at the end', { tag: TAG }, async ({ page }) => {
  await openEveryday(page, 'office-report');
  const line = find(await nativeObjects(page), 'Stand: 1. November');
  await mouseDblclick(page, await pointOn(page, line, 0.6));
  const opened = await field(page);
  // The second double click, on another word of the open editor.
  await mouseDblclick(page, await pointOn(page, line, 0.15));
  const second = await field(page);
  await page.keyboard.press('End');
  await page.keyboard.type(' QX', { delay: 40 });
  await page.waitForTimeout(600);
  const typed = await field(page);
  await snap(page, 'c1-typed');
  await deselect(page);
  const text = find(await nativeObjects(page), 'Stand: 1. November').text;
  note('c1', { opened, second, typed, text });
  expect(second?.marked.trim(), `the second double click marked a word: ${JSON.stringify(second)}`).toBeTruthy();
  expect(typed?.value, `typed at the end: ${JSON.stringify({ opened, second, typed })}`).toBe(`${opened?.value} QX`);
  expect([typed?.start, typed?.end], 'the caret is at the end').toEqual([typed!.value.length, typed!.value.length]);
  expect(text.trim().endsWith('QX'), `the page has the typed text: "${text}"`).toBe(true);
});

for (const how of ['the opening double click', 'a double click in the open editor'] as const) {
  test(`caret: mark a word by ${how}, Ctrl+C, End, Ctrl+V, type: the key lands after the pasted word`, { tag: TAG }, async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await openEveryday(page, 'office-report');
  const line = find(await nativeObjects(page), 'Projektleitung');
  await mouseDblclick(page, await pointOn(page, line, 0.7));
  if (how !== 'the opening double click') await mouseDblclick(page, await pointOn(page, line, 0.35));
  const opened = await field(page);
  await page.keyboard.press('Control+c');
  await page.keyboard.press('End');
  await page.waitForTimeout(200);
  await page.keyboard.press('Control+v');
  await page.waitForTimeout(400);
  const pasted = await field(page);
  await page.keyboard.type('Q', { delay: 40 });
  await page.waitForTimeout(600);
  const typed = await field(page);
  await snap(page, 'c2-typed');
  note('c2', { opened, pasted, typed });
  expect(opened?.marked.trim(), `the double click marked a word: ${JSON.stringify(opened)}`).toBeTruthy();
  expect(pasted?.value, 'the word is pasted at the end').toBe(`${opened?.value}${opened?.marked}`);
  expect(typed?.value, `the key lands after the pasted word: ${JSON.stringify({ opened, pasted, typed })}`)
    .toBe(`${opened?.value}${opened?.marked}Q`);
  });
}

test('caret: a double click on a word of a deselected line opens the editor with the word marked', { tag: TAG }, async ({ page }) => {
  await openEveryday(page, 'office-report');
  const runs: any[] = [];
  const tries = async (state: string) => {
    for (const [name, fx] of [['Stand: 1. November', 0.6], ['Projektleitung', 0.5], ['Stand: 1. November', 0.1], ['Hinweis', 0.4]] as const) {
      await deselect(page);
      const line = find(await nativeObjects(page), name);
      await mouseDblclick(page, await pointOn(page, line, fx));
      runs.push({ state, name, fx, ...(await field(page)) });
    }
  };
  await tries('fresh');
  // The same lines after a typing commit each, and 'Stand' made a frame (Underline).
  for (const name of ['Projektleitung', 'Hinweis']) {
    await deselect(page);
    await mouseDblclick(page, await pointOn(page, find(await nativeObjects(page), name), 0.5));
    await page.keyboard.press('End');
    await page.keyboard.type(' X');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(800);
  }
  await deselect(page);
  await mouseClick(page, await pointOn(page, find(await nativeObjects(page), 'Stand: 1. November'), 0.5), { wait: 700 });
  await clickBar(page, 'Underline', { wait: 1500 });
  await tries('after typing and Underline');
  await snap(page, 'c3-last');
  note('c3', runs);
  for (const r of runs) expect(r.marked?.trim() && !/\s/.test(r.marked.trim()), `a word is marked: ${JSON.stringify(r)}`).toBeTruthy();
});

test('caret: a double click low in a text frame marks the word under the pointer, not the last word', { tag: TAG }, async ({ page }) => {
  await openEveryday(page, 'office-report');
  const line = find(await nativeObjects(page), 'Stand: 1. November');
  await mouseClick(page, await pointOn(page, line, 0.5), { wait: 700 });
  await clickBar(page, 'Underline', { wait: 1500 });
  await deselect(page);
  const frame = find(await nativeObjects(page), 'Stand: 1. November');
  const b = frame.bounds;
  const x = b.left + (b.right - b.left) * 0.1;
  const runs: any[] = [];
  const hitAt = (p: { x: number; y: number }) => page.evaluate(({ x, y }) => {
    const e = document.elementFromPoint(x, y);
    return `${e?.tagName}.${String(e?.className || '').slice(0, 50)}`;
  }, p);
  // Lower third of the line's glyph box (0.35) and its top; the lowest fifth lies outside the deselected line's hit box
  // (interne Notiz deselected-frame-hit-box-lower-edge).
  for (const fy of [0.5, 0.35, 0.8]) {
    await deselect(page);
    const at = await toScreen(page, x, b.bottom + (b.top - b.bottom) * fy);
    const hit = await hitAt(at);
    await mouseDblclick(page, at);
    runs.push({ fy, hit, at, ...(await field(page)), frames: await page.$$eval('.oo-pdf-sheet .is-selected, .oo-pdf-sheet textarea', els => els.map(e => {
      const r = e.getBoundingClientRect(); return `${e.tagName}:${[r.left, r.top, r.width, r.height].map(v => Math.round(v)).join(',')}`; })) });
  }
  // The open editor: a double click in the lower part of its field (the field is taller than the line).
  await deselect(page);
  await mouseDblclick(page, await toScreen(page, x, (b.top + b.bottom) / 2));
  const area = (await page.locator('.oo-pdf-sheet textarea').first().boundingBox())!;
  for (const fy of [0.75, 0.9]) {
    const at = { x: (await toScreen(page, x, 0)).x, y: area.y + area.height * fy };
    await mouseDblclick(page, at);
    runs.push({ open: true, fy, at, area, ...(await field(page)) });
  }
  await snap(page, 'c4-open-low');
  note('c4', runs);
  expect(runs[0].marked?.trim(), `the centre double click marked a word: ${JSON.stringify(runs[0])}`).toBeTruthy();
  for (const r of runs.slice(1)) expect(r.marked, `fy ${r.fy}: the same word as at the centre: ${JSON.stringify(runs)}`).toBe(runs[0].marked);
});

test('caret: Ctrl+B on characters marked while typing in a text frame makes them bold or says why not', { tag: TAG }, async ({ page }) => {
  const recorder = await recordToasts(page);
  await openEveryday(page, 'office-report');
  const line = find(await nativeObjects(page), 'Stand: 1. November');
  await mouseClick(page, await pointOn(page, line, 0.5), { wait: 700 });
  await clickBar(page, 'Underline', { wait: 1500 });
  await deselect(page);
  const frame = find(await nativeObjects(page), 'Stand: 1. November');
  await mouseDblclick(page, await pointOn(page, frame, 0.5));
  await page.keyboard.press('End');
  await page.keyboard.type(' ZZ', { delay: 40 });
  await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.press('Shift+ArrowLeft');
  await page.waitForTimeout(500);
  const marked = await field(page);
  const facesBefore = await faceOf(page, 'Stand: 1. November');
  const from = Date.now();
  await page.keyboard.press('Control+b');
  await page.waitForTimeout(1500);
  const notices = recorder.toasts.filter(t => t.at >= from).map(t => `${t.type}: ${t.text}`);
  const after = await field(page);
  await snap(page, 'c5-ctrl-b');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(800);
  await deselect(page);
  const objects = await nativeObjects(page);
  const text = find(objects, 'Stand: 1. November').text;
  const faces = await faceOf(page, 'Stand: 1. November');
  const bold = (names: string[]) => names.some(n => /bold|black|heavy|semibold/i.test(n));
  const result = { marked, after, notices, facesBefore, faces, text, errors: recorder.toasts.filter(t => t.type === 'error').map(t => t.text) };
  note('c5', result);
  expect(marked?.marked, 'two characters are marked').toBe('ZZ');
  // Refused in a frame while typing, as the bar's B there (review H1): the typed text is not applied yet, the range
  // editor of the frame cannot format it; the key says so instead of doing nothing.
  expect(bold(faces) !== bold(facesBefore) || notices.some(t => /Bold does not work on text marked while typing in this text frame/.test(t)),
    `Ctrl+B acted or said why not: ${JSON.stringify(result)}`).toBe(true);
  expect(text.trim().endsWith('ZZ'), `the typed text stays: "${text}"`).toBe(true);
  expect(result.errors, 'no error notice').toEqual([]);
});
