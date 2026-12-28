#!/usr/bin/env node
// Inline text editor: latency and pixel fidelity, today's DOM editor ("base") against PDFium drawing the line
// ("pdfium", the default since PDF-F1 step 4; "base" runs with `?textEditRenderer=dom`). Report: interne Notiz text-edit-one-renderer.
//
// Opens the PDF headless (DPR 2), zooms to the line, photographs: A the page, B the open editor, E the typed draft
// with the editor open, F the page after the commit. Types `typed` at the end of the line, one key every
// `intervalMs`. Latency per key: keydown to the first frame that shows the key (DOM editor: the frame after the
// input event; PDFium: the worker's own frame after it drew the draft into its OffscreenCanvas overlays, or the
// main thread's when it drew). "main" is the main thread per key (input event to the next frame).
//
// Usage (against a running `python3 serve.py <port>`):
//   PW_PORT=8765 node test/perf/text-edit-renderer.mjs <pdf> <sourceText[@rot]> <label> <zoomPct> <base|pdfium>
//     [typed] [intervalMs] [outDir]
// `@rot` picks the turned line of that text. NO_HELPERS=1 runs without render helper workers.
import '../support/not-a-test.mjs';
import { createRequire } from 'node:module';
const require = createRequire(new URL('../../package.json', import.meta.url));
const { chromium } = require('playwright');

const BASE = process.env.FWBASE || `http://127.0.0.1:${process.env.PW_PORT || 8765}`;

async function launch({ dpr = 2, width = 1440, height = 900 } = {}) {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: dpr });
  await context.addCookies([]);
  const page = await context.newPage();
  page.on('pageerror', error => console.log('[pageerror]', error.message));
  return { browser, context, page };
}

async function openPdf(page, file, { query = '' } = {}) {
  if (process.env.NO_HELPERS) await page.addInitScript(() => Object.defineProperty(Navigator.prototype, 'hardwareConcurrency', { get: () => 2 }));
  await page.addInitScript(() => {
    try {
      localStorage.clear();
      localStorage.setItem('oo-pdf-snap', 'off');
      localStorage.setItem('oo-pdf-mini-toolbar', 'off');
      localStorage.setItem('oo-cookie-dismissed-v1', '1');
      sessionStorage.clear();
    } catch {}
  });
  await page.goto(`${BASE}/tools/pdf-tools${query}#document`);
  await page.waitForFunction(() => !!document.querySelector('.oo-pdf-shell') &&
    (!!document.querySelector('.oo-pdf-empty') || !!document.querySelector('.oo-pdf-topbar')));
  const input = page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first();
  await input.waitFor({ state: 'attached' });
  await input.setInputFiles(file);
  await page.waitForFunction(() => (window).__fernworkPdfSession?.status === 'open', undefined, { timeout: 180_000 });
  await page.waitForFunction(() => {
    const canvas = document.querySelector('.oo-pdf-sheet canvas');
    return !!canvas && canvas.width > 0;
  }, undefined, { timeout: 60_000 });
  await page.evaluate(() => document.querySelectorAll('.toast, .oo-consent-notice').forEach(node => node.remove()));
}

async function selectAll(page) {
  // Same as test/e2e/util.ts selectAllObjects: Select tool with the "All" filter.
  const main = page.locator('.oo-pdf-tool-group-select > .oo-pdf-split-main');
  if (await main.getAttribute('aria-pressed') !== 'true') await main.click({ timeout: 180000 });
  const trigger = page.locator('.oo-pdf-tool-group-select > .oo-pdf-chrome-button[aria-haspopup]');
  if (await trigger.getAttribute('aria-expanded') !== 'true') await trigger.click();
  const panel = page.locator('.oo-pdf-tool-group-select .oo-pdf-chrome-popover');
  const item = panel.getByRole('button', { name: 'All', exact: true });
  if (await item.getAttribute('aria-pressed') !== 'true') await item.click();
  if (await trigger.getAttribute('aria-expanded') === 'true') await trigger.click();
  await page.waitForTimeout(300);
}


import { writeFileSync, mkdirSync } from 'node:fs';

