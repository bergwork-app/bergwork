// Umbau U0 (docs/pdf/UMBAU-2026-11.md, "Abnahme"): the mini toolbar through the user's everyday sequences, A4, A6,
// A12, A14. Shipped defaults, a LibreOffice Writer export (test/fixtures/office-everyday.fodt), real mouse and
// keyboard; the bar's state is read from the DOM after every step (A14: every 30 ms). See support/everyday.ts.
import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';
import { writeFileSync } from 'node:fs';
import { recordToasts, shippedDefaults } from './support/editor';
import {
  TAG, barMounts, barState, centre, changedOthers, clickBar, deselect, editing, exact, faceOf, find, inkIn, mouseClick, mouseDblclick,
  nativeObjects, note, openEveryday, outFile, pixelDiff, pointOn, rendered, selectedText, settle, snap, startBarSampling,
  stextXml, stopBarSampling, toScreen, writeJson, type BarState,
} from './support/everyday';

const italicFace = (names: string[]) => names.some(n => /italic|oblique/i.test(n));

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), trace: 'off', video: 'off' });
test.setTimeout(180_000);

test('A4 typing: the mini toolbar stays at the first character, after it and after a click into the text', { tag: TAG }, async ({ page }) => {
  await openEveryday(page, 'office-everyday');
  const objects = await nativeObjects(page);
  const line = find(objects, 'Teilnehmer');
  const image = await rendered(page, '0-before');
  const steps: { name: string; bar: boolean; editing: boolean }[] = [];
  const record = async (name: string) => {
    steps.push({ name, bar: !!await barState(page), editing: await editing(page) });
    await snap(page, `${steps.length}-${name.replace(/\W+/g, '-')}`);
  };
  await mouseDblclick(page, await pointOn(page, line, 0.5));
  await record('double click into the line');
  await page.keyboard.type('X');
  await page.waitForTimeout(600);
  await record('first character typed');
  await page.keyboard.type('Y');
  await page.waitForTimeout(600);
  await record('second character typed');
  await mouseClick(page, await pointOn(page, line, 0.15), { wait: 800 });
  await record('click into the text');
  await mouseClick(page, await pointOn(page, line, 0.7), { wait: 800 });
  await record('second click into the text');
  note('steps', steps);
  await deselect(page);
  const after = await nativeObjects(page);
  const edited = find(after, 'Teilnehmer');
  expect(edited.text.replace(/\s+/g, ''), 'the typed characters are in the line').toMatch(/XY/);
  expect(changedOthers(objects, after, [line]), 'every other object of the page is unchanged').toEqual([]);
  const diff = pixelDiff(image, await rendered(page, '9-after'), [line.bounds, edited.bounds]);
  expect(diff.count, `no pixel outside the edited line changed (first at ${JSON.stringify(diff.first)})`).toBeLessThan(20);
  expect(steps.filter(s => !s.editing).map(s => s.name), 'steps that left the text').toEqual([]);
  expect(steps.filter(s => !s.bar).map(s => s.name), 'steps without the mini toolbar').toEqual([]);
});

/** A6: B, I, U and four times "Increase" on a word (editing) and on a whole line (selected); the bar after each step. */
async function styleSequence(page: Page) {
  // The office report: a word of its italic paragraph (the user test marked a word in such a paragraph) and its blue line.
  await openEveryday(page, 'office-report');
  const objects = await nativeObjects(page);
  const runs: { what: string; fill: string; italic: boolean; steps: { name: string; selected: string; bar: BarState | null; mounts: number }[] }[] = [];
  const paragraph = find(objects, 'Diese Liste');
  const blue = find(objects, 'Hinweis');
  for (const [what, target] of [['word', paragraph], ['line', blue]] as const) {
    const run = { what, fill: target.fill, italic: what === 'word', steps: [] as any[] };
    runs.push(run);
    if (what === 'word') {
      // "Liste", the second word of the paragraph's first line.
      const p = await toScreen(page, target.bounds.left + 30, (target.bounds.top + target.bounds.bottom) / 2);
      // Into the paragraph, then a double click on the word (as in the user test).
      await mouseDblclick(page, { x: p.x - 15, y: p.y });
      await mouseDblclick(page, p);
    } else {
      await mouseClick(page, await pointOn(page, target, 0.3), { wait: 900 });
    }
    const record = async (name: string) => run.steps.push({ name, selected: await selectedText(page), bar: await barState(page), mounts: await barMounts(page) });
    await record('start');
    for (const name of ['Bold', 'Italic', 'Underline', 'Increase', 'Increase', 'Increase', 'Increase']) {
      if (!await clickBar(page, name)) { run.steps.push({ name: `${name} (no bar)`, selected: '', bar: null, mounts: await barMounts(page) }); break; }
      await record(name);
    }
    await snap(page, `${what}-end`);
    await deselect(page);
  }
  writeJson('a6-steps.json', runs);
  return runs;
}

test('A6 states: after B, I, U and four times larger the bar shows the text as it is (pressed buttons, size, colour)', { tag: TAG }, async ({ page }) => {
  const runs = await styleSequence(page);
  const wrong: string[] = [];
  for (const run of runs) {
    const start = run.steps[0];
    const size0 = Number(start.bar?.size);
    if (!(size0 > 0)) wrong.push(`${run.what} start: size field "${start.bar?.size}"`);
    let step: number | null = null;
    let increases = 0;
    // The buttons toggle: the italic paragraph starts with Italic pressed, and "I" takes it off.
    const want = { Bold: false, Italic: run.italic, Underline: false };
    for (const s of run.steps) {
      if (!s.bar) { wrong.push(`${run.what} ${s.name}: no bar`); continue; }
      if (s.name in want) (want as any)[s.name] = !(want as any)[s.name];
      for (const [name, on] of Object.entries(want)) {
        if (s.bar.pressed[name] !== on) wrong.push(`${run.what} after ${s.name}: ${name} ${s.bar.pressed[name] ? 'pressed' : 'not pressed'}`);
      }
      if (s.name === 'Increase') {
        increases += 1;
        const size = Number(s.bar.size);
        step ??= size - size0;
        if (!(step > 0) || Math.abs(size - (size0 + increases * step)) > 0.01) wrong.push(`${run.what} after Increase #${increases}: size "${s.bar.size}" (start ${size0}, first step ${step})`);
      }
      if (s.bar.swatch !== run.fill) wrong.push(`${run.what} after ${s.name}: colour field ${s.bar.swatch}, text ${run.fill}`);
    }
  }
  note('mismatches', wrong);
  expect(wrong, 'bar state that does not match the text').toEqual([]);
});

