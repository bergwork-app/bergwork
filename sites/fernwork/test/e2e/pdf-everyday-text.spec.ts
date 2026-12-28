// Umbau U0 (docs/pdf/UMBAU-2026-11.md, "Abnahme"): writing, marking and grabbing text in the user's everyday sequences,
// A5, A7, A13, A15, A16, A17. Shipped defaults, LibreOffice Writer exports (test/fixtures/office-everyday.fodt,
// office-report.fodt), real mouse and keyboard. See support/everyday.ts.
import { expect, test, type Page } from '@playwright/test';
import { busyNotices, recordToasts, shippedDefaults, waitIdle } from './support/editor';
import {
  PAGE_H, TAG, barState, changedOthers, clickBar, clickProperties, deselect, describe, faceOf, find, inkIn, mouseClick, mouseDblclick, norm,
  busyWithin, clickBarNow, gateNextCommit, holdNextCommit,
  mouseDrag, nativeObjects, note, openEveryday, openProperties, pixelDiff, pointOn, rendered, scaleOf, selectedFrames, selectedText,
  settle, snap, surfaceBox, toScreen, unchangedIn, writeJson, type NativeObject,
} from './support/everyday';
import type { DecodedPng } from '../helpers/drag-composition-pixels';
import { openPropertySection, selectPdfTool } from './util';
import { tempo } from '../support/tempo';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), trace: 'off', video: 'off' });
test.setTimeout(240_000);

test('A5 select, double click, then drag inside the same line marks words and leaves the line in place (10 times)', { tag: TAG }, async ({ page }) => {
  // The office report's centred lines and its italic paragraph (the user test found the fault on such a title page);
  // the drag starts at the line's start (3 pt in) and at 30 % of its width.
  // The window of the user test (1440 × 900): the editor opens the page at its own zoom, not 100 %.
  await openEveryday(page, 'office-report', { viewport: { width: 1440, height: 900 } });
  note('zoom', await page.locator('.oo-pdf-zoom-level').first().textContent());
  const start = await nativeObjects(page);
  const lines = ['Projektleitung', 'Zusammengestellt', 'Stand: 1. November', 'Anlage 3', 'Ergänzungen'];
  const runs: { line: string; fx: number; marked: string; moved: string | null; others: string[] }[] = [];
  for (const fx of [0.3, 0]) {
    for (const name of lines) {
      const objects = await nativeObjects(page);
      const line = find(objects, name);
      const s = scaleOf(await surfaceBox(page));
      await mouseClick(page, await pointOn(page, line, 0.5), { wait: 700 });
      await mouseDblclick(page, await pointOn(page, line, 0.5), { wait: 900 });
      const width = line.bounds.right - line.bounds.left;
      const a = await toScreen(page, line.bounds.left + Math.max(3, width * fx), (line.bounds.top + line.bounds.bottom) / 2);
      await mouseDrag(page, a, { x: a.x + width * 0.3 * s, y: a.y + 3 }, { steps: 15, wait: 500 });
      const marked = await selectedText(page);
      if (runs.length < 2 || !marked) await snap(page, `${runs.length + 1}-${name.split(' ')[0]}-${fx}`);
      await deselect(page);
      const after = await nativeObjects(page);
      const now = unchangedIn(after, line) ? null : describe(find(after, name));
      const others = changedOthers(objects, after, [line]);
      runs.push({ line: name, fx, marked, moved: now, others });
      if (now || others.length) {
        // Put the page back for the next try (Undo), and check it is back.
        await page.keyboard.press('Control+z');
        await settle(page);
        expect(changedOthers(start, await nativeObjects(page), []), 'Undo puts the page back').toEqual([]);
      }
    }
  }
  const moved = runs.filter(r => r.moved || r.others.length);
  const unmarked = runs.filter(r => !r.marked.trim());
  note('runs', runs);
  note('summary', `${moved.length} of ${runs.length} moved the line, ${unmarked.length} of ${runs.length} marked nothing`);
  expect({ moved: moved.length, unmarked: unmarked.length }, `${moved.length} of ${runs.length} moved, ${unmarked.length} marked nothing`)
    .toEqual({ moved: 0, unmarked: 0 });
});

test('A7 header: type into it, deselect, grab it again: the bar is there, a drag moves it and Delete removes it, as a whole', { tag: TAG }, async ({ page }) => {
  await openEveryday(page, 'office-report');
  const header = find(await nativeObjects(page), 'NORDLICHT PLANUNG GMBH');
  await mouseDblclick(page, await pointOn(page, header, 0.3));
  await page.keyboard.press('End');
  await page.keyboard.type(' X');
  await page.waitForTimeout(500);
  // Click away (beside the page), as Florian did.
  await mouseClick(page, await toScreen(page, 650, 400), { wait: 1200 });
  await settle(page);
  const typed = await nativeObjects(page);
  const now = find(typed, 'NORDLICHT PLANUNG GMBH');
  expect(now.text.trim().endsWith('X'), `the typed " X" is in the header: "${now.text}"`).toBeTruthy();
  // A letter the line's font lacks is an object of its own in the file; for the person it is part of the line.
  const own = typed.filter(o => o !== now && /text/i.test(o.type) && o.bounds.left >= now.bounds.left - 1 && o.bounds.right <= now.bounds.right + 1 &&
    o.bounds.bottom >= now.bounds.bottom - 1 && o.bounds.top <= now.bounds.top + 1);
  // A click on that last letter selects the whole line.
  await mouseClick(page, await toScreen(page, now.bounds.right - 2, (now.bounds.top + now.bounds.bottom) / 2), { wait: 900 });
  const onLetter = await selectedFrames(page);
  const width = (now.bounds.right - now.bounds.left) * scaleOf(await surfaceBox(page));
  expect(onLetter.length, 'one selection').toBe(1);
  expect(onLetter[0][2], 'the selection is as wide as the line').toBeGreaterThan(width * 0.95);
  await deselect(page);
  const grab = await pointOn(page, now, 0.3);
  await mouseClick(page, grab, { wait: 900 });
  const bar = await barState(page);
  const frames = await selectedFrames(page);
  await snap(page, '1-clicked-again');
  const onHeader = frames.some(f => grab.y >= f[1] - 4 && grab.y <= f[1] + f[3] + 4 && grab.x >= f[0] - 4 && grab.x <= f[0] + f[2] + 4);
  const s = scaleOf(await surfaceBox(page));
  const [dx, dy] = [30, -40];
  await mouseDrag(page, grab, { x: grab.x + dx * s, y: grab.y - dy * s }, { wait: 300 });
  const marked = await selectedText(page);
  await settle(page);
  await snap(page, '2-dragged');
  await deselect(page);
  const after = await nativeObjects(page);
  const moved = find(after, 'NORDLICHT PLANUNG GMBH');
  const tol = 1.5 / s + 0.5 + 6 / s;
  const result = { bar: !!bar, onHeader, marked, from: describe(now), to: describe(moved) };
  note('result', result);
  expect(changedOthers(typed, after, [now, ...own]), 'every other object of the page is unchanged').toEqual([]);
  for (const letter of own) {
    const at = after.find(o => o.stableId === letter.stableId);
    expect(at && [at.bounds.left - letter.bounds.left, at.bounds.top - letter.bounds.top].map((v, i) => Math.abs(v - [moved.bounds.left - now.bounds.left, moved.bounds.top - now.bounds.top][i]) < 0.1),
      `"${letter.text}" moved with its line`).toEqual([true, true]);
  }
  expect({ bar: !!bar, onHeader, marked }, 'the click selects the header with its bar, the drag marks no text').toEqual({ bar: true, onHeader: true, marked: '' });
  expect(Math.abs(moved.bounds.left - (now.bounds.left + dx)), `the header moved right by ${dx} pt: ${JSON.stringify(result)}`).toBeLessThan(tol);
  expect(Math.abs(moved.bounds.top - (now.bounds.top + dy)), `the header moved down by ${-dy} pt: ${JSON.stringify(result)}`).toBeLessThan(tol);
  // Delete takes the whole line, nothing of it stays behind.
  await mouseClick(page, await pointOn(page, moved, 0.3), { wait: 900 });
  await page.keyboard.press('Delete');
  await page.waitForTimeout(800);
  await settle(page);
  const gone = await nativeObjects(page);
  expect(gone.filter(o => /text/i.test(o.type) && [moved, ...own].some(part => part.stableId === o.stableId)).map(describe), 'the line is gone').toEqual([]);
  expect(gone.length, 'and nothing else').toBe(after.length - 1 - own.length);
});

// Umbau U3b1 (protocol P7, 18.11.): after typing, the line writes with the DOM editor; a double click marks a word
// there, and a drag that starts on that word moved it through the text (the browser's text drag and drop): the text
// changed silently. A drag in the marked word marks (from the press on), the text stays as typed.
test('U3b1 after typing: double click a word, drag from it inside the line: words are marked, the text stays', { tag: TAG }, async ({ page }) => {
  await openEveryday(page, 'office-report', { viewport: { width: 1440, height: 900 } });
  const field = () => page.evaluate(() => {
    const e = document.activeElement as HTMLTextAreaElement | null;
    return e && e.tagName === 'TEXTAREA' ? { value: e.value, marked: e.value.slice(e.selectionStart, e.selectionEnd), dom: !e.classList.contains('is-positioned-text-input') } : null;
  });
  const runs: any[] = [];
  for (const name of ['Projektleitung', 'Stand: 1. November']) {
    const line0 = find(await nativeObjects(page), name);
    await mouseDblclick(page, await pointOn(page, line0, 0.5));
    await page.keyboard.press('End');
    await page.keyboard.type(' X');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(800);
    await settle(page);
    const typed = await nativeObjects(page);
    const line1 = find(typed, name);
    const s = scaleOf(await surfaceBox(page));
    const p = await pointOn(page, line1, 0.5);
    await mouseClick(page, p, { wait: 700 });
    await mouseDblclick(page, p, { wait: 900 });
    const before = await field();
    // The press lands on the word the double click marked (the same point).
    await mouseDrag(page, p, { x: p.x + (line1.bounds.right - line1.bounds.left) * 0.25 * s, y: p.y + 2 }, { steps: 15, wait: 500 });
    const after = await field();
    await snap(page, `u3b1-${runs.length + 1}-dragged`);
    await deselect(page);
    const objects = await nativeObjects(page);
    const line2 = find(objects, name);
    runs.push({ name, typed: line1.text, before, after, text: line2.text, others: changedOthers(typed, objects, [line1]) });
  }
  note('runs', runs);
  for (const r of runs) {
    expect(r.before?.marked.trim(), `the double click marked a word in "${r.name}"`).toBeTruthy();
    expect(r.after?.value, `the drag left the text as typed: ${JSON.stringify(r)}`).toBe(r.before?.value);
    expect(r.text, 'the page has the typed text').toBe(r.typed);
    expect(r.after?.marked.length, `the drag marked text: ${JSON.stringify(r.after)}`).toBeGreaterThan(0);
    expect(r.after?.marked, 'the drag marked from the press on, not the double-clicked word again').not.toBe(r.before?.marked);
    expect(r.others, 'every other object of the page is unchanged').toEqual([]);
  }
});

// U3b1 review: the field of a new text box (FreeText) had the same text drag and drop: a drag from the double-clicked
// word moved it through the text. Typed, then once more after reopening the box.
test('U3b1 new text box: double click a word while typing, drag from it: words are marked, the text stays', { tag: TAG }, async ({ page }) => {
  await openEveryday(page, 'office-report');
  const field = page.locator('.oo-pdf-inline-textarea').first();
  const state = () => field.evaluate((e: HTMLTextAreaElement) => ({ value: e.value, marked: e.value.slice(e.selectionStart, e.selectionEnd) }));
  const wordDrag = async () => {
    const box = (await field.boundingBox())!;
    const p = { x: box.x + box.width * 0.4, y: box.y + box.height / 2 };
    await mouseDblclick(page, p, { wait: 600 });
    const before = await state();
    await mouseDrag(page, p, { x: p.x + 60, y: p.y + 2 }, { steps: 15, wait: 400 });
    return { before, after: await state() };
  };
  await selectPdfTool(page, 'Text');
  const spot = await toScreen(page, 80, 160);
  await page.mouse.click(spot.x, spot.y);
  await expect(field).toBeFocused({ timeout: 15_000 });
  await page.keyboard.type('Alpha Beta Gamma Delta Epsilon', { delay: 20 });
  const typing = await wordDrag();
  await snap(page, 'u3b1-box-typing');
  await page.keyboard.press('Control+Enter');
  await settle(page);
  await selectPdfTool(page, 'Select');
  await page.mouse.move(2, 2);
  const reopenAt = await toScreen(page, 90, 156);
  await mouseDblclick(page, reopenAt, { wait: 900 });
  await expect(field).toBeFocused({ timeout: 15_000 });
  const reopened = await wordDrag();
  note('runs', { typing, reopened });
  for (const [name, r] of Object.entries({ typing, reopened })) {
    expect(r.before.marked.trim(), `${name}: the double click marked a word`).toBeTruthy();
    expect(r.after.value, `${name}: the drag left the text as typed: ${JSON.stringify(r)}`).toBe(r.before.value);
    expect(r.after.marked.length, `${name}: the drag marked text`).toBeGreaterThan(0);
    expect(r.after.marked, `${name}: marked from the press on, not the double-clicked word again`).not.toBe(r.before.marked);
  }
});

// U3b1 review: Ctrl+press inside the mark keeps it (Chrome on a Mac opens the context menu for the marked text with it).
test('U3b1 Ctrl+press inside the marked word keeps the mark', { tag: TAG }, async ({ page }) => {
  await openEveryday(page, 'office-report', { viewport: { width: 1440, height: 900 } });
  const line0 = find(await nativeObjects(page), 'Projektleitung');
  await mouseDblclick(page, await pointOn(page, line0, 0.5));
  await page.keyboard.press('End');
  await page.keyboard.type(' X');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(800);
  await settle(page);
  const p = await pointOn(page, find(await nativeObjects(page), 'Projektleitung'), 0.5);
  await mouseClick(page, p, { wait: 700 });
  await mouseDblclick(page, p, { wait: 900 });
  const marked = () => page.evaluate(() => { const e = document.activeElement as HTMLTextAreaElement; return e.value.slice(e.selectionStart, e.selectionEnd); });
  const before = await marked();
  await page.keyboard.down('Control');
  await page.mouse.down();
  const during = await marked();
  await page.mouse.up();
  await page.keyboard.up('Control');
  note('marks', { before, during });
  expect(before.trim(), 'the double click marked a word').toBeTruthy();
  expect(during, 'Ctrl+press keeps the mark').toBe(before);
});

// Measurement for U4 (not a check): where the glyphs of a line stand after the first and the second commit of typing.
test('U3b1 measurement: glyph rows of a line after the first and second typing commit', async ({ page }) => {
  test.skip(!process.env.FW_U3B1_MEASURE, 'a measurement for U4: set FW_U3B1_MEASURE=1');
  await openEveryday(page, 'office-report');
  const name = 'Projektleitung';
  const rows: any[] = [];
  const measure = async (step: string) => {
    const o = find(await nativeObjects(page), name);
    const ink = inkRows(await rendered(page, `rows-${rows.length}`), o.bounds);
    rows.push({ step, bounds: [o.bounds.bottom, o.bounds.top].map(v => +v.toFixed(1)), inkTopPx: ink.top, inkBottomPx: ink.bottom, pxPerPt: +ink.sy.toFixed(3) });
  };
  await measure('original');
  for (const typed of [' X', ' Y', ' Z']) {
    const o = find(await nativeObjects(page), name);
    await mouseDblclick(page, await pointOn(page, o, 0.5));
    await page.keyboard.press('End');
    await page.keyboard.type(typed);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(800);
    await deselect(page);
    await measure(`after typing "${typed.trim()}"`);
  }
  note('rows', rows);
  writeJson('u3b1-rows.json', rows);
});

