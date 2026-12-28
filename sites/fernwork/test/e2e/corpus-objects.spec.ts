import { privateAlias } from '../support/private-docs.mjs';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { ARTIFACTS, REPO_ROOT, clickAndDownload, openPdfTools, selectAllObjects, uploadPdf } from './util';

/**
 * Object-level sweep over the private real-world PDFs in test/pdfs.
 *
 * For each file, sampled page objects (text, image, path) go through:
 *   select      selection lands on the object with a sane, on-page box
 *   noop-edit   text only: enter and commit without typing -> no error/warning
 *   move        nudge right and back -> exported raster matches the baseline
 *   rotate      rotate 30° via the handle -> selection box is the rotated hull
 *   undo        undo every step -> exported raster matches the baseline
 * Every export must reopen with the original page count. Any error-level log
 * entry or warning toast during a step fails that step.
 *
 * Failures are posted to serve.py as reports (session `sweep-<date>`), in the
 * same format as manual debug captures. Gated by RUN_CORPUS_OBJECTS=1
 * (`npm run test:corpus:objects`).
 *
 * Env: SWEEP_FILES (comma-separated substrings), SWEEP_PAGES (default 2),
 * SWEEP_OBJECTS_PER_TYPE (default 2), SWEEP_PIXEL_TOLERANCE (default 0.002).
 * Known failures: test/fixtures/corpus-allowlist.json, ops `objects:*` or
 * `objects:<check>`.
 */

type ObjectType = 'text' | 'image' | 'path';
type Check = 'open' | 'select' | 'noop-edit' | 'move' | 'rotate' | 'undo';
type Target = { type: ObjectType; key: string; pageIndex: number };
type Failure = { check: Check; target?: Target; message: string; metrics?: Record<string, unknown> };
type LogEntry = { seq: number; t: number; level: string; event: string; data?: any };

const RUN = process.env.RUN_CORPUS_OBJECTS === '1';
const PDF_DIR = join(REPO_ROOT, 'test', 'pdfs');
const ALLOWLIST_PATH = join(REPO_ROOT, 'test', 'fixtures', 'corpus-allowlist.json');
const MAX_PAGES = Number(process.env.SWEEP_PAGES || 2);
const PER_TYPE = Number(process.env.SWEEP_OBJECTS_PER_TYPE || 2);
const PIXEL_TOLERANCE = Number(process.env.SWEEP_PIXEL_TOLERANCE || 0.002);
const FILTERS = (process.env.SWEEP_FILES || '').split(',').map(value => value.trim().toLowerCase()).filter(Boolean);
const SESSION = process.env.SWEEP_SESSION || (() => {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  return `sweep-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}`;
})();
const TYPE_SELECTORS: Record<ObjectType, string> = {
  text: '.oo-pdf-textbox[data-selection-key]',
  image: '.oo-pdf-imagebox[data-selection-key]',
  path: '.oo-pdf-native-object[data-object-type="path"][data-selection-key]',
};

const files = !RUN || !existsSync(PDF_DIR) ? [] : readdirSync(PDF_DIR)
  .filter(name => /\.pdf$/i.test(name) && statSync(join(PDF_DIR, name)).isFile())
  .filter(name => !FILTERS.length || FILTERS.some(filter => name.toLowerCase().includes(filter)))
  .sort((a, b) => a.localeCompare(b));

const allowlist: Record<string, string[]> = (() => {
  if (!existsSync(ALLOWLIST_PATH)) return {};
  try {
    return Object.fromEntries(Object.entries(JSON.parse(readFileSync(ALLOWLIST_PATH, 'utf8')))
      .filter(([key, value]) => !key.startsWith('_') && key !== '$schema' && Array.isArray(value))) as Record<string, string[]>;
  } catch { return {}; }
})();

function allowlisted(file: string, check: Check) {
  const ops = allowlist[file] || [];
  return ops.includes('*') || ops.includes('objects:*') || ops.includes(`objects:${check}`);
}

