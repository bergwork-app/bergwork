// The first click on a dense page before its objects are inspected (XC-6, PDF-P3). dense plan A's map (page 2,
// 43 518 objects) took one worker request of about 5 s to inspect; a click on it in that time waited for the whole page
// (STATUS w11-select: selection 4.6 s after the click), and since XC-1 a click right after an Undo on that page waits
// for its new inspection too, and an edit on another page waited behind the map in the edit worker. PDF-XChange
// selects at once. The worker now answers the objects under the click first, between portions of the page's
// inspection, and lets an edit go ahead of the rest.
//
// Timed in the page: from the press (pointerdown) to the first frame whose editor state holds the selection.
// Budget 0.5 s (a click that selects must feel like a response, RAIL's 0.1-0.5 s for a non-drag action); held to the
// guard below and a miss of the budget reported, because it moves with the machine's load like the other time budgets.
// What remains of a first click on the fresh map is its PDF.js text rows (getTextContent, 0.6-1.6 s under load): a
// press near text waits for them (TODO PDF-P3, Bauplan 1).
// The selection must be the one the same click makes on the inspected page (no partial answer may pick another object).
import { test, expect, Page } from '@playwright/test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { FIXTURES, MISSING_PRIVATE_PDF } from './util';
import { gotoEditor, openPdf, DENSE_PLAN_A, editorState, appendReport, busyNotices } from './support/editor';
import { tempo } from '../support/tempo';

test.use({ trace: 'off', video: 'off' });

const FIRST_CLICK_BUDGET_MS = 500;
const FIRST_CLICK_GUARD_MS = 3_000;
// An edit in the seconds after opening, until its commit is done (a Delete on a small page: no page content to write).
const EDIT_BUDGET_MS = 1_000;
const EDIT_GUARD_MS = 3_000;
// Fractions of page 2's sheet at 100 %: a text line of the map and a path beside it.
const TEXT_AT: [number, number] = [0.3734, 0.4998];
// U1c: the path point used to be [0.4366, 0.3604]; it lies inside the glyph box of a digit of a label slanted by 34°
// (PDF.js measured that label as words whose boxes left the point free; the PDFium line covers it, and there the text
// is the right answer). Now a point on a map line (stroke 3 pt) under which no other object lies, 6 pt clear of text.
const PATH_AT: [number, number] = [0.2489, 0.2848];
// An object of page 1 (as in pdf-time-budgets' dense plan A opening).
const PAGE1_AT: [number, number] = [0.227, 0.23];

const fmt = (ms: number) => Number.isFinite(ms) ? `${(ms / 1000).toFixed(2)} s` : 'never (timed out)';

async function workerQuiet(page: Page, timeout = 90_000) {
  await expect.poll(() => page.evaluate(() => {
    const entries = (globalThis as any).__fernworkDebugLog?.entries || [];
    const last = [...entries].reverse().find((entry: any) => entry.event === 'engine.response');
    return !last || Date.now() - last.t > 800;
  }), { timeout, intervals: [200] }).toBe(true);
}

async function selectTool(page: Page) {
  const main = page.locator('.oo-pdf-tool-group-select > .oo-pdf-split-main');
  if (await main.getAttribute('aria-pressed') !== 'true') await main.click();
}

async function pointOnPage2(page: Page, at: [number, number]) {
  const box = (await page.locator('.oo-pdf-sheet[data-page-index="1"]').boundingBox())!;
  const view = (await page.locator('.oo-pdf-viewport').boundingBox())!;
  const point = { x: box.x + box.width * at[0], y: box.y + box.height * at[1] };
  expect(point.x > view.x && point.x < view.x + view.width && point.y > view.y && point.y < view.y + view.height,
    `click point ${JSON.stringify(point)} inside the viewport ${JSON.stringify(view)}`).toBe(true);
  return point;
}

/** Diagnostics in the log: the worker's answers from `since` on (type, time, inspected objects) and the deferred press. */
async function answersSince(page: Page, since: number) {
  return page.evaluate(t => ((globalThis as any).__fernworkDebugLog?.entries || [])
    .filter((entry: any) => entry.t >= t && ((entry.event === 'engine.response' && !/render/i.test(String(entry.data?.type))) ||
      entry.event === 'pdf.deferred-press' || entry.event === 'pdf.history-focus'))
    .map((entry: any) => `+${entry.t - t} ms ${entry.event === 'pdf.history-focus' ? `history-focus ${JSON.stringify(entry.data)}` : entry.event === 'pdf.deferred-press' ? `press ${JSON.stringify(entry.data)}`
      : `${entry.data?.type} ${entry.data?.ms} ms ${JSON.stringify(entry.data?.inspectionStats || '')}`}`), since);
}

