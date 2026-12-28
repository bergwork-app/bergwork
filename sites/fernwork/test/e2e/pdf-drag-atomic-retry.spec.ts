import { MISSING_PRIVATE_PDF } from './util';
import { expect, test, type Page } from '@playwright/test';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { openRealPdf } from './real-pdf-util';

// Opt-in, private-plan liveness regression. No PDF or browser trace is checked in.
test.skip(process.env.FERNWORK_DRAG_COMPOSITION_PERF !== '1',
  'Set FERNWORK_DRAG_COMPOSITION_PERF=1 for the private-plan atomic retry audit.');
test.use({ trace: 'off', video: 'off', screenshot: 'off' });

const plan = process.env.FERNWORK_PLAN_PDF || '';
const reportDir = path.resolve('test/artifacts/drag-composition-atomic-retry');

async function targetImage(page: Page) {
  const images = page.locator('.oo-pdf-imagebox[data-source-id]');
  const expected = (process.env.FERNWORK_PLAN_IMAGE_BOUNDS || '').split(',').map(Number);
  if (expected.length === 4 && expected.every(Number.isFinite)) {
    const closest = await images.evaluateAll((nodes, bounds) => nodes.map((node, index) => {
      const rect = node.getBoundingClientRect();
      return { index, score: Math.abs(rect.x - bounds[0]) + Math.abs(rect.y - bounds[1]) +
        Math.abs(rect.width - bounds[2]) + Math.abs(rect.height - bounds[3]) };
    }).sort((a, b) => a.score - b.score)[0] || null, expected);
    expect(closest?.score, 'The same viewport-visible plan image must be selected').toBeLessThan(20);
    return images.nth(closest!.index);
  }
  const count = await images.count();
  for (let index = 0; index < count; index += 1) {
    const candidate = images.nth(index);
    const eligible = await candidate.evaluate(node => {
      const rect = node.getBoundingClientRect();
      const viewport = document.querySelector('.oo-pdf-viewport')?.getBoundingClientRect();
      return Boolean(viewport && rect.width > 20 && rect.height > 20 &&
        rect.left > viewport.left + 30 && rect.right + 50 < viewport.right &&
        rect.top > viewport.top + 20 && rect.bottom + 20 < viewport.bottom);
    });
    if (eligible) return candidate;
  }
  throw new Error('No viewport-visible PDF image had room for a real pointer gesture.');
}

async function commitImageMove(page: Page, target: Awaited<ReturnType<typeof targetImage>>) {
  const box = await target.boundingBox();
  expect(box).not.toBeNull();
  const x = box!.x + box!.width / 2;
  const y = box!.y + box!.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 24, y + 2, { steps: 3 });
  await page.mouse.move(x + 42, y + 4);
  await page.mouse.up();
}

async function observeJointSharp(page: Page, pageId: string, revisionBefore: number) {
  return page.evaluate(async ({ pageId, revisionBefore }) => {
    const start = performance.now();
    const snapshot = () => {
      const runtime = (window as any).__fernworkPdfDebugRuntime;
      const revision = Number((window as any).__fernworkPdfSession?.revision || 0);
      const sheet = [...document.querySelectorAll<HTMLElement>('.oo-pdf-sheet[data-page-id]')]
        .find(item => item.dataset.pageId === pageId);
      const surface = sheet?.querySelector<HTMLElement>('.oo-pdf-page-surface');
      const coverage = runtime?.visibleTileCoverageByPage?.get(pageId) || null;
      return { revision, shown: Number(surface?.dataset.shownRevision ?? -1), coverage,
        barrier: Boolean(runtime?.atomicGeneration?.hasBarrier?.(pageId)),
        withheld: Boolean(runtime?.atomicWithheldPages?.has(pageId)),
        injection: (window as any).__atomicRetryInjection || null,
        tiles: [...(sheet?.querySelectorAll<HTMLCanvasElement>('canvas.oo-pdf-page-tile') || [])]
          .filter(tile => tile.dataset.renderPriority === 'visible')
          .map(tile => ({ key: `${tile.dataset.tileX}:${tile.dataset.tileY}:${tile.dataset.tileW}:${tile.dataset.tileH}`,
            painted: tile.classList.contains('is-painted'), stage: tile.classList.contains('is-stage'),
            width: tile.width, height: tile.height })) };
    };
    while (performance.now() - start < 20_000) {
      const current = snapshot();
      if (current.revision > revisionBefore && current.shown >= current.revision &&
          current.coverage?.revision >= current.revision && current.coverage?.covered === true) {
        return { status: 'ready', elapsedMs: performance.now() - start, ...current };
      }
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    }
    return { status: 'not-observed', elapsedMs: performance.now() - start, ...snapshot() };
  }, { pageId, revisionBefore });
}

