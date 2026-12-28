// Umbau U4a3 (docs/pdf/UMBAU-2026-11.md, "U4"): a line that became a frame stays where it is in the PDF over later
// commits. U4a0 (pdf-u4a0-commit-anchor.spec.ts) measured that only the first conversion keeps the baseline; from the
// second commit on, the frame writer anchors the frame's bottom at the rectangle the UI sends, and typing sent a height
// that was not the frame's own (12 pt instead of 15.5 pt on "Projektleitung"): the glyphs rose 3.5 pt per commit,
// 0.4 pt on the running header. Measured in the PDF (inspectPage), per commit against the first conversion:
//   - the frame's placement (its matrix' translation e/f): 0 pt (0.01), the strict measure of "nothing moved",
//   - the glyph box (paintedPageBounds), bottom and top: 0.15 pt, since Bold or Italic change the glyph outlines a little
//     (Bold off on the header: 0.08 pt); the wandering it guards against was 0.4 and 3.5 pt,
//   - after typing (which leaves the glyphs already there as they are), against the step before: the glyph box's left
//     edge (0.01 pt) and, upright at 100 %, the rows of ink of the rendered page (1 px). Not after a style step: Italic
//     moves the left edge of the glyph box (-0.64 pt), Bold off the rows of ink (1-2 px), with the frame in place.
// Shipped defaults, the Writer export office-report, real mouse and keyboard; typing and style mixed; an upright page at
// 100 %, 50 % and 200 %, and the page turned by 90°.
// The first sequences were cut so that every step committed then: three faults outside U4a (U4a0 r3, 18.11.) ended
// longer mixed sequences (Bold/Italic after typing did nothing; a second typing after Underline was refused; the text
// typed before was lost). The text-loss fix (U4 diagnosis, pdf-everyday-commits) removed them; the long mixed sequence
// below puts a style after typing and typing after Underline again.
import { expect, test, type Page } from '@playwright/test';
import { degrees, PDFDocument } from 'pdf-lib';
import { readFileSync, writeFileSync } from 'node:fs';
import type { DecodedPng } from '../helpers/drag-composition-pixels';
import { shippedDefaults, zoomTo } from './support/editor';
import {
  PAGE_H, PAGE_W, TAG, barControl, deselect, fixturePdf, mouseClick, mouseDblclick, mouseDrag, note, openEveryday, outFile, rendered,
  settle, surfaceBox, writeJson,
} from './support/everyday';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), trace: 'off', video: 'off' });
test.setTimeout(300_000);

type Box = { left: number; bottom: number; right: number; top: number };
type Frame = { text: string; textFrame: boolean; box: Box; glyphs: Box; matrix: number[] | null };
const r3 = (v: number) => +Number(v).toFixed(3);
const edges = (b: Box) => [b.left, b.bottom, b.right, b.top].map(r3);

/** The object whose text starts with `start`: object box, glyph box (frames only, else the object box) and matrix. */
async function frameOf(page: Page, start: string): Promise<Frame> {
  const found = await page.evaluate(async (start) => {
    const engine = (window as any).__fernworkPdfDebugRuntime?.engine;
    const result = await engine.inspectPage({ pageIndex: 0 });
    const o = result.objects.find((x: any) => String(x.text || '').replace(/\s+/g, ' ').trim().startsWith(start));
    if (!o) return null;
    const b = o.pageBounds || o.bounds, g = o.paintedPageBounds || b, m = o.pageMatrix || o.matrix;
    const pick = (x: any) => ({ left: x.left, bottom: x.bottom, right: x.right, top: x.top });
    return { text: String(o.text || ''), textFrame: o.textFrame === true, box: pick(b), glyphs: pick(g),
      matrix: m ? [m.a, m.b, m.c, m.d, m.e, m.f].map(Number) : null };
  }, start);
  if (!found) throw new Error(`no object starting with "${start}" on the page`);
  return found;
}