// Umbau U3b2 (protocol P8, 18.11.): a click beside the page deselects a selected line, but while writing it only ended
// the writing and the line stayed selected; the next click on it was a "second click on the selection" and wrote (A7).
test('U3b2 while writing, a click beside the page keeps the typed text, ends writing and deselects', { tag: TAG }, async ({ page }) => {
  await openEveryday(page, 'office-report');
  const runs: any[] = [];
  for (const name of ['NORDLICHT PLANUNG GMBH', 'Projektleitung']) {
    const before = await nativeObjects(page);
    const line = find(before, name);
    await mouseDblclick(page, await pointOn(page, line, 0.3));
    await page.keyboard.press('End');
    await page.keyboard.type(' X');
    await page.waitForTimeout(500);
    await mouseClick(page, await toScreen(page, 650, 400), { wait: 1200 });
    await settle(page);
    const state = await page.evaluate(() => ({
      selected: document.querySelectorAll('.oo-pdf-sheet .is-selected').length,
      writing: !!document.activeElement && document.activeElement.tagName === 'TEXTAREA',
      bar: [...document.querySelectorAll('.oo-pdf-mini-toolbar')].some(e => e.getBoundingClientRect().width > 0),
    }));
    const after = await nativeObjects(page);
    runs.push({ name, ...state, text: find(after, name).text, others: changedOthers(before, after, [line]) });
  }
  note('runs', runs);
  for (const r of runs) {
    expect(r.text.trim().endsWith('X'), `the typed " X" is in "${r.name}": "${r.text}"`).toBeTruthy();
    expect({ selected: r.selected, writing: r.writing, bar: r.bar }, `nothing selected, no writing, no bar after the click beside the page (${r.name})`)
      .toEqual({ selected: 0, writing: false, bar: false });
    expect(r.others, 'every other object of the page is unchanged').toEqual([]);
  }
});

/** Rows and columns of ink of the text in a page box (3 pt around it), without the rows of an underline (a run of ink over half the box's width). */
function inkRows(image: DecodedPng, b: NativeObject['bounds']) {
  const sx = image.width / 595.304, sy = image.height / PAGE_H;
  const x0 = Math.max(0, Math.floor((b.left - 3) * sx)), x1 = Math.min(image.width, Math.ceil((b.right + 3) * sx));
  // Rows of the line's own box only (3 pt more above and below): the next line starts 6 pt below.
  const y0 = Math.max(0, Math.floor((PAGE_H - b.top - 3) * sy)), y1 = Math.min(image.height, Math.ceil((PAGE_H - b.bottom + 3) * sy));
  const text: number[] = [], line: number[] = [];
  const profile = new Map<number, number>();
  let left = Infinity, right = -Infinity;
  for (let py = y0; py < y1; py += 1) {
    let dark = 0, run = 0, longest = 0;
    const cols: number[] = [];
    for (let px = x0; px < x1; px += 1) {
      const i = (py * image.width + px) * 4;
      if (image.rgba[i] + image.rgba[i + 1] + image.rgba[i + 2] < 600) { dark += 1; run += 1; longest = Math.max(longest, run); cols.push(px); } else run = 0;
    }
    profile.set(py, dark);
    if (longest >= (x1 - x0) * 0.5) line.push(py);
    else if (dark) { text.push(py); left = Math.min(left, cols[0]); right = Math.max(right, cols[cols.length - 1]); }
  }
  return { top: Math.min(...text), bottom: Math.max(...text), left, right, underline: line, profile, sy };
}

/**
 * The vertical shift (px) that best lays the glyph ink of `b` onto `a`: rows of ink per pixel row compared over the
 * rows that are no underline in either picture (an underline drawn across the glyphs would hide their bottom).
 */
function glyphShift(a: ReturnType<typeof inkRows>, b: ReturnType<typeof inkRows>) {
  const masked = new Set([...a.underline, ...b.underline]);
  let best = { shift: 0, cost: Infinity };
  for (let shift = -6; shift <= 6; shift += 1) {
    let cost = 0;
    for (const [row, ink] of a.profile) {
      if (masked.has(row) || masked.has(row + shift)) continue;
      cost += Math.abs(ink - (b.profile.get(row + shift) ?? 0));
    }
    if (cost < best.cost) best = { shift, cost };
  }
  const rows = (x: ReturnType<typeof inkRows>) => [...x.profile].filter(([row, ink]) => ink > 0 && !masked.has(row)).map(([row]) => row);
  return { shiftPx: best.shift, topPx: [Math.min(...rows(a)), Math.min(...rows(b))], bottomPx: [Math.max(...rows(a)), Math.max(...rows(b))] };
}

test('A13 Underline: the rows of the glyph ink stay where they were (measured, ≤ 1 px at DPR 1)', { tag: TAG }, async ({ page }) => {
  await openEveryday(page, 'office-report');
  const measured: Record<string, unknown>[] = [];
  // A centred body line and the running header (the line of A1).
  for (const start of ['Projektleitung', 'NORDLICHT PLANUNG GMBH']) {
    const line = find(await nativeObjects(page), start);
    const before = await rendered(page, `${start.split(' ')[0]}-0-before`);
    await mouseClick(page, await pointOn(page, line, 0.5), { wait: 900 });
    const frameBefore = await selectedFrames(page);
    expect(await clickBar(page, 'Underline', { wait: 1500 }), 'the bar has Underline').toBeTruthy();
    const frameAfter = await selectedFrames(page);
    await snap(page, `${start.split(' ')[0]}-1-underlined`);
    await deselect(page);
    const now = find(await nativeObjects(page), start);
    const after = await rendered(page, `${start.split(' ')[0]}-2-after`);
    const a = inkRows(before, line.bounds), b = inkRows(after, line.bounds);
    const pt = (row: number) => +(PAGE_H - row / a.sy).toFixed(2);
    const r2 = (v: number) => +v.toFixed(2);
    const g = glyphShift(a, b);
    // Umbau U4a1: the underline belongs to the line; a click on it (middle of its rows, middle of the line) grabs it.
    const u = b.underline.length ? b.underline[Math.floor(b.underline.length / 2)] : NaN;
    let underlineGrab: number[][] = [];
    if (Number.isFinite(u)) {
      await mouseClick(page, await toScreen(page, (now.bounds.left + now.bounds.right) / 2, PAGE_H - (u + 0.5) / b.sy), { wait: 900 });
      underlineGrab = await selectedFrames(page);
      await deselect(page);
    }
    measured.push({
      line: start, pxPerPt: r2(a.sy), glyphShiftPx: g.shiftPx, glyphTopPxOutsideUnderline: g.topPx, glyphBottomPxOutsideUnderline: g.bottomPx,
      inkTopPx: [a.top, b.top], inkBottomPx: [a.bottom, b.bottom], inkLeftPx: [a.left, b.left], inkRightPx: [a.right, b.right],
      inkTopPt: [pt(a.top), pt(b.top)], inkBottomPt: [pt(a.bottom + 1), pt(b.bottom + 1)], underlineRowsPx: b.underline,
      objectBefore: [line.bounds.left, line.bounds.bottom, line.bounds.right, line.bounds.top].map(r2),
      objectAfter: [now.bounds.left, now.bounds.bottom, now.bounds.right, now.bounds.top].map(r2),
      selectionFrameBefore: frameBefore, selectionFrameAfter: frameAfter, underlineGrab,
    });
  }
  note('A13', measured);
  writeJson('a13.json', measured);
  for (const m of measured) {
    const [t0, t1] = m.glyphTopPxOutsideUnderline as number[], [b0, b1] = m.glyphBottomPxOutsideUnderline as number[];
    expect((m.underlineRowsPx as number[]).length, `${m.line}: an underline is drawn`).toBeGreaterThan(0);
    expect({ shift: Math.abs(m.glyphShiftPx as number) <= 1, top: Math.abs(t1 - t0) <= 1, bottom: Math.abs(b1 - b0) <= 1 },
      `${m.line}: glyph ink rows ${JSON.stringify(m)}`).toEqual({ shift: true, top: true, bottom: true });
    // Umbau U4a1: the selection frame the user sees stays as it was, top and height within 1 px (it grew from 9 to
    // 15.5 px and rose 2.7 px: it showed the frame's invisible rectangle and the underline, not the line).
    const [fb] = m.selectionFrameBefore as number[][], [fa] = m.selectionFrameAfter as number[][];
    expect({ frames: !!fb && !!fa, top: !!fb && !!fa && Math.abs(fa[1] - fb[1]) <= 1, height: !!fb && !!fa && Math.abs(fa[3] - fb[3]) <= 1 },
      `${m.line}: selection frame before ${JSON.stringify(fb)}, after ${JSON.stringify(fa)}`).toEqual({ frames: true, top: true, height: true });
    const [fg] = m.underlineGrab as number[][];
    expect(!!fg && !!fa && Math.abs(fg[1] - fa[1]) <= 1 && Math.abs(fg[3] - fa[3]) <= 1,
      `${m.line}: a click on the underline grabs the line (selected ${JSON.stringify(m.underlineGrab)}, frame ${JSON.stringify(fa)})`).toBe(true);
  }
});

test('U4a1 Strikethrough and Bold: the selection frame stays with the line (does not grow or rise, ≤ 1 px)', { tag: TAG }, async ({ page }) => {
  await openEveryday(page, 'office-report');
  const measured: Record<string, unknown>[] = [];
  for (const [start, control] of [['Zusammengestellt', 'Strikethrough'], ['Stand: 1. November', 'Bold']]) {
    const line = find(await nativeObjects(page), start);
    await mouseClick(page, await pointOn(page, line, 0.5), { wait: 900 });
    const frameBefore = await selectedFrames(page), barBefore = (await barState(page))?.rect;
    const clicked = await clickBar(page, control, { wait: 1500 });
    const frameAfter = await selectedFrames(page), barAfter = (await barState(page))?.rect;
    // u4a1-review-leftovers (c): where PDFium paints the line's glyphs now, on screen (the frame must be that box).
    const glyphs = await paintedGlyphRect(page, start);
    await snap(page, `${start.split(' ')[0]}-${control}`);
    await deselect(page);
    const now = find(await nativeObjects(page), start);
    measured.push({ line: start, control, clicked, frameBefore, frameAfter, glyphs, barBefore, barAfter, object: describe(now) });
  }
  note('U4a1', measured);
  writeJson('u4a1-style-frames.json', measured);
  for (const m of measured) {
    // Before, the frame is the line's run box (its height depends on the text source: 9 px from PDFium, 10.3 px from
    // PDF.js); after, it is PDFium's glyph box, tighter on a line without descenders (8 px for "Stand: 1. November").
    // It must not grow or rise (it grew to 15.5 px and rose 2.6 px): inside the old frame ± 1 px, and still the line.
    // u4a1-review-leftovers (c): "at least 60 % of the old height" let a frame up to 40 % too small or shifted in x pass.
    // The frame after is the painted glyph box (each edge within 1 px), starts where the line started (x ± 1 px) and is
    // as wide (Strikethrough ± 1 px; Bold glyphs are wider, so not narrower and at most 15 % wider).
    const [fb] = m.frameBefore as number[][], [fa] = m.frameAfter as number[][], g = m.glyphs as number[] | null;
    const ok = !!fb && !!fa;
    const wide = ok && (m.control === 'Bold' ? fa[2] >= fb[2] - 1 && fa[2] <= fb[2] * 1.15 : Math.abs(fa[2] - fb[2]) <= 1);
    expect({ clicked: m.clicked, frames: ok, top: ok && fa[1] >= fb[1] - 1, bottom: ok && fa[1] + fa[3] <= fb[1] + fb[3] + 1,
      x: ok && Math.abs(fa[0] - fb[0]) <= 1, width: wide,
      glyphs: ok && !!g && fa.every((v, i) => Math.abs(v - g[i]) <= 1) },
      `${m.line} ${m.control}: selection frame before ${JSON.stringify(fb)}, after ${JSON.stringify(fa)}, glyphs ${JSON.stringify(g)}`)
      .toEqual({ clicked: true, frames: true, top: true, bottom: true, x: true, width: true, glyphs: true });
  }
});

test('U4a1 underlined line: arrow key, drag and resize act on the frame, the selection frame stays the glyph box', { tag: TAG }, async ({ page }) => {
  // The selection frame of the underlined line shows its glyphs, the frame in the PDF is 2.7 pt higher: every gesture
  // must start from the frame (a resize that started from the glyph box set the frame 2.6 pt lower, moving the text).
  await openEveryday(page, 'office-report');
  const name = 'Projektleitung';
  const line = find(await nativeObjects(page), name);
  await mouseClick(page, await pointOn(page, line, 0.5), { wait: 900 });
  expect(await clickBar(page, 'Underline', { wait: 1500 }), 'the bar has Underline').toBeTruthy();
  await deselect(page);
  await mouseClick(page, await pointOn(page, line, 0.5), { wait: 900 });
  const s = scaleOf(await surfaceBox(page));
  const step = async (label: string) => ({ label, frame: (await selectedFrames(page))[0], object: find(await nativeObjects(page), name).bounds });
  const rows = [await step('underlined')];
  await page.keyboard.press('Shift+ArrowDown');
  await settle(page); await page.waitForTimeout(900);
  rows.push(await step('arrow'));
  const [fx, fy, fw, fh] = rows[1].frame;
  await mouseDrag(page, { x: fx + fw * 0.6, y: fy + fh / 2 }, { x: fx + fw * 0.6 + 30, y: fy + fh / 2 + 20 }, { steps: 15, wait: 400 });
  await settle(page); await page.waitForTimeout(900);
  rows.push(await step('drag'));
  const handle = await page.locator('.oo-pdf-textbox.is-selected .oo-pdf-resize.se').first().boundingBox();
  expect(handle, 'the selected line has its corner handle').toBeTruthy();
  const h = { x: handle!.x + handle!.width / 2, y: handle!.y + handle!.height / 2 };
  await mouseDrag(page, h, { x: h.x + 40, y: h.y + 20 }, { steps: 15, wait: 400 });
  await settle(page); await page.waitForTimeout(900);
  rows.push(await step('resize'));
  await snap(page, 'u4a1-gestures');
  note('U4a1 gestures', { pxPerPt: s, rows });
  const [u, a, d, r] = rows;
  const near = (x: number, y: number, tolerance: number) => Math.abs(x - y) <= tolerance;
  expect({
    arrowMovesFrame10pt: near(a.object.top, u.object.top - 10, 0.05) && near(a.object.bottom, u.object.bottom - 10, 0.05),
    arrowKeepsSelection: near(a.frame[3], u.frame[3], 1) && near(a.frame[1] - u.frame[1], 10 * s, 1),
    dragKeepsFrameHeight: near(d.object.top - d.object.bottom, u.object.top - u.object.bottom, 0.05),
    dragKeepsSelection: near(d.frame[3], u.frame[3], 1),
    resizeKeepsFrameTop: near(r.object.top, d.object.top, 0.05),
    resizeGrowsFrame: near(d.object.bottom - r.object.bottom, 20 / s, 1.5),
  }, JSON.stringify(rows)).toEqual({
    arrowMovesFrame10pt: true, arrowKeepsSelection: true, dragKeepsFrameHeight: true, dragKeepsSelection: true,
    resizeKeepsFrameTop: true, resizeGrowsFrame: true,
  });
});