/** Press to the first frame whose editor state holds a selection (measured in the page), and that selection. */
async function timeClick(page: Page, at: [number, number], limit = 60_000) {
  // Nothing selected before (an Undo may select what it restored).
  const escapedAt = await page.evaluate(() => Date.now());
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await editorState(page)).selection, { timeout: 10_000 }).toBeNull().catch(async error => {
    // What selected after the Escape (an Undo's late focus of what came back, kartenklick 30.11.).
    console.log(`Escape left a selection: ${(await answersSince(page, escapedAt - 5_000)).join(' | ')}`);
    throw error;
  });
  const point = await pointOnPage2(page, at);
  await page.evaluate(() => {
    const w = window as any;
    const probe = w.__firstClick = { down: 0, selected: 0, mapInspected: null as boolean | null, replayed: 0,
      lastFrame: 0, maxFrameGap: 0 };
    window.addEventListener('pointerdown', () => { if (!probe.down) probe.down = performance.now(); }, { capture: true, once: true });
    // The press replayed by the page (a dispatched event) and the longest time without a frame after the press: a
    // selection a while after the replay is the page's doing only if frames ran in between (erstklick 01.12.).
    const replayed = (event: PointerEvent) => {
      if (event.isTrusted || probe.replayed) return;
      probe.replayed = performance.now();
      window.removeEventListener('pointerdown', replayed, true);
    };
    window.addEventListener('pointerdown', replayed, true);
    const tick = (now: number) => {
      if (probe.down) {
        if (probe.lastFrame) probe.maxFrameGap = Math.max(probe.maxFrameGap, now - probe.lastFrame);
        probe.lastFrame = now;
      }
      if (probe.down && w.__fernworkDebugLog?.snapshot?.()?.pdf?.selection) {
        probe.selected = now;
        // Whether the map's whole inspection was published when the click selected (erstklick 01.12.).
        const pages = w.__fernworkPdfInspectionSummary?.pages;
        probe.mapInspected = Array.isArray(pages) ? pages.some((entry: any) => entry.pageIndex === 1) : null;
        return;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  const since = await page.evaluate(() => Date.now());
  await page.mouse.click(point.x, point.y);
  await page.waitForFunction(() => (window as any).__firstClick.selected > 0, undefined, { timeout: limit }).catch(() => {});
  console.log(`click at ${at.join(',')}: ${(await answersSince(page, since)).join(' | ')}`);
  const { ms, mapInspected, frames } = await page.evaluate(() => {
    const probe = (window as any).__firstClick;
    return { ms: probe.selected ? probe.selected - probe.down : Infinity, mapInspected: probe.mapInspected,
      frames: `replayed ${probe.replayed ? `+${Math.round(probe.replayed - probe.down)} ms` : 'never'}, selected ` +
        `${probe.selected && probe.replayed ? `${Math.round(probe.selected - probe.replayed)} ms after it` : '-'}, ` +
        `longest frame gap ${Math.round(probe.maxFrameGap)} ms` };
  });
  console.log(`click at ${at.join(',')} frames: ${frames}`);
  return { ms, point, mapInspected, since, frames, selection: (await editorState(page)).selection };
}

const selectedKey = (selection: any) => selection ? `${selection.type}:${selection.sourceId ?? selection.id ?? ''}` : 'nothing';

async function selectedType(page: Page) {
  return page.locator('.oo-pdf-sheet[data-page-index="1"] .oo-pdf-native-object.is-selected').first()
    .getAttribute('data-object-type', { timeout: 2_000 }).catch(() => null);
}

/** The same click once the page is inspected and the worker is quiet: what the early click must have selected. */
async function referenceSelection(page: Page, point: { x: number; y: number }) {
  await page.keyboard.press('Escape');
  await workerQuiet(page);
  const since = await page.evaluate(() => Date.now());
  await page.mouse.click(point.x, point.y);
  await expect.poll(async () => (await editorState(page)).selection, { timeout: 30_000 }).not.toBeNull().catch(async error => {
    // What the reference click met (it selected nothing within 30 s in 2 of 12 runs on 28.11.).
    const at = await page.evaluate(({ x, y }) => ({
      stack: document.elementsFromPoint(x, y).slice(0, 6).map(node => `${node.tagName}.${String((node as any).className?.baseVal ?? (node as any).className).slice(0, 50)}`),
      active: `${document.activeElement?.tagName}.${String((document.activeElement as any)?.className).slice(0, 50)}`,
      log: ((globalThis as any).__fernworkDebugLog?.entries || []).slice(-40).map((entry: any) => `${entry.event} ${JSON.stringify(entry.data ?? '').slice(0, 160)}`),
    }), point);
    console.log(`reference click at ${JSON.stringify(point)} selected nothing: ${(await answersSince(page, since)).join(' | ')}; stack ${at.stack.join(' > ')}; active ${at.active}\n  ${at.log.join('\n  ')}`);
    throw error;
  });
  console.log(`reference click: ${(await answersSince(page, since)).join(' | ')}`);
  const selection = (await editorState(page)).selection;
  const type = selection?.type === 'nativeObject' ? await selectedType(page) : selection?.type;
  await page.keyboard.press('Escape');
  return { selection, type };
}

async function openOnPage2(page: Page) {
  await gotoEditor(page);
  await openPdf(page, DENSE_PLAN_A, { timeout: 120_000 });
  const field = page.getByLabel('Page number', { exact: true }).first();
  await field.fill('2');
  await field.press('Enter');
  await expect.poll(async () => (await editorState(page)).pageIndex).toBe(1);
  await selectTool(page);
  // The map is drawn (a user clicks what they see), its objects need not be inspected yet.
  await expect.poll(() => page.locator('.oo-pdf-sheet[data-page-index="1"]').evaluate(sheet =>
    [...sheet.querySelectorAll('canvas')].some(canvas => (canvas as HTMLCanvasElement).width > 0)), { timeout: 60_000 }).toBe(true);
}

function report(lines: string[], times: number[]) {
  const line = `dense-plan-a page 2, first click: ${lines.join('; ')} (budget ${fmt(FIRST_CLICK_BUDGET_MS)}, guard ${fmt(FIRST_CLICK_GUARD_MS)}; before XC-6: 4.4 s fresh)`;
  appendReport('time-budgets', line);
  void test.info().attach('times.txt', { body: line, contentType: 'text/plain' });
  if (times.some(ms => ms > FIRST_CLICK_BUDGET_MS)) test.info().annotations.push({ type: 'over budget', description: `PDF-P3: ${line}` });
  return line;
}

test.describe('first click on a dense page (XC-6)', () => {
  test.beforeEach(() => { test.skip(!existsSync(DENSE_PLAN_A), MISSING_PRIVATE_PDF); });

  for (const [kind, at] of [['text', TEXT_AT], ['path', PATH_AT]] as const) {
    test(`dense plan A: a click on ${kind} of the map right after opening selects within the guard`, { tag: '@private-slow' }, async ({ page }) => {
      test.setTimeout(300_000);
      const messung = tempo.start();
      await openOnPage2(page);
      const early = await timeClick(page, at);
      const reference = await referenceSelection(page, early.point);
      const line = report([`${kind} selected after ${fmt(early.ms)} (${selectedKey(early.selection)}, map inspected at the selection: ${early.mapInspected}, reference ${selectedKey(reference.selection)} ${reference.type})`], [early.ms]);
      console.log(line);
      expect(reference.type, line).toBe(kind);
      expect(selectedKey(early.selection), line).toBe(selectedKey(reference.selection));
      messung.unter(line, early.ms, FIRST_CLICK_GUARD_MS);
    });
  }

  // While the map is inspected (its inspection starts with the document), an edit on page 1 goes ahead of the rest of
  // it; before, the edit's checkpoint and transaction waited behind the whole map in the edit worker.
  test('dense plan A: an edit on page 1 while the map is inspected is done within the guard', { tag: '@private-slow' }, async ({ page }) => {
    test.setTimeout(300_000);
    const messung = tempo.start();
    await gotoEditor(page);
    await openPdf(page, DENSE_PLAN_A, { timeout: 120_000 });
    await selectTool(page);
    await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfInspectionSummary?.pages?.some((entry: any) => entry.pageIndex === 0)),
      { timeout: 60_000, intervals: [25] }).toBe(true);
    const box = (await page.locator('.oo-pdf-sheet[data-page-index="0"]').boundingBox())!;
    await page.mouse.click(box.x + box.width * PAGE1_AT[0], box.y + box.height * PAGE1_AT[1]);
    await expect.poll(async () => (await editorState(page)).selection, { timeout: 30_000, intervals: [25] }).not.toBeNull();
    const mapInspected = await page.evaluate(() => Boolean((window as any).__fernworkPdfInspectionSummary?.pages?.some((entry: any) => entry.pageIndex === 1)));
    const past = Number((await editorState(page)).history?.past ?? 0);
    const started = Date.now();
    await page.keyboard.press('Delete');
    await expect.poll(async () => Number((await editorState(page)).history?.past ?? 0), { timeout: 60_000, intervals: [25] }).toBeGreaterThan(past);
    // Done: written by the worker (no "Applying change" notice) and the editor usable again.
    await expect.poll(async () => (await busyNotices(page)).length === 0 &&
      page.locator('.oo-pdf-tool-group-select > .oo-pdf-split-main').isEnabled(), { timeout: 120_000, intervals: [25] }).toBe(true);
    const done = Date.now() - started;
    const line = `dense-plan-a page 1: Delete done ${fmt(done)} after the key${mapInspected ? ' (the map was already inspected)' : ' while the map was inspected'} (budget ${fmt(EDIT_BUDGET_MS)}, guard ${fmt(EDIT_GUARD_MS)})`;
    appendReport('time-budgets', line);
    await test.info().attach('times.txt', { body: line, contentType: 'text/plain' });
    if (done > EDIT_BUDGET_MS) test.info().annotations.push({ type: 'over budget', description: `PDF-P3: ${line}` });
    messung.unter(line, done, EDIT_GUARD_MS);
  });

  // XC-6 rest: an object picked by the first click (from the objects under it) is deleted or moved at once; before, the
  // commit paths resolved its Stable ID from the page's whole inspection only and waited for it (seconds on the map).
  // The Undo afterwards brings back the same object, so no other object was edited.
  for (const action of ['Delete', 'move'] as const) {
    test(`dense plan A: ${action === 'Delete' ? 'Delete' : 'a move'} right after the first click on a path of the map is done within the guard`, { tag: '@private-slow' }, async ({ page }) => {
      test.setTimeout(300_000);
      const messung = tempo.start();
      await openOnPage2(page);
      const opened = Date.now();
      const early = await timeClick(page, PATH_AT);
      expect(early.selection, 'the first click selects').not.toBeNull();
      const mapInspected = () => page.evaluate(() => Boolean((window as any).__fernworkPdfInspectionSummary?.pages?.some((entry: any) => entry.pageIndex === 1)));
      const inspectedBefore = await mapInspected();
      const past = Number((await editorState(page)).history?.past ?? 0);
      const selectedBox = await page.locator('.oo-pdf-sheet[data-page-index="1"] .oo-pdf-native-object.is-selected').first().boundingBox();
      const delta = { x: 36, y: 28 };
      const started = Date.now();
      if (action === 'Delete') {
        await page.keyboard.press('Delete');
      } else {
        await page.mouse.move(early.point.x, early.point.y);
        await page.mouse.down();
        for (let step = 1; step <= 6; step += 1) {
          await page.mouse.move(early.point.x + delta.x * step / 6, early.point.y + delta.y * step / 6);
        }
        await page.mouse.up();
      }
      await expect.poll(async () => Number((await editorState(page)).history?.past ?? 0), { timeout: 60_000, intervals: [25] }).toBeGreaterThan(past);
      await expect.poll(async () => (await busyNotices(page)).length === 0 &&
        page.locator('.oo-pdf-tool-group-select > .oo-pdf-split-main').isEnabled(), { timeout: 120_000, intervals: [25] }).toBe(true);
      const done = Date.now() - started;
      const usable = Date.now() - opened;
      // Diagnostics in the log: the worker's answers from the edit on (type, time).
      console.log(`${action}: ${(await page.evaluate(t => ((globalThis as any).__fernworkDebugLog?.entries || [])
        .filter((entry: any) => entry.t >= t && entry.event === 'engine.response' && !/render/i.test(String(entry.data?.type)))
        .map((entry: any) => `+${entry.t - t} ms ${entry.data?.type} ${entry.data?.ms} ms${entry.data?.workerTiming ? ` ${JSON.stringify(entry.data.workerTiming)}` : ''}`), started)).join(' | ')}`);
      const inspectedDuring = !inspectedBefore && !await mapInspected();
      const line = `dense-plan-a page 2: ${action} of the first-clicked path done ${fmt(done)} after the ${action === 'Delete' ? 'key' : 'release'}, ${fmt(usable)} after the map was drawn${inspectedBefore ? ' (the map was already inspected)' : inspectedDuring ? ' (the map still inspected)' : ''} (budget ${fmt(EDIT_BUDGET_MS)}, guard ${fmt(EDIT_GUARD_MS)})`;
      appendReport('time-budgets', line);
      await test.info().attach('times.txt', { body: line, contentType: 'text/plain' });
      if (done > EDIT_BUDGET_MS) test.info().annotations.push({ type: 'over budget', description: `PDF-P3: ${line}` });
      // The edited object is the one the click picked.
      await workerQuiet(page);
      if (action === 'move') {
        const moved = await page.locator('.oo-pdf-sheet[data-page-index="1"] .oo-pdf-native-object.is-selected').first().boundingBox();
        expect(selectedBox && moved, `${line}: the moved path stays selected`).toBeTruthy();
        expect(Math.abs(moved!.x - selectedBox!.x - delta.x), `${line}: moved by the drag`).toBeLessThan(4);
        expect(Math.abs(moved!.y - selectedBox!.y - delta.y), `${line}: moved by the drag`).toBeLessThan(4);
      }
      await page.keyboard.press('Escape');
      await page.keyboard.press('Control+z');
      await expect.poll(async () => Number((await editorState(page)).history?.past ?? 0), { timeout: 60_000 }).toBe(past);
      const reference = await referenceSelection(page, early.point);
      expect(reference.type, line).toBe('path');
      expect(selectedKey(reference.selection), `${line}: the Undo restores the clicked path`).toBe(selectedKey(early.selection));
      messung.unter(line, done, EDIT_GUARD_MS);
    });
  }

  test('dense plan A: a click on the map right after an Undo there selects within the guard', { tag: '@private-slow' }, async ({ page }) => {
    test.setTimeout(400_000);
    await openOnPage2(page);
    // The Undo on an inspected map (its line list there): a quiet worker is no proof, the map's first inspection sends
    // nothing for seconds. A click on the text of a map not inspected yet waits for its line list (PDF-P3, the test
    // 'a click on text of the map right after opening'), after an Undo as well.
    await expect.poll(() => mapInspected(page), { timeout: 90_000, message: 'the map is inspected' }).toBe(true);
    await workerQuiet(page);
    const messung = tempo.start();
    const lines: string[] = [];
    const times: number[] = [];
    const checks: Array<() => void> = [];
    for (const [kind, at] of [['text', TEXT_AT], ['path', PATH_AT]] as const) {
      // An edit on the map (the path deleted) and its Undo: the page is inspected again after the step.
      const pathPoint = await pointOnPage2(page, PATH_AT);
      await page.mouse.click(pathPoint.x, pathPoint.y);
      await expect.poll(async () => (await editorState(page)).selection, { timeout: 30_000 }).not.toBeNull();
      const past = Number((await editorState(page)).history?.past ?? 0);
      await page.keyboard.press('Delete');
      await expect.poll(async () => Number((await editorState(page)).history?.past ?? 0), { timeout: 60_000 }).toBeGreaterThan(past);
      await page.keyboard.press('Escape');
      await workerQuiet(page);
      const undoAt = await page.evaluate(() => Date.now());
      await page.keyboard.press('Control+z');
      await expect.poll(async () => Number((await editorState(page)).history?.past ?? 0), { timeout: 60_000 }).toBe(past);
      console.log(`undo (${kind}) step back after ${await page.evaluate(t => Date.now() - t, undoAt)} ms: ${(await answersSince(page, undoAt)).join(' | ')}`);
      const early = await timeClick(page, at);
      const reference = await referenceSelection(page, early.point);
      lines.push(`${kind} after Undo selected after ${fmt(early.ms)} (${selectedKey(early.selection)}, reference ${selectedKey(reference.selection)} ${reference.type})`);
      times.push(early.ms);
      checks.push(() => {
        expect(reference.type, lines.join('; ')).toBe(kind);
        expect(selectedKey(early.selection), lines.join('; ')).toBe(selectedKey(reference.selection));
      });
    }
    const line = report(lines, times);
    for (const check of checks) check();
    for (const ms of times) messung.unter(line, ms, FIRST_CLICK_GUARD_MS);
  });
});

// The synthetic dense plan (test/fixtures/generate-dense-plan.mjs, the real plan's build): the first click on the map
// while page 1's whole inspection is still running (worker test hook: every whole inspection takes 1.5 s longer, so
// page 1's runs ahead of the map's and of the hit inspection under the click). On dense plan A such a press reported
// its hit as decided and then selected nothing for a minute (note first-click-map-no-selection-while-page1-inspected).
const DENSE_PLAN = join(FIXTURES, 'dense-plan.pdf');
// A point on a path of the synthetic map in the view at the opening zoom (found by clicks on the inspected map).
const DENSE_PATH_POINTS: Array<[number, number]> = [[0.5316, 0.4614]];
// The map's label 'Feldweg Ost 12' (generate-dense-plan.mjs DENSE_PLAN_MAP_LABEL): its middle, by PDF.js text content.
// Left of the view at the opening zoom (100 %): the view is scrolled to it before the click.
const DENSE_TEXT_AT: [number, number] = [0.3730, 0.5384];

/** Scrolls the view so that a point of page 2 lies in its middle (the page stays the current one). */
async function centerOnPage2(page: Page, at: [number, number]) {
  await page.evaluate(([fx, fy]) => {
    const sheet = document.querySelector('.oo-pdf-sheet[data-page-index="1"]')!.getBoundingClientRect();
    const viewport = document.querySelector('.oo-pdf-viewport') as HTMLElement;
    const view = viewport.getBoundingClientRect();
    viewport.scrollLeft += sheet.x + sheet.width * fx - (view.x + view.width / 2);
    viewport.scrollTop += sheet.y + sheet.height * fy - (view.y + view.height / 2);
  }, at);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect.poll(async () => (await editorState(page)).pageIndex).toBe(1);
}

async function openDensePlanOnPage2(page: Page, { inspectionDelayMs = 1_500, portionDelayMs = 0 } = {}) {
  page.on('worker', worker => {
    if (/pdfium-worker/u.test(worker.url())) {
      void worker.evaluate(([busy, portion]) => {
        (globalThis as any).__fernworkPdfTestInspectionDelayMs = busy;
        (globalThis as any).__fernworkPdfTestPortionDelayMs = portion;
      }, [inspectionDelayMs, portionDelayMs]).catch(() => {});
    }
  });
  await page.addInitScript(() => { (window as any).__fernworkPdfDebug = true; });
  await gotoEditor(page);
  await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(DENSE_PLAN);
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.status || ''), { timeout: 120_000 }).toBe('open');
  const field = page.getByLabel('Page number', { exact: true }).first();
  await field.fill('2');
  await field.press('Enter');
  await expect.poll(async () => (await editorState(page)).pageIndex).toBe(1);
  await selectTool(page);
  await expect.poll(() => page.locator('.oo-pdf-sheet[data-page-index="1"]').evaluate(sheet =>
    [...sheet.querySelectorAll('canvas')].some(canvas => (canvas as HTMLCanvasElement).width > 0)), { timeout: 60_000 }).toBe(true);
}

