import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { decodePng } from '../helpers/drag-composition-pixels';
import { openPdfTools, selectAllObjects, uploadPdf } from './util';
import { tempo } from '../support/tempo';

// Latency gate for "the result is there at once" (TODO A1). Lines are written
// like Skia/Google Docs exports: one native text object per word with a
// separate empty space object in between, 40 lines = 1,720 text objects.
// A realistic mouse drag (press, hold 300 ms, move for 1 s) must
//  - show the moving glyphs (native B/S/U composition), not an empty frame,
//  - keep glyphs at the destination and the source cleared from release
//    until the committed page is shown, with no frame in between,
//  - commit without scanning every page object once per line member.
// Budgets come from headless Chromium on a loaded 4-core laptop (software
// and GPU rendering measured alike): before the fix the commit took 4.3-6.5 s
// and the composition needed 1.0-1.25 s; afterwards 0.3-0.5 s and 0.4-0.55 s.
const RELEASE_TO_SHOWN_BUDGET_MS = 2_500;
const TRANSACTION_WORKER_BUDGET_MS = 1_800;
const PRESS_TO_COMPOSITION_BUDGET_MS = 1_300;

test.setTimeout(120_000);
test.use({ trace: 'off', video: 'off' });

const artifacts = path.resolve('test/artifacts/drag-release-latency');
const words = ('There should be one and preferably only one obvious way to do it ' +
  'although that way may not be obvious at first').split(' ');

async function splitWordFixture() {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let line = 0; line < 40; line += 1) {
    let x = 72;
    const y = 740 - line * 16;
    for (const [index, word] of words.entries()) {
      page.drawText(word, { x, y, size: 10, font, color: rgb(0, 0, 0) });
      x += font.widthOfTextAtSize(word, 10);
      if (index === words.length - 1) continue;
      page.drawText(' ', { x, y, size: 10, font, color: rgb(0, 0, 0) });
      x += font.widthOfTextAtSize(' ', 10);
    }
  }
  mkdirSync(artifacts, { recursive: true });
  const file = path.join(artifacts, 'split-word-lines.pdf');
  writeFileSync(file, await doc.save());
  return file;
}