test('A6 form: the bar keeps its width, height and controls through B, I, U and four times larger', { tag: TAG }, async ({ page }) => {
  const runs = await styleSequence(page);
  const wrong: string[] = [];
  for (const run of runs) {
    const first = run.steps.find(s => s.bar)?.bar;
    if (!first) { wrong.push(`${run.what}: no bar at the start`); continue; }
    for (const s of run.steps) {
      if (!s.bar) { wrong.push(`${run.what} ${s.name}: no bar`); continue; }
      // Tolerance: 4 px in width, 2 px in height (a digit more in the size field may widen it by a few pixels).
      if (Math.abs(s.bar.rect[2] - first.rect[2]) > 4) wrong.push(`${run.what} after ${s.name}: width ${first.rect[2]} → ${s.bar.rect[2]}`);
      if (Math.abs(s.bar.rect[3] - first.rect[3]) > 2) wrong.push(`${run.what} after ${s.name}: height ${first.rect[3]} → ${s.bar.rect[3]}`);
      if (s.bar.labels.join('|') !== first.labels.join('|')) wrong.push(`${run.what} after ${s.name}: controls ${s.bar.labels.join(',')}`);
      const greyed = s.bar.disabled.filter(label => !first.disabled.includes(label));
      if (greyed.length) wrong.push(`${run.what} after ${s.name}: greyed ${greyed.join(',')}`);
    }
    const mounts = run.steps[run.steps.length - 1].mounts - run.steps[0].mounts;
    if (mounts) wrong.push(`${run.what}: bar mounted ${mounts}× anew`);
  }
  note('mismatches', wrong);
  expect(wrong, 'changes of the bar\'s form').toEqual([]);
});

/** The characters of page 1 as PDFium would save the document now (`mutool draw -F stext`): text, baseline, glyph box. */
async function savedChars(page: Page, name: string) {
  const b64 = await page.evaluate(async () => {
    const bytes = new Uint8Array((await (window as any).__fernworkPdfDebugRuntime.engine.export()).bytes);
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
  });
  const file = outFile(`${name}.pdf`);
  writeFileSync(file, Buffer.from(b64, 'base64'));
  const xml = stextXml(file);
  return [...xml.matchAll(/<char c="([^"]*)" quad="([^"]*)" x="([^"]*)" y="([^"]*)"/g)].map(m => {
    const q = m[2].split(' ').map(Number);
    return { c: m[1], x: Number(m[3]), baseline: Number(m[4]), top: Math.min(q[1], q[3]), bottom: Math.max(q[5], q[7]) };
  });
}

// Fix zeilen (28.11.): the paragraph lines of a Writer export are separate native lines. After a word of the first line
// was made larger, the converted line was placed from its frame's top, so its baseline sank by the size difference
// (9.5 → 13.5 pt: 4 pt) onto the next line. Now the line keeps its baseline and grows upwards.
test('A6 lines: four times larger on a word keeps its line\'s baseline; the line does not run into the next one (saved PDF)', { tag: TAG }, async ({ page }) => {
  await openEveryday(page, 'office-report');
  const paragraph = find(await nativeObjects(page), 'Diese Liste');
  const lineOf = (chars: Awaited<ReturnType<typeof savedChars>>, x: number, baseline: number) =>
    chars.filter(ch => Math.abs(ch.baseline - baseline) < 6 && ch.x >= x - 1 && ch.c.trim());
  const before = await savedChars(page, 'lines-0-before');
  const d = before.find(ch => ch.c === 'D' && Math.abs(ch.x - paragraph.bounds.left) < 2)!;
  const next = before.filter(ch => ch.baseline > d.baseline + 5 && ch.baseline < d.baseline + 16 && ch.c.trim());
  expect(d && next.length, 'the paragraph\'s first line and the line below it').toBeTruthy();
  const p = await toScreen(page, paragraph.bounds.left + 30, (paragraph.bounds.top + paragraph.bounds.bottom) / 2);
  await mouseDblclick(page, { x: p.x - 15, y: p.y });
  await mouseDblclick(page, p);
  for (let i = 0; i < 4; i += 1) expect(await clickBar(page, 'Increase'), `Increase #${i + 1}`).toBe(true);
  await snap(page, 'lines-1-editing');
  await deselect(page);
  await rendered(page, 'lines-2-page');
  const after = await savedChars(page, 'lines-2-after');
  const dAfter = after.find(ch => ch.c === 'D' && Math.abs(ch.x - d.x) < 2 && Math.abs(ch.baseline - d.baseline) < 6)!;
  const first = lineOf(after, d.x, dAfter?.baseline ?? d.baseline).filter(ch => ch.baseline < next[0].baseline - 3);
  const measured = { baselineBefore: d.baseline, baselineAfter: dAfter?.baseline, pitchBefore: next[0].baseline - d.baseline,
    pitchAfter: next[0].baseline - (dAfter?.baseline ?? Infinity), largest: Math.max(...first.map(ch => ch.bottom - ch.top)) };
  note('lines', measured);
  expect(measured.largest, 'a word of the first line is larger').toBeGreaterThan((d.bottom - d.top) * 1.3);
  expect(after.some(ch => Math.abs(ch.baseline - next[0].baseline) < 0.05 && Math.abs(ch.x - next[0].x) < 0.05), 'the next line stays').toBe(true);
  expect(Math.abs((dAfter?.baseline ?? Infinity) - d.baseline), 'the first line keeps its baseline (pt)').toBeLessThan(0.1);
  expect(measured.pitchAfter, 'the line pitch to the next line stays at least the original (pt)').toBeGreaterThanOrEqual(measured.pitchBefore - 0.1);
});