/**
 * Font names of the line whose text starts with `start`, read from the PDF as PDFium would save it now (`mutool draw
 * -F stext` on the exported bytes), as in pdf-style-keeps-look.
 */
const boldFace = (names: string[]) => names.some(n => /bold|black|heavy|semibold/i.test(n));
const italicFace = (names: string[]) => names.some(n => /italic|oblique/i.test(n));

test('A17 two styles at once: click a line, U then B at once: underlined and bold; the heading, U then I at once: underlined and italic, glyphs in place', { tag: TAG }, async ({ page }) => {
  await openEveryday(page, 'office-everyday');
  const measured: Record<string, unknown>[] = [];
  for (const [start, second] of [['Ort und Zeit', 'Bold'], ['Baubesprechung Nr. 7', 'Italic']] as const) {
    const objects = await nativeObjects(page);
    const line = find(objects, start);
    const facesBefore = await faceOf(page, start);
    const before = await rendered(page, `${start.split(' ')[0]}-0-before`);
    await mouseClick(page, await pointOn(page, line, 0.5), { wait: 900 });
    const u = await clickBarNow(page, 'Underline');
    const s = await clickBarNow(page, second);
    await page.waitForTimeout(3000);
    await settle(page);
    await snap(page, `${start.split(' ')[0]}-1-styled`);
    await deselect(page);
    const after = await rendered(page, `${start.split(' ')[0]}-2-after`);
    const faces = await faceOf(page, start);
    const a = inkRows(before, line.bounds), b = inkRows(after, line.bounds);
    const g = glyphShift(a, b);
    measured.push({
      line: start, second, bar: { underline: u, [second]: s }, facesBefore, faces,
      underlined: b.underline.length > 0, bold: boldFace(faces), italic: italicFace(faces),
      glyphShiftPx: g.shiftPx, glyphTopPx: g.topPx, glyphBottomPx: g.bottomPx,
      othersChanged: changedOthers(objects, await nativeObjects(page), [line]),
      // Umbau U2c0: the steps of both changes (base read, queued, applied, rejected), see traceStyleStep.
      trace: await page.evaluate(() => { const w = window as unknown as { __fernworkStyleTrace?: unknown[] }; const t = w.__fernworkStyleTrace || []; w.__fernworkStyleTrace = []; return t; }),
    });
  }
  note('A17', measured.map(m => ({ ...m, trace: undefined })));
  writeJson('a17.json', measured);
  for (const m of measured) {
    const [t0, t1] = m.glyphTopPx as number[], [b0, b1] = m.glyphBottomPx as number[];
    const wantFace = m.second === 'Bold' ? { bold: true } : { italic: true };
    expect({ bar: m.bar, underlined: m.underlined, ...(m.second === 'Bold' ? { bold: m.bold } : { italic: m.italic }) },
      `${m.line}: U then ${m.second} without a pause\n${JSON.stringify(m)}`)
      .toEqual({ bar: { underline: true, [m.second as string]: true }, underlined: true, ...wantFace });
    expect({ shift: Math.abs(m.glyphShiftPx as number) <= 1, top: Math.abs(t1 - t0) <= 1, bottom: Math.abs(b1 - b0) <= 1 },
      `${m.line}: glyph ink rows ${JSON.stringify(m)}`).toEqual({ shift: true, top: true, bottom: true });
    expect(m.othersChanged, `${m.line}: every other object of the page is unchanged`).toEqual([]);
    // The second click fell into the running first change and waited in the text's row (review U2c0 F4).
    expect(queuedWhileBusy(m.trace as Trace, 'fontStyle'), `${m.line}: ${m.second} was queued behind Underline`).toBe(1);
  }
});

// Umbau U2c0: more quick sequences on one line. Each change takes the line as the previous one left it; afterwards
// Ctrl+Z as often as there were changes gives the original page (0 px), Ctrl+Y the end image.
const historyButton = (page: Page, name: 'Undo' | 'Redo') => page.locator(`.oo-pdf-shell button[aria-label="${name}"]`).first();
type Trace = { step: string; kind?: string; busy?: boolean; args?: unknown[]; refused?: string; name?: string; value?: unknown; path?: string; reason?: string; trait?: string; generation?: number }[];
/** How many actions of `kind` (fontStyle, decoration, property) were queued while a change ran (busy). */
const queuedWhileBusy = (trace: Trace, kind: string) => trace.filter(t => t.step === 'queued-action' && t.kind === kind && t.busy === true).length;

/** Clearly red pixels in a page box (r well above g and b). */
function redIn(image: DecodedPng, b: NativeObject['bounds']) {
  const sx = image.width / 595.304, sy = image.height / PAGE_H;
  let red = 0;
  for (let py = Math.max(0, Math.floor((PAGE_H - b.top) * sy)); py < Math.min(image.height, Math.ceil((PAGE_H - b.bottom) * sy)); py += 1) {
    for (let px = Math.max(0, Math.floor(b.left * sx)); px < Math.min(image.width, Math.ceil(b.right * sx)); px += 1) {
      const i = (py * image.width + px) * 4;
      if (image.rgba[i] > image.rgba[i + 1] + 60 && image.rgba[i] > image.rgba[i + 2] + 60) red += 1;
    }
  }
  return red;
}
/** Clearly blue pixels in a page box (b well above r and g). */
function blueIn(image: DecodedPng, b: NativeObject['bounds']) {
  const sx = image.width / 595.304, sy = image.height / PAGE_H;
  let blue = 0;
  for (let py = Math.max(0, Math.floor((PAGE_H - b.top) * sy)); py < Math.min(image.height, Math.ceil((PAGE_H - b.bottom) * sy)); py += 1) {
    for (let px = Math.max(0, Math.floor(b.left * sx)); px < Math.min(image.width, Math.ceil(b.right * sx)); px += 1) {
      const i = (py * image.width + px) * 4;
      if (image.rgba[i + 2] > image.rgba[i] + 60 && image.rgba[i + 2] > image.rgba[i + 1] + 60) blue += 1;
    }
  }
  return blue;
}
async function quickSequence(page: Page, start: string, name: string, changes: number | number[], act: () => Promise<unknown>,
  { maxUndo = 10 } = {}) {
  const objects = await nativeObjects(page);
  const line = find(objects, start);
  const image0 = await rendered(page, `${name}-0-before`);
  await mouseClick(page, await pointOn(page, line, 0.5), { wait: 900 });
  const bar0 = await barState(page);
  const clicks = await act();
  await page.waitForTimeout(3000);
  await settle(page);
  const bar = await barState(page);
  await snap(page, `${name}-1-styled`);
  await deselect(page);
  const imageEnd = await rendered(page, `${name}-2-after`);
  const end = await nativeObjects(page);
  const faces = await faceOf(page, start);
  const rows = inkRows(imageEnd, line.bounds);
  const ink = inkIn(imageEnd, line.bounds);
  const red = redIn(imageEnd, line.bounds);
  const trace = await page.evaluate(() => { const w = window as unknown as { __fernworkStyleTrace?: unknown[] }; const t = w.__fernworkStyleTrace || []; w.__fernworkStyleTrace = []; return t; });
  const press = async (key: string, button: 'Undo' | 'Redo') => {
    let n = 0;
    while (n < maxUndo && await historyButton(page, button).isEnabled().catch(() => false)) {
      await page.keyboard.press(key);
      await settle(page);
      n += 1;
    }
    return n;
  };
  await page.keyboard.press('Escape');
  const undos = await press('Control+z', 'Undo');
  const undone = await nativeObjects(page);
  const imageUndone = await rendered(page, `${name}-3-undone`);
  const redos = await press('Control+y', 'Redo');
  const imageRedone = await rendered(page, `${name}-4-redone`);
  const result = {
    line: start, clicks, bar0, bar, faces, underlined: rows.underline.length > 0, ink, red,
    othersChanged: changedOthers(objects, end, [line]), undos, redos, changes,
    toOriginal: pixelDiff(image0, imageUndone), objectsUndone: changedOthers(objects, undone, []),
    toEnd: pixelDiff(imageEnd, imageRedone), trace,
  };
  note(name, { ...result, trace: undefined });
  writeJson(`${name}.json`, result);
  expect(result.othersChanged, `${start}: every other object of the page is unchanged`).toEqual([]);
  const allowed = Array.isArray(changes) ? changes : [changes];
  expect({ perChange: allowed.includes(undos), redoAll: redos === undos }, `${start}: one Undo step per change (${allowed.join(' or ')}), Redo as many\n${JSON.stringify(result)}`)
    .toEqual({ perChange: true, redoAll: true });
  expect(result.objectsUndone, `${start}: Ctrl+Z restores every object`).toEqual([]);
  expect(result.toOriginal.count, `${start}: Ctrl+Z restores the page image (first at ${JSON.stringify(result.toOriginal.first)})`).toBe(0);
  expect(result.toEnd.count, `${start}: Ctrl+Y restores the end image (first at ${JSON.stringify(result.toEnd.first)})`).toBe(0);
  return result;
}

test('A17 three quick clicks U, B, I on a line: underlined, bold and italic, Undo three times back, Redo forward', { tag: TAG }, async ({ page }) => {
  await openEveryday(page, 'office-everyday');
  const r = await quickSequence(page, 'Teilnehmer', 'a17-ubi', 3, async () =>
    [await clickBarNow(page, 'Underline'), await clickBarNow(page, 'Bold'), await clickBarNow(page, 'Italic')]);
  expect({ clicks: r.clicks, underlined: r.underlined, bold: boldFace(r.faces), italic: italicFace(r.faces) }, JSON.stringify(r.faces))
    .toEqual({ clicks: [true, true, true], underlined: true, bold: true, italic: true });
  // Rückmeldung 20.11.: zwei schnelle Schritte dürfen ein gemeinsamer werden – the result counts, not the inner queue. Once
  // in 61 cloud runs the test's I click came 2.75 s after U instead of within 0.9 s, when U and B were already applied:
  // it ran at once, with nothing to wait behind. So each of B and I either waited behind a running change, or came
  // when none ran (every earlier change applied); never beside a running one, and no change applied before an earlier.
  const trace = r.trace as Trace;
  const waited = (trait: string) => trace.some(t => t.step === 'queued-action' && t.kind === 'fontStyle' && t.busy === true &&
    t.args?.[0] === trait);
  const cameAlone = (trait: string) => {
    const at = trace.findIndex(t => t.step === 'click-font-style' && t.trait === trait);
    if (at < 0 || trace[at].busy !== false) return false;
    const applied = new Set(trace.slice(0, at).filter(t => t.step === 'applied-latest').map(t => t.generation));
    return trace.slice(0, at).filter(t => t.step === 'queued').every(t => applied.has(t.generation));
  };
  const how = Object.fromEntries(['bold', 'italic'].map(trait => [trait, waited(trait) ? 'waited' : cameAlone(trait) ? 'alone' : 'beside']));
  expect(Object.values(how).includes('beside'), `B and I waited behind Underline, or came when no change ran ${JSON.stringify(how)}`)
    .toBe(false);
  const appliedOrder = trace.filter(t => t.step === 'applied-latest').map(t => Number(t.generation));
  expect(appliedOrder, 'no change applied before an earlier one').toEqual([...appliedOrder].sort((a, b) => a - b));
});

test('A17 Bold, then at once size up twice: bold and two sizes larger, Undo back, Redo forward', { tag: TAG }, async ({ page }) => {
  await openEveryday(page, 'office-everyday');
  // The two steps of the size field are one change when they come within its pause (250 ms), else two.
  const r = await quickSequence(page, 'Neubau Lagerhalle', 'a17-bold-size', [2, 3], async () =>
    [await clickBarNow(page, 'Bold'), await clickBarNow(page, 'Increase'), await clickBarNow(page, 'Increase')]);
  const size0 = Number(r.bar0?.size), size = Number(r.bar?.size);
  expect({ clicks: r.clicks, bold: boldFace(r.faces), larger: size > size0 }, `size ${size0} → ${size}, faces ${JSON.stringify(r.faces)}`)
    .toEqual({ clicks: [true, true, true], bold: true, larger: true });
  // Two steps of the size field, the same as without Bold before (A6: one step each).
  expect(size - size0, `size ${size0} → ${size}`).toBeGreaterThanOrEqual(1.99);
  // Rückmeldung 20.11.: zwei schnelle Schritte dürfen ein gemeinsamer werden. Both orders are right: the size waits behind
  // a Bold that still runs, or Bold is already applied when the size comes (a fast machine; its two steps then come as
  // one value, 2 Undo steps in all). Never a size that ran beside a running Bold.
  const trace = r.trace as Trace;
  const firstSize = trace.findIndex(t => t.step === 'click-property');
  const boldDoneFirst = firstSize > 0 && trace[firstSize].busy !== true &&
    trace.slice(0, firstSize).some(t => t.step === 'applied-latest');
  const waited = queuedWhileBusy(trace, 'property') >= 1;
  expect(waited || boldDoneFirst, `the size waited behind Bold, or Bold was done before it ${JSON.stringify({ waited, boldDoneFirst })}`)
    .toBe(true);
});

test('A17 Underline on the bar, then at once a colour in Properties: underlined and red, Undo back, Redo forward', { tag: TAG }, async ({ page }) => {
  await openEveryday(page, 'office-everyday');
  const r = await quickSequence(page, 'Rückfrage an die Planung', 'a17-underline-colour', 2, async () => {
    const u = await clickBarNow(page, 'Underline');
    // The Properties button of the top bar, then the colour field of the line (the panel opens with the selection).
    const open = page.getByRole('button', { name: 'Properties', exact: true }).first();
    const box = await open.boundingBox({ timeout: 1500 }).catch(() => null);
    if (box) await mouseClick(page, { x: box.x + box.width / 2, y: box.y + box.height / 2 }, { wait: 0 });
    const well = page.locator('.oo-pdf-inspector.is-tab-properties input[type="color"][aria-label="Color"], .oo-pdf-inspector.is-tab-properties input[type="color"][aria-label="Rich text color"]').first();
    // As the system colour picker does: the value set natively, then the input event (fill() bypasses React's onChange).
    const colour = await well.evaluate((input: HTMLInputElement) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '#c00000');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }, undefined, { timeout: 3000 }).catch(() => false);
    return [u, colour];
  });
  expect({ clicks: r.clicks, underlined: r.underlined, red: r.red > r.ink.dark * 0.5 }, JSON.stringify({ ink: r.ink, red: r.red }))
    .toEqual({ clicks: [true, true], underlined: true, red: true });
  expect(queuedWhileBusy(r.trace as Trace, 'property'), 'the colour waited behind Underline').toBe(1);
});