const mapInspected = (page: Page) => page.evaluate(() => Boolean((window as any).__fernworkPdfInspectionSummary?.pages
  ?.some((entry: any) => entry.pageIndex === 1)));

test.describe('first click on the synthetic dense plan while page 1 is inspected', () => {
  for (const at of DENSE_PATH_POINTS) {
    test(`dense plan: the first click at ${at.join(',')} on the map selects while page 1 is still inspected`, async ({ page }) => {
      test.setTimeout(240_000);
      const messung = tempo.start();
      await openDensePlanOnPage2(page);
      const page1Inspected = await page.evaluate(() => Boolean((window as any).__fernworkPdfInspectionSummary?.pages?.some((entry: any) => entry.pageIndex === 0)));
      const early = await timeClick(page, at, 20_000);
      const reference = await referenceSelection(page, early.point);
      const line = `dense plan first click at ${at.join(',')} (page 1 inspected before: ${page1Inspected}): ${fmt(early.ms)} (${selectedKey(early.selection)}, reference ${selectedKey(reference.selection)} ${reference.type})`;
      console.log(line);
      expect(selectedKey(early.selection), line).toBe(selectedKey(reference.selection));
      messung.unter(line, early.ms, 10_000);
    });
  }

  // erstklick 01.12.: a press on text of the map waited for the line list of the map's whole inspection (dense plan A, PC
  // low: 3.9-7.6 s). The worker now answers the page's text objects and lines between two portions of that inspection,
  // like the objects under the click; the press goes to the line under it before the whole map is published. The
  // line must be the one the same click selects on the inspected map (first-click rule: never another object).
  test('dense plan: a click on text of the map right after opening selects its line before the map is inspected', async ({ page }) => {
    test.setTimeout(240_000);
    // The map's whole inspection runs long (worker test hook: 150 ms between two of its ~40 ms portions, the worker
    // free meanwhile), so the test sees whether the press waits for it; with the busy 1.5 s delay the map was published
    // on a loaded PC before the click's hit answered, and a busy 6 s delay held the hit itself (d4 01.12.: 11 s).
    const messung = tempo.start();
    await openDensePlanOnPage2(page, { inspectionDelayMs: 0, portionDelayMs: 150 });
    await centerOnPage2(page, DENSE_TEXT_AT);
    expect(await mapInspected(page), 'the map is not inspected yet when its text is clicked').toBe(false);
    const early = await timeClick(page, DENSE_TEXT_AT, 30_000);
    // The reference click on the map once its whole inspection is published (not by the press's lines).
    await expect.poll(() => mapInspected(page), { timeout: 120_000 }).toBe(true);
    const reference = await referenceSelection(page, early.point);
    const line = `dense plan first click on text: ${fmt(early.ms)} (${early.frames}; ${selectedKey(early.selection)}, map inspected at the selection: ${early.mapInspected}, reference ${selectedKey(reference.selection)} ${reference.type})`;
    console.log(line);
    if (early.mapInspected !== false) {
      // What happened between the press and the selection (erstklick 01.12.: a replayed press on the label that did not
      // select until the map was published).
      console.log(`early click log:\n  ${(await page.evaluate(t => ((globalThis as any).__fernworkDebugLog?.entries || [])
        .filter((entry: any) => entry.t >= t && !/render|tile|paint/iu.test(`${entry.event} ${entry.data?.type || ''}`))
        .slice(0, 80).map((entry: any) => `+${entry.t - t} ${entry.event} ${JSON.stringify(entry.data ?? '').slice(0, 220)}`),
      early.since)).join('\n  ')}`);
    }
    expect(reference.type, line).toBe('text');
    expect(selectedKey(early.selection), line).toBe(selectedKey(reference.selection));
    expect(early.mapInspected, line).toBe(false);
    messung.unter(line, early.ms, 10_000);
  });

  // kartenklick 30.11.: an edit that waits behind the map's whole inspection sends it back into the queue (XC-6). The
  // worker counted that on the (frozen) request, so the inspection failed with a TypeError and the map stayed
  // uninspected: a click on its text after the Undo then waited for whole inspections (4.6-6.2 s on dense plan A).
  test('dense plan: a Delete on the map while its first inspection runs leaves the map inspected', async ({ page }) => {
    test.setTimeout(240_000);
    await openDensePlanOnPage2(page);
    expect(await mapInspected(page), 'the map is not inspected yet when its path is clicked').toBe(false);
    const point = await pointOnPage2(page, DENSE_PATH_POINTS[0]);
    await page.mouse.click(point.x, point.y);
    await expect.poll(async () => (await editorState(page)).selection, { timeout: 30_000 }).not.toBeNull();
    const past = Number((await editorState(page)).history?.past ?? 0);
    const inspectedBeforeDelete = await mapInspected(page);
    await page.keyboard.press('Delete');
    await expect.poll(async () => Number((await editorState(page)).history?.past ?? 0), { timeout: 60_000 }).toBeGreaterThan(past);
    await expect.poll(() => mapInspected(page), {
      timeout: 60_000, message: `the map is inspected after the Delete (inspected before it: ${inspectedBeforeDelete})`,
    }).toBe(true);
  });
});