test('A12 keyboard: Shift+Home and Ctrl+B while writing make the line bold, no error notice', { tag: TAG }, async ({ page }) => {
  const recorder = await recordToasts(page);
  await openEveryday(page, 'office-everyday');
  const objects = await nativeObjects(page);
  const line = find(objects, 'Nächster Termin');
  const image = await rendered(page, '0-before');
  await mouseDblclick(page, await pointOn(page, line, 0.5));
  await page.keyboard.press('End');
  await page.keyboard.press('Shift+Home');
  await page.waitForTimeout(300);
  const marked = await selectedText(page);
  await page.keyboard.press('Control+b');
  await page.waitForTimeout(1200);
  await snap(page, '1-after-ctrl-b');
  const bar = await barState(page);
  await deselect(page);
  const after = await nativeObjects(page);
  const now = find(after, 'Nächster Termin');
  const imageAfter = await rendered(page, '2-after');
  const inkBefore = inkIn(image, line.bounds).dark;
  const inkAfter = inkIn(imageAfter, now.bounds).dark;
  note('result', { marked, barBold: bar?.pressed.Bold ?? null, inkBefore, inkAfter, toasts: recorder.toasts, errors: recorder.errors });
  const problems = recorder.toasts.filter(t => t.type === 'error' || /outside the document|error/i.test(t.text)).map(t => t.text);
  expect(problems, 'error notices').toEqual([]);
  expect(marked.trim().length, 'Shift+Home marked the line').toBeGreaterThan(10);
  expect(inkAfter, `the line is bold on the page (ink ${inkBefore} → ${inkAfter})`).toBeGreaterThan(inkBefore * 1.12);
  expect(changedOthers(objects, after, [line]), 'every other object of the page is unchanged').toEqual([]);
  const diff = pixelDiff(image, imageAfter, [line.bounds, now.bounds]);
  expect(diff.count, `no pixel outside the line changed (first at ${JSON.stringify(diff.first)})`).toBeLessThan(20);
});