test('A17 U, red, B, blue quickly in Properties: underlined, bold and blue; four Undo steps, the first takes blue back to red, Bold stays', { tag: TAG }, async ({ page }) => {
  // Kind verlauf (28.11.): each colour chosen is one change, in click order (before, Umbau Reihe 3, both colours were
  // one change and the first Ctrl+Z went to black): four Undo steps, the first takes blue back to red.
  await openEveryday(page, 'office-everyday');
  const panel = page.locator('.oo-pdf-inspector').filter({ visible: true }).first();
  const press = async (label: string) => {
    const b = await panel.locator(`[aria-label="${label}"]`).filter({ visible: true }).first().boundingBox({ timeout: 3000 }).catch(() => null);
    if (!b) return false;
    await mouseClick(page, { x: b.x + b.width / 2, y: b.y + b.height / 2 }, { wait: 0 });
    return true;
  };
  const colour = (value: string) => page.locator('.oo-pdf-inspector.is-tab-properties input[type="color"][aria-label="Color"], .oo-pdf-inspector.is-tab-properties input[type="color"][aria-label="Rich text color"]').first()
    .evaluate((input: HTMLInputElement, v) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, v);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }, value, { timeout: 3000 }).catch(() => false);
  const r = await quickSequence(page, 'Teilnehmer', 'a17-u-red-b-blue', 4, async () => {
    const open = page.getByRole('button', { name: 'Properties', exact: true }).first();
    const box = await open.boundingBox({ timeout: 1500 }).catch(() => null);
    if (box) await mouseClick(page, { x: box.x + box.width / 2, y: box.y + box.height / 2 }, { wait: 900 });
    return [await press('Underline'), await colour('#c00000'), await press('Bold'), await colour('#0000c0')];
  });
  const line = find(await nativeObjects(page), 'Teilnehmer');
  const end = await rendered(page, 'a17-u-red-b-blue-5-end');
  await page.keyboard.press('Control+z');
  await settle(page);
  const once = await rendered(page, 'a17-u-red-b-blue-6-undo-once');
  const facesOnce = await faceOf(page, 'Teilnehmer');
  const result = {
    clicks: r.clicks, underlined: r.underlined, bold: boldFace(r.faces), blueEnd: blueIn(end, line.bounds) > r.ink.dark * 0.5,
    afterOneUndo: { bold: boldFace(facesOnce), blue: blueIn(once, line.bounds) > r.ink.dark * 0.5, red: redIn(once, line.bounds) > r.ink.dark * 0.5,
      underlined: inkRows(once, line.bounds).underline.length > 0 },
    order: (r.trace as Trace).filter(t => t.step === 'queued-action').map(t => `${t.kind} ${JSON.stringify(t.args)}`),
  };
  note('u-red-b-blue', result);
  expect({ clicks: result.clicks, underlined: result.underlined, bold: result.bold, blueEnd: result.blueEnd }, JSON.stringify(result))
    .toEqual({ clicks: [true, true, true, true], underlined: true, bold: true, blueEnd: true });
  expect(result.afterOneUndo, `the first Ctrl+Z takes blue back to red, Bold and Underline stay\n${JSON.stringify(result)}`)
    .toEqual({ bold: true, blue: false, red: true, underlined: true });
});
test('A17 a drag in the colour picker of Properties (15 input events): the last colour is set, no notice, at most two Undo steps', { tag: TAG }, async ({ page }) => {
  const recorder = await recordToasts(page);
  await openEveryday(page, 'office-everyday');
  const colours = [...Array.from({ length: 14 }, (_, i) => `#${(16 + i * 12).toString(16).padStart(2, '0')}40${(200 - i * 10).toString(16).padStart(2, '0')}`), '#c00000'];
  const r = await quickSequence(page, 'Teilnehmer', 'a17-colour-drag', [1, 2], async () => {
    const open = page.getByRole('button', { name: 'Properties', exact: true }).first();
    const box = await open.boundingBox({ timeout: 1500 }).catch(() => null);
    if (box) await mouseClick(page, { x: box.x + box.width / 2, y: box.y + box.height / 2 }, { wait: 0 });
    const well = page.locator('.oo-pdf-inspector.is-tab-properties input[type="color"][aria-label="Color"]').first();
    await well.waitFor({ state: 'attached', timeout: 5000 });
    recorder.toasts.splice(0);
    // As the system picker while the mouse moves: one input event per colour, 40 ms apart, then change at the end.
    for (const [i, colour] of colours.entries()) {
      await well.evaluate((input: HTMLInputElement, { value, last }) => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        if (last) input.dispatchEvent(new Event('change', { bubbles: true }));
      }, { value: colour, last: i === colours.length - 1 });
      await page.waitForTimeout(40);
    }
    return colours.length;
  });
  const notices = recorder.toasts.filter(t => t.type === 'error' || /Several changes/.test(t.text)).map(t => t.text);
  expect({ red: r.red > r.ink.dark * 0.5, notices }, JSON.stringify({ ink: r.ink, red: r.red, notices }))
    .toEqual({ red: true, notices: [] });
});

/** One input event per colour, `gap` ms apart, as the system picker sends while the mouse moves; change after the last. */
async function dragPicker(page: Page, well: ReturnType<Page['locator']>, colours: string[], gap: number) {
  for (const [i, colour] of colours.entries()) {
    await well.evaluate((input: HTMLInputElement, { value, last }) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      if (last) input.dispatchEvent(new Event('change', { bubbles: true }));
    }, { value: colour, last: i === colours.length - 1 });
    await page.waitForTimeout(gap);
  }
}
const dragColours = [...Array.from({ length: 14 }, (_, i) => `#${(16 + i * 12).toString(16).padStart(2, '0')}40${(200 - i * 10).toString(16).padStart(2, '0')}`), '#c00000'];

// Fix farbzug (20.11.): a drag at a control that reports while it moves is one Undo step, as in any drawing program,
// also when the values come slower than a change takes (before: only values that fell into a running change were
// gathered; 80 ms apart each value was its own step, up to 15). Undo is pressed as long as it is enabled (not at most
// 10 times as in the other sequences), so the test also says whether Undo, as often as there were steps, gives the
// original page: before the fix 15 steps, and the page came back after 15 (no step lost, only too many steps).
test('farbzug: a slow drag in the colour picker of Properties (15 input events 80 ms apart): the last colour, no notice, at most two Undo steps, Undo gives the original page', { tag: TAG }, async ({ page }) => {
  const recorder = await recordToasts(page);
  await openEveryday(page, 'office-everyday');
  const r = await quickSequence(page, 'Teilnehmer', 'farbzug-text-colour-slow', [1, 2], async () => {
    const open = page.getByRole('button', { name: 'Properties', exact: true }).first();
    const box = await open.boundingBox({ timeout: 1500 }).catch(() => null);
    if (box) await mouseClick(page, { x: box.x + box.width / 2, y: box.y + box.height / 2 }, { wait: 900 });
    const well = page.locator('.oo-pdf-inspector.is-tab-properties input[type="color"][aria-label="Color"]').first();
    await well.waitFor({ state: 'attached', timeout: 5000 });
    await settle(page);
    recorder.toasts.splice(0);
    await dragPicker(page, well, dragColours, 80);
    return dragColours.length;
  }, { maxUndo: 40 });
  const notices = recorder.toasts.filter(t => t.type === 'error' || /Several changes/.test(t.text)).map(t => t.text);
  expect({ red: r.red > r.ink.dark * 0.5, notices }, JSON.stringify({ ink: r.ink, red: r.red, notices }))
    .toEqual({ red: true, notices: [] });
});

// The same rule for a colour well that commits its value to the object directly (a path's Fill and Stroke, a shape's
// colours): a slow drag at the Stroke of a table rule is at most two Undo steps, and Undo as often gives the page back.
test('farbzug: a slow drag at the Stroke colour of a path (15 input events 80 ms apart): the last colour, no notice, at most two Undo steps, Undo gives the original page', { tag: TAG }, async ({ page }) => {
  const recorder = await recordToasts(page);
  await openEveryday(page, 'office-everyday');
  const image0 = await rendered(page, 'farbzug-path-0-before');
  const path = page.locator('.oo-pdf-native-object[data-object-type="path"]').first();
  await path.waitFor({ state: 'attached', timeout: 10_000 });
  await path.focus();
  await expect(path).toHaveClass(/is-selected/);
  const open = page.getByRole('button', { name: 'Properties', exact: true }).first();
  const box = await open.boundingBox({ timeout: 1500 }).catch(() => null);
  if (box) await mouseClick(page, { x: box.x + box.width / 2, y: box.y + box.height / 2 }, { wait: 900 });
  const row = page.locator('.oo-pdf-inspector .oo-pdf-layer-item').filter({ hasText: 'PDF object: Path' }).first();
  await openPropertySection(row, 'Fill & stroke');
  const well = row.locator('input[type="color"][aria-label="Stroke"]').first();
  await well.waitFor({ state: 'attached', timeout: 5000 });
  await settle(page);
  recorder.toasts.splice(0);
  await dragPicker(page, well, dragColours, 80);
  await page.waitForTimeout(3000);
  await settle(page);
  const chosen = await well.inputValue();
  await deselect(page);
  const imageEnd = await rendered(page, 'farbzug-path-1-after');
  await page.keyboard.press('Escape');
  let undos = 0;
  while (undos < 40 && await historyButton(page, 'Undo').isEnabled().catch(() => false)) {
    await page.keyboard.press('Control+z');
    await settle(page);
    undos += 1;
  }
  const imageUndone = await rendered(page, 'farbzug-path-2-undone');
  const notices = recorder.toasts.filter(t => t.type === 'error' || /Several changes/.test(t.text)).map(t => t.text);
  const result = { chosen, undos, changed: pixelDiff(image0, imageEnd).count, toOriginal: pixelDiff(image0, imageUndone), notices };
  note('farbzug-path', result);
  expect({ chosen, notices, changed: result.changed > 0 }, JSON.stringify(result)).toEqual({ chosen: '#c00000', notices: [], changed: true });
  expect(result.toOriginal.count, `Undo as often as there were steps gives the original page ${JSON.stringify(result)}`).toBe(0);
  expect(undos, `one drag, at most two Undo steps ${JSON.stringify(result)}`).toBeLessThanOrEqual(2);
});

// Blocker farbrest (session U2c bundle 2, Fund 2, 20.11.): a fresh line, U, at once a drag in the colour picker of
// Properties; Underline's confirmation came in the middle of the drag and an intermediate colour stayed on the line
// (2nd of 4, 3rd of 12; shipped the same). With every value before the confirmation the last colour stayed. Here
// Underline's commit is held by the gate until a third of the drag is through, so its confirmation falls into the drag
// in every run. Wanted: the drag's last colour on the line (ended with Escape and no change event, as in the session:
// the last colour or none of the drag's), never an intermediate one; one Undo step for the drag besides Underline's;
// after a reload the same colour and the underline.
const pickerRun = (n: number) => [...Array.from({ length: n - 1 }, (_, i) =>
  `#${[32 + i * 5, 0x30, 176 - i * 5].map(v => v.toString(16).padStart(2, '0')).join('')}`), '#c00000'];
const farbrestCases = [
  { name: 'ended with the change event, 24 values 80 ms apart', end: 'change', gap: 80 },
  { name: 'ended with Escape and no change event, 24 values 40 ms apart', end: 'escape', gap: 40 },
] as const;
for (const c of farbrestCases) {
  test(`farbrest: U, at once a drag in the colour picker, Underline confirmed in the middle of the drag, ${c.name}: the last colour, one Undo step for the drag, the same after a reload`, { tag: TAG }, async ({ page }) => {
    const START = 'Teilnehmer';
    const recorder = await recordToasts(page);
    await openEveryday(page, 'office-everyday');
    const fill0 = find(await nativeObjects(page), START).fill;
    const colours = pickerRun(24);
    const last = colours[colours.length - 1];
    const did: Record<string, unknown> = {};
    const r = await quickSequence(page, START, `farbrest-${c.end}`, c.end === 'change' ? 2 : [1, 2], async () => {
      const open = page.getByRole('button', { name: 'Properties', exact: true }).first();
      const box = await open.boundingBox({ timeout: 1500 }).catch(() => null);
      if (box) await mouseClick(page, { x: box.x + box.width / 2, y: box.y + box.height / 2 }, { wait: 900 });
      const well = page.locator('.oo-pdf-inspector.is-tab-properties input[type="color"][aria-label="Color"]').first();
      await well.waitFor({ state: 'attached', timeout: 5000 });
      await settle(page);
      recorder.toasts.splice(0);
      await page.evaluate(() => { (window as any).__fernworkStyleTrace = []; });
      const gate = await gateNextCommit(page);
      did.underline = await clickBarNow(page, 'Underline');
      if (!did.underline) {
        // The bar may be covered while Properties is open: Underline of the panel, as A17 "U, red, B, blue".
        const b = await page.locator('.oo-pdf-inspector').filter({ visible: true }).first().locator('[aria-label="Underline"]')
          .filter({ visible: true }).first().boundingBox({ timeout: 3000 }).catch(() => null);
        if (b) await mouseClick(page, { x: b.x + b.width / 2, y: b.y + b.height / 2 }, { wait: 0 });
        did.underline = b ? 'panel' : false;
      }
      did.busy = await busyWithin(page, 1000);
      await well.focus().catch(() => {});
      // The system picker stays on the <input> it was opened from: the values go to that element, also when the panel
      // took it off the page (before the fix: the line became a frame when Underline was confirmed, and Properties
      // showed the rich text editor with a colour field of its own; the drag's later values went nowhere).
      const input = await well.elementHandle({ timeout: 5000 });
      if (!input) throw new Error('the colour field of Properties is not on the page');
      did.detachedAt = null;
      // As the system picker while the mouse moves: one input event per colour; the gate lets Underline's commit go
      // after a third of the values, so its answer comes while the drag still sends.
      for (const [i, colour] of colours.entries()) {
        if (i === Math.floor(colours.length / 3)) did.gateHeld = await gate.open();
        const connected = await input.evaluate((element, { value, change }) => {
          const node = element as HTMLInputElement;
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(node, value);
          node.dispatchEvent(new Event('input', { bubbles: true }));
          if (change) node.dispatchEvent(new Event('change', { bubbles: true }));
          return node.isConnected;
        }, { value: colour, change: c.end === 'change' && i === colours.length - 1 });
        if (!connected && did.detachedAt === null) did.detachedAt = i;
        await page.waitForTimeout(c.gap);
      }
      did.confirmedInDrag = await page.evaluate(() => ((window as any).__fernworkStyleTrace || [])
        .some((t: any) => /^applied/.test(String(t.step))));
      if (c.end === 'escape') await page.keyboard.press('Escape');
      return did;
    }, { maxUndo: 40 });
    // quickSequence ends after Ctrl+Y as often as there were steps: the end state.
    const line = find(await nativeObjects(page), START);
    const fill = line.fill;
    const notices = recorder.toasts.filter(t => t.type === 'error' || /Several changes/.test(t.text)).map(t => t.text);
    await waitIdle(page);
    await page.waitForTimeout(2_000); // the workspace writes its record, as a user who reloads a moment later
    await page.reload();
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 120_000 });
    await waitIdle(page, 60_000);
    await page.waitForTimeout(1_500);
    const reloadedLine = find(await nativeObjects(page), START);
    const imageReloaded = await rendered(page, `farbrest-${c.end}-5-reloaded`);
    await snap(page, `farbrest-${c.end}-6-reloaded-window`);
    const result = {
      did, fill0, fill, at: colours.indexOf(fill), last, undos: r.undos, redos: r.redos, underlined: r.underlined, notices,
      reloaded: { fill: reloadedLine.fill, underlined: inkRows(imageReloaded, reloadedLine.bounds).underline.length > 0 },
      order: (r.trace as Trace).filter(t => /queued|applied|refused|released/.test(t.step)).map(t => `${t.step}${t.busy ? ' busy' : ''} ${t.kind || ''}`.trim()),
    };
    note(`farbrest-${c.end}`, result);
    writeJson(`farbrest-${c.end}-result.json`, result);
    expect({ underline: Boolean(did.underline), busy: did.busy !== '', gateHeld: did.gateHeld, confirmedInDrag: did.confirmedInDrag },
      `the case: Underline held by the gate and confirmed while the drag still sent ${JSON.stringify(result)}`)
      .toEqual({ underline: true, busy: true, gateHeld: 1, confirmedInDrag: true });
    expect(did.detachedAt, `the picker's colour field stays on the page for the whole drag ${JSON.stringify(result)}`).toBe(null);
    expect(colours.slice(0, -1).includes(fill), `no intermediate colour stays (${fill} is value ${colours.indexOf(fill) + 1} of ${colours.length}) ${JSON.stringify(result)}`)
      .toBe(false);
    const ok = c.end === 'change'
      ? { colour: fill === last, steps: r.undos === 2 }
      : { colour: fill === last || fill === fill0, steps: r.undos === (fill === last ? 2 : 1) };
    expect({ ...ok, underlined: r.underlined, notices }, `the last colour (${last}), Underline and the drag one Undo step each ${JSON.stringify(result)}`)
      .toEqual({ colour: true, steps: true, underlined: true, notices: [] });
    expect(result.reloaded, `after a reload the same colour and the underline ${JSON.stringify(result)}`).toEqual({ fill, underlined: true });
  });
}