async function instrument(page: Page) {
  await page.addInitScript(() => {
    (window as any).__fernworkPdfDebug = true;
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
    const state = { active: false, pageId: '', events: [] as any[], samples: [] as any[], worker: [] as any[] };
    (window as any).__releaseLatency = state;
    for (const type of ['pointerdown', 'pointerup']) {
      window.addEventListener(type, () => { if (state.active) state.events.push({ type, at: performance.now() }); }, true);
    }
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, message: any, ...rest: any[]) {
      if (!(this as any).__releaseLatencyObserved) {
        (this as any).__releaseLatencyObserved = true;
        this.addEventListener('message', event => {
          const entry = state.worker.find(item => item.requestId === event.data?.requestId);
          if (entry && entry.replyAt == null) {
            entry.replyAt = performance.now();
            entry.workerMs = Number(event.data?.result?.diagnostics?.timing?.totalWorkerMs ?? NaN);
          }
        });
      }
      if (state.active && typeof message?.requestId === 'string') {
        state.worker.push({ requestId: message.requestId, type: String(message.type || ''), at: performance.now() });
      }
      return (post as any).call(this, message, ...rest);
    } as typeof Worker.prototype.postMessage;
    const sample = () => {
      if (state.active) {
        const sheet = document.querySelector(`.oo-pdf-sheet[data-page-id="${CSS.escape(state.pageId)}"]`);
        const composition = sheet?.querySelector('.oo-pdf-drag-composition[data-preview-kind="native-composition"]');
        const destination = composition?.querySelector('.oo-pdf-drag-composition-window.is-destination') as HTMLElement | null;
        const layers = [...composition?.querySelectorAll('canvas.oo-pdf-drag-composition-layer') || []] as HTMLCanvasElement[];
        state.samples.push({ at: performance.now(),
          native: Boolean(destination && getComputedStyle(destination).display !== 'none' &&
            layers.length >= 3 && layers.every(layer => layer.width > 0)),
          outline: Boolean(document.querySelector('.oo-pdf-release-outline')),
          revision: Number((window as any).__fernworkPdfSession?.revision ?? -1),
          shown: Number((sheet?.querySelector('.oo-pdf-page-surface') as HTMLElement | null)?.dataset.shownRevision ?? -1) });
      }
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
}

async function openFixture(page: Page) {
  await instrument(page);
  await openPdfTools(page, 'document');
  await uploadPdf(page, await splitWordFixture());
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  await selectAllObjects(page);
  const lines = page.locator('.oo-pdf-textbox[data-source-id]:not(.is-invisible-text)');
  await expect(lines).toHaveCount(40, { timeout: 30_000 });
  // Let selection-independent warmups finish; the gate measures the gesture.
  await page.waitForTimeout(2_000);
  return lines;
}

// Dark (glyph) pixels in a viewport box. Selection chrome is green/grey and
// stays above this threshold; black Helvetica glyph cores are below it.
async function capture(page: Page, box: { x: number; y: number; width: number; height: number }) {
  const image = decodePng(await page.screenshot({ clip: box, animations: 'disabled', caret: 'hide' }));
  let dark = 0;
  for (let index = 0; index < image.rgba.length; index += 4) {
    if (image.rgba[index] < 90 && image.rgba[index + 1] < 90 && image.rgba[index + 2] < 90) dark += 1;
  }
  return dark;
}

async function realisticDrag(page: Page, from: { x: number; y: number }, dx: number, dy: number) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.waitForTimeout(300);
  const started = Date.now();
  for (let step = 1; step <= 60; step += 1) {
    await page.mouse.move(from.x + dx * step / 60, from.y + dy * step / 60);
    const wait = started + step * 1000 / 60 - Date.now();
    if (wait > 0) await page.waitForTimeout(wait);
  }
  await page.mouse.up();
}

test('split-word line: native preview while dragging, held result at release, fast commit', async ({ page }) => {
  const lines = await openFixture(page);
  const line = lines.nth(10);
  const box = (await line.boundingBox())!;
  const pageId = await line.evaluate(node => node.closest<HTMLElement>('.oo-pdf-sheet[data-page-id]')?.dataset.pageId || '');
  const revisionBefore = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision ?? -1));
  // Halfway between two lines, so the moved glyphs never cover the source box.
  const pitch = (await lines.nth(11).boundingBox())!.y - box.y;
  const dx = 30, dy = Math.round(8.5 * pitch);
  const source = { x: box.x - 2, y: box.y - 3, width: box.width + 4, height: box.height + 6 };
  const sourceBefore = await capture(page, source);
  await page.evaluate(id => { const state = (window as any).__releaseLatency; state.pageId = id; state.active = true; }, pageId);

  const messung = tempo.start();
  await realisticDrag(page, { x: box.x + 30, y: box.y + box.height / 2 }, dx, dy);
  // Shortly after release, well before the old commit path could finish, the
  // source must already be cleared (the composition masks it).
  await page.waitForTimeout(120);
  const sourceSoon = await capture(page, source);

  await expect.poll(() => page.evaluate(before => {
    const state = (window as any).__releaseLatency;
    const last = state.samples.at(-1);
    return Boolean(last && last.revision > before && last.shown >= last.revision && !last.native && !last.outline);
  }, revisionBefore), { timeout: 20_000 }).toBe(true);
  await page.waitForTimeout(300);
  const sourceAfter = await capture(page, source);
  const result = await page.evaluate(() => {
    const state = (window as any).__releaseLatency;
    state.active = false;
    return { events: state.events, samples: state.samples, worker: state.worker };
  });

  const down = result.events.find((event: any) => event.type === 'pointerdown').at;
  const up = result.events.filter((event: any) => event.type === 'pointerup').at(-1).at;
  const nativeReady = result.samples.find((sample: any) => sample.at >= down && sample.native);
  const atRelease = result.samples.filter((sample: any) => sample.at <= up).at(-1);
  const afterRelease = result.samples.filter((sample: any) => sample.at > up);
  const shown = afterRelease.find((sample: any) => sample.revision > revisionBefore && sample.shown >= sample.revision);
  const transaction = result.worker.find((entry: any) => entry.type === 'applyTransaction' && entry.at >= up - 5);
  const report = {
    pressToCompositionMs: nativeReady ? Math.round(nativeReady.at - down) : null,
    releaseToShownMs: shown ? Math.round(shown.at - up) : null,
    transactionWorkerMs: transaction ? Math.round(transaction.workerMs) : null,
    transactionRoundTripMs: transaction?.replyAt ? Math.round(transaction.replyAt - transaction.at) : null,
    outlineFramesDuringDrag: result.samples.filter((sample: any) => sample.at >= down && sample.at <= up && sample.outline).length,
  };
  writeFileSync(path.join(artifacts, 'split-word-latency.json'), JSON.stringify(report, null, 2));
  test.info().annotations.push({ type: 'latency', description: JSON.stringify(report) });

  messung.ende();
  // Moving glyphs, not an empty frame.
  expect(nativeReady, JSON.stringify(report)).toBeTruthy();
  messung.unter('press to composition', report.pressToCompositionMs!, PRESS_TO_COMPOSITION_BUDGET_MS);
  expect(atRelease?.native, 'native composition at release').toBe(true);
  // No frame between release and the shown commit without the held result.
  const gaps = afterRelease.filter((sample: any) => shown && sample.at < shown.at && !sample.native);
  expect(gaps, 'every frame before the committed page keeps the held composition').toEqual([]);
  messung.unter('release to shown', report.releaseToShownMs!, RELEASE_TO_SHOWN_BUDGET_MS);
  messung.unter('transaction in the worker', report.transactionWorkerMs!, TRANSACTION_WORKER_BUDGET_MS);
  // Pixels: the source is cleared at once and stays cleared.
  expect(sourceBefore, 'the source line has glyph pixels before the drag').toBeGreaterThan(150);
  expect(sourceSoon, 'source still shows the original right after release').toBeLessThan(sourceBefore * 0.1);
  expect(sourceAfter).toBeLessThan(sourceBefore * 0.1);
  await expect(line).toHaveAttribute('data-source-text', /There should be one/);
});