/** Page point → screen, for an upright page or one turned by 90° clockwise (/Rotate 90). */
async function toScreenTurned(page: Page, x: number, y: number, rotation: 0 | 90) {
  const s = await surfaceBox(page);
  if (rotation === 90) return { x: s.x + y * s.width / PAGE_H, y: s.y + x * s.height / PAGE_W };
  return { x: s.x + x * s.width / PAGE_W, y: s.y + (PAGE_H - y) * s.height / PAGE_H };
}

/** Scrolls the editor so the point is inside the viewport (at 200 % the page is larger than the window). */
async function reach(page: Page, x: number, y: number, rotation: 0 | 90) {
  let p = await toScreenTurned(page, x, y, rotation);
  const view = (await page.locator('.oo-pdf-viewport').boundingBox())!;
  const dy = p.y < view.y + 80 ? p.y - (view.y + view.height / 2) : p.y > view.y + view.height - 80 ? p.y - (view.y + view.height / 2) : 0;
  const dx = p.x < view.x + 80 ? p.x - (view.x + view.width / 2) : p.x > view.x + view.width - 80 ? p.x - (view.x + view.width / 2) : 0;
  if (dx || dy) {
    await page.locator('.oo-pdf-viewport').evaluate((el, [dx, dy]) => { el.scrollBy(dx, dy); }, [dx, dy]);
    await settle(page);
    p = await toScreenTurned(page, x, y, rotation);
  }
  return p;
}

/** A point on the frame's text: 40 % of the glyph box from its left, its vertical centre. */
async function pointIn(page: Page, f: Frame, rotation: 0 | 90) {
  const g = f.glyphs;
  return reach(page, g.left + Math.min((g.right - g.left) * 0.4, 80), (g.top + g.bottom) / 2, rotation);
}

/** Rows of ink (pt) in the page box `b` widened by 3 pt, leaving out rows that are one long run (an underline). */
function inkRows(image: DecodedPng, b: Box) {
  const sx = image.width / PAGE_W, sy = image.height / PAGE_H;
  const x0 = Math.max(0, Math.floor((b.left - 3) * sx)), x1 = Math.min(image.width, Math.ceil((b.right + 3) * sx));
  const y0 = Math.max(0, Math.floor((PAGE_H - b.top - 3) * sy)), y1 = Math.min(image.height, Math.ceil((PAGE_H - b.bottom + 3) * sy));
  const rows: number[] = [];
  for (let py = y0; py < y1; py += 1) {
    let dark = 0, run = 0, longest = 0;
    for (let px = x0; px < x1; px += 1) {
      const i = (py * image.width + px) * 4;
      if (image.rgba[i] + image.rgba[i + 1] + image.rgba[i + 2] < 600) { dark += 1; run += 1; longest = Math.max(longest, run); } else run = 0;
    }
    if (dark && longest < (x1 - x0) * 0.5) rows.push(py);
  }
  return rows.length ? { top: Math.min(...rows), bottom: Math.max(...rows) } : null;
}

const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision ?? -1));

type Step = { label: string; run: (page: Page, start: string, rotation: 0 | 90) => Promise<void> };
const typing = (text: string): Step => ({
  label: `type "${text.trim()}"`,
  run: async (page, start, rotation) => {
    await mouseDblclick(page, await pointIn(page, await frameOf(page, start), rotation));
    await page.keyboard.press('End');
    await page.keyboard.type(text);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(800);
    await settle(page);
  },
});
const style = (label: string): Step => ({
  label,
  run: async (page, start, rotation) => {
    await mouseClick(page, await pointIn(page, await frameOf(page, start), rotation), { wait: 900 });
    const box = await barControl(page, label).boundingBox({ timeout: 3000 }).catch(() => null);
    expect(box, `the bar has ${label}`).toBeTruthy();
    await mouseClick(page, { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 }, { wait: 1500 });
    await settle(page);
  },
});