// Each sequence on a freshly opened document: the Undo count of `quickSequence` takes the whole history, so a second
// sequence in the same document also undid the first (U,B,U then counted 5 steps and missed its own start by 42 px).
test('A17 U, U quickly: the second toggle counts (underline off again), one Undo step each', { tag: TAG }, async ({ page }) => {
  const recorder = await recordToasts(page);
  await openEveryday(page, 'office-everyday');
  const uu = await quickSequence(page, 'Teilnehmer', 'a17-uu', 2, async () =>
    [await clickBarNow(page, 'Underline'), await clickBarNow(page, 'Underline')]);
  expect({ clicks: uu.clicks, underlined: uu.underlined }, JSON.stringify(uu.faces)).toEqual({ clicks: [true, true], underlined: false });
  expect(queuedWhileBusy(uu.trace as Trace, 'decoration'), 'the second U waited behind the first').toBe(1);
  expect(recorder.toasts.filter(t => t.type === 'error').map(t => t.text), 'no error notice').toEqual([]);
});

/** Waits until the bar shows the text frame (Underline made the line a frame; since U3a the same bar), then clicks at once. */
async function clickFrameBarNow(page: Page, label: string) {
  await page.locator('.oo-pdf-mini-toolbar [data-text-variant="frame"]').filter({ visible: true }).first().waitFor({ timeout: 5000 });
  return clickBarNow(page, label);
}
/** A press on the bar while the text is a frame that waited in the text's row behind a running change. */
const frameClicksQueued = (trace: Trace) => trace.filter((t, i) => t.step === 'queued-action' && t.busy === true &&
  trace.slice(0, i).reverse().find(c => /^click-/.test(c.step))?.path === 'frame').length;
const directFrameCommits = (trace: Trace) => trace.filter(t => t.step === 'frame-toolbar-commit').length;
/** The later clicks of a sequence in the text's row: how many were queued, whether one fell into a running change,
 * and how many went past the row as a frame bar's own commit (review U2c0-2 N4). */
const rowClicks = (trace: Trace) => {
  const queued = trace.filter(t => t.step === 'queued-action' && !t.refused);
  return { queued: queued.length, behindRunning: queued.some(t => t.busy === true), direct: directFrameCommits(trace) };
};

test('A17 U, B, U quickly, the last U on the frame\'s bar goes to the text\'s row: bold, not underlined, three Undo steps', { tag: TAG }, async ({ page }) => {
  const recorder = await recordToasts(page);
  await openEveryday(page, 'office-everyday');
  const ubu = await quickSequence(page, 'Ort und Zeit', 'a17-ubu', 3, async () =>
    [await clickBarNow(page, 'Underline'), await clickBarNow(page, 'Bold'), await clickFrameBarNow(page, 'Underline')]);
  expect({ clicks: ubu.clicks, underlined: ubu.underlined, bold: boldFace(ubu.faces) }, JSON.stringify(ubu.faces))
    .toEqual({ clicks: [true, true, true], underlined: false, bold: true });
  // The U on the frame went to the text's row, not past it as its own commit. Pressed while Bold ran, it waited there
  // (handed); on a fast machine Bold has finished by then (the cloud, 20.11.: the press reports busy false) and the U is
  // the row's next step at once. The result above is the same either way, so the path is checked for the moment it
  // was pressed in, not for one moment (as A17 :582).
  // The press is the first U on the frame's bar; a press that waited is replayed later and logs a second click.
  const trace = ubu.trace as Trace;
  const pressU = trace.findIndex(t => t.step === 'click-decoration' && t.path === 'frame');
  // Without the press the path below would search the whole trace and find the first U's row step.
  expect(pressU, `the U pressed on the frame's bar is in the trace: ${JSON.stringify(trace)}`).toBeGreaterThan(-1);
  const boldRan = trace[pressU]?.busy === true;
  const rowStepAfterU = trace.slice(pressU + 1).some(t => t.step === 'queued' && t.reason === 'text-underline-style');
  expect({ handed: frameClicksQueued(trace), direct: directFrameCommits(trace), inRow: boldRan || rowStepAfterU },
    JSON.stringify(trace)).toEqual({ handed: boldRan ? 1 : 0, direct: 0, inRow: true });
  expect(recorder.toasts.filter(t => t.type === 'error').map(t => t.text), 'no error notice').toEqual([]);
});

test('A17 B, U, I, U quickly: bold and italic, not underlined, four Undo steps', { tag: TAG }, async ({ page }) => {
  const recorder = await recordToasts(page);
  await openEveryday(page, 'office-everyday');
  // Bold's commit waits at the gate until all four are pressed: it draws the line's own letters now and can be done before the third.
  const r = await quickSequence(page, 'Ort und Zeit', 'a17-buiu', 4, async () => {
    const gate = await gateNextCommit(page);
    const clicks = [await clickBarNow(page, 'Bold')];
    await expect.poll(() => gate.held(), { message: 'Bold runs', timeout: 15_000 }).toBeGreaterThan(0);
    for (const label of ['Underline', 'Italic', 'Underline']) clicks.push(await clickBarNow(page, label));
    await gate.open();
    return clicks;
  });
  expect({ clicks: r.clicks, underlined: r.underlined, bold: boldFace(r.faces), italic: italicFace(r.faces) }, JSON.stringify(r.faces))
    .toEqual({ clicks: [true, true, true, true], underlined: false, bold: true, italic: true });
  // The three later clicks waited in the line's row, the first of them behind the running Bold (review U2c0-2 N4).
  expect(rowClicks(r.trace as Trace), JSON.stringify(r.trace)).toEqual({ queued: 3, behindRunning: true, direct: 0 });
  expect(recorder.toasts.filter(t => t.type === 'error').map(t => t.text), 'no error notice').toEqual([]);
});

test('A17 U, S, S quickly: underlined, the strike off again, three Undo steps', { tag: TAG }, async ({ page }) => {
  const recorder = await recordToasts(page);
  await openEveryday(page, 'office-everyday');
  const r = await quickSequence(page, 'Ort und Zeit', 'a17-uss', 3, async () =>
    [await clickBarNow(page, 'Underline'), await clickBarNow(page, 'Strikethrough'), await clickBarNow(page, 'Strikethrough')]);
  expect({ clicks: r.clicks, underlined: r.underlined, pressed: r.bar?.pressed }, JSON.stringify(r.bar))
    .toEqual({ clicks: [true, true, true], underlined: true, pressed: expect.objectContaining({ Underline: true, Strikethrough: false }) });
  expect(rowClicks(r.trace as Trace), JSON.stringify(r.trace)).toEqual({ queued: 2, behindRunning: true, direct: 0 });
  expect(recorder.toasts.filter(t => t.type === 'error').map(t => t.text), 'no error notice').toEqual([]);
});

// Nachtrag N1 (review U2c0-2): a value set back while the first change still runs. The field reported the new value to
// the text's row; setting it back to what the text still has must reach the row too, so the last value in the field
// counts and the waiting one is replaced. Bold runs first (the line stays a line, its bar keeps the size field).
const queuedValues = (trace: Trace, name: string) => trace
  .filter(t => t.step === 'queued-action' && t.kind === 'property' && !t.refused && t.args?.[0] === name)
  .map(t => ({ value: t.args?.[1], busy: t.busy === true }));
/** Focuses the bar's size field with the mouse; the bar's buttons keep that focus (they take no focus on press). */
async function focusBarSize(page: Page) {
  const field = page.locator('.oo-pdf-mini-toolbar').filter({ visible: true }).first()
    .locator('input[aria-label="Size"], input[aria-label="Rich text size"]').first();
  const box = await field.boundingBox({ timeout: 1500 }).catch(() => null);
  if (!box) return false;
  await mouseClick(page, { x: box.x + box.width / 2, y: box.y + box.height / 2 }, { wait: 0 });
  return true;
}
async function typeSize(page: Page, value: number) {
  await page.keyboard.press('Control+a');
  await page.keyboard.type(String(value));
  await page.keyboard.press('Enter');
  return true;
}

test('Nachtrag N1: Bold, then the size typed one larger and back while Bold runs: the old size stays, one Undo step', { tag: TAG }, async ({ page }) => {
  const recorder = await recordToasts(page);
  await openEveryday(page, 'office-everyday');
  let size0 = NaN;
  const r = await quickSequence(page, 'Neubau Lagerhalle', 'n1-size-typed', 1, async () => {
    size0 = Number((await barState(page))?.size);
    // The field first, then Bold (the focus stays in the field), then both values at once while Bold runs.
    const focused = await focusBarSize(page);
    return [focused, await clickBarNow(page, 'Bold'), await typeSize(page, size0 + 1), await typeSize(page, size0)];
  });
  const values = queuedValues(r.trace as Trace, 'size');
  expect({ clicks: r.clicks, bold: boldFace(r.faces), size: Number(r.bar?.size) }, JSON.stringify({ size0, bar: r.bar, faces: r.faces }))
    .toEqual({ clicks: [true, true, true, true], bold: true, size: size0 });
  // Both values fell into the running Bold and waited in the row; the last one replaced the first.
  expect(values, JSON.stringify(r.trace)).toEqual([{ value: size0 + 1, busy: true }, { value: size0, busy: true }]);
  expect(recorder.toasts.filter(t => t.type === 'error').map(t => t.text), 'no error notice').toEqual([]);
});

test('Nachtrag N1: Bold, then the size arrow up and, after its pause, down while Bold runs: the old size stays', { tag: TAG }, async ({ page }) => {
  const recorder = await recordToasts(page);
  await openEveryday(page, 'office-everyday');
  let size0 = NaN;
  // One Undo step (the steps met in the row) or three (the step up had run before the step down came).
  const r = await quickSequence(page, 'Neubau Lagerhalle', 'n1-size-arrows', [1, 3], async () => {
    size0 = Number((await barState(page))?.size);
    // Bold's commit waits at the gate until both steps are in: on a fast machine it was done before the step up came.
    const gate = await gateNextCommit(page);
    const b = await clickBarNow(page, 'Bold');
    await expect.poll(() => gate.held(), { message: 'Bold runs', timeout: 15_000 }).toBeGreaterThan(0);
    const up = await clickBarNow(page, 'Increase');
    // Just past the field's pause (250 ms): the step up is its own value, reported to the row.
    await page.waitForTimeout(280);
    const down = await clickBarNow(page, 'Decrease');
    await gate.open();
    return [b, up, down];
  });
  const values = queuedValues(r.trace as Trace, 'size');
  expect({ clicks: r.clicks, bold: boldFace(r.faces), size: Number(r.bar?.size) }, JSON.stringify({ size0, bar: r.bar, faces: r.faces }))
    .toEqual({ clicks: [true, true, true], bold: true, size: size0 });
  expect(values[0], `the step up fell into the running Bold: ${JSON.stringify(r.trace)}`).toEqual({ value: size0 + 1, busy: true });
  // The step down reached the text: queued or direct through the row (click-property), or, once the step up had run
  // and the bar had become the frame's bar, as that bar's own commit after it.
  const trace = r.trace as Trace;
  const lastSize = trace.map((t, i) => [t, i] as const).filter(([t]) => t.step === 'click-property' && t.name === 'size').at(-1);
  const frameAfter = trace.some((t, i) => t.step === 'frame-toolbar-commit' && i > (lastSize?.[1] ?? -1));
  expect(Number(lastSize?.[0].value) === size0 || frameAfter, `the step down reached the text: ${JSON.stringify(trace)}`).toBe(true);
  expect(recorder.toasts.filter(t => t.type === 'error').map(t => t.text), 'no error notice').toEqual([]);
});

test('Nachtrag N1: Bold, then in Properties a red picked and the old colour picked again while Bold runs: not red, one Undo step', { tag: TAG }, async ({ page }) => {
  const recorder = await recordToasts(page);
  await openEveryday(page, 'office-everyday');
  let colour0 = '';
  const r = await quickSequence(page, 'Rückfrage an die Planung', 'n1-colour-back', 1, async () => {
    // Bold's commit waits at the gate until both colours are in: since it draws the line's own letters it is done before that.
    const gate = await gateNextCommit(page);
    const b = await clickBarNow(page, 'Bold');
    await expect.poll(() => gate.held(), { message: 'Bold runs', timeout: 15_000 }).toBeGreaterThan(0);
    const open = page.getByRole('button', { name: 'Properties', exact: true }).first();
    const box = await open.boundingBox({ timeout: 1500 }).catch(() => null);
    if (box) await mouseClick(page, { x: box.x + box.width / 2, y: box.y + box.height / 2 }, { wait: 0 });
    const well = page.locator('.oo-pdf-inspector.is-tab-properties input[type="color"][aria-label="Color"], .oo-pdf-inspector.is-tab-properties input[type="color"][aria-label="Rich text color"]').first();
    await well.waitFor({ state: 'attached', timeout: 3000 });
    colour0 = await well.inputValue();
    // As the system picker: red, then the colour the text had, each an input event; then change when it closes.
    for (const [i, value] of ['#c00000', colour0].entries()) {
      await well.evaluate((input: HTMLInputElement, { value, last }) => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        if (last) input.dispatchEvent(new Event('change', { bubbles: true }));
      }, { value, last: i === 1 });
      await page.waitForTimeout(40);
    }
    await gate.open();
    return [b, true];
  });
  const values = queuedValues(r.trace as Trace, 'color');
  // (The face helper reads no font for this line, before or after; Bold's run shows in the trace and the one Undo step.)
  expect({ clicks: r.clicks, red: r.red > r.ink.dark * 0.1, bold: (r.trace as Trace).some(t => t.step === 'click-font-style') },
    JSON.stringify({ colour0, ink: r.ink, red: r.red, faces: r.faces })).toEqual({ clicks: [true, true], red: false, bold: true });
  expect(values, JSON.stringify(r.trace)).toEqual([{ value: '#c00000', busy: true }, { value: colour0, busy: true }]);
  expect(recorder.toasts.filter(t => t.type === 'error').map(t => t.text), 'no error notice').toEqual([]);
});