const logCursor = (page: Page) => page.evaluate(() => (window as any).__fernworkDebugLog?.seq ?? 0);
const logSince = (page: Page, seq: number) => page.evaluate(
  since => ((window as any).__fernworkDebugLog?.entries || []).filter((entry: any) => entry.seq > since),
  seq,
) as Promise<LogEntry[]>;
const historyDepth = (page: Page) => page.evaluate(
  () => Number((window as any).__fernworkDebugLog?.snapshot?.()?.pdf?.history?.past ?? 0),
);
const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));

function problems(entries: LogEntry[]) {
  return entries.filter(entry => entry.level === 'error' ||
    (entry.event === 'toast' && ['error', 'warning'].includes(entry.data?.type)));
}

function describeProblems(entries: LogEntry[]) {
  return problems(entries).map(entry => entry.event === 'toast'
    ? `${entry.data.type} toast: ${entry.data.message}`
    : `${entry.event}: ${entry.data?.message || entry.data?.code || JSON.stringify(entry.data || {})}`).join(' | ');
}

async function settle(page: Page) {
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
  await page.waitForTimeout(150);
}

/** Runs an action expected to commit; returns false when no revision followed. */
async function committed(page: Page, action: () => Promise<unknown>, timeout = 8_000) {
  const before = await revision(page);
  await action();
  try {
    await expect.poll(() => revision(page), { timeout }).toBeGreaterThan(before);
  } catch {
    await settle(page);
    return false;
  }
  await settle(page);
  return true;
}

function objectLocator(page: Page, target: Target) {
  return page.locator(`.oo-pdf-sheet[data-page-index="${target.pageIndex}"] [data-selection-key="${target.key.replace(/"/g, '\\"')}"]`).first();
}

async function sampleTargets(page: Page, pageIndex: number): Promise<Target[]> {
  const sheet = page.locator(`.oo-pdf-sheet[data-page-index="${pageIndex}"]`);
  if (!await sheet.count()) return [];
  await sheet.scrollIntoViewIfNeeded();
  await page.waitForTimeout(600);
  const targets: Target[] = [];
  for (const type of Object.keys(TYPE_SELECTORS) as ObjectType[]) {
    const keys = await sheet.locator(TYPE_SELECTORS[type]).evaluateAll(nodes => nodes
      .filter(node => {
        const rect = node.getBoundingClientRect();
        return !node.classList.contains('is-full-page-object') && Math.max(rect.width, rect.height) >= 4;
      })
      .map(node => node.getAttribute('data-selection-key') || ''));
    const unique = [...new Set(keys.filter(Boolean))];
    const picks = new Set<string>();
    for (let index = 0; index < Math.min(PER_TYPE, unique.length); index += 1) {
      picks.add(unique[Math.floor(index * unique.length / Math.min(PER_TYPE, unique.length))]);
    }
    for (const key of picks) targets.push({ type, key, pageIndex });
  }
  return targets;
}

async function exportPdf(page: Page, prefix: string) {
  await settle(page);
  const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), prefix);
  return bytes;
}

async function pageCount(bytes: Buffer) {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  return doc.getPageCount();
}

/** Renders both PDFs with pdf.js in the page and returns per-page pixel difference. */
async function rasterDiff(page: Page, baseline: Buffer, candidate: Buffer, pageIndexes: number[]) {
  return page.evaluate(async ({ a, b, pages }) => {
    const lib = (globalThis as any).pdfjsLib;
    const decode = (value: string) => Uint8Array.from(atob(value), char => char.charCodeAt(0));
    const [docA, docB] = await Promise.all([a, b].map(value => lib.getDocument({ data: decode(value) }).promise));
    const render = async (doc: any, index: number) => {
      const pdfPage = await doc.getPage(index + 1);
      const viewport = pdfPage.getViewport({ scale: 1 });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const context = canvas.getContext('2d', { willReadFrequently: true })!;
      await pdfPage.render({ canvasContext: context, viewport }).promise;
      return context.getImageData(0, 0, canvas.width, canvas.height);
    };
    const results: { pageIndex: number; ratio: number; sizeMismatch?: boolean; changedBox?: unknown }[] = [];
    for (const index of pages) {
      if (index >= docA.numPages || index >= docB.numPages) continue;
      const [imageA, imageB] = [await render(docA, index), await render(docB, index)];
      if (imageA.width !== imageB.width || imageA.height !== imageB.height) {
        results.push({ pageIndex: index, ratio: 1, sizeMismatch: true });
        continue;
      }
      let changed = 0;
      let minX = Infinity; let minY = Infinity; let maxX = -1; let maxY = -1;
      for (let offset = 0; offset < imageA.data.length; offset += 4) {
        const delta = Math.max(
          Math.abs(imageA.data[offset] - imageB.data[offset]),
          Math.abs(imageA.data[offset + 1] - imageB.data[offset + 1]),
          Math.abs(imageA.data[offset + 2] - imageB.data[offset + 2]),
        );
        if (delta <= 40) continue;
        changed += 1;
        const pixel = offset / 4;
        const x = pixel % imageA.width; const y = Math.floor(pixel / imageA.width);
        minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
      }
      results.push({
        pageIndex: index,
        ratio: changed / (imageA.width * imageA.height),
        changedBox: changed ? { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 } : null,
      });
    }
    await Promise.all([docA.destroy(), docB.destroy()]);
    return results;
  }, { a: baseline.toString('base64'), b: candidate.toString('base64'), pages: pageIndexes });
}

