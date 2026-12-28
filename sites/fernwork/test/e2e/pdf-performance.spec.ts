import { test, expect, Browser, BrowserContext, CDPSession, Page } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { performance as nodePerformance } from 'node:perf_hooks';
import { join } from 'node:path';
import { PDFDocument, PDFName, StandardFonts, rgb } from 'pdf-lib';
import { ARTIFACTS, REPO_ROOT, fixturePath, openPdfTools, pathBar, switchTab, uploadPdf, clickZoom, selectAllObjects, selectableTypeState, setSelectableType, toggleSelectableType, chooseOptimizationMode, privatePdf } from './util';
import { tempo } from '../support/tempo';

const RUN_PERF = process.env.RUN_PDF_PERF === '1';
const REPEATS = Math.max(3, Number(process.env.PDF_PERF_REPEATS || 3));
const PERF_DIR = join(ARTIFACTS, 'performance');
const STRESS_PATH = join(PERF_DIR, 'large-pdf-session-stress.pdf');
const DENSE_VECTOR_PATH = join(PERF_DIR, 'dense-vector-session-stress-v2.pdf');

type LongTask = { startTime: number; duration: number };
type HeapMetrics = { jsHeapUsedBytes: number | null; jsHeapTotalBytes: number | null };
type OpenSample = {
  mode: 'cold' | 'warm';
  fixture: string;
  bytes: number;
  pages: number;
  shellReadyMs: number;
  totalToFirstCanvasMs: number;
  totalToSessionOpenMs: number;
  uploadToFirstCanvasMs: number;
  uploadToSessionOpenMs: number;
  mountedPages: number;
  pageCanvases: number;
  canvases: number;
  domNodes: number;
  longTaskCount: number;
  longTaskTotalMs: number;
  worstLongTaskMs: number;
  resourceTransferBytes: number;
  resourceDecodedBytes: number;
  heap: HeapMetrics;
};

type MetricSummary = {
  samples: number[];
  median: number;
  p95: number;
  min: number;
  max: number;
};

declare global {
  interface Window {
    __fwPerfLongTasks?: LongTask[];
    __fwPerfOpen?: {
      startedAt: number;
      firstCanvasAt?: number;
      sessionOpenAt?: number;
      stopped?: boolean;
    };
  }
}

function round(value: number, digits = 1) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function summarize(values: number[]): MetricSummary {
  const samples = values.map(value => round(value)).sort((left, right) => left - right);
  const middle = Math.floor(samples.length / 2);
  const median = samples.length % 2
    ? samples[middle]
    : (samples[middle - 1] + samples[middle]) / 2;
  return {
    samples,
    median: round(median),
    p95: samples[Math.max(0, Math.ceil(samples.length * 0.95) - 1)],
    min: samples[0],
    max: samples[samples.length - 1],
  };
}

function fileSize(path: string) {
  return statSync(path).size;
}

async function ensureStressFixture() {
  mkdirSync(PERF_DIR, { recursive: true });
  if (existsSync(STRESS_PATH) && fileSize(STRESS_PATH) > 8 * 1024 * 1024) return;
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  for (let pageIndex = 0; pageIndex < 120; pageIndex += 1) {
    const page = document.addPage([595, 842]);
    page.drawText(`Fernwork performance page ${pageIndex + 1} of 120`, {
      x: 42,
      y: 800,
      size: 14,
      font,
      color: rgb(0.08, 0.08, 0.08),
    });
    for (let column = 0; column < 12; column += 1) {
      const x = 42 + column * 42;
      page.drawLine({
        start: { x, y: 80 },
        end: { x: x + ((pageIndex + column) % 3), y: 770 },
        thickness: 0.5 + ((pageIndex + column) % 3) * 0.25,
        color: rgb(0.05, 0.35 + (column % 4) * 0.1, 0.2),
      });
    }
    for (let row = 0; row < 16; row += 1) {
      page.drawRectangle({
        x: 55 + ((row + pageIndex) % 5) * 4,
        y: 95 + row * 40,
        width: 460 - (row % 4) * 16,
        height: 12,
        color: rgb(0.08 + (row % 5) * 0.04, 0.5, 0.72),
        opacity: 0.45 + (row % 3) * 0.15,
      });
    }
  }
  // The deterministic, incompressible catalog payload exercises transfer,
  // parsing and the single-session byte ownership path without raster noise.
  const payload = new Uint8Array(8 * 1024 * 1024);
  let state = 0x1f123bb5;
  for (let index = 0; index < payload.length; index += 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    payload[index] = state >>> 24;
  }
  const payloadStream = document.context.stream(payload, {
    Type: PDFName.of('FernworkStressPayload'),
  });
  document.catalog.set(
    PDFName.of('FernworkStressPayload'),
    document.context.register(payloadStream),
  );
  writeFileSync(STRESS_PATH, await document.save({ useObjectStreams: false }));
}