/** Style, then typing: the 1st commit converts the line, the 2nd to 4th are style commits of the frame, the 5th typing
 * (style before typing and one typing after Underline: see the faults above). */
const MIXED: Step[] = [style('Underline'), style('Bold'), style('Italic'), style('Underline'), typing(' X')];
/** Typing and style mixed, six commits: Underline converts the line, then typing after Underline, Bold and Italic after
 * typing (the sequences the faults above had cut). */
const MIXED_FULL: Step[] = [style('Underline'), typing(' X'), style('Bold'), typing(' Y'), style('Italic'), typing(' Z')];
/** Typing five times on a line without decoration: every commit after the first is one of the frame. */
const TYPING: Step[] = [typing(' X'), typing(' Y'), typing(' Z'), typing(' V'), typing(' W')];

/**
 * Runs `steps` on the line `start` and returns, per commit, the glyph box against the one after the first commit (the
 * first conversion keeps the glyphs where the line had them: A13).
 */
async function sequence(page: Page, start: string, steps: Step[], { rotation = 0, ink = false }: { rotation?: 0 | 90; ink?: boolean } = {}) {
  const original = await frameOf(page, start);
  const rows: Record<string, unknown>[] = [];
  let first: Frame | null = null;
  let previous: Frame | null = null;
  let previousInk: { top: number; bottom: number } | null = null;
  for (const [index, step] of steps.entries()) {
    const before = await revision(page);
    await step.run(page, start, rotation);
    await deselect(page);
    const now = await frameOf(page, start);
    const committed = (await revision(page)) > before;
    const rowsInk = ink ? inkRows(await rendered(page, `${start.split(' ')[0]}-${index + 1}`), original.box) : null;
    if (index === 0) first = now;
    const g = now.glyphs, g0 = first!.glyphs, m = now.matrix, m0 = first!.matrix;
    const typed = step.label.startsWith('type');
    rows.push({
      commit: index + 1, step: step.label, typed, committed, textFrame: now.textFrame, text: now.text,
      glyphs: edges(g), box: edges(now.box), matrix: m?.map(r3),
      // The frame's translation against the first conversion (the writer anchors the frame, not the glyphs).
      placementPt: m && m0 ? { e: r3(m[4] - m0[4]), f: r3(m[5] - m0[5]) } : null,
      // Reading direction is +x in the page's own space (also on the turned page): bottom and top of the glyphs stay.
      glyphShiftPt: { bottom: r3(g.bottom - g0.bottom), top: r3(g.top - g0.top) },
      ...(typed && previous ? { leftAfterTypingPt: r3(g.left - previous.glyphs.left) } : {}),
      ...(typed && rowsInk && previousInk ? { inkPx: [rowsInk.top, rowsInk.bottom], inkAfterTypingPx: [rowsInk.top - previousInk.top, rowsInk.bottom - previousInk.bottom] } : {}),
    });
    previous = now;
    previousInk = rowsInk;
  }
  return { original: { glyphs: edges(original.glyphs), box: edges(original.box) }, rows };
}

/**
 * Each commit happened; from the 2nd on, the frame (or the line, `frame: false`) stands where the first conversion put it (translation 0 pt), the
 * glyphs' bottom and top too (outline changes of a style within 0.15 pt), and typing left the glyphs before it in place.
 */