const [file, sourceArg, label, zoomArg = '200', mode = 'base', typed = '0123456789abcdef', intervalArg = '120',
  outDir = 'test-results/text-edit-renderer'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const interval = Number(intervalArg);
const TEST_CSS = `
body * { visibility: hidden !important; }
.oo-pdf-sheet, .oo-pdf-sheet * { visibility: visible !important; }
.oo-pdf-sheet .oo-pdf-mini-toolbar, .oo-pdf-sheet .oo-pdf-mini-toolbar *,
.oo-pdf-sheet .oo-pdf-resize, .oo-pdf-sheet .oo-pdf-rotate-handle, .oo-pdf-sheet .oo-pdf-multi-selection,
.oo-pdf-sheet [role="tooltip"], .oo-pdf-sheet [role="tooltip"] *, .oo-pdf-hit-cycle-hint, .oo-pdf-hit-cycle-hint *,
.oo-pdf-sheet .oo-pdf-mini-stat, .oo-pdf-sheet .oo-pdf-text-overflow-warning, .oo-pdf-sheet .oo-pdf-text-overflow-warning * { visibility: hidden !important; }
.oo-pdf-textbox, .oo-pdf-textbox:hover, .oo-pdf-textbox.is-selected, [data-selection-key].is-overlap-candidate {
  outline: none !important; box-shadow: none !important; border-color: transparent !important; background-color: transparent !important; }
.oo-pdf-textbox.is-invisible-text::before { display: none !important; }
.oo-pdf-textbox textarea, .oo-pdf-inline-textarea { border-color: transparent !important; caret-color: transparent !important; box-shadow: none !important; }
.oo-pdf-textbox textarea::selection { background-color: transparent !important; }
.oo-pdf-positioned-caret, .oo-pdf-positioned-selection { display: none !important; }
.oo-pdf-sheet .oo-pdf-oriented-hit-surface, .oo-pdf-sheet .oo-pdf-text-overflow-hit-surface { opacity: 0 !important; }
`;

const query = mode === 'pdfium' ? '?textEditRenderer=pdfium' : '?textEditRenderer=dom';
const { browser, page } = await launch({ dpr: 2 });
await openPdf(page, file, { query });
await selectAll(page);
await page.waitForTimeout(800);
const rotated = sourceArg.endsWith('@rot');
const wanted = rotated ? sourceArg.slice(0, -4) : sourceArg;
const box = page.locator(`.oo-pdf-textbox${rotated ? '.has-oriented-hit-surface' : ''}[data-source-text="${wanted}"]`).first();
await box.scrollIntoViewIfNeeded();
const levelButton = page.locator('.oo-pdf-topbar, .oo-pdf-toolbar').getByRole('button', { name: /^\d+%$/ }).first();
const zoomLevel = async () => Number(String(await levelButton.textContent().catch(() => '0')).replace('%', '')) || 0;
for (let step = 0; step < 50; step += 1) {
  const level = await zoomLevel();
  if (Math.abs(level - Number(zoomArg)) / Number(zoomArg) < 0.12) break;
  await box.scrollIntoViewIfNeeded();
  const rect = await box.boundingBox();
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, level < Number(zoomArg) ? -120 : 120);
  await page.keyboard.up('Control');
  await page.waitForTimeout(200);
}
// Centre the box in the viewport.
await box.evaluate(node => node.scrollIntoView({ block: 'center', inline: 'center' }));
await page.waitForTimeout(2500);
const zoom = await zoomLevel();
const rect = await box.boundingBox();
const fontPx = await box.evaluate(node => parseFloat(node.style.fontSize) || 12);
// Room for the typed characters along the text direction.
const grow = typed.length * fontPx * 0.65;
const angle = await box.evaluate(node => {
  const surface = node.querySelector(':scope > .oo-pdf-oriented-hit-surface');
  const m = /matrix\(([^)]+)\)/.exec(surface ? getComputedStyle(surface).transform : '');
  const v = m ? m[1].split(',').map(Number) : [1, 0];
  return Math.atan2(v[1], v[0]);
});
const pad = 12;
const ex = Math.cos(angle) * grow;
const ey = Math.sin(angle) * grow;
const clip = {
  x: Math.max(0, Math.round(rect.x - pad + Math.min(0, ex))),
  y: Math.max(0, Math.round(rect.y - pad + Math.min(0, ey))),
  width: Math.round(rect.width + 2 * pad + Math.abs(ex)),
  height: Math.round(rect.height + 2 * pad + Math.abs(ey)),
};
await page.addStyleTag({ content: TEST_CSS });
await page.mouse.move(2, 2);
await page.waitForTimeout(400);
const shot = async name => {
  const png = await page.screenshot({ clip, animations: 'disabled', caret: 'hide' });
  writeFileSync(`${outDir}/${label}-${mode}-${name}.png`, png);
  return png.toString('base64');
};
const A = await shot('A-page');
const revisionBefore = await page.evaluate(() => window.__fernworkPdfSession?.revision || 0);
const center = await box.boundingBox();
await page.mouse.dblclick(center.x + center.width / 2, center.y + center.height / 2);
await page.waitForFunction(() => document.activeElement?.tagName === 'TEXTAREA', undefined, { timeout: 45000 });
if (mode === 'pdfium') {
  await page.waitForFunction(() => (window.__fernworkTextEditPreviewLog || []).some(entry => entry.paintedAt), undefined, { timeout: 20000 })
    .catch(() => {});
}
await page.waitForTimeout(1200);
await page.mouse.move(2, 2);
const B = await shot('B-open');
await page.keyboard.press('End');
await page.waitForTimeout(300);
// Key log and, for the base editor, the frame after the DOM's own text change.
await page.evaluate(() => {
  window.__keyLog = [];
  window.__inputLog = [];
  const area = document.activeElement;
  area.addEventListener('keydown', event => window.__keyLog.push({ key: event.key, at: event.timeStamp }), true);
  area.addEventListener('input', event => {
    const entry = { value: area.value, at: event.timeStamp };
    window.__inputLog.push(entry);
    requestAnimationFrame(() => { entry.frameAt = performance.now(); requestAnimationFrame(() => { entry.paintedAt = performance.now(); }); });
  }, true);
});
const startValue = await page.evaluate(() => document.activeElement.value);
for (const character of typed) {
  await page.keyboard.type(character);
  await page.waitForTimeout(interval);
}
await page.waitForTimeout(mode === 'pdfium' ? 2500 : 800);
const E = await shot('E-typed');
const logs = await page.evaluate(() => ({
  keys: window.__keyLog, inputs: window.__inputLog, previews: window.__fernworkTextEditPreviewLog || [],
  timeOrigin: performance.timeOrigin,
}));
// Pictures the worker drew itself (OffscreenCanvas): its own next frame after drawing.
logs.workerFrames = [];
for (const worker of page.workers()) {
  const frames = await worker.evaluate(() => globalThis.__fernworkTextEditPreviewFrames || null).catch(() => null);
  if (frames?.length) logs.workerFrames.push(...frames.map(frame => ({ ...frame,
    frameAt: frame.frameAtEpoch ? frame.frameAtEpoch - logs.timeOrigin : null,
    paintedAt: frame.paintedAtEpoch - logs.timeOrigin })));
}
await page.keyboard.press('Control+Enter');
await page.waitForFunction(before => (window.__fernworkPdfSession?.revision || 0) > before, revisionBefore, { timeout: 120000 }).catch(() => {});
// The last PDFium picture stays until the committed page has painted: photograph the page itself.
await page.waitForFunction(() => !document.querySelector('canvas[data-text-edit-overlay]'), undefined, { timeout: 60000 })
  .catch(() => console.log('[warn] preview overlay still on screen'));