async function ensureDenseVectorFixture() {
  mkdirSync(PERF_DIR, { recursive: true });
  if (existsSync(DENSE_VECTOR_PATH) && fileSize(DENSE_VECTOR_PATH) > 12 * 1024) return;
  const document = await PDFDocument.load(readFileSync(fixturePath('true-edit-vector-logo.pdf')));
  const page = document.getPage(0);
  for (let index = 0; index < 720; index += 1) {
    const column = index % 30;
    const row = Math.floor(index / 30);
    const x = 24 + column * 18.1;
    const y = 36 + row * 25.1;
    page.drawLine({
      start: { x, y },
      end: {
        x: x + 8 + ((index * 17) % 9),
        y: y + 4 + ((index * 29) % 13),
      },
      thickness: 0.35 + (index % 7) * 0.11,
      color: rgb(
        0.08 + (index % 11) * 0.025,
        0.18 + (index % 13) * 0.021,
        0.24 + (index % 17) * 0.019,
      ),
    });
  }
  for (let index = 0; index < 120; index += 1) {
    page.drawRectangle({
      x: 30 + (index % 12) * 44,
      y: 55 + Math.floor(index / 12) * 48,
      width: 12 + (index % 9),
      height: 7 + (index % 6),
      borderWidth: 0.4 + (index % 4) * 0.2,
      borderColor: rgb(0.12, 0.36 + (index % 5) * 0.06, 0.26),
      opacity: 0.2 + (index % 5) * 0.12,
    });
  }
  writeFileSync(DENSE_VECTOR_PATH, await document.save({ useObjectStreams: false }));
}

async function installMeasurementHooks(page: Page) {
  await page.addInitScript(() => {
    window.__fwPerfLongTasks = [];
    try {
      const observer = new PerformanceObserver(list => {
        for (const entry of list.getEntries()) {
          window.__fwPerfLongTasks!.push({
            startTime: entry.startTime,
            duration: entry.duration,
          });
        }
      });
      observer.observe({ type: 'longtask', buffered: true });
    } catch {
      // Long Task API is Chromium-specific. An empty list remains explicit in
      // the JSON result instead of silently inventing a value.
    }
    try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } } catch {}
    try { sessionStorage.clear(); } catch {}
  });
}

async function clearPersistedPdfWorkspace(page: Page) {
  await page.goto('/');
  await page.evaluate(async () => {
    try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } sessionStorage.clear(); } catch {}
    await new Promise<void>((resolve) => {
      const request = indexedDB.deleteDatabase('oo-pdf-workbench');
      request.onsuccess = () => resolve();
      request.onerror = () => resolve();
      request.onblocked = () => resolve();
    });
  });
}

async function cdpHeap(session: CDPSession): Promise<HeapMetrics> {
  const metrics = await session.send('Performance.getMetrics') as {
    metrics?: Array<{ name: string; value: number }>;
  };
  const byName = new Map((metrics.metrics || []).map(metric => [metric.name, metric.value]));
  return {
    jsHeapUsedBytes: byName.get('JSHeapUsedSize') ?? null,
    jsHeapTotalBytes: byName.get('JSHeapTotalSize') ?? null,
  };
}

async function startUploadClock(page: Page) {
  await page.evaluate(() => {
    const measurement: NonNullable<Window['__fwPerfOpen']> = {
      startedAt: performance.now(),
    };
    window.__fwPerfOpen = measurement;
    const poll = () => {
      const canvas = document.querySelector<HTMLCanvasElement>(
        '.oo-pdf-page-canvas[data-render-engine="pdfium-session"]',
      );
      if (measurement.firstCanvasAt == null && canvas && canvas.width > 0 && canvas.height > 0) {
        measurement.firstCanvasAt = performance.now();
      }
      const viewport = document.querySelector<HTMLElement>('.oo-pdf-viewport');
      if (measurement.sessionOpenAt == null && viewport?.dataset.pdfSessionStatus === 'open') {
        measurement.sessionOpenAt = performance.now();
      }
      if (measurement.firstCanvasAt == null || measurement.sessionOpenAt == null) {
        requestAnimationFrame(poll);
      } else {
        measurement.stopped = true;
      }
    };
    requestAnimationFrame(poll);
  });
}