function expectInPlace(name: string, result: Awaited<ReturnType<typeof sequence>>, { frame = true } = {}) {
  const report = JSON.stringify(result);
  let typedSoFar = '';
  for (const row of result.rows) {
    const at = `${name}, commit ${row.commit} (${row.step})`;
    expect(row.committed, `${at} changed the PDF\n${report}`).toBe(true);
    // Typing alone keeps the line a line in its own fonts (TEXT-EDIT-REAL); a style makes it a frame.
    expect(row.textFrame, `${at}: the line is ${frame ? 'a frame' : 'still a line'}\n${report}`).toBe(frame);
    if (row.typed) typedSoFar += ` ${/"(.*)"/u.exec(String(row.step))![1]}`;
    expect(String(row.text).replace(/\s+/gu, ' ').trim().endsWith(typedSoFar.trim()), `${at}: the line holds everything typed\n${report}`).toBe(true);
    const p = row.placementPt as { e: number; f: number } | null;
    expect(p && Math.abs(p.e) <= 0.01 && Math.abs(p.f) <= 0.01, `${at}: the frame stays where the first conversion put it (pt ${JSON.stringify(p)})\n${report}`).toBe(true);
    const g = row.glyphShiftPt as { bottom: number; top: number };
    expect({ bottom: Math.abs(g.bottom) <= 0.15, top: Math.abs(g.top) <= 0.15 },
      `${at}: the glyphs stay where the first conversion put them (pt ${JSON.stringify(g)})\n${report}`).toEqual({ bottom: true, top: true });
    if (row.leftAfterTypingPt !== undefined) {
      expect(Math.abs(row.leftAfterTypingPt as number), `${at}: typing leaves the start of the line in place (pt)\n${report}`).toBeLessThanOrEqual(0.01);
    }
    if (row.inkAfterTypingPx) {
      const [top, bottom] = row.inkAfterTypingPx as number[];
      expect(Math.abs(top) <= 1 && Math.abs(bottom) <= 1, `${at}: rows of ink ${JSON.stringify(row.inkAfterTypingPx)} px\n${report}`).toBe(true);
    }
  }
}

for (const start of ['Projektleitung', 'NORDLICHT PLANUNG GMBH']) {
  for (const [name, steps] of [['U, B, I, U, typing', MIXED], ['typing five times', TYPING],
    ['U, typing, B, typing, I, typing', MIXED_FULL]] as const) {
    test(`U4a3 ${start}: ${name}: the glyphs stay in the PDF over ${steps.length === 5 ? 'five' : 'six'} commits (100 %)`, { tag: TAG }, async ({ page }) => {
      await openEveryday(page, 'office-report');
      const result = await sequence(page, start, [...steps], { ink: true });
      note('U4a3', result);
      writeJson('u4a3.json', result);
      expectInPlace(start, result, { frame: steps !== TYPING });
    });
  }
}

for (const zoom of [0.5, 2]) {
  test(`U4a3 Projektleitung at ${zoom * 100} %: typing three times: the glyphs stay in the PDF`, { tag: TAG }, async ({ page }) => {
    await openEveryday(page, 'office-report');
    const reached = await zoomTo(page, zoom);
    note('zoom', reached);
    const result = await sequence(page, 'Projektleitung', TYPING.slice(0, 3));
    note('U4a3', result);
    writeJson(`u4a3-zoom-${zoom}.json`, result);
    expectInPlace(`Projektleitung at ${zoom * 100} %`, result, { frame: false });
  });
}

test('U4a3 a page turned by 90°: U, B, typing, then typing three times on a plain line: the glyphs stay in the PDF', { tag: TAG }, async ({ page }) => {
  const doc = await PDFDocument.load(readFileSync(fixturePdf('office-report')));
  doc.getPage(0).setRotation(degrees(90));
  const file = outFile('office-report-turned.pdf');
  writeFileSync(file, await doc.save());
  await openEveryday(page, file);
  const styled = await sequence(page, 'NORDLICHT PLANUNG GMBH', [style('Underline'), style('Bold'), typing(' X')], { rotation: 90 });
  const typed = await sequence(page, 'Projektleitung', TYPING.slice(0, 3), { rotation: 90 });
  note('U4a3', { styled, typed });
  writeJson('u4a3-turned.json', { styled, typed });
  expectInPlace('turned page, header', styled);
  expectInPlace('turned page, Projektleitung', typed);
});