/** The faces of the letters (whitespace runs left out) of the saved page's line that starts with `start` (mutool stext). */
async function letterFaces(page: Page, start: string) {
  const b64 = await page.evaluate(async () => {
    const engine = (window as any).__fernworkPdfDebugRuntime?.engine;
    const bytes = new Uint8Array((await engine.export()).bytes);
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
  });
  const file = outFile(`letters-${Date.now()}.pdf`);
  writeFileSync(file, Buffer.from(b64, 'base64'));
  const xml = stextXml(file);
  const names = new Set<string>();
  for (const line of xml.split('<line').slice(1)) {
    const body = line.split('</line>')[0];
    const runs = [...body.matchAll(/<font name="([^"]*)"([\s\S]*?)<\/font>/g)]
      .map(m => ({ name: m[1].replace(/^[A-Z]{6}\+/u, ''), text: [...m[2].matchAll(/ c="([^"]*)"/g)].map(c => c[1]).join('') }));
    if (!runs.map(r => r.text).join('').replace(/\s+/g, ' ').trim().startsWith(start)) continue;
    for (const r of runs) if (r.text.trim()) names.add(r.name);
  }
  return [...names];
}

// Umbau U3b (a), Rückmeldung 18.11.: Ctrl+B/I/U while typing with nothing marked press the bar's button, as the button
// does then (the whole text on a line; in a text frame the notice how it works). Before, the keys did nothing and said
// nothing (protocol P6: Ctrl+I at the end of an italic line left it italic, the bar showed Italic on).
test('U3b (a) Ctrl+I/B with the caret and nothing marked: the whole line on a line, the notice in a frame', { tag: TAG }, async ({ page }) => {
  const recorder = await recordToasts(page);
  await openEveryday(page, 'office-report');
  const runs: any = {};
  // An italic line: Ctrl+I at its end turns it upright.
  const italic = find(await nativeObjects(page), 'Diese Liste nennt');
  await mouseDblclick(page, await pointOn(page, italic, 0.5));
  await page.keyboard.press('End');
  await page.waitForTimeout(300);
  const revision = () => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
  const beforeItalic = await revision();
  await page.keyboard.press('Control+i');
  // The bar shows the line's style once the change has landed. A fixed 2 s was too short under load (cloud abfolge,
  // 7 workers, 27.11.: 2 of 11 runs read Italic on although the saved line was upright, those runs took 29-31 s
  // instead of 21-25 s): wait for the commit, then give the bar up to 10 s to follow. A bar that stays on stays red.
  await expect.poll(revision, { timeout: 20_000 }).toBeGreaterThan(beforeItalic);
  await expect.poll(async () => (await barState(page))?.pressed.Italic ?? null, { timeout: 10_000 })
    .toBe(false).catch(() => {});
  runs.italicBar = (await barState(page))?.pressed.Italic ?? null;
  await deselect(page);
  runs.italicFaces = await letterFaces(page, 'Diese Liste nennt');
  // A regular line: Ctrl+B with the caret makes it bold.
  const plain = find(await nativeObjects(page), 'Projektleitung');
  await mouseDblclick(page, await pointOn(page, plain, 0.5));
  await page.keyboard.press('End');
  await page.waitForTimeout(300);
  await page.keyboard.press('Control+b');
  await page.waitForTimeout(2000);
  await deselect(page);
  runs.boldFaces = await letterFaces(page, 'Projektleitung');
  // A frame (the line after Underline): Ctrl+B while typing says how it works; the typed text stays.
  const line = find(await nativeObjects(page), 'Stand: 1. November');
  await mouseClick(page, await pointOn(page, line, 0.5), { wait: 700 });
  runs.underlined = await clickBar(page, 'Underline', { wait: 1500 });
  await deselect(page);
  const frame = find(await nativeObjects(page), 'Stand: 1. November');
  await mouseDblclick(page, await pointOn(page, frame, 0.5));
  await page.keyboard.press('End');
  await page.keyboard.type(' Z');
  const from = Date.now();
  await page.keyboard.press('Control+b');
  await page.waitForTimeout(1200);
  runs.frameNotices = recorder.toasts.filter(t => t.at >= from).map(t => t.text);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(800);
  await deselect(page);
  runs.frameText = find(await nativeObjects(page), 'Stand: 1. November').text;
  runs.errors = recorder.toasts.filter(t => t.type === 'error').map(t => t.text);
  note('runs', runs);
  expect(runs.italicFaces.some((n: string) => /italic|oblique/i.test(n)), `Ctrl+I at the end turned the italic line upright: ${runs.italicFaces}`).toBe(false);
  expect(runs.italicBar, 'the bar shows Italic off').toBe(false);
  expect(runs.boldFaces.length && runs.boldFaces.every((n: string) => /bold/i.test(n)), `Ctrl+B with the caret made the line bold: ${runs.boldFaces}`).toBeTruthy();
  expect(runs.frameNotices.some((t: string) => /Bold does not work while typing in this text frame/.test(t)), `the frame says how Bold works: ${JSON.stringify(runs.frameNotices)}`).toBe(true);
  expect(runs.frameText.trim().endsWith('Z'), `the typed " Z" stays: "${runs.frameText}"`).toBe(true);
  expect(runs.errors, 'no error notice').toEqual([]);
});

test('A14 the mini toolbar moves at most 4 px and is not mounted again through select, double click, typing, Bold (sampled every 30 ms)', { tag: TAG }, async ({ page }) => {
  await openEveryday(page, 'office-everyday');
  const objects = await nativeObjects(page);
  const line = find(objects, 'Ort und Zeit');
  const p = await pointOn(page, line, 0.5);
  await startBarSampling(page);
  const marks: { step: string; t: number }[] = [];
  const mark = async (step: string) => marks.push({ step, t: await page.evaluate(() => Math.round(performance.now())) });
  await mark('select');
  await mouseClick(page, p, { wait: 900 });
  await mark('double click');
  await mouseDblclick(page, { x: p.x + 8, y: p.y }, { wait: 900 });
  await mark('type');
  await page.keyboard.type('X');
  await page.waitForTimeout(700);
  await mark('Bold');
  let bold = 'bar';
  if (!await clickBar(page, 'Bold', { wait: 900 })) { bold = 'Ctrl+B (no bar)'; await page.keyboard.press('Control+b'); await page.waitForTimeout(900); }
  await mark('end');
  const samples = await stopBarSampling(page);
  const stepAt = (t: number) => [...marks].reverse().find(m => m.t <= t)?.step ?? 'start';
  const firstIndex = samples.findIndex(s => s.rect);
  expect(firstIndex, 'the bar appears when the line is selected').toBeGreaterThanOrEqual(0);
  const first = samples[firstIndex];
  const after = samples.slice(firstIndex);
  const gone = after.filter(s => !s.rect);
  const moves = after.filter(s => s.rect).map(s => ({ t: s.t, step: stepAt(s.t), d: Math.max(Math.abs(s.rect![0] - first.rect![0]), Math.abs(s.rect![1] - first.rect![1])) }));
  const maxMove = Math.max(0, ...moves.map(m => m.d));
  const remounts = samples[samples.length - 1].mounts - first.mounts;
  const summary = { bold, first: first.rect, samples: samples.length, maxMovePx: maxMove,
    movedOver4: moves.filter(m => m.d > 4).length, movedSteps: [...new Set(moves.filter(m => m.d > 4).map(m => m.step))],
    goneSamples: gone.length, goneSteps: [...new Set(gone.map(s => stepAt(s.t)))], remounts };
  note('bar', summary);
  writeJson('a14-samples.json', { marks, samples });
  await deselect(page);
  expect(changedOthers(objects, await nativeObjects(page), [line]), 'every other object of the page is unchanged').toEqual([]);
  expect({ maxMoveOver4: maxMove > 4, goneSamples: gone.length, remounts }, JSON.stringify(summary))
    .toEqual({ maxMoveOver4: false, goneSamples: 0, remounts: 0 });
});

// Umbau U3a: a click that falls into the switch of the bar from the line's bar to the frame's bar. Underline makes the
// line a frame; while that runs the mouse presses Italic, and lets go the moment the bar has switched (its Italic button
// is another node, or the bar shows the line underlined). The click must reach the text (italic in the saved page) or
// give a notice; before U3a the bar's content was swapped under the pressed button and no handler ran.
test('A17b a click into the switch of the bar from line to frame: Italic pressed while Underline runs reaches the text', { tag: TAG }, async ({ page }) => {
  const recorder = await recordToasts(page);
  await openEveryday(page, 'office-everyday');
  const objects = await nativeObjects(page);
  const line = find(objects, 'Ort und Zeit');
  await mouseClick(page, await pointOn(page, line, 0.5), { wait: 900 });
  const bar = page.locator('.oo-pdf-mini-toolbar').filter({ visible: true }).first();
  const boxU = await bar.locator('[aria-label="Underline"]').first().boundingBox({ timeout: 3000 });
  const boxI = await bar.locator('[aria-label="Italic"]').first().boundingBox({ timeout: 3000 });
  expect(boxU && boxI, 'the line\'s bar shows Underline and Italic').toBeTruthy();
  const pu = { x: boxU!.x + boxU!.width / 2, y: boxU!.y + boxU!.height / 2 };
  const pi = { x: boxI!.x + boxI!.width / 2, y: boxI!.y + boxI!.height / 2 };
  // In the page: the Italic button under the point and when it becomes another node; the mouse events with their
  // target (connected or not); what lies under the point and the bar's form at the press.
  await page.evaluate(({ x, y }) => {
    const w = window as any;
    const t0 = performance.now();
    const at = () => Math.round(performance.now() - t0);
    const barOf = () => [...document.querySelectorAll('.oo-pdf-mini-toolbar')].find(e => e.getBoundingClientRect().width > 0) as HTMLElement | undefined;
    const italic = () => barOf()?.querySelector('[aria-label="Italic"]') || null;
    const form = () => { const b = barOf(); if (!b) return null; const r = b.getBoundingClientRect();
      // Since U3a the bar says which text it shows (data-text-variant); before, the frame's bar was the compact rich editor.
      const marked = (b.querySelector('[data-text-variant]') as HTMLElement | null)?.dataset.textVariant;
      return { variant: marked || (b.querySelector('.oo-rich-text-inspector.is-compact') ? 'frame' : b.querySelector('.oo-pdf-mini-legacy-text') ? 'line' : 'other'),
        rect: [r.left, r.top, r.width, r.height].map(Math.round), underlinePressed: b.querySelector('[aria-label="Underline"]')?.getAttribute('aria-pressed') === 'true' }; };
    const desc = (e: any) => !e ? null : { tag: e.tagName?.toLowerCase(), label: e.getAttribute?.('aria-label') || e.closest?.('[aria-label]')?.getAttribute('aria-label') || '',
      inBar: Boolean(e.closest?.('.oo-pdf-mini-toolbar')), connected: e.isConnected, sameAsAtStart: e === w.__u3aItalic0 || e.closest?.('[aria-label="Italic"]') === w.__u3aItalic0 };
    w.__u3aItalic0 = italic();
    w.__u3a = { events: [] as any[], switchedAt: null as number | null, switchedHow: '', downAt: null as number | null };
    new MutationObserver(() => {
      if (w.__u3a.switchedAt != null) return;
      const now = italic(), f = form();
      if (now !== w.__u3aItalic0) { w.__u3a.switchedAt = at(); w.__u3a.switchedHow = now ? 'Italic is another node' : 'no Italic in the bar'; }
      else if (f?.variant === 'frame') { w.__u3a.switchedAt = at(); w.__u3a.switchedHow = 'the bar shows the frame'; }
      else if (f?.underlinePressed) { w.__u3a.switchedAt = at(); w.__u3a.switchedHow = 'Underline shows pressed'; }
    }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-pressed', 'class', 'data-text-variant'] });
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
      window.addEventListener(type, (event: any) => {
        const entry: any = { type, t: at(), target: desc(event.target) };
        if (type === 'mousedown') {
          w.__u3a.downAt = performance.now();
          entry.under = desc(document.elementFromPoint(x, y));
          entry.bar = form();
          entry.trace = (w.__fernworkStyleTrace || []).slice(-3).map((s: any) => s.step);
        }
        if (type === 'mouseup') { entry.under = desc(document.elementFromPoint(x, y)); entry.bar = form(); }
        w.__u3a.events.push(entry);
      }, true);
    }
  }, pi);
  // Underline (no pause), then onto Italic and press while Underline runs.
  await mouseClick(page, pu, { wait: 0 });
  await page.mouse.move(pi.x, pi.y, { steps: 4 });
  const pressedAt = Date.now();
  await page.mouse.down();
  const switched = await page.waitForFunction(() => (window as any).__u3a.switchedAt != null, null, { timeout: 10_000, polling: 'raf' })
    .then(() => true, () => false);
  await page.mouse.up();
  await page.waitForTimeout(3000);
  await settle(page);
  const probe = await page.evaluate(() => {
    const w = window as any;
    const down = w.__u3a.downAt as number;
    const trace = (w.__fernworkStyleTrace || []) as any[];
    return { ...w.__u3a, downAt: undefined, trace: trace.map(s => ({ ...s, afterPress: down != null && s.at >= down })) };
  });
  const barEnd = await barState(page);
  await deselect(page);
  const faces = await faceOf(page, 'Ort und Zeit');
  // A handler for Italic ran after the press: the line's bar (click-font-style), the text's row (queued-action) or the
  // frame's bar (frame-toolbar-style).
  const italicSteps = probe.trace.filter((s: any) => s.afterPress && (
    (s.step === 'click-font-style' && s.trait === 'italic') ||
    (s.step === 'queued-action' && s.kind === 'fontStyle' && JSON.stringify(s.args || []).includes('italic')) ||
    (s.step === 'frame-toolbar-style' && /italic/i.test(JSON.stringify(s.action || '')))));
  const click = probe.events.find((e: any) => e.type === 'click');
  // A notice for this click: after the press and naming Italic (Underline brings its own lines about the face it
  // embeds, and another error says nothing about this click).
  const notices = recorder.toasts.filter(t => t.at >= pressedAt && /italic/i.test(t.text)).map(t => `${t.type}: ${t.text}`);
  const allNotices = recorder.toasts.map(t => `${t.type}: ${t.text}`);
  const result = { switched, switchedHow: probe.switchedHow, switchedAt: probe.switchedAt, events: probe.events,
    click: click ? click.target : null, italicSteps: italicSteps.length, faces, italic: italicFace(faces), underlined: barEnd?.pressed?.Underline, notices, allNotices };
  note('A17b', { ...result, events: probe.events.map((e: any) => `${e.t} ${e.type} ${JSON.stringify(e.target)}${e.bar ? ` bar=${JSON.stringify(e.bar)}` : ''}${e.under ? ` under=${JSON.stringify(e.under)}` : ''}`) });
  writeJson('a17b.json', { ...result, trace: probe.trace });
  expect(switched, 'the bar switched to the frame (or showed Underline) while Italic was held').toBe(true);
  // The press came before the switch (review N3): else the test would pass without hitting the case.
  const down = probe.events.find((e: any) => e.type === 'mousedown' && e.target?.label === 'Italic');
  expect(down && probe.switchedAt != null && down.t < probe.switchedAt, `Italic pressed (t=${down?.t}) before the switch (t=${probe.switchedAt})`).toBe(true);
  // Executed, or not executed with a notice; never lost without a word.
  const outcome = result.italic && italicSteps.length > 0 ? 'italic' : notices.length ? 'notice' : 'lost';
  expect(outcome, JSON.stringify(result)).not.toBe('lost');
  expect(recorder.errors, 'no page error').toEqual([]);
  expect(changedOthers(objects, await nativeObjects(page), [line]), 'every other object of the page is unchanged').toEqual([]);
});

// Umbau U3a, from the sessions (UMBAU "Abnahmepunkte für U3/U5"): the bar is there after Undo, and its size field does
// not keep a value that Escape threw away. (A click in Properties keeps the bar since S1 placed it clear of the next
// line: pdf-mini-toolbar-side.spec.ts.)
test('U3a the bar stays after Undo with the button and after Ctrl+Z', { tag: TAG }, async ({ page }) => {
  await openEveryday(page, 'office-everyday');
  const line = find(await nativeObjects(page), 'Teilnehmer');
  await mouseClick(page, await pointOn(page, line, 0.5), { wait: 900 });
  const steps: { name: string; bar: boolean }[] = [];
  const record = async (name: string) => { await settle(page); await page.waitForTimeout(400); steps.push({ name, bar: !!await barState(page) }); };
  await record('selected');
  await clickBar(page, 'Bold', { wait: 1500 });
  await record('Bold in the bar');
  await mouseClick(page, await centre(page, page.locator('.oo-pdf-shell button[aria-label="Undo"]').first()), { wait: 1500 });
  await record('Undo button');
  await clickBar(page, 'Italic', { wait: 1500 });
  await record('Italic in the bar');
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(1500);
  await record('Ctrl+Z');
  note('steps', steps);
  await snap(page, 'end');
  expect(steps.filter(s => !s.bar).map(s => s.name), 'steps without the mini toolbar').toEqual([]);
});

test('U3a the bar\'s size field after Escape: deselect, select again, it shows the text\'s size, not the discarded value', { tag: TAG }, async ({ page }) => {
  await openEveryday(page, 'office-everyday');
  const line = find(await nativeObjects(page), 'Teilnehmer');
  await mouseClick(page, await pointOn(page, line, 0.5), { wait: 900 });
  const size0 = (await barState(page))?.size;
  const field = page.locator('.oo-pdf-mini-toolbar').filter({ visible: true }).first().locator('input[aria-label="Size"]').first();
  await mouseClick(page, await centre(page, field), { wait: 200 });
  await page.keyboard.press('Control+a');
  await page.keyboard.type('20');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  const afterEscape = (await barState(page))?.size ?? null;
  await deselect(page);
  await mouseClick(page, await pointOn(page, line, 0.5), { wait: 900 });
  const again = (await barState(page))?.size;
  const now = find(await nativeObjects(page), 'Teilnehmer');
  note('size', { size0, afterEscape, again });
  expect({ again, unchanged: unchangedInOrSame(line, now) }, 'the bar shows the text\'s size again; the text is unchanged').toEqual({ again: size0, unchanged: true });
});
const unchangedInOrSame = (a: { bounds: unknown; text: string }, b: { bounds: unknown; text: string }) =>
  JSON.stringify(a.bounds) === JSON.stringify(b.bounds) && a.text === b.text;

// Umbau U3a, review N1: after the selection moves from text A to text B the bar must never show A's controls at B
// (for a moment they did: the bar stood at B while the Inspector still rendered A's controls into it, so a press there
// changed A). Every animation frame for 400 ms after the switch: a bar on screen shows B's size; and a press on Bold in
// the first frame with a bar on screen changes B or nothing, never A. By mouse and by keyboard (Tab).
async function watchBarAfterSwitch(page: Page, press: boolean, fromText: string) {
  await page.evaluate(({ press, fromText }) => {
    const w = window as any;
    const t0 = performance.now();
    const frames: { t: number; size: string; on: string }[] = [];
    w.__n1 = { frames, pressedAt: null as number | null, switchedAt: null as number | null };
    // Counted from the first frame in which the page's selection is no longer A: the window in which the bar may still
    // carry A's controls.
    const tick = () => {
      const t = Math.round(performance.now() - t0);
      const on = (document.querySelector('.oo-pdf-viewport .is-selected') as HTMLElement | null)?.dataset.sourceText || '';
      if (w.__n1.switchedAt == null && on && !on.startsWith(fromText)) w.__n1.switchedAt = t;
      if (w.__n1.switchedAt != null) {
        const bar = [...document.querySelectorAll('.oo-pdf-mini-toolbar')].find(b => {
          const r = b.getBoundingClientRect();
          return r.width > 0 && r.left > -1000 && getComputedStyle(b).visibility !== 'hidden';
        }) as HTMLElement | undefined;
        if (bar && bar.querySelector('.oo-pdf-mini-toolbar-body > *')) {
          const size = (bar.querySelector('input[aria-label="Size"], input[aria-label="Rich text size"]') as HTMLInputElement | null)?.value ?? '';
          frames.push({ t: t - w.__n1.switchedAt, size, on: on.slice(0, 20) });
          if (press && w.__n1.pressedAt == null) {
            const bold = bar.querySelector('[aria-label="Bold"]') as HTMLButtonElement | null;
            if (bold && !bold.disabled) { w.__n1.pressedAt = t - w.__n1.switchedAt; bold.click(); }
          }
        }
      }
      if (t < 3000 && (w.__n1.switchedAt == null || t - w.__n1.switchedAt < 400)) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, { press, fromText });
}
for (const how of ['mouse', 'Tab'] as const) {
  test(`N1 switching from text A to text B by ${how}: the bar never shows A's controls at B, a press there never changes A`, { tag: TAG }, async ({ page }) => {
    await openEveryday(page, 'office-everyday');
    const objects = await nativeObjects(page);
    const a = find(objects, 'Neubau Lagerhalle');
    const b = find(objects, 'Baubesprechung Nr. 7');
    const facesA = await faceOf(page, 'Neubau Lagerhalle');
    // B's size as the bar shows it once B is selected and settled.
    await mouseClick(page, await pointOn(page, b, 0.5), { wait: 900 });
    const sizeB = (await barState(page))?.size;
    await deselect(page);
    const results: unknown[] = [];
    for (const press of [false, true]) {
      await mouseClick(page, await pointOn(page, a, 0.5), { wait: 900 });
      const sizeA = (await barState(page))?.size;
      await watchBarAfterSwitch(page, press, 'Neubau Lagerhalle');
      if (how === 'mouse') await mouseClick(page, await pointOn(page, b, 0.5), { wait: 0 });
      else {
        for (let i = 0; i < 3; i += 1) {
          await page.keyboard.press('Tab');
          await page.waitForTimeout(150);
          if (await page.evaluate(() => (window as any).__n1.switchedAt != null)) break;
        }
      }
      await page.waitForTimeout(600);
      const probe = await page.evaluate(() => (window as any).__n1);
      const selectedNow = await page.evaluate(() => (document.querySelector('.oo-pdf-viewport .is-selected') as HTMLElement | null)?.dataset.sourceText || '');
      const sizeNow = (await barState(page))?.size;
      await page.waitForTimeout(2500);
      await settle(page);
      await deselect(page);
      const facesAAfter = await faceOf(page, 'Neubau Lagerhalle');
      // A's size in a bar that stands at an object of another size (frames before a press: after it B may change).
      const wrong = sizeNow === sizeA ? [] : probe.frames.filter((f: { size: string; t: number }) => f.size === sizeA &&
        (probe.pressedAt == null || f.t <= probe.pressedAt));
      results.push({ press, sizeA, sizeB, sizeNow, selectedNow: selectedNow.slice(0, 30), frames: probe.frames.length, wrongFrames: wrong.slice(0, 5),
        pressedAt: probe.pressedAt, facesA, facesAAfter });
      if (press) {
        // Put the page back if something changed (B bold or, the fault, A bold).
        while (await page.locator('.oo-pdf-shell button[aria-label="Undo"]').first().isEnabled().catch(() => false)) {
          await page.keyboard.press('Control+z');
          await settle(page);
        }
      }
    }
    note('N1', results);
    // Tab may select another object than B; the bar must still never show A's values in its place.
    for (const r of results as { press: boolean; wrongFrames: unknown[]; sizeA: string; sizeNow: string; facesA: string[]; facesAAfter: string[] }[]) {
      // (Tab may land on a line of A's size; then the size says nothing and the press decides.)
      if (r.sizeNow !== r.sizeA) expect(r.wrongFrames, `frames with A's size (${r.sizeA}) in the bar after the switch: ${JSON.stringify(r)}`).toEqual([]);
      if (r.press) expect(r.facesAAfter, `A unchanged by a press right after the switch: ${JSON.stringify(r)}`).toEqual(r.facesA);
    }
  });
}

// Umbau U3a, session fund A: B in the bar while typing must not cost typed text later. Office report, line "Hinweis":
// select, B in the bar; double click, End, type, B in the bar while typing (bold off); double click, End, type,
// Escape; double click, Home, "X", click beside. Every typed piece stays, no error notice, and after the Escape the
// bar's B shows what the line is.
test('Fund A: B in the bar while typing, then Escape, then typing again: nothing typed is lost, the bar shows the line\'s weight', { tag: TAG }, async ({ page }) => {
  const recorder = await recordToasts(page);
  await openEveryday(page, 'office-report');
  const at = async (fx: number) => pointOn(page, find(await nativeObjects(page), 'Hinweis'), fx);
  await mouseClick(page, await at(0.3), { wait: 700 });
  await clickBar(page, 'Bold', { wait: 1500 });
  const facesBold = await faceOf(page, 'Hinweis');
  await mouseDblclick(page, await at(0.3));
  await page.keyboard.press('End');
  await page.keyboard.type(' QQ');
  await page.waitForTimeout(300);
  const typingPressAt = Date.now();
  await page.evaluate(() => { (window as any).__fernworkStyleTrace = []; });
  const typingBold = await clickBar(page, 'Bold', { wait: 1500 });
  const typingRefusals = await page.evaluate(() => ((window as any).__fernworkStyleTrace || [])
    .filter((s: any) => s.step === 'typing-style-refused').map((s: any) => String(s.label)));
  await settle(page);
  const facesTypingB = await faceOf(page, 'Hinweis');
  // A line made bold stays a line (own-style-font.js, 2026-12-24): B while typing works in it. Before it was a frame, which refuses.
  const typingNotices = recorder.toasts.filter(t => t.at >= typingPressAt &&
    /^Bold does not work while typing in this text frame: press Escape, then Bold\./.test(t.text)).map(t => t.text);
  const typingOtherNotices = recorder.toasts.filter(t => t.at >= typingPressAt && !typingNotices.includes(t.text)).map(t => t.text);
  await mouseDblclick(page, await at(0.25));
  await page.keyboard.press('End');
  await page.keyboard.type(' ZZ');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(1200);
  await settle(page);
  const barAfterEscape = await barState(page);
  const facesAfterEscape = await faceOf(page, 'Hinweis');
  await snap(page, '1-after-escape');
  const xs = (s: string) => (s.match(/X/g) || []).length;
  const xBefore = xs((await nativeObjects(page)).map(o => o.text).join(' '));
  await mouseDblclick(page, await at(0.2));
  await page.keyboard.press('Home');
  await page.keyboard.type('X');
  await page.waitForTimeout(1000);
  await mouseClick(page, await toScreen(page, 300, 120), { wait: 1500 });
  await settle(page);
  await snap(page, '2-end');
  const all = (await nativeObjects(page)).map(o => o.text).join(' | ');
  const errors = recorder.toasts.filter(t => t.type === 'error').map(t => t.text);
  const result = { facesBold, typingBold, facesTypingB, typingNotices, typingOtherNotices, typingRefusals, barBoldAfterEscape: barAfterEscape?.pressed?.Bold, facesAfterEscape, xBefore, xAfter: xs(all), errors };
  note('fundA', result);
  expect(errors, `no error notice: ${JSON.stringify(result)}`).toEqual([]);
  expect(typingBold, 'the bar is there while typing and B could be pressed').toBe(true);
  // B pressed while typing takes the bold of the whole line off, without a refusal.
  const isBold = (names: string[]) => names.some(n => /bold|black|heavy|semibold/i.test(n));
  expect({ first: isBold(facesBold), stillBold: isBold(facesTypingB), refusal: typingNotices.length > 0, traced: typingRefusals.includes('Bold') },
    JSON.stringify(result)).toEqual({ first: true, stillBold: false, refusal: false, traced: false });
  expect({ QQ: all.includes('QQ'), ZZ: all.includes('ZZ'), X: xs(all) > xBefore },
    `every typed piece is on the page: ${all.slice(0, 400)}`).toEqual({ QQ: true, ZZ: true, X: true });
  expect(barAfterEscape?.pressed?.Bold, `the bar's B after Escape shows the line's weight (${facesAfterEscape.join(',')})`)
    .toBe(facesAfterEscape.some(n => /bold|black|heavy|semibold/i.test(n)));
});

// Umbau U3a, session fund B: after Undo/Redo the bar stands where a fresh click on the line puts it (it stayed 4-8 px
// lower, pinned to the bold frame's spot, and covered the next line).
test('Fund B: after B, Undo, deselect, Redo, Undo the bar stands where a fresh click on the title puts it', { tag: TAG }, async ({ page }) => {
  await openEveryday(page, 'office-report');
  const title = () => nativeObjects(page).then(o => find(o, 'MATERIAL- UND'));
  await mouseClick(page, await pointOn(page, await title(), 0.5), { wait: 900 });
  const fresh0 = (await barState(page))?.rect;
  await clickBar(page, 'Bold', { wait: 1500 });
  const tops: Record<string, unknown> = { fresh0 };
  // As in the session: Undo, then nothing selected (Escape, a click beside), Redo brings the bold title with a fresh
  // bar, Undo makes it the plain line again.
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(1200);
  await settle(page);
  await page.keyboard.press('Escape');
  await mouseClick(page, await toScreen(page, 300, 120), { wait: 900 });
  for (const key of ['Control+y', 'Control+z']) {
    await page.keyboard.press(key);
    await page.waitForTimeout(1200);
    await settle(page);
    tops[key + Object.keys(tops).length] = (await barState(page))?.rect ?? null;
  }
  const afterUndo = (await barState(page))?.rect ?? null;
  await deselect(page);
  await mouseClick(page, await pointOn(page, await title(), 0.5), { wait: 900 });
  const fresh = (await barState(page))?.rect ?? null;
  note('fundB', { ...tops, afterUndo, fresh });
  expect(afterUndo && fresh && Math.abs(afterUndo[1] - fresh[1]) <= 1, `the bar after Undo (${JSON.stringify(afterUndo)}) where a fresh click puts it (${JSON.stringify(fresh)})`).toBe(true);
});

// Review H1: Italic off (an italic line) and Bold off (the bold heading, a line) pressed while typing: it acts, or a
// line naming the style says why not; nothing typed is lost.
for (const [line, label] of [['Neubau Lagerhalle', 'Italic'], ['Baubesprechung Nr. 7', 'Bold']] as const) {
  test(`H1 ${label} off while typing on a line: it acts, nothing is said against it, nothing typed is lost`, { tag: TAG }, async ({ page }) => {
    const recorder = await recordToasts(page);
    await openEveryday(page, 'office-everyday');
    const at = async (fx: number) => pointOn(page, find(await nativeObjects(page), line), fx);
    const facesBefore = await faceOf(page, line);
    await mouseClick(page, await at(0.3), { wait: 700 });
    await mouseDblclick(page, await at(0.3));
    await page.keyboard.press('End');
    await page.keyboard.type(' QQ');
    await page.waitForTimeout(300);
    const pressAt = Date.now();
    await page.evaluate(() => { (window as any).__fernworkStyleTrace = []; });
    const pressed = await clickBar(page, label, { wait: 1500 });
    await settle(page);
    const faces = await faceOf(page, line);
    const refusals = await page.evaluate(() => ((window as any).__fernworkStyleTrace || [])
      .filter((s: any) => s.step === 'typing-style-refused').map((s: any) => String(s.label)));
    // Review K-a: on a line the style acts and nothing is said against it (no error or warning, no line naming it).
    const notices = recorder.toasts.filter(t => t.at >= pressAt && (t.type === 'error' || t.type === 'warning' ||
      new RegExp(label, 'i').test(t.text))).map(t => `${t.type}: ${t.text}`);
    await mouseClick(page, await toScreen(page, 300, 120), { wait: 1500 });
    await settle(page);
    const all = (await nativeObjects(page)).map(o => o.text).join(' | ');
    const errors = recorder.toasts.filter(t => t.type === 'error').map(t => t.text);
    const result = { line, facesBefore, pressed, faces, notices, refusals, errors };
    note('h1', result);
    const has = (names: string[]) => names.some(n => (label === 'Bold' ? /bold|black|heavy|semibold/i : /italic|oblique/i).test(n));
    expect({ before: has(facesBefore), pressed, off: !has(faces), notices, refusals, QQ: all.includes('QQ'), errors },
      JSON.stringify(result)).toEqual({ before: true, pressed: true, off: true, notices: [], refusals: [], QQ: true, errors: [] });
  });
}

// Review K1: B on and I on while typing (a plain line), then Escape, typing again, a click beside: nothing typed is
// lost, no error, the face changed. The Undo steps are counted (noted).
for (const label of ['Bold', 'Italic'] as const) {
  test(`K1 ${label} on while typing, then Escape and typing again: nothing lost, the face changed`, { tag: TAG }, async ({ page }) => {
    const recorder = await recordToasts(page);
    await openEveryday(page, 'office-report');
    const at = async (fx: number) => pointOn(page, find(await nativeObjects(page), 'Hinweis'), fx);
    const facesBefore = await faceOf(page, 'Hinweis');
    await mouseClick(page, await at(0.3), { wait: 700 });
    await mouseDblclick(page, await at(0.3));
    await page.keyboard.press('End');
    await page.keyboard.type(' QQ');
    await page.waitForTimeout(300);
    const pressed = await clickBar(page, label, { wait: 1500 });
    await settle(page);
    const facesPressed = await faceOf(page, 'Hinweis');
    await mouseDblclick(page, await at(0.25));
    await page.keyboard.press('End');
    await page.keyboard.type(' ZZ');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(1200);
    await settle(page);
    const xs = (s: string) => (s.match(/X/g) || []).length;
    const xBefore = xs((await nativeObjects(page)).map(o => o.text).join(' '));
    await mouseDblclick(page, await at(0.2));
    await page.keyboard.press('Home');
    await page.keyboard.type('X');
    await page.waitForTimeout(1000);
    await mouseClick(page, await toScreen(page, 300, 120), { wait: 1500 });
    await settle(page);
    await snap(page, `k1-${label}`);
    const all = (await nativeObjects(page)).map(o => o.text).join(' | ');
    const facesEnd = await faceOf(page, 'Hinweis');
    const errors = recorder.toasts.filter(t => t.type === 'error').map(t => t.text);
    let undos = 0;
    while (undos < 12 && await page.locator('.oo-pdf-shell button[aria-label="Undo"]').first().isEnabled().catch(() => false)) {
      await page.keyboard.press('Control+z');
      await settle(page);
      undos += 1;
    }
    const result = { label, pressed, facesBefore, facesPressed, facesEnd, errors, undos, xBefore, xAfter: xs(all) };
    note('k1', result);
    const has = (names: string[]) => names.some(n => (label === 'Bold' ? /bold|black|heavy|semibold/i : /italic|oblique/i).test(n));
    expect({ pressed, errors, before: has(facesBefore), changed: has(facesPressed), QQ: all.includes('QQ'), ZZ: all.includes('ZZ'), X: xs(all) > xBefore },
      JSON.stringify(result)).toEqual({ pressed: true, errors: [], before: false, changed: true, QQ: true, ZZ: true, X: true });
  });
}

// Umbau U3a, session fund C: Bold from the bar on a table cell ("Age", tables.pdf) keeps it on one line, as the
// shipped line bar did (it broke into "Ag" / "e" in a 22 px frame, the "e" over the "30" below).
test('Fund C: Bold from the bar on the table cell "Age" keeps it on one line and leaves the cell below alone', { tag: TAG }, async ({ page }) => {
  const recorder = await recordToasts(page);
  await openEveryday(page, path.resolve('test/fixtures/tables.pdf'));
  const objects = await nativeObjects(page);
  const age = find(objects, 'Age');
  const below = objects.find(o => o.text.trim() === '30');
  await mouseClick(page, await pointOn(page, age, 0.5), { wait: 900 });
  const clicked = await clickBar(page, 'Bold', { wait: 1500 });
  await mouseClick(page, await toScreen(page, 300, 120), { wait: 1500 });
  await settle(page);
  await snap(page, 'age-bold');
  const after = await nativeObjects(page);
  const now = find(after, 'Age');
  const faces = await faceOf(page, 'Age');
  // Review S-2: the saved page's text lines (mutool stext): "Age" is one line, not "Ag" over "e".
  const lines = await stextLines(page);
  const ageLines = lines.filter(l => ['Age', 'Ag', 'e'].includes(l));
  const h = (o: typeof age) => o.bounds.top - o.bounds.bottom;
  const result = { clicked, ageLines, before: age.bounds, after: now.bounds, text: now.text, faces, below: below?.bounds,
    others: changedOthers(objects, after, [age]), errors: recorder.toasts.filter(t => t.type === 'error').map(t => t.text) };
  note('fundC', result);
  expect({ clicked, ageLines, bold: faces.some(n => /bold/i.test(n)), oneLine: h(now) <= h(age) * 1.3, others: result.others, errors: result.errors },
    JSON.stringify(result)).toEqual({ clicked: true, ageLines: ['Age'], bold: true, oneLine: true, others: [], errors: [] });
});

/** The text lines of the saved first page (mutool stext), trimmed. */
async function stextLines(page: Page) {
  const b64 = await page.evaluate(async () => {
    const engine = (window as any).__fernworkPdfDebugRuntime?.engine;
    const bytes = new Uint8Array((await engine.export()).bytes);
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
  });
  const file = test.info().outputPath(`lines-${Date.now()}.pdf`);
  writeFileSync(file, Buffer.from(b64, 'base64'));
  const xml = stextXml(file);
  return xml.split('<line').slice(1).map(line => [...line.split('</line>')[0].matchAll(/ c="([^"]*)"/g)]
    .map(m => m[1].replace(/&amp;/g, '&').replace(/&quot;/g, '"')).join('').trim());
}