async function compareToBaseline(page: Page, baseline: Buffer, expectedPages: number, prefix: string, pageIndex: number) {
  const bytes = await exportPdf(page, prefix);
  const count = await pageCount(bytes);
  if (count !== expectedPages) return { message: `export has ${count} pages, expected ${expectedPages}` };
  const [diff] = await rasterDiff(page, baseline, bytes, [pageIndex]);
  if (diff && diff.ratio > PIXEL_TOLERANCE) {
    return { message: `page ${pageIndex + 1} differs from the baseline in ${(diff.ratio * 100).toFixed(2)}% of pixels`, diff };
  }
  return null;
}

async function postReport(page: Page, request: APIRequestContext, file: string, failure: Failure, events: LogEntry[]) {
  const where = failure.target ? ` p${failure.target.pageIndex + 1} ${failure.target.type}` : '';
  const snapshot = await page.evaluate(() => (window as any).__fernworkDebugLog?.snapshot?.() || {}).catch(() => ({}));
  const screenshot = await page.screenshot().then(png => `data:image/png;base64,${png.toString('base64')}`).catch(() => undefined);
  const response = await request.post('/__debug/report', {
    data: {
      kind: 'bug',
      source: 'sweep',
      note: `Sweep ${failure.check} ${file}${where}\n\n${failure.message}`,
      sessionId: SESSION,
      capturedAt: new Date().toISOString(),
      markerSeq: events.at(-1)?.seq,
      snapshot,
      events,
      screenshot,
      captureScreen: false,
      details: { file, check: failure.check, target: failure.target, message: failure.message, metrics: failure.metrics },
    },
  });
  return response.ok() ? (await response.json()).folder as string : `report failed: HTTP ${response.status()}`;
}

// Playwright restarts the worker after a failed file, so the summary lives on disk.
function recordSummary(entry: Record<string, unknown>) {
  const path = join(ARTIFACTS, 'corpus-objects-report.json');
  let report: { session: string; files: Record<string, unknown>[] } = { session: SESSION, files: [] };
  try {
    const existing = JSON.parse(readFileSync(path, 'utf8'));
    if (existing?.session === SESSION && Array.isArray(existing.files)) report = existing;
  } catch { /* first file of this session */ }
  report.files = report.files.filter(item => item.file !== entry.file).concat(entry);
  mkdirSync(ARTIFACTS, { recursive: true });
  writeFileSync(path, JSON.stringify(report, null, 2));
}

async function ensureSelected(page: Page, target: Target) {
  const node = objectLocator(page, target);
  await node.scrollIntoViewIfNeeded();
  await node.focus();
  if (!await node.evaluate(el => el.classList.contains('is-selected'))) await node.click({ force: true });
  return node;
}

// Traces would embed every base64 PDF and report payload; the reports replace them.
test.use({ trace: 'off', video: 'off' });

