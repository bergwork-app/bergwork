// Umbau U4a0 (docs/pdf/UMBAU-2026-11.md, "U4"): a measuring point, not a check. Where does the frame writer anchor a
// line's frame at the 1st, 2nd, 3rd … commit (typing and style mixed), and which rectangle did the UI send for it?
// Shipped defaults, the Writer export office-report, real mouse and keyboard. The PDFium worker is a copy with one
// read-only trace point in createComplexTextForm (support/commit-anchor-instrument.mjs; the source stays as it is).
// Per commit it records:
//   - sent: the rectangle the UI sent (targetSource*, in PDF space as targetFrameBounds) – from the worker's trace and,
//     independently, from the main thread's postMessage to the worker,
//   - own: the frame's own logical rectangle (frameAnchorBounds at the translation the writer applied; for the next
//     commit, the rectangle the frame has in the PDF),
//   - ink: the object box and the glyph box from inspectPage and the rows of ink in the rendered page (pt).
// The protocol goes to u4a0-*.json in the output folder and a summary into the annotations. It runs only when asked for
// (it builds its own worker, about 10 s):
// FW_U4A0_MEASURE=1 npx playwright test pdf-u4a0-commit-anchor --project=chromium --workers=1
import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { DecodedPng } from '../helpers/drag-composition-pixels';
import { recordToasts, shippedDefaults } from './support/editor';
import {
  PAGE_H, PAGE_W, barControl, clickBar, deselect, editing, find, mouseClick, mouseDblclick, nativeObjects, note, openEveryday, pointOn, rendered,
  selectedFrames, settle, writeJson,
} from './support/everyday';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), trace: 'off', video: 'off', serviceWorkers: 'block' });
test.setTimeout(300_000);
test.skip(!process.env.FW_U4A0_MEASURE, 'a measuring point (Umbau U4a0): set FW_U4A0_MEASURE=1');

const INSTR = path.resolve(process.env.FW_U4A0_INSTR_DIR || 'test-results/u4a0-instrumented-worker');

test.beforeAll(() => {
  if (!process.env.FW_U4A0_MEASURE) return;
  execFileSync(process.execPath, [path.resolve('test/e2e/support/commit-anchor-instrument.mjs'), '--out', INSTR, '--shell'], { stdio: 'inherit' });
});

type Box = { left: number; bottom: number; right: number; top: number };
const r2 = (v: number) => +Number(v).toFixed(2);
const box = (b: Box | null | undefined) => b ? [b.left, b.bottom, b.right, b.top].map(r2) : null;

const diagnostics: string[] = [];