async function collectOpenSample(
  page: Page,
  cdp: CDPSession,
  path: string,
  fixture: string,
  pages: number,
  mode: 'cold' | 'warm',
): Promise<OpenSample> {
  // A fresh page does not clear IndexedDB. Without this reset, later samples
  // restore every earlier benchmark document before the timed upload, making
  // both the measurements and the multi-minute runtime meaningless.
  await clearPersistedPdfWorkspace(page);
  const totalStartedAt = nodePerformance.now();
  await page.goto('/tools/pdf-tools#document');
  await page.waitForLoadState('domcontentloaded');
  await page.waitForFunction(() => (
    Boolean(document.querySelector('.oo-pdf-shell')) &&
    Boolean(document.querySelector('.oo-pdf-empty') || document.querySelector('.oo-pdf-topbar'))
  ));
  const shellReadyMs = nodePerformance.now() - totalStartedAt;
  await startUploadClock(page);
  const input = page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first();
  await input.waitFor({ state: 'attached' });
  await input.setInputFiles(path);
  await page.waitForFunction(() => window.__fwPerfOpen?.stopped === true, undefined, { timeout: 45_000 });
  const browserMetrics = await page.evaluate(() => {
    const open = window.__fwPerfOpen!;
    const now = performance.now();
    const tasks = (window.__fwPerfLongTasks || []).filter(task => (
      task.startTime >= open.startedAt && task.startTime <= now
    ));
    const resources = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
    return {
      uploadToFirstCanvasMs: open.firstCanvasAt! - open.startedAt,
      uploadToSessionOpenMs: open.sessionOpenAt! - open.startedAt,
      mountedPages: document.querySelectorAll(
        '.oo-pdf-sheet:not(.oo-pdf-sheet-placeholder)',
      ).length,
      pageCanvases: document.querySelectorAll('.oo-pdf-page-canvas').length,
      canvases: document.querySelectorAll('canvas').length,
      domNodes: document.querySelectorAll('*').length,
      longTaskCount: tasks.length,
      longTaskTotalMs: tasks.reduce((sum, task) => sum + task.duration, 0),
      worstLongTaskMs: Math.max(0, ...tasks.map(task => task.duration)),
      resourceTransferBytes: resources.reduce((sum, resource) => sum + resource.transferSize, 0),
      resourceDecodedBytes: resources.reduce((sum, resource) => sum + resource.decodedBodySize, 0),
    };
  });
  const totalNow = nodePerformance.now();
  return {
    mode,
    fixture,
    bytes: fileSize(path),
    pages,
    shellReadyMs: round(shellReadyMs),
    totalToFirstCanvasMs: round(shellReadyMs + browserMetrics.uploadToFirstCanvasMs),
    totalToSessionOpenMs: round(totalNow - totalStartedAt),
    uploadToFirstCanvasMs: round(browserMetrics.uploadToFirstCanvasMs),
    uploadToSessionOpenMs: round(browserMetrics.uploadToSessionOpenMs),
    mountedPages: browserMetrics.mountedPages,
    pageCanvases: browserMetrics.pageCanvases,
    canvases: browserMetrics.canvases,
    domNodes: browserMetrics.domNodes,
    longTaskCount: browserMetrics.longTaskCount,
    longTaskTotalMs: round(browserMetrics.longTaskTotalMs),
    worstLongTaskMs: round(browserMetrics.worstLongTaskMs),
    resourceTransferBytes: browserMetrics.resourceTransferBytes,
    resourceDecodedBytes: browserMetrics.resourceDecodedBytes,
    heap: await cdpHeap(cdp),
  };
}

async function pairedOpenSamples(
  browser: Browser,
  path: string,
  fixture: string,
  pages: number,
): Promise<[OpenSample, OpenSample]> {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  let page: Page | null = null;
  try {
    page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.clearBrowserCache');
    await cdp.send('Performance.enable');
    await installMeasurementHooks(page);
    const cold = await collectOpenSample(page, cdp, path, fixture, pages, 'cold');
    await page.close();

    // Keep the browser context and its HTTP/WASM caches, but use a clean page
    // so persisted editor state cannot make the warm result artificially cheap.
    page = await context.newPage();
    const warmCdp = await context.newCDPSession(page);
    await warmCdp.send('Performance.enable');
    await installMeasurementHooks(page);
    const warm = await collectOpenSample(page, warmCdp, path, fixture, pages, 'warm');
    return [cold, warm];
  } finally {
    await context.close();
  }
}

async function measureDomAction(page: Page, action: () => Promise<void>) {
  const before = await page.evaluate(() => performance.now());
  await action();
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  return round(await page.evaluate(start => performance.now() - start, before));
}

function gzipSize(path: string) {
  // CompressionStream matches the browser delivery format closely and avoids
  // assuming that a platform gzip executable is installed.
  const bytes = readFileSync(path);
  return import('node:zlib').then(({ gzipSync }) => gzipSync(bytes, { level: 9 }).byteLength);
}