for (const [caseName, message] of [
  ['cancelled strict tile', 'Render cancelled.'],
  ['transient queue-full strict tile', 'Render queue backpressure rejected injected-visible-tile.'],
  ['worker queue-full strict tile', 'PDFium queue is full.'],
] as const) {
  test(`atomic hold retries one ${caseName}`, async ({ page }) => {
    test.setTimeout(120_000);
    test.skip(!plan || !existsSync(plan), MISSING_PRIVATE_PDF);
    await page.addInitScript(() => { (window as any).__fernworkPdfDebug = true; });
    await openRealPdf(page, plan);
    const target = await targetImage(page);
    const pageId = await target.evaluate(node =>
      node.closest<HTMLElement>('.oo-pdf-sheet[data-page-id]')?.dataset.pageId || '');
    const revisionBefore = await page.evaluate(() =>
      Number((window as any).__fernworkPdfSession?.revision || 0));
    await page.evaluate(({ pageId, revisionBefore, message }) => {
      const runtime = (window as any).__fernworkPdfDebugRuntime;
      if (!runtime?.engine?.render) throw new Error('PDF debug runtime/engine is unavailable.');
      const original = runtime.engine.render.bind(runtime.engine);
      const injected = { count: 0, tile: null as null | string, retryCount: 0,
        sequenceAtError: null as number | null, sequenceAtRetry: null as number | null,
        everWithheld: false, message };
      (window as any).__atomicRetryInjection = injected;
      const surface = [...document.querySelectorAll<HTMLElement>('.oo-pdf-sheet[data-page-id]')]
        .find(item => item.dataset.pageId === pageId)
        ?.querySelector<HTMLElement>('.oo-pdf-page-surface');
      if (surface) {
        const checkWithheld = () => {
          injected.everWithheld ||= surface.classList.contains('is-atomic-withheld');
        };
        new MutationObserver(checkWithheld).observe(surface, { attributes: true, attributeFilter: ['class'] });
        checkWithheld();
      }
      runtime.engine.render = async (request: any) => {
        if (request.pageId === pageId && request.tile && runtime.engine.revision > revisionBefore) {
          const key = `${request.tile.x}:${request.tile.y}:${request.tile.width}:${request.tile.height}`;
          const visible = [...document.querySelectorAll<HTMLCanvasElement>('canvas.oo-pdf-page-tile')]
            .some(tile => tile.closest<HTMLElement>('.oo-pdf-sheet[data-page-id]')?.dataset.pageId === pageId &&
              tile.dataset.renderPriority === 'visible' &&
              `${tile.dataset.tileX}:${tile.dataset.tileY}:${tile.dataset.tileW}:${tile.dataset.tileH}` === key);
          if (visible && !injected.tile) {
            injected.tile = key;
            injected.count += 1;
            injected.sequenceAtError = Number(runtime.engine.completedWorkSequence);
            throw new Error(message);
          }
          if (key === injected.tile) {
            injected.retryCount += 1;
            injected.sequenceAtRetry ??= Number(runtime.engine.completedWorkSequence);
          }
        }
        return original(request);
      };
    }, { pageId, revisionBefore, message });
    await commitImageMove(page, target);
    const result = await observeJointSharp(page, pageId, revisionBefore);
    mkdirSync(reportDir, { recursive: true });
    writeFileSync(path.join(reportDir, `${caseName.replaceAll(' ', '-')}.json`),
      `${JSON.stringify({ caseName, pageId, revisionBefore, result }, null, 2)}\n`);
    expect(result.injection?.count, 'Exactly one strict-visible tile render was injected').toBe(1);
    expect(result.injection?.retryCount, 'The injected tile must be requested again').toBeGreaterThan(0);
    if (caseName === 'worker queue-full strict tile') {
      expect(result.injection?.sequenceAtRetry,
        'At least one admitted worker request must complete before queue-full retry')
        .toBeGreaterThan(result.injection?.sequenceAtError ?? Infinity);
    }
    expect(result.status, `Atomic paint remained blocked: ${JSON.stringify(result)}`).toBe('ready');
    expect(result.withheld, 'A transient render error must not blank the page').toBe(false);
    expect(result.injection?.everWithheld, 'A transient render error must never show the blank placeholder')
      .toBe(false);
  });
}