test.describe('Real-world PDF object sweep', () => {
  test.skip(!RUN, 'Set RUN_CORPUS_OBJECTS=1 (npm run test:corpus:objects) to run the object sweep.');
  test.skip(RUN && files.length === 0, 'No PDFs in test/pdfs match the sweep.');

  for (const [index, file] of files.entries()) {
    test(`objects: ${privateAlias(file, index)}`, async ({ page, request }) => {
      test.setTimeout(900_000);
      page.setDefaultTimeout(15_000);
      const failures: (Failure & { report?: string })[] = [];
      let tested = 0;
      const record = async (failure: Failure, fromSeq: number) => {
        if (allowlisted(file, failure.check)) return;
        const events = await logSince(page, Math.max(0, fromSeq - 1)).catch(() => [] as LogEntry[]);
        const report = await postReport(page, request, file, failure, events);
        failures.push({ ...failure, report });
      };

      await page.addInitScript(() => {
        try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } sessionStorage.clear(); localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {}
      });
      await openPdfTools(page, 'document');
      const openSeq = await logCursor(page);
      try {
        await uploadPdf(page, join(PDF_DIR, file));
        await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
      } catch (error: any) {
        await record({ check: 'open', message: `PDF did not open for editing: ${String(error?.message || error).split('\n')[0]}` }, openSeq);
        recordSummary({ file, tested, failures });
        expect.soft(failures, `${file}: see reports in ${SESSION}`).toEqual([]);
        return;
      }
      await settle(page);
      const openProblems = describeProblems(await logSince(page, openSeq));
      if (openProblems) await record({ check: 'open', message: openProblems }, openSeq);

      if ((await page.locator('.oo-pdf-drawer').getAttribute('class'))?.includes('is-open')) {
        await page.locator('.oo-pdf-drawer').getByRole('button', { name: 'Close', exact: true }).click();
      }
      await selectAllObjects(page);

      let baseline = await exportPdf(page, `sweep-baseline-${file}`);
      const expectedPages = await pageCount(baseline);

      for (let pageIndex = 0; pageIndex < Math.min(MAX_PAGES, expectedPages); pageIndex += 1) {
        for (const target of await sampleTargets(page, pageIndex)) {
          tested += 1;
          const objectSeq = await logCursor(page);
          const startDepth = await historyDepth(page);
          let commits = 0;
          const step = async (check: Check, run: () => Promise<Omit<Failure, 'check' | 'target'> | null>) => {
            const stepSeq = await logCursor(page);
            let failure: Omit<Failure, 'check' | 'target'> | null = null;
            try {
              failure = await run();
            } catch (error: any) {
              failure = { message: `step threw: ${String(error?.message || error).split('\n')[0]}` };
            }
            const logged = describeProblems(await logSince(page, stepSeq));
            if (logged) failure = { ...failure, message: [failure?.message, logged].filter(Boolean).join(' | ') };
            if (failure) await record({ check, target, ...failure }, objectSeq);
            return !failure;
          };

          const selectedOk = await step('select', async () => {
            const node = await ensureSelected(page, target);
            const state = await node.evaluate(el => {
              const rect = el.getBoundingClientRect();
              const sheet = el.closest('.oo-pdf-sheet')!.getBoundingClientRect();
              return {
                selected: el.classList.contains('is-selected'),
                box: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
                overlapsPage: rect.right > sheet.left && rect.left < sheet.right && rect.bottom > sheet.top && rect.top < sheet.bottom,
              };
            });
            if (!state.selected) return { message: 'object did not become selected', metrics: state };
            if (Math.max(state.box.width, state.box.height) < 2) return { message: 'selection box is degenerate', metrics: state };
            if (!state.overlapsPage) return { message: 'selection box lies outside the page', metrics: state };
            return null;
          });
          if (!selectedOk) continue;

          if (target.type === 'text') {
            await step('noop-edit', async () => {
              const node = await ensureSelected(page, target);
              await node.dblclick();
              const editor = page.locator('.oo-pdf-textbox textarea').first();
              if (!await editor.isVisible({ timeout: 3_000 }).catch(() => false)) return null;
              const before = await revision(page);
              await editor.press('Control+Enter');
              await page.waitForTimeout(800);
              await settle(page);
              const after = await revision(page);
              await page.keyboard.press('Escape');
              return after !== before ? { message: `an edit without typing created ${after - before} PDF revision(s)` } : null;
            });
          }

          await step('move', async () => {
            await ensureSelected(page, target);
            for (const key of ['ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowLeft', 'ArrowLeft', 'ArrowLeft']) {
              if (!await committed(page, () => page.keyboard.press(key))) {
                return commits === 0 && key === 'ArrowRight' ? null : { message: `nudge ${key} did not commit` };
              }
              commits += 1;
            }
            const mismatch = await compareToBaseline(page, baseline, expectedPages, `sweep-move-${file}`, pageIndex);
            return mismatch ? { message: `after moving right and back: ${mismatch.message}`, metrics: mismatch } : null;
          });

          await step('rotate', async () => {
            const node = await ensureSelected(page, target);
            const handle = page.locator('.oo-pdf-rotate-handle').first();
            if (!await handle.isVisible().catch(() => false)) return null;
            const before = await node.evaluate(el => {
              const rect = el.getBoundingClientRect();
              return { width: (el as HTMLElement).offsetWidth, height: (el as HTMLElement).offsetHeight,
                cx: rect.x + rect.width / 2, cy: rect.y + rect.height / 2 };
            });
            await handle.focus();
            for (let index = 0; index < 2; index += 1) {
              if (!await committed(page, () => page.keyboard.press('Shift+ArrowRight'), 15_000)) return null;
              commits += 1;
            }
            const after = await objectLocator(page, target).evaluate(el => {
              const rect = el.getBoundingClientRect();
              return { width: rect.width, height: rect.height, cx: rect.x + rect.width / 2, cy: rect.y + rect.height / 2 };
            }).catch(() => null);
            if (!after) return { message: 'object overlay disappeared after rotating' };
            const angle = Math.PI / 6;
            const expected = {
              width: before.width * Math.cos(angle) + before.height * Math.sin(angle),
              height: before.width * Math.sin(angle) + before.height * Math.cos(angle),
            };
            // Text frames carry line-height padding; flag clearly wrong boxes, not rounding.
            const tolerance = (value: number) => Math.max(6, value * 0.15);
            const metrics = { before, after, expected };
            if (Math.abs(after.width - expected.width) > tolerance(expected.width) ||
                Math.abs(after.height - expected.height) > tolerance(expected.height)) {
              return { message: `selection box after a 30° rotation is ${after.width.toFixed(1)}×${after.height.toFixed(1)} px, expected the rotated hull ${expected.width.toFixed(1)}×${expected.height.toFixed(1)} px`, metrics };
            }
            const drift = Math.hypot(after.cx - before.cx, after.cy - before.cy);
            if (drift > Math.max(4, 0.05 * Math.hypot(before.width, before.height))) {
              return { message: `object centre moved ${drift.toFixed(1)} px while rotating`, metrics };
            }
            return null;
          });

          const steps = (await historyDepth(page)) - startDepth;
          if (commits > 0 || steps > 0) {
            const undone = await step('undo', async () => {
              const undo = page.getByRole('button', { name: 'Undo', exact: true });
              for (let index = 0; index < steps; index += 1) {
                if (await undo.isDisabled()) return { message: `Undo became unavailable after ${index} of ${steps} steps` };
                if (!await committed(page, () => undo.click(), 15_000)) return { message: `Undo step ${index + 1} of ${steps} did not commit` };
              }
              const remaining = (await historyDepth(page)) - startDepth;
              if (remaining !== 0) return { message: `${remaining} history step(s) remain after undoing ${steps}` };
              const mismatch = await compareToBaseline(page, baseline, expectedPages, `sweep-undo-${file}`, pageIndex);
              return mismatch ? { message: `after undoing every step: ${mismatch.message}`, metrics: mismatch } : null;
            });
            // Keep one irreversible object from failing every later comparison.
            if (!undone) baseline = await exportPdf(page, `sweep-rebaseline-${file}`);
          }
          await page.keyboard.press('Escape');
        }
      }

      recordSummary({ file, tested, failures });
      expect.soft(failures, `${file}: ${failures.length} finding(s), reports in test/reports/${SESSION}`).toEqual([]);
    });
  }
});