/** Serves the instrumented worker and records what the main thread posts to a worker (rectangles only). */
async function openTraced(page: Page) {
  // The site is cross-origin isolated (_headers): a dedicated worker's script without COEP is blocked, so the copy
  // goes out with the site's headers.
  await page.route('**/tools/vendor/pdf-tools/pdfium-worker.js*', route => route.fulfill({
    path: path.join(INSTR, 'pdfium-worker.js'), contentType: 'text/javascript',
    headers: { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'same-origin' },
  }));
  // The editor bundle with the UI trace points (text commit), as in pdf-write-path-protocol.
  await page.route('**/tools/vendor/pdf-tools/oo-pdf-tools.js*', route => route.fulfill({ path: path.join(INSTR, 'shell', 'oo-pdf-tools.js'), contentType: 'text/javascript' }));
  await page.route('**/tools/vendor/pdf-tools/chunks/**', route => {
    const file = path.join(INSTR, 'shell', 'chunks', new URL(route.request().url()).pathname.split('/chunks/')[1] || '');
    return existsSync(file) ? route.fulfill({ path: file, contentType: 'text/javascript' }) : route.continue();
  });
  page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') diagnostics.push(`console.${m.type()}: ${m.text().slice(0, 300)}`); });
  page.on('pageerror', e => diagnostics.push(`pageerror: ${String(e).slice(0, 300)}`));
  page.on('requestfailed', r => diagnostics.push(`requestfailed: ${r.url().slice(-80)} ${r.failure()?.errorText}`));
  await page.addInitScript(() => {
    const w = window as any;
    w.__u4a0Posted = [] as any[];
    const keep = /^(targetSource|source)[XYWH]$|^(targetSource|source)Baseline[XY]$/;
    const walk = (value: any, depth: number, out: any[], trail: string) => {
      if (!value || typeof value !== 'object' || depth > 6 || ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return;
      if (Array.isArray(value)) { value.slice(0, 50).forEach((v, i) => walk(v, depth + 1, out, `${trail}[${i}]`)); return; }
      const hit = Object.keys(value).filter(k => keep.test(k) && typeof value[k] === 'number');
      if (hit.some(k => k.startsWith('targetSource'))) {
        out.push({ at: trail, type: value.type, ...Object.fromEntries(hit.map(k => [k, value[k]])),
          block: value.block ? { width: value.block.width, height: value.block.height } : undefined });
      }
      for (const [k, v] of Object.entries(value)) if (v && typeof v === 'object') walk(v, depth + 1, out, `${trail}.${k}`);
    };
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (message: any, ...rest: any[]) {
      try {
        const out: any[] = [];
        walk(message, 0, out, '');
        if (out.length) w.__u4a0Posted.push({ t: Math.round(performance.now()), kind: message?.type || message?.method || message?.op, rects: out });
      } catch {}
      return post.call(this, message, ...rest);
    };
  });
}

async function takeTrace(page: Page) {
  const worker = page.workers().find(w => /pdfium-worker/.test(w.url()));
  const traced = worker ? await worker.evaluate(() => (globalThis as any).__u4a0?.splice(0) || []) : null;
  const posted = await page.evaluate(() => (window as any).__u4a0Posted.splice(0));
  const ui = await page.evaluate(() => (window as any).__u4aUi?.splice(0) || []);
  return { traced, posted, ui };
}

/** Object box and glyph box (inspectPage) of the object whose text starts with `start`. */
async function inspected(page: Page, start: string) {
  return page.evaluate(async (start) => {
    const engine = (window as any).__fernworkPdfDebugRuntime?.engine;
    const result = await engine.inspectPage({ pageIndex: 0 });
    const o = result.objects.find((x: any) => String(x.text || '').replace(/\s+/g, ' ').trim().startsWith(start));
    if (!o) return null;
    return { stableId: String(o.stableId), type: String(o.typeName || o.kind || o.type), text: String(o.text || ''), textFrame: o.textFrame === true,
      pageBounds: o.pageBounds || o.bounds, paintedPageBounds: o.paintedPageBounds || null };
  }, start);
}

/** Rows of ink (pt) over the line's columns in a band of the page; rows that are a long run (an underline) are left out. */
function inkBand(image: DecodedPng, b: Box, band: [number, number]) {
  const sx = image.width / PAGE_W, sy = image.height / PAGE_H;
  const x0 = Math.max(0, Math.floor((b.left - 2) * sx)), x1 = Math.min(image.width, Math.ceil((b.right + 2) * sx));
  const y0 = Math.max(0, Math.floor((PAGE_H - band[1]) * sy)), y1 = Math.min(image.height, Math.ceil((PAGE_H - band[0]) * sy));
  const rows: number[] = [], under: number[] = [];
  for (let py = y0; py < y1; py += 1) {
    let dark = 0, run = 0, longest = 0;
    for (let px = x0; px < x1; px += 1) {
      const i = (py * image.width + px) * 4;
      if (image.rgba[i] + image.rgba[i + 1] + image.rgba[i + 2] < 600) { dark += 1; run += 1; longest = Math.max(longest, run); } else run = 0;
    }
    if (longest >= (x1 - x0) * 0.5) under.push(py); else if (dark) rows.push(py);
  }
  const pt = (row: number) => r2(PAGE_H - row / sy);
  return rows.length ? { topPt: pt(Math.min(...rows)), bottomPt: pt(Math.max(...rows) + 1), topPx: Math.min(...rows), bottomPx: Math.max(...rows), underlineRowsPx: under, pxPerPt: r2(sy) } : null;
}

type Step = { label: string; act: (page: Page, start: string) => Promise<Record<string, unknown>> };
const typing = (text: string): Step => ({
  label: `type "${text.trim()}"`,
  act: async (page, start) => {
    const o = find(await nativeObjects(page), start);
    await mouseDblclick(page, await pointOn(page, o, 0.5));
    const writing = await editing(page);
    await page.keyboard.press('End');
    await page.keyboard.type(text);
    const field = await page.evaluate(() => { const e = document.activeElement as any; return typeof e?.value === 'string' ? e.value : e?.isContentEditable ? e.textContent : null; });
    await page.keyboard.press('Escape');
    await page.waitForTimeout(800);
    await settle(page);
    return { writing, field };
  },
});
const style = (label: string): Step => ({
  label,
  act: async (page, start) => {
    const o = find(await nativeObjects(page), start);
    await mouseClick(page, await pointOn(page, o, 0.5), { wait: 900 });
    const pressed = () => barControl(page, label).getAttribute('aria-pressed', { timeout: 1500 }).catch(() => null);
    const before = await pressed();
    expect(await clickBar(page, label, { wait: 1500 }), `the bar has ${label}`).toBeTruthy();
    return { pressedBefore: before, pressedAfter: await pressed() };
  },
});

async function run(page: Page, start: string, steps: Step[], file: string) {
  await openTraced(page);
  const toasts = await recordToasts(page);
  diagnostics.length = 0;
  try {
    await openEveryday(page, 'office-report');
  } finally {
    writeJson(`${file}-diagnostics.json`, diagnostics);
  }
  const original = await inspected(page, start);
  expect(original, `${start} on the page`).toBeTruthy();
  const ob = original!.pageBounds as Box;
  // The band for ink: the line's box, 3 pt below and 4 × 3.5 pt + 3 above (where a wandering line could go).
  const band: [number, number] = [ob.bottom - 3, ob.top + 17];
  await deselect(page);
  await takeTrace(page);
  const rows: any[] = [{ step: 0, label: 'original', object: box(ob), ink: inkBand(await rendered(page, `${file}-0`), ob, band) }];
  for (const [index, step] of steps.entries()) {
    const toastsBefore = toasts.toasts.length, diagBefore = diagnostics.length;
    const seen = await step.act(page, start);
    const frame = await selectedFrames(page);
    await deselect(page);
    const now = await inspected(page, start);
    const image = await rendered(page, `${file}-${index + 1}`);
    const { traced, posted, ui } = await takeTrace(page);
    const commits = (traced || []).filter((t: any) => t.callers?.includes('applyPreparedCommand') || t.traceError);
    rows.push({
      step: index + 1, label: step.label, seen, selectionFrameScreen: frame,
      toasts: toasts.toasts.slice(toastsBefore).map(t => `${t.type}: ${t.text}`), diagnostics: diagnostics.slice(diagBefore),
      ui: ui.map((u: any) => { const { t, ...rest } = u; return rest; }),
      object: box(now?.pageBounds), glyphs: box(now?.paintedPageBounds), textFrame: now?.textFrame,
      ink: inkBand(image, ob, band),
      commits: commits.map((t: any) => ({
        prior: t.prior, command: t.command, matchType: t.matchType, via: t.applied?.via,
        sent: box(t.targetFrameBounds), own: box(t.frameAnchorBounds), placed: box(t.placedFrameBounds), before: box(t.beforeBounds),
        applied: t.applied && { x: r2(t.applied.x), y: r2(t.applied.y) }, baselineAnchor: t.baselineAnchor,
        shapedHeight: r2(t.shapedHeight), frameHeight: r2(t.frameHeight), edit: t.edit,
      })),
      otherWriterCalls: (traced || []).filter((t: any) => !commits.includes(t)).map((t: any) => ({ callers: t.callers, via: t.applied?.via, sent: box(t.targetFrameBounds) })),
      posted: posted.slice(-6),
      workerTraceAvailable: traced !== null,
    });
    writeJson(`${file}.json`, rows);
  }
  writeJson(`${file}.json`, rows);
  writeJson(`${file}-diagnostics.json`, diagnostics);
  // A short table for the annotations: per commit sent / own (before this commit) / ink.
  let ownBefore: number[] | null = null;
  const summary = rows.map(r => {
    const c = r.commits?.[r.commits.length - 1];
    const line = { step: r.step, label: r.label, committed: !!c, seen: r.seen, toasts: r.toasts, via: c?.via, sentBottomTop: c?.sent && [c.sent[1], c.sent[3]],
      ownBeforeBottomTop: ownBefore && [ownBefore[1], ownBefore[3]], placedBottomTop: c?.placed && [c.placed[1], c.placed[3]],
      dy: c?.applied?.y, objectBottomTop: r.object && [r.object[1], r.object[3]], glyphsBottomTop: r.glyphs && [r.glyphs[1], r.glyphs[3]],
      inkBottomTopPt: r.ink && [r.ink.bottomPt, r.ink.topPt], editTarget: c?.edit && [c.edit.targetSourceY, c.edit.targetSourceH] };
    if (c?.placed) ownBefore = c.placed;
    return line;
  });
  note(file, summary);
  writeJson(`${file}-summary.json`, summary);
  for (const r of rows.slice(1)) expect(r.workerTraceAvailable, `step ${r.step}: the instrumented worker answered`).toBe(true);
  return rows;
}

test('U4a0 Projektleitung: type, bold, type, italic, type (5 commits)', async ({ page }) => {
  await run(page, 'Projektleitung', [typing(' X'), style('Bold'), typing(' Y'), style('Italic'), typing(' Z')], 'u4a0-projektleitung');
});

test('U4a0 header: underline, type, bold (3 commits)', async ({ page }) => {
  await run(page, 'NORDLICHT PLANUNG', [style('Underline'), typing(' X'), style('Bold')], 'u4a0-header');
});

test('U4a0 Projektleitung: underline, type, type, underline, type (5 commits)', async ({ page }) => {
  await run(page, 'Projektleitung', [style('Underline'), typing(' X'), typing(' Y'), style('Underline'), typing(' Z')], 'u4a0-projektleitung-u');
});

// After U3b (18.11.): style as the 2nd and 3rd commit of a frame, and whether a style or typing step that writes
// nothing says so (a toast) or passes silently.
test('U4a0 Projektleitung: type, bold, italic (style as 2nd and 3rd commit)', async ({ page }) => {
  await run(page, 'Projektleitung', [typing(' X'), style('Bold'), style('Italic')], 'u4a0-projektleitung-style');
});

test('U4a0 header: underline, bold, type (style as 2nd commit)', async ({ page }) => {
  await run(page, 'NORDLICHT PLANUNG', [style('Underline'), style('Bold'), typing(' X')], 'u4a0-header-style');
});