test('atomic hold survives three worker queue-full refusals with progress between retries', async ({ page }) => {
  test.setTimeout(120_000);
  test.skip(!plan || !existsSync(plan), MISSING_PRIVATE_PDF);
  await page.addInitScript(() => { (window as any).__fernworkPdfDebug = true; });
  await openRealPdf(page, plan);
  const target = await targetImage(page);
  const pageId = await target.evaluate(node =>
    node.closest<HTMLElement>('.oo-pdf-sheet[data-page-id]')?.dataset.pageId || '');
  const revisionBefore = await page.evaluate(() =>
    Number((window as any).__fernworkPdfSession?.revision || 0));
  await page.evaluate(({ pageId, revisionBefore }) => {
    const runtime = (window as any).__fernworkPdfDebugRuntime;
    const engine = runtime?.engine;
    if (!engine?.render) throw new Error('PDF debug runtime/engine is unavailable.');
    const original = engine.render.bind(engine);
    const injected = { tile: null as null | string, attempts: [] as Array<{
      sequence: number; refusal: boolean; at: number }>,
      inspectionCompletions: [] as number[], everWithheld: false };
    (window as any).__atomicRetryInjection = injected;
    const surface = [...document.querySelectorAll<HTMLElement>('.oo-pdf-sheet[data-page-id]')]
      .find(item => item.dataset.pageId === pageId)
      ?.querySelector<HTMLElement>('.oo-pdf-page-surface');
    if (surface) {
      new MutationObserver(() => {
        injected.everWithheld ||= surface.classList.contains('is-atomic-withheld');
      }).observe(surface, { attributes: true, attributeFilter: ['class'] });
    }
    engine.render = async (request: any) => {
      if (request.pageId === pageId && request.tile && engine.revision > revisionBefore) {
        const key = `${request.tile.x}:${request.tile.y}:${request.tile.width}:${request.tile.height}`;
        const visible = [...document.querySelectorAll<HTMLCanvasElement>('canvas.oo-pdf-page-tile')]
          .some(tile => tile.closest<HTMLElement>('.oo-pdf-sheet[data-page-id]')?.dataset.pageId === pageId &&
            tile.dataset.renderPriority === 'visible' &&
            `${tile.dataset.tileX}:${tile.dataset.tileY}:${tile.dataset.tileW}:${tile.dataset.tileH}` === key);
        if (visible && !injected.tile) injected.tile = key;
        if (key === injected.tile) {
          const refusal = injected.attempts.length < 3;
          injected.attempts.push({ sequence: Number(engine.completedWorkSequence),
            refusal, at: performance.now() });
          if (refusal) throw new Error('PDFium queue is full.');
        }
      }
      return original(request);
    };
  }, { pageId, revisionBefore });
  await commitImageMove(page, target);
  for (let refusal = 1; refusal <= 3; refusal += 1) {
    await expect.poll(() => page.evaluate(() =>
      (window as any).__atomicRetryInjection?.attempts?.filter((item: any) => item.refusal).length || 0),
    { timeout: 20_000 }).toBeGreaterThanOrEqual(refusal);
    // Inspection is real, admitted non-tile worker work. Its completion can
    // free capacity for the refused tile; naturally completed overview/tiles
    // may do so as well and are recorded by the engine's sequence.
    await page.evaluate(async pageId => {
      const runtime = (window as any).__fernworkPdfDebugRuntime;
      await runtime.engine.inspectPage({ pageId, pageIndex: 0 });
      (window as any).__atomicRetryInjection.inspectionCompletions.push(
        Number(runtime.engine.completedWorkSequence));
    }, pageId);
  }
  const result = await observeJointSharp(page, pageId, revisionBefore);
  mkdirSync(reportDir, { recursive: true });
  writeFileSync(path.join(reportDir, 'sustained-worker-queue-full.json'),
    `${JSON.stringify({ pageId, revisionBefore, result }, null, 2)}\n`);
  const attempts = result.injection?.attempts || [];
  expect(attempts.filter((entry: any) => entry.refusal)).toHaveLength(3);
  expect(attempts.length, 'The strict tile must be retried after three refusals').toBeGreaterThanOrEqual(4);
  for (let index = 1; index < 4; index += 1) {
    expect(attempts[index].sequence,
      `Retry ${index} must follow admitted work after refusal ${index}`)
      .toBeGreaterThan(attempts[index - 1].sequence);
  }
  expect(result.injection?.inspectionCompletions?.length).toBe(3);
  expect(result.injection?.everWithheld, 'Progress-gated queue pressure must never blank the page').toBe(false);
  expect(result.status, `Atomic paint remained blocked: ${JSON.stringify(result)}`).toBe('ready');
});