await page.waitForTimeout(3500);
const F = await shot('F-committed');

// Latency: k-th key -> first paint that shows it.
const latencies = [];
const sorted = values => [...values].sort((a, b) => a - b);
logs.keys.forEach((key, index) => {
  const expected = startValue + typed.slice(0, index + 1);
  if (mode === 'pdfium') {
    const shows = text => typeof text === 'string' && text.length >= expected.length && text.startsWith(expected);
    const hit = logs.previews.find(entry => entry.supported && !entry.superseded && shows(entry.text) && entry.paintedAt);
    const workerHit = logs.workerFrames.filter(frame => shows(frame.text) && frame.frameAt && frame.paintedAt >= key.at)
      .sort((a, b) => a.frameAt - b.frameAt)[0];
    if (workerHit) latencies.push({ key: index, frame: workerHit.frameAt - key.at, painted: workerHit.frameAt - key.at,
      drawn: workerHit.paintedAt - key.at, reply: hit ? hit.frameAt - key.at : null, worker: hit?.timing?.totalMs,
      render: hit?.timing?.renderMs, write: hit?.timing?.writeMs, by: 'worker' });
    else if (hit) latencies.push({ key: index, frame: hit.frameAt - key.at, painted: hit.paintedAt - key.at, worker: hit.timing?.totalMs, render: hit.timing?.renderMs, write: hit.timing?.writeMs, rect: hit.rect, by: 'main' });
  } else {
    const hit = logs.inputs.find(entry => entry.value === expected && entry.paintedAt);
    if (hit) latencies.push({ key: index, frame: hit.frameAt - key.at, painted: hit.paintedAt - key.at });
  }
});
// Main thread per key (both modes): the key's input event to the next animation frame.
const mainThread = logs.keys.map((key, index) => {
  const expected = startValue + typed.slice(0, index + 1);
  const hit = logs.inputs.find(entry => entry.value === expected && entry.frameAt);
  return hit ? hit.frameAt - key.at : null;
});
const stat = values => {
  const list = sorted(values.filter(Number.isFinite));
  if (!list.length) return null;
  const at = q => list[Math.min(list.length - 1, Math.floor(q * (list.length - 1) + 0.5))];
  return { n: list.length, median: +at(0.5).toFixed(1), p95: +at(0.95).toFixed(1), max: +list[list.length - 1].toFixed(1) };
};