test('Ctrl+Z right after a release undoes that move; Shift-clicks during the commit extend the selection', async ({ page }) => {
  const lines = await openFixture(page);
  const line = lines.nth(4);
  const before = (await line.boundingBox())!;
  const revisionBefore = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision ?? -1));
  await realisticDrag(page, { x: before.x + 30, y: before.y + before.height / 2 }, 30, 0);
  await page.waitForTimeout(50);
  await page.keyboard.press('Control+z');
  await expect.poll(() => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision ?? -1)),
    { timeout: 20_000 }).toBe(revisionBefore + 2);
  await expect.poll(async () => Math.round((await line.boundingBox())!.x), { timeout: 10_000 })
    .toBe(Math.round(before.x));

  const others = [lines.nth(20), lines.nth(22), lines.nth(24)];
  const points: Array<{ x: number; y: number }> = [];
  for (const other of others) {
    const box = (await other.boundingBox())!;
    points.push({ x: box.x + 30, y: box.y + box.height / 2 });
  }
  const moved = (await lines.nth(12).boundingBox())!;
  await realisticDrag(page, { x: moved.x + 30, y: moved.y + moved.height / 2 }, 30, 0);
  await page.waitForTimeout(50);
  await page.mouse.click(points[0].x, points[0].y);
  await page.waitForTimeout(500);
  await page.keyboard.down('Shift');
  await page.mouse.click(points[1].x, points[1].y);
  await page.waitForTimeout(500);
  await page.mouse.click(points[2].x, points[2].y);
  await page.keyboard.up('Shift');
  await expect(page.locator('.oo-pdf-textbox.is-selected')).toHaveCount(3, { timeout: 10_000 });
});