// Nachtrag M1 (review u2c0n): the value remembered for a queued size/colour lives only as long as its step waits or
// runs. After it ran, the fields show and step from the text's own value again, also during a later change.
const takeTrace = (page: Page) => page.evaluate(() => { const w = window as any; const t = w.__fernworkStyleTrace || []; w.__fernworkStyleTrace = []; return t; }) as Promise<Trace>;
/** Samples a value every 50 ms for `ms` (the bar's size field, or Properties' colour well). */
async function sample(page: Page, read: () => Promise<string>, ms = 700) {
  const seen: string[] = [];
  for (let t = 0; t < ms; t += 50) {
    const v = await read().catch(() => '');
    if (v) seen.push(v);
    await page.waitForTimeout(50);
  }
  return [...new Set(seen)];
}
const barSize = async (page: Page) => String((await barState(page))?.size || '');
async function sizeQueuedBehindBold(page: Page) {
  const line = find(await nativeObjects(page), 'Neubau Lagerhalle');
  await mouseClick(page, await pointOn(page, line, 0.5), { wait: 900 });
  const size0 = Number(await barSize(page));
  await page.evaluate(() => { (window as any).__fernworkStyleTrace = []; });
  await focusBarSize(page);
  await clickBarNow(page, 'Bold');
  await typeSize(page, size0 + 1);
  await page.waitForTimeout(3000);
  await settle(page);
  const queued = queuedValues(await takeTrace(page), 'size');
  return { size0, queued, after: Number(await barSize(page)) };
}
async function underlineAndIncrease(page: Page) {
  await clickBarNow(page, 'Underline');
  const during = await sample(page, () => barSize(page));
  await page.waitForTimeout(2500);
  await settle(page);
  await clickBarNow(page, 'Increase');
  await page.waitForTimeout(2500);
  await settle(page);
  return { during, end: Number(await barSize(page)) };
}

test('Nachtrag M1: a size queued behind Bold has run; the old size typed, then U: the field shows the old size, a step up gives one more', { tag: TAG }, async ({ page }) => {
  const recorder = await recordToasts(page);
  await openEveryday(page, 'office-everyday');
  const first = await sizeQueuedBehindBold(page);
  expect(first.queued, 'the larger size waited behind the running Bold').toEqual([{ value: first.size0 + 1, busy: true }]);
  expect(first.after).toBe(first.size0 + 1);
  await focusBarSize(page);
  await typeSize(page, first.size0);
  await page.waitForTimeout(2000);
  await settle(page);
  const typed = Number(await barSize(page));
  const r = await underlineAndIncrease(page);
  note('m1-typed', { ...first, typed, ...r });
  expect({ typed, during: r.during, end: r.end }, JSON.stringify(r))
    .toEqual({ typed: first.size0, during: [String(first.size0)], end: first.size0 + 1 });
  expect(recorder.toasts.filter(t => t.type === 'error').map(t => t.text), 'no error notice').toEqual([]);
});

test('Nachtrag M1: a size queued behind Bold has run, then Undo: the field shows the old size, also during U; a step up gives one more', { tag: TAG }, async ({ page }) => {
  const recorder = await recordToasts(page);
  await openEveryday(page, 'office-everyday');
  const first = await sizeQueuedBehindBold(page);
  expect(first.queued, 'the larger size waited behind the running Bold').toEqual([{ value: first.size0 + 1, busy: true }]);
  const undo = await historyButton(page, 'Undo').boundingBox();
  await mouseClick(page, { x: undo!.x + undo!.width / 2, y: undo!.y + undo!.height / 2 }, { wait: 0 });
  await page.waitForTimeout(2000);
  await settle(page);
  // Select the text again after the Undo (its bar then shows its size).
  await deselect(page);
  await mouseClick(page, await pointOn(page, find(await nativeObjects(page), 'Neubau Lagerhalle'), 0.5), { wait: 1500 });
  const afterUndo = Number(await barSize(page));
  const r = await underlineAndIncrease(page);
  note('m1-undo', { ...first, afterUndo, ...r });
  expect({ afterUndo, during: r.during, end: r.end }, JSON.stringify(r))
    .toEqual({ afterUndo: first.size0, during: [String(first.size0)], end: first.size0 + 1 });
  expect(recorder.toasts.filter(t => t.type === 'error').map(t => t.text), 'no error notice').toEqual([]);
});

test('Nachtrag M1: a red queued behind Bold has run; the old colour picked, then U: Properties shows the old colour throughout', { tag: TAG }, async ({ page }) => {
  const recorder = await recordToasts(page);
  await openEveryday(page, 'office-everyday');
  const line = find(await nativeObjects(page), 'Rückfrage an die Planung');
  await mouseClick(page, await pointOn(page, line, 0.5), { wait: 900 });
  await page.evaluate(() => { (window as any).__fernworkStyleTrace = []; });
  const gate = await gateNextCommit(page); // Bold runs until the red is picked
  await clickBarNow(page, 'Bold');
  await expect.poll(() => gate.held(), { message: 'Bold runs', timeout: 15_000 }).toBeGreaterThan(0);
  const open = page.getByRole('button', { name: 'Properties', exact: true }).first();
  const box = await open.boundingBox({ timeout: 1500 });
  await mouseClick(page, { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 }, { wait: 0 });
  const well = page.locator('.oo-pdf-inspector.is-tab-properties input[type="color"][aria-label="Color"], .oo-pdf-inspector.is-tab-properties input[type="color"][aria-label="Rich text color"]').first();
  await well.waitFor({ state: 'attached', timeout: 3000 });
  const colour0 = await well.inputValue();
  const pick = (value: string) => page.locator('.oo-pdf-inspector.is-tab-properties input[type="color"][aria-label="Color"], .oo-pdf-inspector.is-tab-properties input[type="color"][aria-label="Rich text color"]').first()
    .evaluate((input: HTMLInputElement, v) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, v);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }, value);
  await pick('#c00000');
  await gate.open();
  await page.waitForTimeout(3000);
  await settle(page);
  const queued = queuedValues(await takeTrace(page), 'color');
  expect(queued, 'the red waited behind the running Bold').toEqual([{ value: '#c00000', busy: true }]);
  await pick(colour0);
  await page.waitForTimeout(2500);
  await settle(page);
  const wellValue = () => page.locator('.oo-pdf-inspector.is-tab-properties input[type="color"][aria-label="Color"], .oo-pdf-inspector.is-tab-properties input[type="color"][aria-label="Rich text color"]').first().inputValue({ timeout: 300 });
  const picked = await wellValue();
  // Underline in Properties (the bar is hidden while Properties is open); the well is sampled while it runs.
  const u = await clickProperties(page, 'Underline');
  const during = await sample(page, wellValue);
  note('m1-colour', { colour0, picked, u, during });
  expect({ picked, u, during }).toEqual({ picked: colour0, u: true, during: [colour0] });
  expect(recorder.toasts.filter(t => t.type === 'error').map(t => t.text), 'no error notice').toEqual([]);
});

test('A17 Bold in Properties 0.2 s after Ctrl+Z: the press is taken (queued or run), the line ends bold', { tag: TAG }, async ({ page }) => {
  const recorder = await recordToasts(page);
  await openEveryday(page, 'office-everyday');
  const line = find(await nativeObjects(page), 'Teilnehmer');
  await mouseClick(page, await pointOn(page, line, 0.5), { wait: 900 });
  const panel = page.locator('.oo-pdf-inspector').filter({ visible: true }).first();
  const open = page.getByRole('button', { name: 'Properties', exact: true }).first();
  const box = await open.boundingBox();
  await mouseClick(page, { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 }, { wait: 900 });
  const control = async (label: string) => {
    const b = await panel.locator(`[aria-label="${label}"]`).filter({ visible: true }).first().boundingBox({ timeout: 5000 });
    return { x: b!.x + b!.width / 2, y: b!.y + b!.height / 2 };
  };
  await mouseClick(page, await control('Underline'), { wait: 2500 });
  await settle(page);
  const boldOnFrame = await control('Bold');
  await page.evaluate(() => { (window as any).__fernworkStyleTrace = []; });
  // The Undo's page inspection takes 2.5 s, so the press 0.2 s after Ctrl+Z surely falls into it (review U2c0-2 N4:
  // on a fast run it came after the inspection and proved nothing).
  const slowInspections = (ms: number) => Promise.all(page.workers().filter(w => /pdfium-worker/u.test(w.url()))
    .map(w => w.evaluate(value => { (globalThis as any).__fernworkPdfTestInspectionDelayMs = value; }, ms).catch(() => {})));
  await slowInspections(2_500);
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(200);
  const disabled = await panel.locator('[aria-label="Bold"]').filter({ visible: true }).first().isDisabled().catch(() => null);
  // Undo makes the frame a line again: within ~70 ms Properties shows the line's Text section instead of the frame's
  // editor, and Bold stands ~100 px higher (diagnosis n-diag1: a press at the frame's place hit the empty section,
  // pointerdown/up/click all arrived, on no button). The press goes where Bold is now, as the user sees it.
  const boldAt = await control('Bold');
  // Bold is pressable while the slowed inspection runs and shows so: the button itself and, for assistive technology,
  // its container (Nachtrag M3: the frame editor's container said aria-disabled while its style buttons acted).
  const disabledAtPress = await panel.locator('[aria-label="Bold"]').filter({ visible: true }).first().isDisabled().catch(() => null);
  const boldControls = await page.evaluate(({ x, y }) => {
    const hit = document.elementFromPoint(x, y)?.closest('button, [role="checkbox"]');
    return { hit: hit ? { label: hit.getAttribute('aria-label'), disabled: (hit as HTMLButtonElement).disabled, inFrameEditor: Boolean(hit.closest('.oo-rich-text-inspector')) } : null,
      all: [...document.querySelectorAll('[aria-label="Bold"]')].filter(e => e.getBoundingClientRect().width > 0).map(e => ({
        disabled: (e as HTMLButtonElement).disabled, inFrameEditor: Boolean(e.closest('.oo-rich-text-inspector')), inMini: Boolean(e.closest('.oo-pdf-mini-toolbar')),
        rect: [e.getBoundingClientRect().x, e.getBoundingClientRect().y].map(Math.round) })) };
  }, boldAt);
  await mouseClick(page, boldAt, { wait: 0 });
  await page.waitForTimeout(4000);
  await slowInspections(0);
  await settle(page);
  await deselect(page);
  const after = await rendered(page, 'undo-bold-after');
  const faces = await faceOf(page, 'Teilnehmer');
  const trace = await page.evaluate(() => (window as any).__fernworkStyleTrace || []) as Trace;
  const result = { disabled, disabledAtPress, boldControls, faces, underlined: inkRows(after, line.bounds).underline.length > 0, moved: Math.round(boldOnFrame.y - boldAt.y),
    queued: queuedWhileBusy(trace, 'fontStyle'), clicked: trace.filter(t => t.step === 'click-font-style').length, notices: recorder.toasts.filter(t => t.type === 'error').map(t => t.text) };
  note('undo-bold', result);
  expect({ disabled: result.disabled, disabledAtPress: result.disabledAtPress, hitDisabled: boldControls.hit?.disabled ?? null,
    clicked: result.clicked, bold: boldFace(faces), underlined: result.underlined, notices: result.notices },
  JSON.stringify(result)).toEqual({ disabled: false, disabledAtPress: false, hitDisabled: false, clicked: 1, bold: true, underlined: false, notices: [] });
  // The press fell into the inspection after Undo and waited in the line's row (review U2c0-2 N4).
  expect(result.queued, JSON.stringify(trace)).toBe(1);
});

test('Reihe 4: a size queued behind Bold whose step fails: the field goes back to the real size, U then a step up counts from it', { tag: TAG }, async ({ page }) => {
  // Review U2c0n-2 N1: a queued size whose step fails without being seen busy lived on into the next change (the field
  // showed the size never written, a step up counted from it). The step is made to fail where the shell hands it to
  // the editing kernel (the request carrying the new size is refused at once).
  const recorder = await recordToasts(page);
  await openEveryday(page, 'office-everyday');
  const line = find(await nativeObjects(page), 'Neubau Lagerhalle');
  await mouseClick(page, await pointOn(page, line, 0.5), { wait: 900 });
  const size0 = Number(await barSize(page));
  await page.evaluate(wanted => {
    const kernel = (window as any).__fernworkPdfDebugRuntime?.kernel;
    const execute = kernel.execute.bind(kernel);
    (window as any).__fernworkRefused = [];
    kernel.execute = (request: unknown) => {
      if (!(window as any).__fernworkRefused.length && new RegExp(`"(fontSize|size)":${wanted}[,}]`).test(JSON.stringify(request))) {
        (window as any).__fernworkRefused.push(performance.now());
        return Promise.reject(new Error('test: this step is refused'));
      }
      return execute(request);
    };
  }, size0 + 1);
  await page.evaluate(() => { (window as any).__fernworkStyleTrace = []; });
  await focusBarSize(page);
  await clickBarNow(page, 'Bold');
  await typeSize(page, size0 + 1);
  await page.waitForTimeout(3000);
  const refused = await page.evaluate(() => (window as any).__fernworkRefused.length);
  const afterFail = Number(await barSize(page));
  const queued = queuedValues(await takeTrace(page), 'size');
  // No other input for a while, then U and a step up.
  await page.waitForTimeout(2000);
  const r = await underlineAndIncrease(page);
  const result = { size0, refused, queued, afterFail, ...r, notices: recorder.toasts.map(t => `${t.type}: ${t.text}`) };
  note('reihe4', result);
  expect(refused, `the size step was refused (else the test proves nothing)\n${JSON.stringify(result)}`).toBeGreaterThan(0);
  expect({ afterFail, during: r.during, end: r.end }, JSON.stringify(result))
    .toEqual({ afterFail: size0, during: [String(size0)], end: size0 + 1 });
});
test('A17 a change waits and Properties is closed: it runs, or the notice says the panel was closed (not "no longer selected")', { tag: TAG }, async ({ page }) => {
  const recorder = await recordToasts(page);
  await openEveryday(page, 'office-everyday');
  const line = find(await nativeObjects(page), 'Teilnehmer');
  await mouseClick(page, await pointOn(page, line, 0.5), { wait: 900 });
  const open = page.getByRole('button', { name: 'Properties', exact: true }).first();
  const box = await open.boundingBox();
  const toggle = () => mouseClick(page, { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 }, { wait: 0 });
  await toggle();
  await page.waitForTimeout(900);
  const panel = page.locator('.oo-pdf-inspector').filter({ visible: true }).first();
  const at = async (label: string) => {
    const b = await panel.locator(`[aria-label="${label}"]`).filter({ visible: true }).first().boundingBox({ timeout: 5000 });
    return { x: b!.x + b!.width / 2, y: b!.y + b!.height / 2 };
  };
  const u = await at('Underline'), b = await at('Bold');
  await mouseClick(page, u, { wait: 0 });
  await mouseClick(page, b, { wait: 0 });
  await toggle();
  await page.waitForTimeout(3500);
  await settle(page);
  const selectedNow = (await selectedFrames(page)).length;
  await deselect(page);
  const faces = await faceOf(page, 'Teilnehmer');
  const notices = recorder.toasts.filter(t => t.type === 'error').map(t => t.text);
  note('close-panel', { faces, notices, selectedNow });
  expect(notices.filter(n => /no longer selected/.test(n)), 'no "no longer selected" while the line stays selected').toEqual([]);
  expect(boldFace(faces) || notices.some(n => /panel was closed/.test(n)), `Bold ran or the notice says why: ${JSON.stringify({ faces, notices })}`).toBe(true);
});

