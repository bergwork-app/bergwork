import { test, expect, Page, Locator, TestInfo } from '@playwright/test';
import { existsSync, writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';
import { join } from 'node:path';
import { openPdfTools, uploadPdf, selectAllObjects, selectPdfTool, privatePdf, rotatePage, FIXTURES, MISSING_PRIVATE_PDF, privateText } from './util';
import { tempo } from '../support/tempo';

// PDF-A15 step 3 / PDF-A1 (w13-dirty): after a commit only the tiles the change touches are drawn again, the others
// keep their pixels under the new revision, and the page shows the result soon after the commit answered: < 150 ms on
// the test page, < 400 ms on dense plan A and CAD plan. Each operation is checked against an independent full
// render of every shown tile and page raster at the shown revision: a carried or patched tile that differs from a
// fresh render would stay on screen, so that check is the safety net of the whole mechanism, also after zoom, scroll,
// page commands and on a turned page. No pixel may differ by more than MAX_CHANNEL_DELTA: a patch drawn on the tile's
// own pixel grid differs from the whole tile by at most 1/255 along glyph edges (PDFium composes text in a buffer the
// size of the bitmap), anything missed by the dirty rectangles by far more (118 on the dense plan A map before the fix).
// Measured from `fernwork:pdf-committed` (the worker answered) to the sheet's `data-shown-revision`.

const DENSE_PLAN_A = privatePdf('dense-plan-a');
// Made by `npm run fixtures` (test/fixtures/generate-dense-plan.mjs): same build as dense plan A, made-up content.
const DENSE_PLAN = join(FIXTURES, 'dense-plan.pdf');
const DENSE_PLAN_TITLE = 'Planung Lagerhalle Feldweg';
// Its map label by text: the first text box of the map in the DOM is not the first text of the content stream.
const DENSE_PLAN_MAP_LABEL = 'Feldweg Ost 12';
const CAD_PLAN = privatePdf('cad-plan');
const BUDGET_TEST_PAGE_MS = 150;
const BUDGET_PLAN_MS = 400;
// The map of dense plan A (page 2, 43 518 objects): the journal of a commit there takes ~0.6 s before the view takes
// the revision, and the patch waits for a render worker to parse the page (~0.5 s, PDF-A15 steps 4/5); the page's first
// rewrite repaints it whole, as on main (1.0-1.5 s). Florian accepted ~1 s for a move there (PDF-P6); this guards
// against a regression only (its points: DENSE_PLAN_A_BUDGETS, "U2 …").
// A commit that repaints its page whole (page commands, the first GenerateContent of a page; on CAD plan the first
// edit after opening took 0.57-0.65 s here, 0.62 s on main in the w11 measurement) is held to this guard only.
const GUARD_FULL_REPAINT_MS = 2000;
// Per-point budgets (Rückmeldung 2026-11-19, docs/pdf/UMBAU-2026-11.md "Budgets neu festlegen"): p95 of all main runs
// on the PC (exclusive, 66 dense plan A / 40 test-page runs up to 4ec901ffb, ~/Workspace/fw-runs/umbau/budgets/) times 1.5,
// fixed numbers from that state: they are regression guards from the state as it is, not a judgement that these times
// are fast enough. Raised only with the Leitstand's word and a reason in the plan, never refitted to later main runs.
// With a per-point budget the whole-page rule (GUARD_FULL_REPAINT_MS) does not apply.
const TEST_PAGE_BUDGETS: Record<string, number> = {
  'text': 190, 'text undo': 280, 'text redo': 230, 'bold': 230, 'bold undo': 160, 'bold redo': 190,
  'move': 210, 'move undo': 180, 'delete': 60, 'delete undo': 170, 'paste': 110, 'paste undo': 180,
  'shape': 140, 'shape undo': 190, 'page turn': 500, 'turned page text': 120, 'turned page text undo': 200,
  'page turn undo': 520,
};
// "U1 delete" has no single-run budget (Rückmeldung 20.11.: a budget that turns red without a change is no test; Umbau
// `dicht`): it was 280 ms, and the A/A without trace on 47d9db1eb (u5a/pc/aa, 12 runs) tore it twice (328, 447 ms;
// median 152). All 143 PC runs without trace and without a heap probe (that A/A and both sides of the pairs u2c1 to
// u5a) show the same tail: median 151 ms, 16 above 280, 9 above 450, max 578, as the only torn point of its run.
// A budget no run tears would be >= 580 ms, 3.8 x the median, and the tail would still reach it now and then. The
// pair judges it instead (G(6) 20 ms, G(12) 15 ms, zeitpaare/thresholds.json).
const DENSE_PLAN_A_BUDGETS: Record<string, number> = {
  'U1 text': 410, 'U1 text undo': 820, 'U1 bold': 680, 'U1 bold undo': 1150, 'U1 move': 340, 'U1 move undo': 510,
  'U1 delete undo': 1150, 'U2 move': 2950, 'U2 move undo': 1400, 'U2 text': 1750, 'U2 text undo': 2600,
};
// Dense plan (synthetic), measured on the cloud machine Testrechner only (Umbau `dicht`): p95 of the 24 runs of its
// cloud A/A without trace (12 pairs, 566fad739, 21.11.) times 1.5, rounded up to 10 ms; every A/A run is below
// (max per point: D1 205/182/246/281/115/244/155/236, D2 956/416/452/413 ms). On the PC these are no budget (the
// PC is ~1.5x slower); pair limits G(n): ~/Workspace/fw-runs/umbau/zeitpaare/thresholds-cloud-dense.json.
const DENSE_PLAN_BUDGETS: Record<string, number> = {
  'D1 text': 300, 'D1 text undo': 270, 'D1 bold': 360, 'D1 bold undo': 410, 'D1 move': 180, 'D1 move undo': 360,
  'D1 delete': 230, 'D1 delete undo': 300, 'D2 move': 1410, 'D2 move undo': 610, 'D2 text': 680, 'D2 text undo': 620,
};
// Only the cloud run (FW_TEST_KIND=cloud) judges them; elsewhere (PC, laptop) each step must still show its revision.
const DENSE_PLAN_LIMITS: Record<string, number> = process.env.FW_TEST_KIND === 'cloud' ? DENSE_PLAN_BUDGETS
  : Object.fromEntries(Object.keys(DENSE_PLAN_BUDGETS).map((label) => [label, Number.POSITIVE_INFINITY]));
// The sheet must report the revision inside this time at all (a timing outlier must not hide a broken patch).
const SHOWN_TIMEOUT_MS = 30_000;
const MAX_CHANNEL_DELTA = 4;

// A3 landscape at 2x: large enough that the viewer tiles it at 100 %.
async function tiledPdf({ rotate = 0 } = {}) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([2400, 1600]);
  if (rotate) page.setRotation(degrees(rotate));
  const helvetica = await pdf.embedFont(StandardFonts.Helvetica);
  page.drawText('Erste Zeile Hallo', { x: 120, y: 1480, size: 28, font: helvetica, color: rgb(0, 0, 0) });
  page.drawText('Zweite Zeile Welt', { x: 120, y: 1400, size: 28, font: helvetica, color: rgb(0, 0, 0) });
  page.drawText('Dritte Zeile', { x: 120, y: 1320, size: 28, font: helvetica, color: rgb(0, 0, 0) });
  page.drawRectangle({ x: 700, y: 1300, width: 180, height: 90, color: rgb(0.2, 0.4, 0.8) });
  page.drawRectangle({ x: 980, y: 1260, width: 140, height: 140, color: rgb(0.85, 0.2, 0.15) });
  // Content far away that must keep its tiles.
  for (let index = 0; index < 12; index += 1) {
    page.drawText(`Rand ${index}`, { x: 1500 + (index % 4) * 200, y: 300 + Math.floor(index / 4) * 120, size: 22, font: helvetica });
    page.drawLine({ start: { x: 100, y: 100 + index * 40 }, end: { x: 1300, y: 140 + index * 40 }, thickness: 2, color: rgb(0.3, 0.3, 0.3) });
  }
  return pdf.save({ useObjectStreams: false });
}