test('atomic hold renews a scroll-aborted grid with unchanged tile identity', async ({ page }) => {
  test.setTimeout(120_000);
  test.skip(!plan || !existsSync(plan), MISSING_PRIVATE_PDF);
  await page.addInitScript(() => { (window as any).__fernworkPdfDebug = true; });
  await openRealPdf(page, plan);
  const target = await targetImage(page);
  const pageId = await target.evaluate(node =>
    node.closest<HTMLElement>('.oo-pdf-sheet[data-page-id]')?.dataset.pageId || '');
  const revisionBefore = await page.evaluate(() =>
    Number((window as any).__fernworkPdfSession?.revision || 0));
  const tileKeysBefore = await page.locator(`.oo-pdf-sheet[data-page-id="${pageId}"] canvas.oo-pdf-page-tile[data-render-priority="visible"]`)
    .evaluateAll(nodes => [...new Set(nodes.map(node => {
      const tile = node as HTMLCanvasElement;
      return `${tile.dataset.tileX}:${tile.dataset.tileY}:${tile.dataset.tileW}:${tile.dataset.tileH}`;
    }))].sort());
  await page.evaluate(() => {
    const viewport = document.querySelector<HTMLElement>('.oo-pdf-viewport');
    if (!viewport) throw new Error('PDF viewport unavailable.');
    // Invoke scroll cancellation without changing the tile grid. The old
    // memoized signal could remain aborted when suspend/resume folded.
    viewport.dispatchEvent(new Event('scroll'));
  });
  await page.waitForTimeout(120);
  const tileKeysAfter = await page.locator(`.oo-pdf-sheet[data-page-id="${pageId}"] canvas.oo-pdf-page-tile[data-render-priority="visible"]`)
    .evaluateAll(nodes => [...new Set(nodes.map(node => {
      const tile = node as HTMLCanvasElement;
      return `${tile.dataset.tileX}:${tile.dataset.tileY}:${tile.dataset.tileW}:${tile.dataset.tileH}`;
    }))].sort());
  expect(tileKeysAfter, 'The scroll-abort case must retain the same visible tile identity').toEqual(tileKeysBefore);
  await commitImageMove(page, target);
  const result = await observeJointSharp(page, pageId, revisionBefore);
  mkdirSync(reportDir, { recursive: true });
  writeFileSync(path.join(reportDir, 'folded-scroll-grid.json'),
    `${JSON.stringify({ pageId, revisionBefore, tileKeysBefore, tileKeysAfter, result }, null, 2)}\n`);
  expect(result.status, `An aborted grid stranded atomic paint: ${JSON.stringify(result)}`).toBe('ready');
});