test('A15 line A dragged over line B, then a click on B\'s visible text: what is grabbed (measurement only)', { tag: TAG }, async ({ page }) => {
  await openEveryday(page, 'office-report');
  const objects = await nativeObjects(page);
  const a = find(objects, 'Stand: 1. November');
  const b = find(objects, 'Zusammengestellt');
  const s = scaleOf(await surfaceBox(page));
  // A onto the middle of B (A is narrower: B's text stays visible left and right of it).
  const grabA = await pointOn(page, a, 0.5);
  const dy = (b.bounds.top + b.bounds.bottom) / 2 - (a.bounds.top + a.bounds.bottom) / 2;
  await mouseDrag(page, grabA, { x: grabA.x, y: grabA.y - dy * s }, { wait: 300 });
  await settle(page);
  await deselect(page);
  const placed = await nativeObjects(page);
  const aNow = find(placed, 'Stand: 1. November');
  const out: Record<string, unknown> = { a: describe(aNow), b: describe(b) };
  for (const [name, x] of [['visible part of B (left of A)', b.bounds.left + 8], ['where A covers B', (aNow.bounds.left + aNow.bounds.right) / 2]] as const) {
    const p = await toScreen(page, x, (b.bounds.top + b.bounds.bottom) / 2);
    await mouseClick(page, p, { wait: 800 });
    const frames = await selectedFrames(page);
    const picked = await page.evaluate(() => {
      const sel = (globalThis as any).__fernworkDebugLog?.snapshot?.()?.pdf?.selection;
      return sel ? { type: sel.type, text: String(sel.text ?? sel.item?.text ?? sel.label ?? '').slice(0, 40) } : null;
    });
    const frameIs = (o: NativeObject) => frames.some(f => Math.abs(f[2] - (o.bounds.right - o.bounds.left) * s) < 12);
    out[`click on ${name}`] = { picked, frames, frameIsA: frameIs(aNow), frameIsB: frameIs(b) };
    await deselect(page);
  }
  // And a drag that starts on B's visible text: which line moves?
  const grabB = await toScreen(page, b.bounds.left + 8, (b.bounds.top + b.bounds.bottom) / 2);
  await mouseDrag(page, grabB, { x: grabB.x, y: grabB.y + 30 * s }, { wait: 300 });
  await settle(page);
  await deselect(page);
  const dragged = await nativeObjects(page);
  out['drag from B\'s visible text moves'] = changedOthers(placed, dragged, []);
  await snap(page, 'after-drag-from-b');
  note('A15', out);
  writeJson('a15.json', out);
  await test.info().attach('a15.json', { body: JSON.stringify(out, null, 1), contentType: 'application/json' });
});

test('A16 Underline and Italic from the Properties panel: the page is usable again within 2 s', { tag: TAG }, async ({ page }) => {
  await openEveryday(page, 'office-report');
  const objects = await nativeObjects(page);
  const line = find(objects, 'Projektleitung');
  const other = find(objects, 'Stand: 1. November');
  await mouseClick(page, await pointOn(page, line, 0.5), { wait: 900 });
  const timings: Record<string, number | string | string[]> = {};
  const messung = tempo.start();
  let t = Date.now();
  await clickProperties(page, 'Underline');
  timings.underlineClickMs = Date.now() - t;
  await page.waitForTimeout(300);
  t = Date.now();
  await clickProperties(page, 'Italic');
  timings.italicClickMs = Date.now() - t;
  const t0 = Date.now();
  const target = await pointOn(page, other, 0.5);
  const busy: string[] = [];
  let usableMs = -1;
  // Click the other line as a user would, again every second, until it is selected (at most 60 s).
  while (Date.now() - t0 < 60_000) {
    await mouseClick(page, target, { wait: 0 });
    const until = Date.now() + 1000;
    while (Date.now() < until) {
      const frames = await selectedFrames(page);
      if (frames.some(f => target.y >= f[1] - 3 && target.y <= f[1] + f[3] + 3 && target.x >= f[0] - 3 && target.x <= f[0] + f[2] + 3)) { usableMs = Date.now() - t0; break; }
      for (const n of await busyNotices(page)) if (!busy.includes(n)) busy.push(n);
      await page.waitForTimeout(50);
    }
    if (usableMs >= 0) break;
  }
  timings.usableAfterMs = usableMs;
  timings.busyNotices = busy;
  await snap(page, '1-other-selected');
  await deselect(page);
  const after = await nativeObjects(page);
  note('A16', timings);
  expect(changedOthers(objects, after, [line]), 'every other object of the page is unchanged').toEqual([]);
  expect(usableMs, `a click on another line selects it (${JSON.stringify(timings)})`).toBeGreaterThanOrEqual(0);
  messung.unter('the page is usable again', usableMs, 2000);
});

// Umbau U2c4 (docs/pdf/UMBAU-2026-11.md, A20; session U4a3 Fund 1, review text loss (1), 19.11.): the second typing
// starts while the first change is not yet confirmed. Before U2c4 the editor took its base from the render (the old
// rich-text document), the line jumped 3.7 pt up, "The text edit no longer matches its confirmed formatting" came and
// the second typing was lost.
/** The painted glyph box of the line from PDFium's inspection, on screen ([left, top, width, height] px). */
async function paintedGlyphRect(page: Page, start: string) {
  const b = await page.evaluate(async start => {
    const engine = (window as any).__fernworkPdfDebugRuntime?.engine;
    const result = await engine.inspectPage({ pageIndex: 0 });
    const o = result.objects.find((x: any) => String(x.text || '').replace(/\s+/g, ' ').trim().startsWith(start));
    // A line that stays a line (Bold in its own letters) has its glyph box as its bounds; a frame's bounds are the frame.
    const p = o?.paintedPageBounds || (o?.typeName === 'text' ? o.pageBounds : null);
    return p ? [Number(p.left), Number(p.top), Number(p.right), Number(p.bottom)] : null;
  }, start);
  if (!b) return null;
  const a = await toScreen(page, b[0], b[1]), z = await toScreen(page, b[2], b[3]);
  return [a.x, a.y, z.x - a.x, z.y - a.y].map(v => +v.toFixed(1));
}
/** The glyph box (bottom, top) of the line from PDFium's inspection (pt). */
async function glyphBox(page: Page, start: string) {
  return page.evaluate(async start => {
    const engine = (window as any).__fernworkPdfDebugRuntime?.engine;
    const result = await engine.inspectPage({ pageIndex: 0 });
    const o = result.objects.find((x: any) => String(x.text || '').replace(/\s+/g, ' ').trim().startsWith(start));
    const b = o?.paintedPageBounds || o?.pageBounds || o?.bounds;
    return b ? [+Number(b.bottom).toFixed(2), +Number(b.top).toFixed(2)] as [number, number] : null;
  }, start);
}
async function typeNow(page: Page, at: { x: number; y: number }, text: string) {
  await mouseDblclick(page, at, { wait: 120 });
  await page.keyboard.press('End');
  await page.keyboard.type(text);
  await page.keyboard.press('Escape');
}

test('A20 quick sequence: click a line, U, while "Applying change" shows type twice: both typings in the PDF, the line stays, no notice', { tag: TAG }, async ({ page }) => {
  const START = 'Diese Liste';
  const recorder = await recordToasts(page);
  await openEveryday(page, 'office-report');
  // Underline keeps the glyph rows where they are (A13), so the reference is the line before any change.
  const reference = await glyphBox(page, START);
  const line = find(await nativeObjects(page), START);
  const original = norm(line.text);
  const at = await pointOn(page, line, 0.5);
  await page.evaluate(() => { (window as any).__fernworkStyleTrace = []; });
  await mouseClick(page, at, { wait: 900 });
  // Underline's answer is held until the first typing is queued behind it (review U2c-b2 F4). The 1.5 s hold used
  // before missed the typing in some cloud runs (A20 27.11.: 1 of 3, all "applied-latest").
  const gate = await gateNextCommit(page);
  expect(await clickBarNow(page, 'Underline'), 'the bar has Underline').toBeTruthy();
  const busyAtType = await busyWithin(page, 1000);
  await typeNow(page, at, ' F1');
  const typingQueued = await page.waitForFunction(() => ((window as any).__fernworkStyleTrace || [])
    .filter((t: any) => t.step === 'queued').length >= 2, null, { timeout: 5000 }).then(() => true, () => false);
  const gateHeld = await gate.open();
  await typeNow(page, at, ' F2');
  await page.waitForTimeout(800);
  await deselect(page);
  await waitIdle(page);
  const box = await glyphBox(page, START);
  const result = {
    original, busyAtType, typingQueued, gateHeld, reference, box,
    // How each confirmation was taken in: "applied-not-latest" means a newer step was already open.
    applied: await page.evaluate(() => ((window as any).__fernworkStyleTrace || []).map((t: any) => t.step)
      .filter((step: string) => /^applied/.test(step))),
    text: norm(find(await nativeObjects(page), START).text),
    errors: recorder.toasts.filter(t => t.type === 'error').map(t => t.text.replace(/×$/u, '')),
  };
  note('A20', result);
  expect.soft(busyAtType, 'the typing starts while "Applying change" shows').not.toBe('');
  expect.soft(typingQueued && gateHeld === 1, `the gate held Underline until the typing was queued (${JSON.stringify({ typingQueued, gateHeld })})`).toBe(true);
  expect.soft(result.applied, 'Underline was confirmed while the typing was already open').toContain('applied-not-latest');
  expect.soft(result.text, 'both typings are in the PDF').toBe(`${original} F1 F2`);
  expect.soft(result.errors, 'no error notice').toEqual([]);
  expect.soft(Math.abs(box![0] - reference![0]) <= 0.5 && Math.abs(box![1] - reference![1]) <= 0.5,
    `the line stays at the height Underline gives it (0 pt): ${JSON.stringify({ reference, box })}`).toBe(true);
});

// Review U2c-b2 F3 and F4 (missing cases): what comes after A20's quick start. Click a line, U, and while Underline is
// applied (its commit held 1.5 s in the worker) either type " F1" and Escape, or drag in the colour picker of Properties
// and Escape; wait until it is applied; then Ctrl+Z (the typing), or Ctrl+Z Ctrl+Y; then type " F2". Or Bold from the
// bar at once after " F1" instead of a second typing. The suspicion (F3): Undo/Redo and a cancelled Properties draft
// put the prediction back as the "confirmed" state, so the next typing sends the frame's old place (+3.7 pt). Each
// step's glyph box against the untouched line (Underline keeps the glyph rows, A13).
async function colourDragCancelled(page: Page) {
  const open = page.getByRole('button', { name: 'Properties', exact: true }).first();
  const box = await open.boundingBox({ timeout: 1500 }).catch(() => null);
  if (box) await mouseClick(page, { x: box.x + box.width / 2, y: box.y + box.height / 2 }, { wait: 0 });
  const well = page.locator('.oo-pdf-inspector.is-tab-properties input[type="color"][aria-label="Color"], .oo-pdf-inspector.is-tab-properties input[type="color"][aria-label="Rich text color"]').first();
  if (!await well.waitFor({ state: 'attached', timeout: 3000 }).then(() => true).catch(() => false)) return false;
  await well.focus().catch(() => {});
  // As the system picker while the mouse moves: one input event per colour, 40 ms apart, no change event; then Escape.
  for (const colour of ['#2040c0', '#4040a0', '#604080', '#804060']) {
    await well.evaluate((input: HTMLInputElement, value) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }, colour).catch(() => {});
    await page.waitForTimeout(40);
  }
  await page.keyboard.press('Escape');
  return true;
}
type QuickNext = { name: string; quick: 'type' | 'colour' | 'type-bold'; history: string[]; final: boolean; text: (o: string) => string;
  /** A known finding: the test is expected to fail until it is fixed. */
  fails?: string;
  /** Underline's answer comes only once the quick typing was handed over (gateNextCommit), in every run. */
  gate?: boolean };
const quickNext: QuickNext[] = [
  // Review U2c-b2 F3, found by this test on e1ab2dfb (Cloud 96cfdff0-spec-20261119-2250: +3.81 pt, 3 of 3): Undo put
  // back the typing's "before" state, which is Underline's prediction when the typing was handed over before Underline
  // was confirmed (the history snapshot of the typing's step), and the next commit took that as confirmed
  // (beginOptimisticUiChange, no commit in flight): the frame's old place went to the PDF. With the 1.5 s hold it showed
  // in about half the runs (Underline confirmed before or after the typing's Escape); the gate makes it every run.
  // Fixed by A20 (27.11.): Undo and Redo put back what PDFium confirmed for such a prediction (confirmedHistorySnapshot).
  { name: 'Ctrl+Z (the typing back), type again', quick: 'type', history: ['Control+z'], final: true, text: o => `${o} F2`, gate: true },
  { name: 'Ctrl+Z, Ctrl+Y, type again', quick: 'type', history: ['Control+z', 'Control+y'], final: true, text: o => `${o} F1 F2`, gate: true },
  { name: 'a drag in the colour picker of Properties, Escape, then type', quick: 'colour', history: [], final: true, text: o => `${o} F2` },
  { name: 'type, Escape, Bold from the bar at once instead of a second typing', quick: 'type-bold', history: [], final: false, text: o => `${o} F1` },
];
for (const step of quickNext) {
  test(`A20 quick start, then ${step.name}: the line stays, the text is right, no notice`, { tag: TAG }, async ({ page }) => {
    test.fail(Boolean(step.fails), step.fails);
    const START = 'Diese Liste';
    const recorder = await recordToasts(page);
    await openEveryday(page, 'office-report');
    const reference = await glyphBox(page, START);
    const line = find(await nativeObjects(page), START);
    const original = norm(line.text);
    const at = await pointOn(page, line, 0.5);
    await page.evaluate(() => { (window as any).__fernworkStyleTrace = []; });
    const boxes: Record<string, [number, number] | null> = {};
    const did: Record<string, unknown> = {};
    await mouseClick(page, at, { wait: 900 });
    const gate = step.gate ? await gateNextCommit(page) : null;
    if (!gate) await holdNextCommit(page, 1500, 600);
    expect(await clickBarNow(page, 'Underline'), 'the bar has Underline').toBeTruthy();
    const busyAtType = await busyWithin(page, 1000);
    if (step.quick === 'colour') did.colour = await colourDragCancelled(page);
    else await typeNow(page, at, ' F1');
    if (gate) {
      // Underline's answer comes once the typing is queued behind it (its "queued" step after Underline's).
      did.typingQueued = await page.waitForFunction(() => ((window as any).__fernworkStyleTrace || [])
        .filter((t: any) => t.step === 'queued').length >= 2, null, { timeout: 5000 }).then(() => true, () => false);
      did.gateHeld = await gate.open();
    }
    if (step.quick === 'type-bold') {
      const bold = page.locator('.oo-pdf-mini-toolbar').filter({ visible: true }).first().locator('[aria-label="Bold"]').first();
      did.boldBefore = await bold.evaluate((b: HTMLElement) => ({ disabled: (b as HTMLButtonElement).disabled,
        pressed: b.getAttribute('aria-pressed'), title: b.getAttribute('title') }), undefined, { timeout: 1500 }).catch(() => null);
      did.bold = await clickBarNow(page, 'Bold');
      // Bold waits in the text's row behind the typing; the line stays selected until it ran (a deselect before
      // refuses it: "The text was deselected …").
      for (let quiet = 0, i = 0; quiet < 3 && i < 120; i++) {
        quiet = (await busyWithin(page, 0)) ? 0 : quiet + 1;
        await page.waitForTimeout(250);
      }
    }
    await page.waitForTimeout(800);
    await deselect(page);
    await waitIdle(page);
    boxes.quick = await glyphBox(page, START);
    for (const [i, key] of step.history.entries()) {
      await page.keyboard.press(key);
      await waitIdle(page);
      await page.waitForTimeout(600);
      boxes[`${key}#${i}`] = await glyphBox(page, START);
    }
    if (step.final) {
      await typeNow(page, at, ' F2');
      await page.waitForTimeout(800);
      await deselect(page);
      await waitIdle(page);
      boxes.end = await glyphBox(page, START);
    }
    const faces = step.quick === 'type-bold' ? await faceOf(page, START) : null;
    const offsets = Object.fromEntries(Object.entries(boxes).map(([k, b]) => [k, b && reference
      ? +Math.max(Math.abs(b[0] - reference[0]), Math.abs(b[1] - reference[1])).toFixed(2) : null]));
    const result = {
      busyAtType, did, reference, boxes, offsets, faces,
      applied: await page.evaluate(() => ((window as any).__fernworkStyleTrace || []).map((t: any) => t.step)
        .filter((s: string) => /^applied/.test(s))),
      queued: await page.evaluate(() => ((window as any).__fernworkStyleTrace || [])
        .filter((t: any) => /queued|refused|rebased/.test(t.step)).map((t: any) => `${t.step}${t.refused ? ' refused' : ''}${t.busy ? ' busy' : ''} ${t.kind || ''}`)),
      // A20: how often Undo/Redo put back PDFium's confirmed state for a prediction in the history.
      historyConfirmed: await page.evaluate(() => ((window as any).__fernworkStyleTrace || [])
        .filter((t: any) => t.step === 'history-confirmed-prediction').length),
      text: norm(find(await nativeObjects(page), START).text),
      errors: recorder.toasts.filter(t => t.type !== 'success').map(t => `${t.type}: ${t.text.replace(/×$/u, '')}`),
    };
    note('A20-next', result);
    expect.soft(busyAtType, 'the quick step starts while "Applying change" shows').not.toBe('');
    expect.soft(Object.values(did).every(Boolean), `the quick step was done (${JSON.stringify(did)})`).toBe(true);
    if (gate) expect.soft(result.applied[0], 'Underline was confirmed after the typing was handed over').toBe('applied-not-latest');
    expect.soft(result.text, 'the text is right').toBe(step.text(original));
    expect.soft(result.errors.filter(e => e.startsWith('error')), 'no error notice').toEqual([]);
    if (faces) expect.soft(boldFace(faces), `the line is bold (${JSON.stringify(faces)})`).toBe(true);
    expect(Object.values(offsets).every(v => v != null && v <= 0.5),
      `the line stays at the height Underline gives it at every step (pt off): ${JSON.stringify(result)}`).toBe(true);
  });
}