async function open(page: Page, path: string) {
  await page.addInitScript(() => { (window as any).__fernworkPdfDebug = true; });
  await page.goto('/');
  await page.evaluate(() => {
    try { localStorage.clear(); localStorage.setItem('oo-pdf-snap', 'off');
      localStorage.setItem('oo-cookie-dismissed-v1', '1'); sessionStorage.clear(); } catch {}
  });
  await page.reload();
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.status || ''), { timeout: 180_000 }).toBe('open');
  await selectAllObjects(page);
  await page.evaluate(() => document.querySelectorAll('.toast, .oo-consent-notice').forEach(node => node.remove()));
  await page.waitForTimeout(2500);
}

const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));

type Measure = {
  label: string; revision: number; pageId: string; shownMs: number | null;
  tiles: number; carried: number; patched: number; rendered: number; overview: string; actions?: string; regions?: string;
  publishedMs?: number | null; patchMs?: number;
};

// Arms the probe, runs `act`, waits for the commit and for its page to show the revision, then counts the page's
// shown tiles: carried from the previous revision, patched (only the changed rectangle drawn) or rendered whole.
async function measure(page: Page, label: string, act: () => Promise<void>): Promise<Measure> {
  const from = await revision(page);
  await page.evaluate(() => {
    const probe: any = { commits: [] as any[], shown: new Map<string, number>(), published: new Map<number, number>() };
    (window as any).__dirtyProbe = probe;
    probe.listener = (event: any) => probe.commits.push({
      at: performance.now(), revision: Number(event.detail?.revision), pageIds: [...(event.detail?.pageIds || [])] });
    window.addEventListener('fernwork:pdf-committed', probe.listener);
    const loop = () => {
      if (probe.stopped) return;
      const now = performance.now();
      const published = Number((window as any).__fernworkPdfSession?.revision || 0);
      for (const commit of probe.commits) {
        if (published >= commit.revision && !probe.published.has(commit.revision)) probe.published.set(commit.revision, now);
        for (const sheet of document.querySelectorAll<HTMLElement>('.oo-pdf-sheet[data-page-id]')) {
          const pageId = sheet.dataset.pageId!;
          const key = `${commit.revision}:${pageId}`;
          if (probe.shown.has(key)) continue;
          const surface = sheet.querySelector<HTMLElement>('.oo-pdf-page-surface');
          if (Number(surface?.dataset.shownRevision) >= commit.revision) probe.shown.set(key, now);
        }
      }
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  });
  await act();
  // No Playwright call between the commit and the shown tiles (Umbau U2c1, 19.11.): each call is an action whose trace
  // snapshot holds the main thread 20-60 ms and, landing in that window by chance, moved "U1 text" on dense plan A from
  // ~200 to ~300 ms. One evaluate waits in the page for the new revision and then for the shown tiles.
  const result = await page.evaluate(async ({ timeout, from }) => {
    const probe = (window as any).__dirtyProbe;
    const sessionRevision = () => Number((window as any).__fernworkPdfSession?.revision || 0);
    const waitStarted = performance.now();
    while (sessionRevision() <= from) {
      if (performance.now() - waitStarted > 90_000) throw new Error(`revision stayed at ${from} for 90 s`);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    const started = performance.now();
    const latest = () => probe.commits.at(-1);
    // The last commit of this action (a move may queue more than one) and its first dirty page that is mounted.
    let commit = latest();
    let sheet: HTMLElement | null = null;
    while (performance.now() - started < timeout) {
      commit = latest();
      sheet = commit && [...document.querySelectorAll<HTMLElement>('.oo-pdf-sheet[data-page-id]')]
        .find(node => commit.pageIds.includes(node.dataset.pageId)) || null;
      if (commit && (!sheet || probe.shown.has(`${commit.revision}:${sheet.dataset.pageId}`))) break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    const pageId = sheet?.dataset.pageId || '';
    const shownAt = commit && sheet ? probe.shown.get(`${commit.revision}:${pageId}`) : undefined;
    await new Promise(resolve => setTimeout(resolve, 1200));
    probe.stopped = true;
    window.removeEventListener('fernwork:pdf-committed', probe.listener);
    const overview = sheet?.querySelector<HTMLCanvasElement>('canvas.oo-pdf-page-canvas');
    const atRevision = (canvas: HTMLCanvasElement) => Number(canvas.dataset.renderRevision) === Number(commit.revision);
    let tiles = sheet ? [...sheet.querySelectorAll<HTMLCanvasElement>('canvas.oo-pdf-page-tile.is-ready')].filter(atRevision) : [];
    // An untiled page: its page raster is the one picture.
    if (!tiles.length && overview && atRevision(overview)) tiles = [overview];
    const diagnostic = (window as any).__fernworkPdfDebugRuntime?.atomicOverviewDiagnostics?.get(pageId);
    const logged = ((window as any).__fernworkPdfSession?.transactionLog || [])
      .find((entry: any) => Number(entry.revision) === Number(commit?.revision));
    return {
      actions: [...new Set((logged?.effects || []).map((effect: any) => effect.action))].join(','),
      regions: logged?.dirtyRegions ? Object.values(logged.dirtyRegions).map((list: any) => list.length).join(',') : 'none',
      revision: Number(commit?.revision || 0), pageId,
      shownMs: shownAt != null ? Math.round(shownAt - commit.at) : null,
      // The kernel's onCommit (after the journal): the view takes the revision from there.
      publishedMs: probe.published.has(commit?.revision) ? Math.round(probe.published.get(commit.revision) - commit.at) : null,
      patchMs: Math.max(0, ...tiles.filter(canvas => canvas.dataset.rasterPatched != null || canvas.dataset.rasterCarried == null)
        .map(canvas => Number(canvas.dataset.renderMs || 0))),
      tiles: tiles.length,
      carried: tiles.filter(canvas => canvas.dataset.rasterCarried != null && canvas.dataset.rasterPatched == null).length,
      patched: tiles.filter(canvas => canvas.dataset.rasterPatched != null).length,
      rendered: tiles.filter(canvas => canvas.dataset.rasterCarried == null && canvas.dataset.rasterPatched == null).length,
      overview: overview ? `${diagnostic?.revision === commit?.revision ? diagnostic?.mode : 'none'}` : 'none',
    };
  }, { timeout: SHOWN_TIMEOUT_MS, from });
  const row = { label, ...result };
  console.log(`[dirty] ${JSON.stringify(row)}`);
  return row;
}

type Oracle = { tiles: number; differing: number; faint: number; maxDelta: number; worst: string };

// Every shown tile of every mounted sheet against a fresh render of the same tile at the shown revision.
async function oracle(page: Page, label: string): Promise<Oracle> {
  await page.waitForTimeout(800);
  const result = await page.evaluate(async (limit) => {
    const runtime = (window as any).__fernworkPdfDebugRuntime;
    let tiles = 0, differing = 0, faint = 0, maxDelta = 0, worst = '';
    for (const sheet of document.querySelectorAll<HTMLElement>('.oo-pdf-sheet[data-page-id]')) {
      const pageId = sheet.dataset.pageId!;
      const pageIndex = Math.max(0, (runtime.pageOrder || []).indexOf(pageId));
      // The tiles, and the page raster under them (the only one where the page is not tiled).
      const pageCanvas = sheet.querySelector<HTMLCanvasElement>('canvas.oo-pdf-page-canvas');
      for (const canvas of [...sheet.querySelectorAll<HTMLCanvasElement>('canvas.oo-pdf-page-tile.is-ready'),
        ...(pageCanvas?.dataset.renderEngine === 'pdfium-session' ? [pageCanvas] : [])]) {
        if (canvas.style.visibility === 'hidden' || !canvas.width || !canvas.height) continue;
        const shownRevision = Number(canvas.dataset.renderRevision);
        if (shownRevision !== runtime.engine.revision) continue;
        const scale = Number(canvas.dataset.rasterScale);
        if (!(scale > 0)) continue;
        const tile = canvas === pageCanvas ? null : { x: Number(canvas.dataset.tileX), y: Number(canvas.dataset.tileY),
          width: Number(canvas.dataset.tileW), height: Number(canvas.dataset.tileH) };
        const full = await runtime.engine.render({ pageId, pageIndex, scale, tile, rotation: 0,
          displayRotation: Number(canvas.dataset.displayRotation ?? canvas.dataset.paintedRotation ?? 0) / 90,
          annotationMode: 'semantic-overlays', hiddenNativeStableIds: [], hiddenAnnotationObjectNumbers: [],
          byteOrder: 'RGBA', priority: 0, jobId: `dirty-oracle-${crypto.randomUUID()}` });
        if (full.revision !== shownRevision) continue;
        const reference = full.pixels instanceof Uint8Array ? full.pixels : new Uint8Array(full.pixels);
        const shown = canvas.getContext('2d', { willReadFrequently: true })!
          .getImageData(0, 0, canvas.width, canvas.height).data;
        tiles += 1;
        if (full.width !== canvas.width || full.height !== canvas.height) {
          differing += canvas.width * canvas.height;
          worst = `size ${canvas.width}x${canvas.height} vs ${full.width}x${full.height}`;
          continue;
        }
        let tileDiffering = 0, tileMax = 0, first = '';
        let minX = Infinity, minY = Infinity, maxX = -1, maxY = -1;
        for (let offset = 0; offset < shown.length; offset += 4) {
          const delta = Math.max(Math.abs(shown[offset] - reference[offset]), Math.abs(shown[offset + 1] - reference[offset + 1]),
            Math.abs(shown[offset + 2] - reference[offset + 2]));
          if (!delta) continue;
          if (delta <= limit) { faint += 1; continue; }
          tileDiffering += 1;
          const px = (offset / 4) % canvas.width, py = Math.floor(offset / 4 / canvas.width);
          minX = Math.min(minX, px); maxX = Math.max(maxX, px); minY = Math.min(minY, py); maxY = Math.max(maxY, py);
          if (delta > tileMax) {
            tileMax = delta;
            first = `${(offset / 4) % canvas.width},${Math.floor(offset / 4 / canvas.width)}`;
          }
        }
        differing += tileDiffering;
        if (tileDiffering) {
          // Is the reference itself stable? A second render of the same raster.
          const again = await runtime.engine.render({ pageId, pageIndex, scale, tile, rotation: 0,
            displayRotation: Number(canvas.dataset.displayRotation ?? canvas.dataset.paintedRotation ?? 0) / 90,
            annotationMode: 'semantic-overlays', hiddenNativeStableIds: [], hiddenAnnotationObjectNumbers: [],
            byteOrder: 'RGBA', priority: 0, jobId: `dirty-oracle-again-${crypto.randomUUID()}` });
          const second = again.pixels instanceof Uint8Array ? again.pixels : new Uint8Array(again.pixels);
          let unstable = 0;
          for (let offset = 0; offset < second.length; offset += 1) if (second[offset] !== reference[offset]) unstable += 1;
          first += ` reference-unstable=${unstable}`;
        }
        if (tileMax > maxDelta) {
          maxDelta = tileMax;
          worst = `${tile ? `tile ${tile.x.toFixed(1)},${tile.y.toFixed(1)}` : 'page'} carried=${canvas.dataset.rasterCarried ?? '-'} ` +
            `patched=${canvas.dataset.rasterPatched ?? '-'} write=${canvas.dataset.rasterPatchWrite ?? '-'} ` +
            `px ${tileDiffering} at ${first} in ${minX},${minY}..${maxX},${maxY} of ${canvas.width}x${canvas.height} scale ${scale}`;
        }
      }
    }
    return { tiles, differing, faint, maxDelta, worst };
  }, MAX_CHANNEL_DELTA);
  console.log(`[dirty-oracle] ${label} ${JSON.stringify(result)}`);
  return result;
}

const results: Record<string, { measure?: Measure; oracle?: Oracle }> = {};
function record(testInfo: TestInfo, measured: Measure | null, checked: Oracle) {
  const label = measured?.label || 'check';
  testInfo.annotations.push({ type: `dirty ${label}`, description: JSON.stringify({ ...measured, oracle: checked }) });
  results[label] = { measure: measured || undefined, oracle: checked };
}

async function step(page: Page, testInfo: TestInfo, label: string, act: () => Promise<void>,
  budgetMs: number | Record<string, number>, failures: string[], { budget = true, onlyAffected = true } = {}) {
  const perPoint = typeof budgetMs === 'object' ? budgetMs[label] : undefined;
  if (typeof budgetMs === 'object' && budget && perPoint == null) throw new Error(`no budget for "${label}"`);
  const messung = budget ? tempo.start() : null;
  const measured = await measure(page, label, act);
  messung?.ende();
  const checked = await oracle(page, label);
  record(testInfo, measured, checked);
  if (checked.differing) failures.push(`${label}: ${checked.differing} px differ from a full render (${checked.worst})`);
  const wholePage = measured.tiles > 0 && measured.rendered >= measured.tiles;
  const limit = perPoint ?? (wholePage ? Math.max(budgetMs as number, GUARD_FULL_REPAINT_MS) : budgetMs as number);
  if (wholePage) testInfo.annotations.push({ type: 'whole-page repaint', description: `${label}: ${measured.shownMs} ms` });
  if (budget && measured.shownMs == null) failures.push(`${label}: never shown after the commit answered`);
  else if (messung) messung.unter(`${label}: shown after the commit answered`, measured.shownMs!, limit);
  // Where the worker named the changed rectangles, only their tiles may be drawn. It names none for page commands and
  // for the first GenerateContent of a page (also the first after a snapshot Undo): those repaint the page, as before.
  if (onlyAffected && measured.regions !== 'none' && measured.tiles > 2 &&
      measured.rendered + measured.patched >= measured.tiles) {
    failures.push(`${label}: all ${measured.tiles} shown tiles drawn again`);
  }
  return measured;
}

async function check(page: Page, testInfo: TestInfo, label: string, failures: string[]) {
  const checked = await oracle(page, label);
  record(testInfo, { label } as Measure, checked);
  if (checked.differing) failures.push(`${label}: ${checked.differing} px differ from a full render (${checked.worst})`);
}

// Before the next action: no Undo/Redo still settling (its inspection may hold the old text for a few seconds on a
// dense page; an action on it then targets text that no longer exists).
async function quiet(page: Page) {
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.mouse.move(2, 2);
  const settled = async () => await revision(page) === 0 ||
    await page.getByRole('button', { name: 'Undo', exact: true }).first().isEnabled() ||
    await page.getByRole('button', { name: 'Redo', exact: true }).first().isEnabled();
  await expect.poll(settled, { timeout: 60_000 }).toBe(true);
  await page.waitForTimeout(600);
}

async function editLine(page: Page, line: Locator, typed: string) {
  await quiet(page);
  await line.scrollIntoViewIfNeeded();
  await line.dblclick();
  await expect(page.locator('.oo-pdf-textbox textarea')).toBeFocused({ timeout: 30_000 });
  await page.waitForTimeout(1200);
  await page.keyboard.press('End');
  await page.keyboard.type(typed, { delay: 50 });
  await page.waitForTimeout(1200);
  return () => page.keyboard.press('Control+Enter');
}

async function selectLine(page: Page, line: Locator) {
  await quiet(page);
  await line.scrollIntoViewIfNeeded();
  await line.click();
  await expect(line).toHaveClass(/is-selected/u);
  await expect(page.locator('.oo-pdf-textbox textarea')).toHaveCount(0);
  await page.waitForTimeout(600);
}

async function bold(page: Page, line: Locator) {
  await selectLine(page, line);
  const bar = page.locator('.oo-pdf-mini-toolbar').first();
  await expect(bar).toBeAttached({ timeout: 15_000 });
  return () => bar.getByRole('button', { name: 'Bold', exact: true }).click();
}

const undo = (page: Page) => () => page.getByRole('button', { name: 'Undo', exact: true }).first().click();
const redo = (page: Page) => () => page.getByRole('button', { name: 'Redo', exact: true }).first().click();

async function zoomTo(page: Page, target: Locator, percent: number) {
  const level = page.locator('.oo-pdf-topbar, .oo-pdf-toolbar').getByRole('button', { name: /^\d+%$/ }).first();
  for (let step = 0; step < 40; step += 1) {
    if (Number(String(await level.textContent()).replace('%', '')) >= percent) break;
    await target.scrollIntoViewIfNeeded();
    const box = (await target.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -240);
    await page.keyboard.up('Control');
    await page.waitForTimeout(200);
  }
  await target.scrollIntoViewIfNeeded();
  await page.waitForTimeout(3000);
}

async function dragBy(page: Page, target: Locator, dx: number, dy: number) {
  await quiet(page);
  await target.scrollIntoViewIfNeeded();
  const box = (await target.boundingBox())!;
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let index = 1; index <= 8; index += 1) await page.mouse.move(x + dx * index / 8, y + dy * index / 8);
  return () => page.mouse.up();
}

// The steps on a large plan: a title line on page 1 (text, bold, move, delete and each Undo; points "<P>1 …"), then
// the first label of the map on page 2 (move, text and each Undo; "<P>2 …"). dense plan A uses P = U, the synthetic
// dense plan P = D.
async function bigPlan(page: Page, testInfo: TestInfo, prefix: string, B: Record<string, number>, title: string,
  mapText?: string) {
  const failures: string[] = [];
  const id = await page.locator(`.oo-pdf-textbox[data-source-text="${title}"]`).first().getAttribute('data-source-id');
  const line = page.locator(`.oo-pdf-textbox[data-source-id="${id}"]`);
  await zoomTo(page, line, 200);
  await step(page, testInfo, `${prefix}1 text`, await editLine(page, line, ' Nord'), B, failures);
  await step(page, testInfo, `${prefix}1 text undo`, undo(page), B, failures);
  await step(page, testInfo, `${prefix}1 bold`, await bold(page, line), B, failures);
  await step(page, testInfo, `${prefix}1 bold undo`, undo(page), B, failures);
  await step(page, testInfo, `${prefix}1 move`, await dragBy(page, line, 50, 30), B, failures);
  await step(page, testInfo, `${prefix}1 move undo`, undo(page), B, failures);
  await selectLine(page, line);
  // Judged per run only where the plan has a budget for it (not on dense plan A, see DENSE_PLAN_A_BUDGETS).
  await step(page, testInfo, `${prefix}1 delete`, () => page.keyboard.press('Delete'), B, failures,
    { budget: `${prefix}1 delete` in B });
  await step(page, testInfo, `${prefix}1 delete undo`, undo(page), B, failures);
  // The map (page 2, 43 518 objects): a label on it, moved and back.
  const mapLabel = page.locator(`.oo-pdf-sheet[data-page-index="1"] .oo-pdf-textbox${mapText ? `[data-source-text="${mapText}"]` : ''}`).first();
  await mapLabel.scrollIntoViewIfNeeded();
  await expect(mapLabel).toBeVisible({ timeout: 60_000 });
  await page.waitForTimeout(5000);
  await check(page, testInfo, `${prefix}2 before`, failures);
  await step(page, testInfo, `${prefix}2 move`, await dragBy(page, mapLabel, 40, 30), B, failures);
  await step(page, testInfo, `${prefix}2 move undo`, undo(page), B, failures);
  await step(page, testInfo, `${prefix}2 text`, await editLine(page, mapLabel, ' N'), B, failures);
  await step(page, testInfo, `${prefix}2 text undo`, undo(page), B, failures);
  console.log(`[dirty] summary ${JSON.stringify(results)}`);
  expect(failures).toEqual([]);
}

test.describe('commit repaints only what changed (PDF-A15 step 3, PDF-A1)', () => {
  test.describe.configure({ timeout: 600_000 });
  test.use({ viewport: { width: 1440, height: 900 } });

  test('test page: text, style, delete, paste, move, shape, Undo/Redo, then zoom and scroll', async ({ page }, testInfo) => {
    const fixture = testInfo.outputPath('tiled.pdf');
    writeFileSync(fixture, await tiledPdf());
    await open(page, fixture);
    await expect.poll(() => page.locator('canvas.oo-pdf-page-tile.is-ready').count(), { timeout: 30_000 }).toBeGreaterThan(2);
    const failures: string[] = [];
    const B = TEST_PAGE_BUDGETS;
    await check(page, testInfo, 'opened', failures);
    const first = page.locator('.oo-pdf-textbox[data-source-text="Erste Zeile Hallo"]');
    await step(page, testInfo, 'text', await editLine(page, first, ' Nord'), B, failures);
    await step(page, testInfo, 'text undo', undo(page), B, failures);
    await step(page, testInfo, 'text redo', redo(page), B, failures);
    const second = page.locator('.oo-pdf-textbox[data-source-text="Zweite Zeile Welt"]');
    await step(page, testInfo, 'bold', await bold(page, second), B, failures);
    await step(page, testInfo, 'bold undo', undo(page), B, failures);
    await step(page, testInfo, 'bold redo', redo(page), B, failures);
    const blue = page.locator('.oo-pdf-native-object[data-object-type="path"]').first();
    await step(page, testInfo, 'move', await dragBy(page, blue, 60, 40), B, failures);
    await step(page, testInfo, 'move undo', undo(page), B, failures);
    const third = page.locator('.oo-pdf-textbox[data-source-text="Dritte Zeile"]');
    await selectLine(page, third);
    await step(page, testInfo, 'delete', () => page.keyboard.press('Delete'), B, failures);
    await step(page, testInfo, 'delete undo', undo(page), B, failures);
    await selectLine(page, page.locator('.oo-pdf-textbox[data-source-text="Dritte Zeile"]'));
    await page.keyboard.press('Control+c');
    await step(page, testInfo, 'paste', () => page.keyboard.press('Control+v'), B, failures);
    await step(page, testInfo, 'paste undo', undo(page), B, failures);
    await quiet(page);
    await selectPdfTool(page, 'Rect');
    const surface = page.locator('.oo-pdf-page-surface').first();
    const box = (await surface.boundingBox())!;
    await page.mouse.move(box.x + 60, box.y + 260);
    await page.mouse.down();
    await page.mouse.move(box.x + 120, box.y + 300, { steps: 6 });
    await step(page, testInfo, 'shape', () => page.mouse.up(), B, failures);
    await step(page, testInfo, 'shape undo', undo(page), B, failures);
    await selectAllObjects(page);
    // A page command repaints the page whole; the text edit after it and both Undo stay exact.
    await quiet(page);
    await step(page, testInfo, 'page turn', () => rotatePage(page, 'right'), B, failures, { budget: false, onlyAffected: false });
    await page.waitForTimeout(1500);
    await step(page, testInfo, 'turned page text', await editLine(page,
      page.locator('.oo-pdf-textbox[data-source-text^="Erste Zeile Hallo"]'), ' Ost'), B, failures, { budget: false });
    await step(page, testInfo, 'turned page text undo', undo(page), B, failures, { budget: false });
    await step(page, testInfo, 'page turn undo', undo(page), B, failures, { budget: false, onlyAffected: false });
    // After all of that: other zoom levels and positions reuse nothing stale.
    await page.keyboard.press('Control+=');
    await page.waitForTimeout(2500);
    await check(page, testInfo, 'zoom in', failures);
    await page.locator('.oo-pdf-viewport').evaluate(node => { node.scrollBy(400, 300); });
    await page.waitForTimeout(2500);
    await check(page, testInfo, 'scroll', failures);
    await page.keyboard.press('Control+-');
    await page.waitForTimeout(2500);
    await check(page, testInfo, 'zoom out', failures);
    console.log(`[dirty] summary ${JSON.stringify(results)}`);
    expect(failures).toEqual([]);
  });

  test('turned page: text, delete and Undo keep every tile exact', async ({ page }, testInfo) => {
    const fixture = testInfo.outputPath('tiled-turned.pdf');
    writeFileSync(fixture, await tiledPdf({ rotate: 90 }));
    await open(page, fixture);
    await expect.poll(() => page.locator('canvas.oo-pdf-page-tile.is-ready').count(), { timeout: 30_000 }).toBeGreaterThan(2);
    const failures: string[] = [];
    const B = BUDGET_TEST_PAGE_MS;
    const first = page.locator('.oo-pdf-textbox[data-source-text="Erste Zeile Hallo"]');
    await step(page, testInfo, 'turned text', await editLine(page, first, ' Nord'), B, failures, { budget: false });
    await step(page, testInfo, 'turned text undo', undo(page), B, failures, { budget: false });
    await selectLine(page, page.locator('.oo-pdf-textbox[data-source-text="Dritte Zeile"]'));
    await step(page, testInfo, 'turned delete', () => page.keyboard.press('Delete'), B, failures, { budget: false });
    await step(page, testInfo, 'turned delete undo', undo(page), B, failures, { budget: false });
    expect(failures).toEqual([]);
  });

  test('dense plan A: text, style, delete, move and their Undo on page 1 and the map', async ({ page }, testInfo) => {
    test.skip(!existsSync(DENSE_PLAN_A), MISSING_PRIVATE_PDF);
    await open(page, DENSE_PLAN_A);
    await bigPlan(page, testInfo, 'U', DENSE_PLAN_A_BUDGETS, privateText('dense-plan-a', 'title'));
  });

  // The same steps on a made-up plan of the same build (test/fixtures/generate-dense-plan.mjs, made by
  // `npm run fixtures`): carries the time pairs of a bundle in the cloud, where the private plan is not.
  test('dense plan (synthetic): text, style, delete, move and their Undo on page 1 and the map', async ({ page }, testInfo) => {
    test.skip(!existsSync(DENSE_PLAN), `missing ${DENSE_PLAN}: npm run fixtures`);
    await open(page, DENSE_PLAN);
    await bigPlan(page, testInfo, 'D', DENSE_PLAN_LIMITS, DENSE_PLAN_TITLE, DENSE_PLAN_MAP_LABEL);
  });

  test('CAD plan: label text, style and their Undo/Redo', async ({ page }, testInfo) => {
    test.skip(!existsSync(CAD_PLAN), MISSING_PRIVATE_PDF);
    await open(page, CAD_PLAN);
    const failures: string[] = [];
    const B = BUDGET_PLAN_MS;
    const id = await page.locator('.oo-pdf-textbox[data-source-text^="788.70"]').first().getAttribute('data-source-id');
    const line = page.locator(`.oo-pdf-textbox[data-source-id="${id}"]`);
    await zoomTo(page, line, 300);
    await step(page, testInfo, 'CAD plan text', await editLine(page, line, ' N'), B, failures);
    await step(page, testInfo, 'CAD plan text undo', undo(page), B, failures);
    await step(page, testInfo, 'CAD plan text redo', redo(page), B, failures);
    await step(page, testInfo, 'CAD plan bold', await bold(page, line), B, failures);
    await step(page, testInfo, 'CAD plan bold undo', undo(page), B, failures);
    await selectLine(page, line);
    await step(page, testInfo, 'CAD plan delete', () => page.keyboard.press('Delete'), B, failures);
    await step(page, testInfo, 'CAD plan delete undo', undo(page), B, failures);
    console.log(`[dirty] summary ${JSON.stringify(results)}`);
    expect(failures).toEqual([]);
  });
});

// Both paths force a first whole-page write. The clip cuts one path, while the
// other changes colour between geometry and paint and has no clean paint span.
for (const clipped of [true, false]) {
  test(`cold path rewrite repaints the complete overview (clip=${clipped})`, async ({ page }, testInfo) => {
    const paths = await firstWritePlan(page, testInfo, clipped, 0, false);
    const failures: string[] = [];
    const run = (label: string, act: () => Promise<void>) =>
      step(page, testInfo, label, act, 0, failures, { budget: false });
    const first = await run('cold move', await dragBy(page, paths.first(), 34, 20));
    expect.soft(first.overview).toBe('full');
    await run('sibling', await dragBy(page, paths.last(), -25, -14));
    await run('undo sibling', undo(page));
    await run('undo cold move', undo(page));
    await run('redo cold move', redo(page));
    await run('redo sibling', redo(page));
    expect(failures).toEqual([]);
  });
}

async function firstWritePlan(page: Page, testInfo: TestInfo, clipped: boolean, rotation: number, siblings: boolean) {
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([600, 500]);
  if (rotation) sheet.setRotation(degrees(rotation));
  const path = clipped ? '120 200 100 90 re W n 0 0 1 rg 100 180 140 130 re f'
    : '100 180 140 130 re 0 0 1 rg f';
  const row = Array.from({ length: siblings ? 11 : 0 }, (_, i) =>
    `q 1 0 0 rg ${40 + i * 47} 75 29 30 re f Q`).join('\n');
  sheet.node.addContentStream(pdf.context.register(pdf.context.stream(
    `q ${path} Q\n${row}\nq 1 0 0 rg 360 200 120 90 re f Q\n`)));
  const fixture = testInfo.outputPath('first-write.pdf');
  writeFileSync(fixture, await pdf.save());
  await open(page, fixture);
  const paths = page.locator('.oo-pdf-native-object[data-object-type="path"]');
  await expect(paths).toHaveCount(siblings ? 13 : 2);
  return paths;
}

// Hold the actual first full result outside the render slot. A newer view or
// revision must not publish that render, even when it finishes successfully.
for (const race of ['zoom', 'rotated', 'second', 'undo']) {
  test(`early complete overview survives ${race} on a cold rewrite`, async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    const paths = await firstWritePlan(page, testInfo, true, race === 'rotated' ? 90 : 0, true);
    const start = await revision(page);
    const cold = start + 1;
    const sheet = page.locator('.oo-pdf-page-surface').first();
    const before = (await sheet.boundingBox())!.width;
    await page.evaluate(rev => {
      const w = window as any;
      const rt = w.__fernworkPdfDebugRuntime;
      const probe = w.firstProbe = { held: false, early: false, keys: [] as string[], outcome: 'none' };
      const track = rt.rasterPrefetches.track.bind(rt.rasterPrefetches);
      rt.rasterPrefetches.track = (key: string, job: Promise<any>) => {
        if (key.includes('@' + rev + ':') && key.endsWith(':page:semantic-overlays')) {
          probe.keys.push(key);
          job.then(() => w.firstProbe.outcome = 'ready', () => w.firstProbe.outcome = 'discarded');
        }
        return track(key, job);
      };
      window.addEventListener('fernwork:pdf-committed', (event: any) => {
        if (event.detail.revision === rev) queueMicrotask(() => { probe.early = probe.keys.length === 1; });
      });
      const hold = new Promise<void>(resolve => { w.releaseFirst = resolve; });
      w.__fernworkPdfTileGate = async (result: any) => {
        if (result.revision !== rev || result.tile || probe.held) return;
        probe.held = true;
        await hold;
      };
    }, cold);
    await (await dragBy(page, paths.first(), 34, 20))();
    await page.waitForFunction(() => (window as any).firstProbe.held);
    const newest = race === 'second' || race === 'undo' ? cold + 1 : cold;
    try {
      if (race === 'zoom') {
        await page.keyboard.press('Control+=');
        await expect.poll(async () => (await sheet.boundingBox())!.width).toBeGreaterThan(before + 1);
      }
      if (race === 'second') await (await dragBy(page, paths.nth(6), -15, -20))();
      if (race === 'undo') await undo(page)();
      await expect.poll(() => revision(page), { timeout: 15_000 }).toBe(newest);
    } finally {
      await page.evaluate(() => (window as any).releaseFirst());
    }
    await expect(sheet).toHaveAttribute('data-shown-revision', String(newest), { timeout: 15_000 });
    const checked = await oracle(page, race);
    expect(checked.tiles).toBeGreaterThan(0);
    expect(checked.differing).toBe(0);
    const result = await page.evaluate(() => (window as any).firstProbe);
    expect(result.early).toBe(true);
    expect(result.keys).toHaveLength(1);
    expect(result.outcome).toBe(race === 'rotated' ? 'ready' : 'discarded');
  });
}