async function bundleMetrics() {
  const files = {
    shellJs: join(REPO_ROOT, 'tools/vendor/pdf-tools/oo-pdf-tools.js'),
    shellCss: join(REPO_ROOT, 'tools/vendor/pdf-tools/oo-pdf-tools.css'),
    pdfiumWorker: join(REPO_ROOT, 'tools/vendor/pdf-tools/pdfium-worker.js'),
    pdfiumWasm: join(REPO_ROOT, 'tools/vendor/pdf-tools/pdfium.wasm'),
    qpdfWasm: join(REPO_ROOT, 'tools/vendor/pdf-tools/qpdf.wasm'),
    pdfjs: join(REPO_ROOT, 'tools/vendor/pdf-runtime/pdf.min.mjs'),
    pdfjsWorker: join(REPO_ROOT, 'tools/vendor/pdf-runtime/pdf.worker.min.mjs'),
    pdfLib: join(REPO_ROOT, 'tools/vendor/pdf-runtime/pdf-lib.esm.min.js'),
  };
  const result = {} as Record<keyof typeof files, { rawBytes: number; gzipBytes: number }>;
  for (const [name, path] of Object.entries(files)) {
    result[name as keyof typeof files] = {
      rawBytes: fileSize(path),
      gzipBytes: await gzipSize(path),
    };
  }
  const chunkDir = join(REPO_ROOT, 'tools/vendor/pdf-tools/chunks');
  const chunks: Record<string, { rawBytes: number; gzipBytes: number; loading: 'eager' | 'lazy' }> = {};
  const mainSource = readFileSync(files.shellJs, 'utf8');
  const eagerChunkNames = new Set(Array.from(
    mainSource.matchAll(/(?:from|import)"\.\/chunks\/([^"()]+\.js)"/g),
    match => match[1],
  ));
  if (existsSync(chunkDir)) {
    for (const name of readdirSync(chunkDir).filter(name => name.endsWith('.js')).sort()) {
      const path = join(chunkDir, name);
      chunks[name] = {
        rawBytes: fileSize(path),
        gzipBytes: await gzipSize(path),
        loading: eagerChunkNames.has(name) ? 'eager' : 'lazy',
      };
    }
  }
  const chunkTotals = (loading?: 'eager' | 'lazy') => Object.values(chunks)
    .filter(chunk => !loading || chunk.loading === loading)
    .reduce((total, chunk) => ({
      count: total.count + 1,
      rawBytes: total.rawBytes + chunk.rawBytes,
      gzipBytes: total.gzipBytes + chunk.gzipBytes,
    }), { count: 0, rawBytes: 0, gzipBytes: 0 });
  const eagerChunks = chunkTotals('eager');
  const lazyChunks = chunkTotals('lazy');
  const allChunks = chunkTotals();
  return {
    ...result,
    chunks,
    splitSummary: {
      mainEntry: result.shellJs,
      eagerChunks,
      initialEntryGraph: {
        rawBytes: result.shellJs.rawBytes + eagerChunks.rawBytes,
        gzipBytes: result.shellJs.gzipBytes + eagerChunks.gzipBytes,
      },
      lazyChunks,
      allChunks,
      allSplitJs: {
        rawBytes: result.shellJs.rawBytes + allChunks.rawBytes,
        gzipBytes: result.shellJs.gzipBytes + allChunks.gzipBytes,
      },
    },
  };
}

async function prepareInteractionPage(context: BrowserContext, fixture: string) {
  const page = await context.newPage();
  await installMeasurementHooks(page);
  await clearPersistedPdfWorkspace(page);
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status',
    'open',
    { timeout: 45_000 },
  );
  await page.evaluate(() => { window.__fwPerfLongTasks = []; });
  return page;
}

test.use({ trace: 'off', video: 'off', screenshot: 'off' });

