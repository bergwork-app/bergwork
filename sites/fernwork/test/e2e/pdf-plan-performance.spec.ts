import { test, expect } from '@playwright/test';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { privatePdf, ARTIFACTS, setSelectableType, MISSING_PRIVATE_PDF } from './util';
import { openRealPdf } from './real-pdf-util';
import { tempo } from '../support/tempo';

const PLAN_PDF = privatePdf('cad-plan');
const OUT_DIR = join(ARTIFACTS, 'live-edit-real-regressions');

// Recording every frame changes the quantity being measured. Match the
// dedicated quantitative PDF benchmark: retain metrics and assertions,
// but exclude video encoding and tracing from latency measurements.
// Playwright requires these worker-level options at the file's top level.
test.use({ trace: 'off', video: 'off', screenshot: 'off' });
test.beforeAll(() => mkdirSync(OUT_DIR, { recursive: true }));

test('keeps the ultrawide plan inside raster, DOM, and move latency budgets', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  test.skip(!existsSync(PLAN_PDF), MISSING_PRIVATE_PDF);
  await page.addInitScript(() => {
    (window as any).__fernworkPlanLongTasks = [];
    try {
      const observer = new PerformanceObserver(list => {
        for (const entry of list.getEntries()) {
          (window as any).__fernworkPlanLongTasks.push(entry.duration);
        }
      });
      observer.observe({ type: 'longtask', buffered: true });
    } catch {
      // Chromium exposes Long Tasks; retaining an empty list keeps the
      // metric explicit on browsers that do not.
    }
  });

  const openStartedAt = Date.now();
  await openRealPdf(page, PLAN_PDF);
  const openDurationMs = Date.now() - openStartedAt;
  await expect(page.locator('.oo-pdf-imagebox')).toHaveCount(12, { timeout: 30_000 });
  const baseCanvas = page.locator('.oo-pdf-page-canvas').first();
  await expect(baseCanvas).toHaveAttribute('data-render-scale', /\d/u, { timeout: 30_000 });
  await expect.poll(() => page.locator('.oo-pdf-page-tile.is-ready').count(), { timeout: 30_000 })
    .toBeGreaterThan(0);
  await expect(baseCanvas).toHaveAttribute('data-tile-covered', 'true', { timeout: 30_000 });

  const rasterBefore = await page.evaluate(() => {
    const canvases = [...document.querySelectorAll<HTMLCanvasElement>('.oo-pdf-page-canvas, .oo-pdf-page-tile')];
    const base = canvases.find(canvas => canvas.classList.contains('oo-pdf-page-canvas'));
    return {
      basePixels: base ? base.width * base.height : 0,
      totalPixels: canvases.reduce((sum, canvas) => sum + canvas.width * canvas.height, 0),
      // Atomic publication mounts a standby tile canvas with a 0×0 backing
      // store. Count allocated rasters for the original memory budget while
      // reporting all DOM canvas elements separately.
      backedCanvases: canvases.filter(canvas => canvas.width * canvas.height > 0).length,
      canvasElements: canvases.length,
      domNodes: document.querySelectorAll('*').length,
    };
  });
  expect(rasterBefore.basePixels).toBeGreaterThan(0);
  expect(rasterBefore.basePixels).toBeLessThanOrEqual(3_100_000);
  expect(rasterBefore.totalPixels).toBeLessThanOrEqual(8_000_000);
  expect(rasterBefore.backedCanvases).toBeLessThanOrEqual(12);

  const messung = tempo.start();
  const pathActivationStartedAt = Date.now();
  await setSelectableType(page, 'Paths', true);
  await expect.poll(
    () => page.locator('.oo-pdf-native-object[data-object-type="path"]').count(),
    { timeout: 30_000 },
  ).toBeGreaterThan(0);
  const pathActivationMs = Date.now() - pathActivationStartedAt;
  const pathHandles = await page.locator('.oo-pdf-native-object[data-object-type="path"]').count();
  const domWithPaths = await page.locator('html').evaluate(() => document.querySelectorAll('*').length);
  console.log('path budget', { pathHandles, domWithPaths, pathActivationMs });
  // The file contains 956 paths. Only the visible window plus overscan may
  // mount, otherwise this page recreates the old all-page DOM bottleneck.
  expect(pathHandles).toBeLessThan(600);
  expect(domWithPaths).toBeLessThan(5_000);
  messung.unter('paths selectable', pathActivationMs, 5_000);

  const panMessung = tempo.start();
  const selectPathPan = await page.locator('.oo-pdf-viewport').evaluate(async (node: HTMLElement) => {
    const maxScroll = Math.max(0, node.scrollWidth - node.clientWidth);
    const start = Math.min(node.scrollLeft, maxScroll);
    const distance = Math.min(2_000, Math.max(400, maxScroll - start));
    const durations: number[] = [];
    let previous = performance.now();
    for (let frame = 1; frame <= 60; frame += 1) {
      node.scrollLeft = Math.min(maxScroll, start + distance * frame / 60);
      await new Promise<void>(resolve => requestAnimationFrame(now => {
        durations.push(now - previous);
        previous = now;
        resolve();
      }));
    }
    const sorted = [...durations].sort((left, right) => left - right);
    return {
      distance,
      meanMs: durations.reduce((sum, duration) => sum + duration, 0) / durations.length,
      p95Ms: sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] || 0,
      framesOver50Ms: durations.filter(duration => duration > 50).length,
    };
  });
  expect(selectPathPan.distance).toBeGreaterThanOrEqual(400);
  // Retain failing budgets while still collecting the independent first-edit
  // timing, so a slow pan does not hide the next performance regression.
  panMessung.unter(`pan, frame p95 ${JSON.stringify(selectPathPan)}`, selectPathPan.p95Ms, 55);
  panMessung.unter(`pan, frames over 50 ms (a count, at most 5) ${JSON.stringify(selectPathPan)}`, selectPathPan.framesOver50Ms, 6);

  const cpuProfile = process.env.FERNWORK_PLAN_CPU_PROFILE === '1'
    ? await page.context().newCDPSession(page) : null;
  if (cpuProfile) {
    await cpuProfile.send('Profiler.enable');
    await cpuProfile.send('Profiler.start');
  }
  const image = page.locator('.oo-pdf-imagebox').first();
  await image.focus();
  const moveMessung = tempo.start();
  const revisionBefore = await page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0);
  await page.evaluate(revision => {
    const measurement = { startedAt: 0, committedAt: 0 };
    (window as any).__fernworkPlanImageMove = measurement;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'ArrowRight') return;
      window.removeEventListener('keydown', onKey, true);
      measurement.startedAt = performance.now();
      const observeCommit = () => {
        if (((window as any).__fernworkPdfSession?.revision || 0) > revision) {
          measurement.committedAt = performance.now();
          return;
        }
        if (performance.now() - measurement.startedAt < 30_000) requestAnimationFrame(observeCommit);
      };
      requestAnimationFrame(observeCommit);
    };
    window.addEventListener('keydown', onKey, true);
  }, revisionBefore);
  const imageMoveStartedAt = Date.now();
  await image.press('ArrowRight');
  // Poll sparingly: every page.evaluate costs 50-90 ms of main-thread time on
  // this page and would otherwise inflate the in-page move measurement.
  await expect.poll(
    () => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0),
    { intervals: [400, 400, 600], timeout: 30_000 },
  ).toBeGreaterThan(revisionBefore);
  const imageMoveHarnessMs = Date.now() - imageMoveStartedAt;
  // Keep the same native-revision endpoint and budget, but measure from the
  // actual input event in the browser. Adaptive expect.poll intervals can add
  // up to one second after the commit; retain that old timing for comparison.
  await expect.poll(() => page.evaluate(() =>
    (window as any).__fernworkPlanImageMove?.committedAt || 0),
  ).toBeGreaterThan(0);
  const imageMoveCommitMs = await page.evaluate(() => {
    const measurement = (window as any).__fernworkPlanImageMove;
    return measurement.committedAt - measurement.startedAt;
  });
  moveMessung.unter('image move committed', imageMoveCommitMs, 4_000);

  // Native revision publication precedes completion of the UI bookkeeping.
  // Keep the measured commit endpoint above unchanged, then await diagnostics.
  await expect.poll(() => page.evaluate(() =>
    (window as any).__fernworkLastLivePdfTiming?.kind || null), { timeout: 30_000 }).toBe('image');
  if (cpuProfile) {
    const { profile } = await cpuProfile.send('Profiler.stop');
    writeFileSync(join(OUT_DIR, 'plan-first-move.cpuprofile'), JSON.stringify(profile));
    await cpuProfile.detach();
  }
  const runtime = await page.evaluate(() => {
    const tasks = ((window as any).__fernworkPlanLongTasks || []) as number[];
    const transactions = (window as any).__fernworkPdfSession?.transactionLog || [];
    const lastImage = [...transactions].reverse().find((transaction: any) =>
      transaction.effects?.some((effect: any) => effect.typeName === 'image'));
    return {
      longTaskCount: tasks.length,
      longTaskTotalMs: tasks.reduce((sum, duration) => sum + duration, 0),
      worstLongTaskMs: Math.max(0, ...tasks),
      lastImageActions: lastImage?.effects?.map((effect: any) => effect.action) || [],
      lastLivePdfTiming: (window as any).__fernworkLastLivePdfTiming || null,
    };
  });
  expect(runtime.lastImageActions).toEqual(['object.transform']);
  const workerTiming = runtime.lastLivePdfTiming?.workerTiming || null;
  expect(workerTiming).toEqual(expect.objectContaining({
    preflightMs: expect.any(Number),
    generateContentMs: expect.any(Number),
    committedSnapshotSaveMs: expect.any(Number),
    totalWorkerMs: expect.any(Number),
    fidelityProbes: expect.any(Array),
  }));

  const metrics = {
    diagnosticCpuProfile: Boolean(cpuProfile),
    fixture: PLAN_PDF,
    openDurationMs,
    rasterBefore,
    pathActivationMs,
    pathHandles,
    domWithPaths,
    selectPathPan,
    imageMoveCommitMs,
    imageMoveHarnessMs,
    workerTiming,
    ...runtime,
  };
  writeFileSync(join(OUT_DIR, 'plan-performance.json'), `${JSON.stringify(metrics, null, 2)}\n`);
  await testInfo.attach('plan-performance', {
    body: Buffer.from(JSON.stringify(metrics, null, 2)),
    contentType: 'application/json',
  });
});