// The first conversion (a line becomes a frame) is the one that keeps the baseline (pdfium-worker nativeLineBaselineAnchor);
// U4a3 must leave it exactly as it was. The numbers are those of origin/main f9430c549 (U4a0, 18.11.), the right edges since
// 2026-12-24 those of the lines in the file: 418.33 and 308.49 (text/kept-line.js); they were drawn 0.22 pt too long.
const FIRST = {
  'Projektleitung': { box: [176.95, 538.74, 418.33, 554.24], glyphs: [177.77, 542.17, 417.89, 551.6] },
  'NORDLICHT PLANUNG GMBH': { box: [65.3, 795.99, 308.49, 808.39], glyphs: [65.84, 798.62, 308.18, 807.32] },
} as const;

test('U4a3 the first conversion (Underline on a line) writes the frame exactly where it did before', { tag: TAG }, async ({ page }) => {
  await openEveryday(page, 'office-report');
  const measured: Record<string, unknown> = {};
  for (const [start, want] of Object.entries(FIRST)) {
    await style('Underline').run(page, start, 0);
    await deselect(page);
    const f = await frameOf(page, start);
    measured[start] = { box: edges(f.box), glyphs: edges(f.glyphs), matrix: f.matrix?.map(r3), textFrame: f.textFrame };
    const close = (a: number[], b: readonly number[]) => a.every((v, i) => Math.abs(v - b[i]) <= 0.011);
    expect.soft({ textFrame: f.textFrame, box: close(edges(f.box), want.box), glyphs: close(edges(f.glyphs), want.glyphs) },
      `${start}: the first conversion ${JSON.stringify(measured[start])}`).toEqual({ textFrame: true, box: true, glyphs: true });
  }
  note('first conversion', measured);
  writeJson('u4a3-first.json', measured);
});

for (const kind of ['line', 'frame']) test(`U4a3 typing after moving a changed ${kind}, Undo and Redo keeps the new anchor`, { tag: TAG }, async ({ page }) => {
  const start = 'Projektleitung';
  await openEveryday(page, 'office-report');
  if (kind === 'frame') { await style('Underline').run(page, start, 0); await deselect(page); }
  await typing(' X').run(page, start, 0);
  await deselect(page);
  const converted = await frameOf(page, start);
  expect(converted.textFrame).toBe(kind === 'frame');
  expect(converted.text.trim()).toMatch(/ X$/);
  const from = await pointIn(page, converted, 0);
  await mouseDrag(page, from, { x: from.x + 36, y: from.y });
  await settle(page);
  await deselect(page);
  const moved = await frameOf(page, start);
  expect(moved.glyphs.left - converted.glyphs.left).toBeGreaterThan(20);

  const checkAnchor = async (target: Frame, suffix: string) => {
    const frame = await frameOf(page, start);
    expect(frame.text.trim().endsWith(suffix), frame.text).toBe(true);
    expect(frame.textFrame).toBe(kind === 'frame');
    for (const i of [4, 5]) expect(Math.abs(frame.matrix![i] - target.matrix![i])).toBeLessThanOrEqual(0.01);
    expect(Math.abs(frame.glyphs.left - target.glyphs.left)).toBeLessThanOrEqual(0.01);
    expect(Math.abs(frame.glyphs.top - target.glyphs.top)).toBeLessThanOrEqual(0.15);
  };
  const append = async (suffix: string) => {
    await typing(suffix).run(page, start, 0);
    await deselect(page);
  };
  const history = async (key: string) => {
    const before = await revision(page);
    await page.keyboard.press(key);
    await expect.poll(() => revision(page)).toBeGreaterThan(before);
    await settle(page);
    await deselect(page);
  };
  await append(' Y');
  await checkAnchor(moved, ' X Y');
  await history('Control+z');
  await checkAnchor(moved, ' X');
  await history('Control+y');
  await checkAnchor(moved, ' X Y');
  await append(' Z');
  await checkAnchor(moved, ' X Y Z');
  await history('Control+z');
  await append(' V');
  await checkAnchor(moved, ' X Y V');
});