test.describe.serial('PDF quantitative performance regression', () => {
  test.skip(!RUN_PERF, 'Set RUN_PDF_PERF=1 to execute the intentionally heavy PDF benchmark.');

  test('cold/warm open, interaction, path edit and output budgets', async ({ browser }, testInfo) => {
    test.setTimeout(15 * 60_000);
    await ensureStressFixture();
    await ensureDenseVectorFixture();

    const fixtures = [
      { name: 'text-basic.pdf', path: fixturePath('text-basic.pdf'), pages: 2 },
      { name: 'big.pdf', path: fixturePath('big.pdf'), pages: 50 },
      { name: 'large-pdf-session-stress.pdf', path: STRESS_PATH, pages: 120 },
    ];
    const openMessung = tempo.start();
    const openSamples: OpenSample[] = [];
    for (let repetition = 0; repetition < REPEATS; repetition += 1) {
      for (const fixture of fixtures) {
        const [cold, warm] = await pairedOpenSamples(
          browser,
          fixture.path,
          fixture.name,
          fixture.pages,
        );
        openSamples.push(cold, warm);
      }
    }

    openMessung.ende();
    const openSummary: Record<string, Record<string, MetricSummary>> = {};
    for (const fixture of fixtures) {
      openSummary[fixture.name] = {};
      for (const mode of ['cold', 'warm'] as const) {
        const samples = openSamples.filter(sample => sample.fixture === fixture.name && sample.mode === mode);
        for (const key of [
          'totalToFirstCanvasMs',
          'totalToSessionOpenMs',
          'uploadToFirstCanvasMs',
          'uploadToSessionOpenMs',
          'longTaskTotalMs',
          'worstLongTaskMs',
        ] as const) {
          openSummary[fixture.name][`${mode}.${key}`] = summarize(samples.map(sample => sample[key]));
        }
      }
    }

    // These limits are intentionally several times slower than the previously
    // observed ~899 ms 50-page local open. They catch material regressions
    // without pretending one development machine is a universal benchmark.
    const openBudgets = {
      'text-basic.pdf': { coldP95Ms: 3_000, warmP95Ms: 2_200, heapBytes: 220 * 1024 * 1024 },
      'big.pdf': { coldP95Ms: 6_000, warmP95Ms: 4_500, heapBytes: 350 * 1024 * 1024 },
      'large-pdf-session-stress.pdf': { coldP95Ms: 16_000, warmP95Ms: 12_000, heapBytes: 550 * 1024 * 1024 },
    };
    for (const fixture of fixtures) {
      const budget = openBudgets[fixture.name as keyof typeof openBudgets];
      openMessung.unter(`${fixture.name}: cold open to first canvas, p95`, openSummary[fixture.name]['cold.totalToFirstCanvasMs'].p95, budget.coldP95Ms);
      openMessung.unter(`${fixture.name}: warm open to first canvas, p95`, openSummary[fixture.name]['warm.totalToFirstCanvasMs'].p95, budget.warmP95Ms);
      const fixtureSamples = openSamples.filter(sample => sample.fixture === fixture.name);
      expect.soft(Math.max(...fixtureSamples.map(sample => sample.mountedPages))).toBeLessThanOrEqual(12);
      expect.soft(Math.max(...fixtureSamples.map(sample => sample.pageCanvases))).toBeLessThanOrEqual(12);
      expect.soft(Math.max(...fixtureSamples.map(sample => sample.canvases))).toBeLessThanOrEqual(28);
      expect.soft(Math.max(...fixtureSamples.map(sample => sample.domNodes))).toBeLessThanOrEqual(8_000);
      openMessung.unter(`${fixture.name}: worst long task`, Math.max(...fixtureSamples.map(sample => sample.worstLongTaskMs)), 2_000);
      const heaps = fixtureSamples.map(sample => sample.heap.jsHeapUsedBytes).filter((value): value is number => value != null);
      if (heaps.length) expect.soft(Math.max(...heaps)).toBeLessThanOrEqual(budget.heapBytes);
    }

    const messung = tempo.start();
    const interactionContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const interaction: Record<string, unknown> = {};
    try {
      const page = await prepareInteractionPage(interactionContext, fixturePath('big.pdf'));
      const zoomDurations: number[] = [];
      for (let index = 0; index < 6; index += 1) {
        const pill = page.locator('.oo-pdf-view-controls .oo-pdf-page-pill').first();
        const before = await pill.textContent();
        zoomDurations.push(await measureDomAction(page, async () => {
          await clickZoom(page, 'in');
          await expect(pill).not.toHaveText(before || '', { timeout: 5_000 });
        }));
      }
      interaction.zoomMs = summarize(zoomDurations);

      await page.getByRole('button', { name: /^Pan$/ }).click();
      const viewport = page.locator('.oo-pdf-viewport');
      const viewportBox = await viewport.boundingBox();
      expect(viewportBox).toBeTruthy();
      await viewport.evaluate(node => { node.scrollTop = 900; });
      const panDurations: number[] = [];
      for (let index = 0; index < 3; index += 1) {
        const before = await viewport.evaluate(node => node.scrollTop);
        panDurations.push(await measureDomAction(page, async () => {
          const x = viewportBox!.x + viewportBox!.width * 0.52;
          const y = viewportBox!.y + viewportBox!.height * 0.58;
          await page.mouse.move(x, y);
          await page.mouse.down();
          await page.mouse.move(x, y - 90, { steps: 8 });
          await page.mouse.up();
          await expect.poll(() => viewport.evaluate(node => node.scrollTop)).toBeGreaterThan(before);
        }));
      }
      interaction.panMs = summarize(panDurations);

      const exportStarted = nodePerformance.now();
      const exportDownload = page.waitForEvent('download', { timeout: 30_000 });
      await page.getByRole('button', { name: /^Save PDF$/ }).click();
      const exportResult = await exportDownload;
      const exportPath = join(PERF_DIR, 'big-export.pdf');
      await exportResult.saveAs(exportPath);
      interaction.export = {
        durationMs: round(nodePerformance.now() - exportStarted),
        bytes: fileSize(exportPath),
      };

      await switchTab(page, 'optimize');
      await chooseOptimizationMode(page, 'vector');
      const optimizeStarted = nodePerformance.now();
      const optimizeDownload = page.waitForEvent('download', { timeout: 60_000 });
      await page.getByRole('button', { name: 'Optimize copy' }).click();
      const optimized = await optimizeDownload.catch(async error => {
        // The owned context closes in finally; capture the real failure state
        // before that teardown removes the evidence of an export rejection.
        await testInfo.attach('optimization-failure-state', {
          body: JSON.stringify(await page.evaluate(() => ({
            url: location.href,
            shellText: document.querySelector('.oo-pdf-shell')?.textContent,
            notifications: [...document.querySelectorAll('.toast, [role="alert"]')]
              .map(node => node.textContent),
            session: (window as any).__fernworkPdfSession,
          }))),
          contentType: 'application/json',
        });
        await testInfo.attach('optimization-failure-screen', {
          body: await page.screenshot(), contentType: 'image/png',
        });
        throw error;
      });
      const optimizedPath = join(PERF_DIR, 'big-lossless-optimized.pdf');
      await optimized.saveAs(optimizedPath);
      interaction.losslessOptimize = {
        durationMs: round(nodePerformance.now() - optimizeStarted),
        bytes: fileSize(optimizedPath),
        sourceBytes: fileSize(fixturePath('big.pdf')),
      };
      await page.close();

      const denseFixture = existsSync(privatePdf('transparent-plan'))
        ? privatePdf('transparent-plan')
        : DENSE_VECTOR_PATH;
      const densePage = await prepareInteractionPage(interactionContext, denseFixture);
      await selectAllObjects(densePage);
      const filterBar = densePage.locator('.oo-pdf-object-filter-bar');
      const pathActivationDurations: number[] = [];
      for (let index = 0; index < 3; index += 1) {
        if (await selectableTypeState(densePage, 'Paths')) {
          await toggleSelectableType(densePage, 'Paths');
          await expect(await selectableTypeState(densePage, 'Paths')).toBe(false);
        }
        pathActivationDurations.push(await measureDomAction(densePage, async () => {
          await toggleSelectableType(densePage, 'Paths');
          await expect(await selectableTypeState(densePage, 'Paths')).toBe(true);
          await expect.poll(
            () => densePage.locator('.oo-pdf-native-object[data-object-type="path"]').count(),
            { timeout: 30_000 },
          ).toBeGreaterThan(0);
        }));
      }
      interaction.denseFixture = denseFixture.replace(`${REPO_ROOT}/`, '');
      interaction.pathFilterActivationMs = summarize(pathActivationDurations);
      const targetPath = densePage.locator('.oo-pdf-native-object[data-object-type="path"]').first();
      const selectionDurations: number[] = [];
      for (let index = 0; index < 3; index += 1) {
        await densePage.keyboard.press('Escape');
        selectionDurations.push(await measureDomAction(densePage, async () => {
          await targetPath.dispatchEvent('pointerdown', {
            pointerId: 171 + index,
            pointerType: 'mouse',
            isPrimary: true,
            buttons: 1,
          });
          await targetPath.dispatchEvent('pointerup', {
            pointerId: 171 + index,
            pointerType: 'mouse',
            isPrimary: true,
            buttons: 0,
          });
          await expect(targetPath).toHaveClass(/is-selected/);
        }));
      }
      interaction.pathSelectionMs = summarize(selectionDurations);
      interaction.denseDom = await densePage.evaluate(() => ({
        domNodes: document.querySelectorAll('*').length,
        canvases: document.querySelectorAll('canvas').length,
        textHandles: document.querySelectorAll('.oo-pdf-textbox').length,
        pathHandles: document.querySelectorAll('.oo-pdf-native-object[data-object-type="path"]').length,
      }));
      const denseEditablePath = densePage
        .locator('.oo-pdf-native-object[data-object-type="path"][data-path-editable="true"]')
        .first();
      await expect(denseEditablePath).toBeVisible();
      const denseEditablePathId = await denseEditablePath.getAttribute('data-source-id') || '';
      await denseEditablePath.focus();
      expect(denseEditablePathId).toBeTruthy();
      const denseEnterMs = await measureDomAction(densePage, async () => {
        await densePage.getByRole('button', { name: 'Edit path points' }).click();
        await expect(densePage.getByRole('dialog', { name: 'Path isolation editor' })).toBeVisible();
      });
      const denseEditor = densePage.getByRole('dialog', { name: 'Path isolation editor' });
      const densePoint = denseEditor.locator('.oo-pdf-path-point.is-anchor').first();
      const densePointBefore = await densePoint.getAttribute('style');
      const denseNudgeMs = await measureDomAction(densePage, async () => {
        await densePoint.press('ArrowRight');
        await expect.poll(() => densePoint.getAttribute('style')).not.toBe(densePointBefore);
      });
      const denseRevisionBefore = await densePage.evaluate(
        () => (window as any).__fernworkPdfSession?.revision || 0,
      );
      const denseCommitMs = await measureDomAction(densePage, async () => {
        await pathBar(page).getByRole('button', { name: 'Apply path' }).click();
        await expect.poll(
          () => densePage.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0),
          { timeout: 30_000 },
        ).toBeGreaterThan(denseRevisionBefore);
      });
      const denseRevisionAfter = await densePage.evaluate(
        () => (window as any).__fernworkPdfSession?.revision || 0,
      );
      const denseUndoMs = await measureDomAction(densePage, async () => {
        await densePage.getByRole('button', { name: 'Undo' }).click();
        await expect.poll(
          () => densePage.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0),
          { timeout: 30_000 },
        ).toBeGreaterThan(denseRevisionAfter);
      });
      const denseRevisionAfterUndo = await densePage.evaluate(
        () => (window as any).__fernworkPdfSession?.revision || 0,
      );
      const denseRedoMs = await measureDomAction(densePage, async () => {
        await densePage.getByRole('button', { name: 'Redo' }).click();
        await expect.poll(
          () => densePage.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0),
          { timeout: 30_000 },
        ).toBeGreaterThan(denseRevisionAfterUndo);
      });
      const denseExportStartedAt = nodePerformance.now();
      const [denseDownload] = await Promise.all([
        densePage.waitForEvent('download'),
        densePage.getByRole('button', { name: /^Save PDF$/ }).click(),
      ]);
      const denseExportPath = await denseDownload.path();
      expect(denseExportPath).toBeTruthy();
      const denseExportBytes = fileSize(denseExportPath!);
      interaction.densePathIsolation = {
        sourceId: denseEditablePathId,
        enterDurationMs: denseEnterMs,
        nudgeDurationMs: denseNudgeMs,
        commitDurationMs: denseCommitMs,
        undoDurationMs: denseUndoMs,
        redoDurationMs: denseRedoMs,
        exportDurationMs: round(nodePerformance.now() - denseExportStartedAt),
        sourceBytes: fileSize(denseFixture),
        exportBytes: denseExportBytes,
        outputSizeRatio: round(denseExportBytes / fileSize(denseFixture), 3),
      };
      await densePage.close();

      const pathPage = await prepareInteractionPage(
        interactionContext,
        fixturePath('true-edit-vector-logo.pdf'),
      );
      await selectAllObjects(pathPage);
      await setSelectableType(pathPage, 'Paths', true);
      const firstEditablePath = pathPage.locator('.oo-pdf-native-object[data-object-type="path"]').first();
      const editablePathId = await firstEditablePath.getAttribute('data-source-id');
      expect(editablePathId).toBeTruthy();
      // Selection changes z-order, so keep the stable id instead of retaining
      // a dynamic `.first()` locator that can silently point at another path.
      const editablePath = pathPage.locator(
        `.oo-pdf-native-object[data-source-id="${editablePathId!.replace(/"/g, '\\"')}"]`,
      );
      await editablePath.focus();
      await expect(editablePath).toHaveClass(/is-selected/);
      const enterDurationMs = await measureDomAction(pathPage, async () => {
        await pathPage.getByRole('button', { name: 'Edit path points' }).click();
        await expect(pathPage.getByRole('dialog', { name: 'Path isolation editor' })).toBeVisible();
      });
      const editor = pathPage.getByRole('dialog', { name: 'Path isolation editor' });
      const point = editor.locator('.oo-pdf-path-point.is-anchor').first();
      const nudgeDurations: number[] = [];
      for (let index = 0; index < 3; index += 1) {
        const before = await point.getAttribute('style');
        nudgeDurations.push(await measureDomAction(pathPage, async () => {
          await point.press(index % 2 ? 'ArrowLeft' : 'ArrowRight');
          await expect.poll(() => point.getAttribute('style')).not.toBe(before);
        }));
      }
      const revisionBefore = await pathPage.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0);
      const commitDurationMs = await measureDomAction(pathPage, async () => {
        await pathBar(page).getByRole('button', { name: 'Apply path' }).click();
        await expect(editor).toHaveCount(0);
        await expect.poll(
          () => pathPage.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0),
          { timeout: 30_000 },
        ).toBeGreaterThan(revisionBefore);
      });
      const pathCommitState = await pathPage.evaluate((before) => ({
        revisionBefore: before,
        revisionAfter: (window as any).__fernworkPdfSession?.revision || 0,
        report: (window as any).__fernworkLastPdfApplyReport || null,
      }), revisionBefore);
      const undoDurationMs = await measureDomAction(pathPage, async () => {
        await pathPage.getByRole('button', { name: 'Undo' }).click();
        await expect.poll(
          () => pathPage.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0),
          { timeout: 30_000 },
        ).toBeGreaterThan(pathCommitState.revisionAfter);
      });
      const revisionAfterUndo = await pathPage.evaluate(
        () => (window as any).__fernworkPdfSession?.revision || 0,
      );
      const redoDurationMs = await measureDomAction(pathPage, async () => {
        await pathPage.getByRole('button', { name: 'Redo' }).click();
        await expect.poll(
          () => pathPage.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0),
          { timeout: 30_000 },
        ).toBeGreaterThan(revisionAfterUndo);
      });
      const revisionAfterRedo = await pathPage.evaluate(
        () => (window as any).__fernworkPdfSession?.revision || 0,
      );
      interaction.pathIsolation = {
        enterDurationMs,
        nudgeMs: summarize(nudgeDurations),
        commitDurationMs,
        commitSucceeded: pathCommitState.revisionAfter > revisionBefore,
        ...pathCommitState,
        undoDurationMs,
        redoDurationMs,
        revisionAfterUndo,
        revisionAfterRedo,
      };
      interaction.longTasks = await pathPage.evaluate(() => ({
        count: (window.__fwPerfLongTasks || []).length,
        totalMs: Math.round(
          (window.__fwPerfLongTasks || []).reduce((sum, task) => sum + task.duration, 0) * 10,
        ) / 10,
        worstMs: Math.round(
          Math.max(0, ...(window.__fwPerfLongTasks || []).map(task => task.duration)) * 10,
        ) / 10,
      }));
      await pathPage.close();
    } finally {
      await interactionContext.close();
    }

    const zoom = interaction.zoomMs as MetricSummary;
    const pan = interaction.panMs as MetricSummary;
    const filter = interaction.pathFilterActivationMs as MetricSummary;
    const selection = interaction.pathSelectionMs as MetricSummary;
    const pathIsolation = interaction.pathIsolation as {
      enterDurationMs: number;
      nudgeMs: MetricSummary;
      commitDurationMs: number;
      commitSucceeded: boolean;
      revisionBefore: number;
      revisionAfter: number;
      undoDurationMs: number;
      redoDurationMs: number;
      revisionAfterUndo: number;
      revisionAfterRedo: number;
    };
    const densePathIsolation = interaction.densePathIsolation as {
      enterDurationMs: number;
      nudgeDurationMs: number;
      commitDurationMs: number;
      undoDurationMs: number;
      redoDurationMs: number;
      exportDurationMs: number;
      outputSizeRatio: number;
    };
    messung.unter('zoom, p95', zoom.p95, 1_000);
    messung.unter('pan, p95', pan.p95, 1_000);
    messung.unter('filter, p95', filter.p95, 5_000);
    messung.unter('selection, p95', selection.p95, 1_000);
    messung.unter('pathIsolation.enterDurationMs', pathIsolation.enterDurationMs, 3_000);
    messung.unter('pathIsolation.nudgeMs.p95', pathIsolation.nudgeMs.p95, 500);
    messung.unter('pathIsolation.commitDurationMs', pathIsolation.commitDurationMs, 10_000);
    expect.soft(pathIsolation.commitSucceeded).toBe(true);
    messung.unter('pathIsolation.undoDurationMs', pathIsolation.undoDurationMs, 10_000);
    messung.unter('pathIsolation.redoDurationMs', pathIsolation.redoDurationMs, 10_000);
    messung.unter('densePathIsolation.enterDurationMs', densePathIsolation.enterDurationMs, 3_000);
    messung.unter('densePathIsolation.nudgeDurationMs', densePathIsolation.nudgeDurationMs, 500);
    messung.unter('densePathIsolation.commitDurationMs', densePathIsolation.commitDurationMs, 5_000);
    messung.unter('densePathIsolation.undoDurationMs', densePathIsolation.undoDurationMs, 5_000);
    messung.unter('densePathIsolation.redoDurationMs', densePathIsolation.redoDurationMs, 5_000);
    messung.unter('densePathIsolation.exportDurationMs', densePathIsolation.exportDurationMs, 8_000);
    expect.soft(densePathIsolation.outputSizeRatio).toBeLessThanOrEqual(1.5);
    messung.unter('export', (interaction.export as { durationMs: number }).durationMs, 8_000);
    messung.unter('losslessOptimize', (interaction.losslessOptimize as { durationMs: number }).durationMs, 20_000);

    const bundles = await bundleMetrics();
    expect.soft(bundles.shellJs.rawBytes).toBeLessThanOrEqual(2_500_000);
    expect.soft(bundles.shellJs.gzipBytes).toBeLessThanOrEqual(900_000);
    expect.soft(bundles.pdfiumWorker.rawBytes).toBeLessThanOrEqual(1_500_000);
    expect.soft(bundles.pdfiumWorker.gzipBytes).toBeLessThanOrEqual(600_000);
    expect.soft(bundles.pdfiumWasm.rawBytes).toBeLessThanOrEqual(5 * 1024 * 1024);
    expect.soft(bundles.qpdfWasm.rawBytes).toBeLessThanOrEqual(2.5 * 1024 * 1024);
    expect.soft(bundles.splitSummary.initialEntryGraph.gzipBytes).toBeLessThanOrEqual(900_000);
    expect.soft(bundles.splitSummary.lazyChunks.gzipBytes).toBeLessThanOrEqual(400_000);

    const report = {
      generatedAt: new Date().toISOString(),
      environment: {
        repeats: REPEATS,
        browser: browser.browserType().name(),
        platform: process.platform,
        arch: process.arch,
        node: process.version,
        previousAuditReference: '50-page UI open approximately 899 ms (PDF_TOOLS_AUDIT_2026-09-01.md)',
      },
      budgets: {
        open: openBudgets,
        interactionMs: {
          zoomP95: 1_000,
          panP95: 1_000,
          pathFilterP95: 5_000,
          pathSelectionP95: 1_000,
          pathIsolationEnter: 3_000,
          pathPointNudgeP95: 500,
          pathCommit: 10_000,
          pathUndo: 10_000,
          pathRedo: 10_000,
          densePathCommit: 5_000,
          densePathUndo: 5_000,
          densePathRedo: 5_000,
          densePathOutputSizeRatio: 1.5,
          export: 8_000,
          losslessOptimize: 20_000,
        },
      },
      openSamples,
      openSummary,
      interaction,
      bundles,
    };
    const reportPath = join(PERF_DIR, 'pdf-performance-results.json');
    writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
    await testInfo.attach('pdf-performance-results', {
      path: reportPath,
      contentType: 'application/json',
    });
  });
});