test('stationary page republishes shown generation after an atomic commit identity fault', async ({ page }) => {
  test.setTimeout(150_000);
  test.skip(!plan || !existsSync(plan), MISSING_PRIVATE_PDF);
  await page.addInitScript(() => { (window as any).__fernworkPdfDebug = true; });
  await openRealPdf(page, plan);
  const target = await targetImage(page);
  const sourceId = await target.getAttribute('data-source-id');
  const pageId = await target.evaluate(node =>
    node.closest<HTMLElement>('.oo-pdf-sheet[data-page-id]')?.dataset.pageId || '');
  const revisionBefore = await page.evaluate(() =>
    Number((window as any).__fernworkPdfSession?.revision || 0));
  const scrollBefore = await page.locator('.oo-pdf-viewport').evaluate(viewport => ({
    left: viewport.scrollLeft, top: viewport.scrollTop }));
  await page.evaluate(revisionBefore => {
    const gate = (window as any).__fernworkPdfDebugRuntime?.atomicGeneration;
    if (!gate) throw new Error('Atomic debug controller unavailable.');
    const originalSettle = gate.commitSettled.bind(gate);
    const originalShown = gate.generationShown.bind(gate);
    const state = { injected: false, shownCalls: [] as number[] };
    (window as any).__atomicFaultInjection = state;
    gate.commitSettled = (record: any) => {
      if (!state.injected && Number(record?.revision) > revisionBefore) {
        state.injected = true;
        return false;
      }
      return originalSettle(record);
    };
    gate.generationShown = (record: any) => {
      state.shownCalls.push(Number(record?.revision));
      return originalShown(record);
    };
  }, revisionBefore);
  await commitImageMove(page, target);
  const first = await observeJointSharp(page, pageId, revisionBefore);
  const afterFirst = await page.evaluate(() => ({
    fault: (window as any).__fernworkPdfAtomicFault || null,
    injection: (window as any).__atomicFaultInjection,
  }));
  expect(afterFirst.injection.injected, 'The first commit must take the fault path').toBe(true);
  expect(afterFirst.fault?.code).toBe('commit-identity-conflict');
  expect(first.status, `The stationary page failed to repaint after fault: ${JSON.stringify(first)}`)
    .toBe('ready');
  expect(afterFirst.injection.shownCalls).toContain(first.revision);
  const moved = page.locator(`.oo-pdf-imagebox[data-source-id="${sourceId}"]`).first();
  await expect(moved).toBeVisible();
  await commitImageMove(page, moved);
  const second = await observeJointSharp(page, pageId, first.revision);
  const scrollAfter = await page.locator('.oo-pdf-viewport').evaluate(viewport => ({
    left: viewport.scrollLeft, top: viewport.scrollTop }));
  const shownCalls = await page.evaluate(() =>
    (window as any).__atomicFaultInjection?.shownCalls || []);
  mkdirSync(reportDir, { recursive: true });
  writeFileSync(path.join(reportDir, 'stationary-fault-republication.json'),
    `${JSON.stringify({ pageId, sourceId, revisionBefore, first, second,
      scrollBefore, scrollAfter, shownCalls, fault: afterFirst.fault }, null, 2)}\n`);
  expect(second.status, `A later move could not switch after fault: ${JSON.stringify(second)}`)
    .toBe('ready');
  expect(shownCalls).toContain(second.revision);
  expect(scrollAfter, 'Republishing must not depend on a new intersection or scroll event')
    .toEqual(scrollBefore);
});