// Session U2c bundle 2, Fund 1 (sitzung-u2cb2/BERICHT.md, 20.11.): click a fresh line, U in the bar, at once double
// click into it, Ctrl+B in the editor just opened, End, type " F1", Escape. Seen: bold, but the underline is gone; up
// to Escape the open editor shows the version before Bold (on fd760496 4 of 5, shipped 1 of 3, there the line also
// jumps). Underline's commit is held 1.5 s in the worker, so the editor surely opens on Underline's prediction.
// Red 3 of 3 on U2d3 (cloud e411b20d-spec-20261120-0304), also when Underline was confirmed before Bold read its base:
// Ctrl+B with a word marked in the editor goes the line's range path (legacyRangeFormat → uploadTextFont with
// characterRange), which builds a new rich document from the plain line (legacyTextRichDocument, decoration {}) and
// ignores the underlined document the edit already holds. Not a draft question (U2d3 does not change it).
test('Fund 1: U, at once double click, Ctrl+B in the editor, type, Escape: underlined and bold, the text is right, the line stays', { tag: TAG }, async ({ page }) => {
  // tippschritt 07.12.: the double click no longer loses its second press to U's re-render (pdf-underline-survives-quick-bold).
  const START = 'Diese Liste';
  const recorder = await recordToasts(page);
  await openEveryday(page, 'office-report');
  const reference = await glyphBox(page, START);
  const line = find(await nativeObjects(page), START);
  const original = norm(line.text);
  const at = await pointOn(page, line, 0.5);
  await page.evaluate(() => { (window as any).__fernworkStyleTrace = []; });
  await mouseClick(page, at, { wait: 900 });
  // tippschritt2 (10.12.): Underline's commit waits at the worker's gate until Ctrl+B was pressed. A hold of 1.5 s armed
  // for 600 ms missed it on a busy PC (the commit started later and was done before Ctrl+B: 13 of 20 red there).
  const gate = await gateNextCommit(page);
  expect(await clickBarNow(page, 'Underline'), 'the bar has Underline').toBeTruthy();
  await mouseDblclick(page, at, { wait: 120 });
  const busyAtBold = await busyWithin(page, 1000);
  await page.keyboard.press('Control+b');
  // Opened once it holds Underline's transaction (its font may take a while on a busy PC), at most 10 s.
  await expect.poll(() => gate.held(), { timeout: 10_000 }).toBeGreaterThan(0).catch(() => {});
  const heldUnderline = await gate.open();
  await page.waitForTimeout(2700);
  await page.keyboard.press('End');
  await page.keyboard.type(' F1');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(800);
  await deselect(page);
  await waitIdle(page);
  const end = find(await nativeObjects(page), START);
  const image = await rendered(page, 'fund1-end');
  const rows = inkRows(image, end.bounds);
  const box = await glyphBox(page, START);
  const result = {
    busyAtBold, reference, box,
    offset: box && reference ? +Math.max(Math.abs(box[0] - reference[0]), Math.abs(box[1] - reference[1])).toFixed(2) : null,
    underlined: rows.underline.length > 0,
    faces: await faceOf(page, START),
    text: norm(end.text),
    trace: await page.evaluate(() => ((window as any).__fernworkStyleTrace || [])
      .map((t: any) => `${t.step}${t.refused ? ' refused' : ''}${t.busy ? ' busy' : ''} ${t.kind || ''}`.trim())),
    errors: recorder.toasts.filter(t => t.type !== 'success').map(t => `${t.type}: ${t.text.replace(/×$/u, '')}`),
  };
  note('Fund1', { ...result, heldUnderline });
  expect.soft(heldUnderline, 'the gate held Underline\'s commit').toBeGreaterThan(0);
  expect.soft(busyAtBold, 'Ctrl+B comes while "Applying change" shows').not.toBe('');
  expect.soft(result.text, 'the typing is in the PDF').toBe(`${original} F1`);
  expect.soft(boldFace(result.faces), `bold is in the PDF (${JSON.stringify(result.faces)})`).toBe(true);
  expect.soft(result.errors.filter(e => e.startsWith('error')), 'no error notice').toEqual([]);
  expect.soft(result.offset != null && result.offset <= 0.5, `the line stays at the height Underline gives it: ${JSON.stringify(result)}`).toBe(true);
  expect(result.underlined, `the underline stays: ${JSON.stringify(result)}`).toBe(true);
});

// tippsperre (notes bold-italic-locked-after-typing-source-line, undo-frame-to-line-properties-jump, both 16.11.):
// typing into a source line made it a frame whose Bold and Italic were locked ("Upload the matching … face"), its frame
// grew from 9 to 16 px, and a narrow window pushed the page aside; Ctrl+Z from that frame back to the line swapped the
// Properties editor 73 ms later and Bold stood 99 px higher. Properties is opened first and the line is found again
// after it, since opening Properties re-centres the page (PDF-F51).
const propertiesControl = (page: Page, label: string) => page.evaluate(name => {
  const panel = [...document.querySelectorAll('.oo-pdf-inspector.is-tab-properties')]
    .find(e => (e as HTMLElement).getBoundingClientRect().width > 0);
  const b = panel && [...panel.querySelectorAll(`[aria-label="${name}"]`)].find(e => {
    const r = (e as HTMLElement).getBoundingClientRect();
    return r.width > 0 && r.right > 0 && r.left < innerWidth;
  }) as HTMLButtonElement | undefined;
  if (!b) return null;
  const r = b.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2, disabled: b.disabled, title: b.title };
}, label);
async function typeIntoLineWithProperties(page: Page, start: string, viewport?: { width: number; height: number }) {
  await openEveryday(page, 'office-report', viewport ? { viewport } : undefined);
  await mouseClick(page, await pointOn(page, find(await nativeObjects(page), start), 0.3), { wait: 900 });
  await openProperties(page);
  await settle(page);
  const line = find(await nativeObjects(page), start);
  const at = await pointOn(page, line, 0.3);
  await mouseClick(page, at, { wait: 900 });
  const before = { frames: await selectedFrames(page), surface: await surfaceBox(page) };
  await mouseDblclick(page, at);
  await page.keyboard.press('End');
  await page.keyboard.type(' X');
  await page.waitForTimeout(300);
  const typing = { frames: await selectedFrames(page), surface: await surfaceBox(page) };
  await page.keyboard.press('Escape');
  await page.waitForTimeout(800);
  await waitIdle(page);
  await settle(page);
  const after = { frames: await selectedFrames(page), surface: await surfaceBox(page), text: norm(find(await nativeObjects(page), start).text) };
  return { original: norm(line.text), before, typing, after };
}

for (const start of ['Diese Liste', 'Zusammengestellt']) {
  test(`tippsperre: after typing into the source line "${start}" and Escape, Bold and Italic stay usable and Bold takes; the frame keeps its height`, { tag: TAG }, async ({ page }) => {
    const run = await typeIntoLineWithProperties(page, start);
    const controls = { bold: await propertiesControl(page, 'Bold'), italic: await propertiesControl(page, 'Italic'), bar: (await barState(page))?.disabled ?? null };
    note('typed', { run, controls });
    expect(run.after.text, 'the typing is in the PDF').toBe(`${run.original} X`);
    expect(run.after.frames.length, 'the line stays selected after Escape').toBe(1);
    const [h0, h1] = [run.before.frames[0]?.[3], run.after.frames[0]?.[3]];
    expect(Math.abs(h1 - h0), `the selection frame keeps its height (${h0} → ${h1} px)`).toBeLessThanOrEqual(1.5);
    for (const name of ['bold', 'italic'] as const) {
      expect(controls[name]?.disabled, `${name} in Properties is enabled: ${JSON.stringify(controls[name])}`).toBe(false);
      expect(controls[name]?.title, `${name} names no missing face`).not.toMatch(/Upload/u);
    }
    expect((controls.bar || []).filter(l => /^(Bold|Italic)$/u.test(l)), 'Bold and Italic of the bar are enabled').toEqual([]);
    await mouseClick(page, controls.bold!, { wait: 300 });
    await waitIdle(page);
    // The line keeps its own font, so Bold loads the bold face first; saving waits for it (pdf-save-waits-for-style.spec.ts).
    await expect.poll(async () => boldFace(await faceOf(page, start)), { message: 'Bold from Properties reaches the PDF', timeout: 20_000, intervals: [500] }).toBe(true);
  });
}

// A narrow window (900 × 700, Properties open): a line that is wholly beside the panel keeps the page in place; a line
// whose end lies under the panel moves the page only as far as the caret needs to come out (the browser reveals it up to
// the edge of the scroll area, 12 px before the panel; plus the typed " X").
const panelLeft = (page: Page) => page.evaluate(() => {
  const panel = [...document.querySelectorAll('.oo-pdf-inspector.is-tab-properties')].find(e => (e as HTMLElement).getBoundingClientRect().width > 0);
  return panel ? panel.getBoundingClientRect().left : innerWidth;
});
for (const start of ['Stand:', 'Zusammengestellt']) {
  test(`tippsperre: typing into "${start}" with Properties open in a 900 × 700 window: the page moves only as far as the caret needs`, { tag: TAG }, async ({ page }) => {
    const run = await typeIntoLineWithProperties(page, start, { width: 900, height: 700 });
    const left = await panelLeft(page);
    const [x0, , w0] = run.before.frames[0];
    const hidden = Math.max(0, x0 + w0 - left);
    note('narrow', { run, panelLeft: left, hidden });
    await snap(page, 'narrow-after-escape');
    expect(run.after.text, 'the typing is in the PDF').toBe(`${run.original} X`);
    for (const [name, step] of [['typing', run.typing], ['after Escape', run.after]] as const) {
      const dx = run.before.surface.x - step.surface.x;
      expect(Math.abs(step.surface.y - run.before.surface.y), `${name}: the page does not move up or down`).toBeLessThanOrEqual(2);
      expect(dx, `${name}: the page moves left at most by the hidden end of the line plus the typed " X" (${hidden.toFixed(1)} px hidden): ${dx}`)
        .toBeGreaterThanOrEqual(-2);
      expect(dx, `${name}: the page moves left at most by the hidden end of the line plus the typed " X" (${hidden.toFixed(1)} px hidden): ${dx}`)
        .toBeLessThanOrEqual(hidden > 0 ? hidden + 30 : 2);
      const frame = step.frames[0];
      expect(frame && frame[0] >= 0 && frame[0] + frame[2] <= left + 2, `${name}: the line is beside the panel, in the window: ${JSON.stringify(frame)}`).toBe(true);
    }
  });
}

test('tippsperre: Ctrl+Z from the typed frame back to the line keeps Bold of Properties in place; a click there right after Undo makes the line bold', { tag: TAG }, async ({ page }) => {
  const START = 'Diese Liste';
  const run = await typeIntoLineWithProperties(page, START);
  expect(run.after.text, 'the typing is in the PDF').toBe(`${run.original} X`);
  const frameBold = await propertiesControl(page, 'Bold');
  expect(frameBold, 'Properties shows Bold for the typed frame').not.toBeNull();
  const t0 = Date.now();
  await page.keyboard.press('Control+z');
  const samples: { t: number; x: number | null; y: number | null; title: string | null }[] = [];
  while (Date.now() - t0 < 1500) {
    const b = await propertiesControl(page, 'Bold');
    samples.push({ t: Date.now() - t0, x: b ? Math.round(b.x) : null, y: b ? Math.round(b.y) : null, title: b?.title ?? null });
    await page.waitForTimeout(10);
  }
  await waitIdle(page);
  const changes = samples.filter((s, i) => i === 0 || s.x !== samples[i - 1].x || s.y !== samples[i - 1].y || s.title !== samples[i - 1].title);
  note('undo', { frameBold, changes });
  expect(norm(find(await nativeObjects(page), START).text), 'Undo takes the typing back').toBe(run.original);
  const moved = samples.filter(s => s.y == null || Math.abs(s.y - frameBold!.y) > 1 || Math.abs(s.x! - frameBold!.x) > 1);
  expect(moved, `Bold stays where it was during the 1.5 s after Undo: ${JSON.stringify(changes)}`).toEqual([]);
  // Right after Undo (the shipped flow: Undo, then at once Bold on the same spot).
  await page.keyboard.press('Control+y');
  await waitIdle(page);
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(100);
  await mouseClick(page, frameBold!, { wait: 300 });
  await waitIdle(page);
  expect(norm(find(await nativeObjects(page), START).text), 'the line is back to its text').toBe(run.original);
  expect(boldFace(await faceOf(page, START)), 'the click on the old Bold spot right after Undo makes the line bold').toBe(true);
});