// Pixel comparison in the page (decode PNGs there).
async function compare(refB64, testB64, name) {
  const result = await page.evaluate(async ({ refB64, testB64 }) => {
    const load = async b64 => createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
    const [ref, test] = await Promise.all([load(refB64), load(testB64)]);
    const width = Math.min(ref.width, test.width);
    const height = Math.min(ref.height, test.height);
    const read = bitmap => { const c = new OffscreenCanvas(width, height); const x = c.getContext('2d'); x.drawImage(bitmap, 0, 0); return x.getImageData(0, 0, width, height).data; };
    const a = read(ref);
    const b = read(test);
    // Background: the most common colour of the reference.
    const counts = new Map();
    for (let i = 0; i < a.length; i += 4) { const k = (a[i] >> 3) << 10 | (a[i + 1] >> 3) << 5 | (a[i + 2] >> 3); counts.set(k, (counts.get(k) || 0) + 1); }
    let bg = 0; let best = -1; for (const [k, n] of counts) if (n > best) { best = n; bg = k; }
    const bgc = [(bg >> 10 & 31) * 8 + 4, (bg >> 5 & 31) * 8 + 4, (bg & 31) * 8 + 4];
    let ink = 0; let diff = 0; let maxDelta = 0; let sumDelta = 0;
    const out = new OffscreenCanvas(width, height); const ox = out.getContext('2d'); const od = ox.createImageData(width, height);
    for (let i = 0; i < a.length; i += 4) {
      const inkA = Math.max(Math.abs(a[i] - bgc[0]), Math.abs(a[i + 1] - bgc[1]), Math.abs(a[i + 2] - bgc[2])) > 48;
      const inkB = Math.max(Math.abs(b[i] - bgc[0]), Math.abs(b[i + 1] - bgc[1]), Math.abs(b[i + 2] - bgc[2])) > 48;
      if (inkA || inkB) ink += 1;
      const delta = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]));
      sumDelta += delta;
      if (delta > maxDelta) maxDelta = delta;
      const differs = delta > 24;
      if (differs) diff += 1;
      od.data[i] = differs ? 255 : Math.round(a[i] * 0.25 + 191); od.data[i + 1] = differs ? 0 : Math.round(a[i + 1] * 0.25 + 191);
      od.data[i + 2] = differs ? 0 : Math.round(a[i + 2] * 0.25 + 191); od.data[i + 3] = 255;
    }
    ox.putImageData(od, 0, 0);
    const blob = await out.convertToBlob({ type: 'image/png' });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = ''; for (const byte of bytes) binary += String.fromCharCode(byte);
    return { width, height, ink, diff, share: ink ? +(diff / ink).toFixed(3) : null, maxDelta, identical: diff === 0 && maxDelta === 0,
      meanDelta: +(sumDelta / (width * height)).toFixed(3), diffPng: btoa(binary) };
  }, { refB64, testB64 });
  writeFileSync(`${outDir}/${label}-${mode}-diff-${name}.png`, Buffer.from(result.diffPng, 'base64'));
  delete result.diffPng;
  return result;
}
const openVsPage = await compare(A, B, 'AB');
const typedVsCommitted = await compare(F, E, 'EF');
const summary = {
  label, mode, file: file.split('/').pop(), sourceText: wanted, rotated, zoom, interval, typed,
  latency: { frame: stat(latencies.map(entry => entry.frame)), painted: stat(latencies.map(entry => entry.painted)),
    worker: stat(latencies.map(entry => entry.worker)), render: stat(latencies.map(entry => entry.render)),
    write: stat(latencies.map(entry => entry.write)), mainThread: stat(mainThread) },
  keys: logs.keys.length, previews: logs.previews.length,
  unsupported: logs.previews.filter(entry => entry.supported === false).map(entry => entry.reason).slice(0, 3),
  routes: [...new Set(logs.previews.map(entry => entry.route))],
  drawnBy: [...new Set(latencies.map(entry => entry.by))],
  superseded: logs.previews.filter(entry => entry.superseded).length,
  previewRect: logs.previews.at(-1)?.rect || null,
  openVsPage, typedVsCommitted,
};
writeFileSync(`${outDir}/${label}-${mode}-${interval}.json`, JSON.stringify({ summary, latencies, logs }, null, 1));
console.log(JSON.stringify(summary, null, 1));
await browser.close();
