// XC-5 (TODO Inbox 4b/K8 "Zoom 400 % sharp during a commit is 0.32 s"): the time from the last zoom input (the wheel's
// last notch, the click on the 400 % preset) until every page on screen is covered by tiles at the final resolution.
// PDF-XChange Editor 11.1 is sharp after 0.08 s (interne Notiz pdfxchange-reference); our goal is
// 0.1 s on the synthetic dense page, with and without a commit holding the edit worker. Each zoom starts from Fit width
// with an empty raster cache (a first visit at that zoom, not a revisited one).
import { expect, test, type Page } from '@playwright/test';
import { existsSync } from 'node:fs';
import { appendReport, editorState } from './support/editor';
import { clickZoom, openPdfTools, privatePdf, resetAppState, uploadPdf, MISSING_PRIVATE_PDF } from './util';
import {
  denseBlockFixture, holdCommits, installSharpProbe, openZoomPresets, sessionRevision, untilSharpAfterInput, wheelZoom,
} from './support/zoom-sharp';
import { tempo } from '../support/tempo';

test.use({ trace: 'off', video: 'off' });

// Median of three zooms per case on the synthetic page. Before XC-5 (0962f5e9c, exclusive) every case took 250-284 ms:
// 100 ms of the wheel's settle window, then the tiles. Since then the tiles of the final zoom render while the gesture
// runs and a button zooms without the window: 146-196 ms. The goal stays 100 ms; the line catches the former path.
const ZOOM_SHARP_GOAL_MS = 100;
const ZOOM_SHARP_LINE_MS = 230;
// dense plan A is reported against PDF-XChange; its line only catches a regression of the render path.
const DENSE_PLAN_A_GUARD_MS = 3_000;
const PDFXCHANGE_ZOOM_SHARP_MS = 80;
const densePlanA = privatePdf('dense-plan-a');

type Mode = 'wheel' | 'button';

async function openFixture(page: Page, file: string) {
  await resetAppState(page);
  await installSharpProbe(page);
  await page.addInitScript(() => { (window as any).__fernworkPdfDebug = true; });
  await openPdfTools(page, 'document');
  await uploadPdf(page, file);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 120_000 });
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfInspectionSummary?.inspectedPageCount || 0),
    { timeout: 120_000 }).toBeGreaterThan(0);
}

const currentZoom = (page: Page) => page.evaluate(() => Number((window as any).__fernworkDebugLog?.snapshot?.()?.pdf?.zoom || 0));

/** Back to Fit width with nothing of the next zoom level cached, and the view at rest. */
async function resetView(page: Page) {
  await clickZoom(page, 'fit');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(600);
  await page.evaluate(() => (window as any).__fernworkPdfDebugRuntime?.cache?.clear());
  await page.waitForTimeout(400);
}

/** One zoom to about 400 %; ms from its last input until sharp. */
async function zoomOnce(page: Page, mode: Mode, limit: number) {
  const start = await currentZoom(page);
  if (mode === 'wheel') {
    // Notches of ×1.0018^100 from Fit width to about 400 %.
    await wheelZoom(page, 'in', Math.max(1, Math.round(Math.log(4 / start) / Math.log(1.0018 ** 100))));
  } else {
    await openZoomPresets(page);
    await page.getByRole('button', { name: 'Set zoom to 400%', exact: true }).click();
  }
  return untilSharpAfterInput(page, Math.max(start * 1.5, mode === 'button' ? 3.9 : 0), limit);
}

/**
 * A commit the edit worker holds for `holdMs` (test hook in the worker): Undo or Redo of the move made before.
 * Returns the revision it starts from and a promise for its end.
 */
async function startHeldCommit(page: Page, step: number, holdMs: number) {
  const base = await sessionRevision(page);
  await holdCommits(page, holdMs);
  await page.keyboard.press(step % 2 === 0 ? 'Control+z' : 'Control+Shift+z');
  await page.waitForTimeout(250);
  expect(await sessionRevision(page), 'the held commit must still be running').toBe(base);
  return base;
}

async function finishHeldCommit(page: Page, base: number) {
  await holdCommits(page, 0);
  await expect.poll(() => sessionRevision(page), { timeout: 60_000 }).toBeGreaterThan(base);
}

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

async function measureCases(page: Page, name: string, repeats: number, limit: number, holdMs: number) {
  const results: { label: string, times: number[], zoom: number }[] = [];
  let heldCommits = 0;
  for (const mode of ['wheel', 'button'] as const) {
    for (const during of [false, true]) {
      const times: number[] = [];
      let zoom = 0;
      for (let index = 0; index < repeats; index += 1) {
        await resetView(page);
        const base = during ? await startHeldCommit(page, heldCommits++, holdMs) : -1;
        const sharp = await zoomOnce(page, mode, limit);
        if (during) {
          expect(await sessionRevision(page), `${name} ${mode}: the commit ended before the tiles were sharp`).toBe(base);
        }
        times.push(sharp.ms);
        zoom = sharp.zoom;
        if (during) await finishHeldCommit(page, base);
      }
      results.push({ label: `${mode}${during ? ' during a commit' : ''}`, times, zoom });
    }
  }
  return results.map(({ label, times, zoom }) => ({ label, times, median: median(times),
    line: `${name}: zoom to ${Math.round(zoom * 100)} % by ${label} sharp after ${median(times)} ms (median of ${times.join(', ')} ms; ` +
      `goal ${ZOOM_SHARP_GOAL_MS} ms, PDF-XChange ${PDFXCHANGE_ZOOM_SHARP_MS} ms)` }));
}

async function moveSomething(page: Page, at: { x: number, y: number }) {
  await page.locator('.oo-pdf-tool-group-select > .oo-pdf-split-main').click();
  await page.mouse.click(at.x, at.y);
  await expect.poll(async () => (await editorState(page)).selection, { timeout: 30_000 }).not.toBeNull();
  const before = await sessionRevision(page);
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => sessionRevision(page), { timeout: 120_000 }).toBeGreaterThan(before);
  await page.keyboard.press('Escape');
}

test('dense page: 400 % is sharp in about 0.1 s by wheel and by preset, with and without a commit', async ({ page }, testInfo) => {
  test.setTimeout(300_000);
  const file = testInfo.outputPath('dense-block.pdf');
  await denseBlockFixture(file);
  await openFixture(page, file);
  const sheet = (await page.locator('.oo-pdf-sheet').first().boundingBox())!;
  // The red block's centre (300, 420 in PDF space): a move gives the Undo/Redo the held commits replay.
  await moveSomething(page, { x: sheet.x + sheet.width * (300 / 595.32), y: sheet.y + sheet.height * (1 - 420 / 841.92) });
  const messung = tempo.start();
  const cases = await measureCases(page, 'dense-block.pdf', 3, 20_000, 3_000);
  await page.screenshot({ path: testInfo.outputPath('dense-400.png') });
  const lines = cases.map(item => item.line);
  for (const line of lines) appendReport('time-budgets', line);
  await testInfo.attach('times.txt', { body: lines.join('\n'), contentType: 'text/plain' });
  console.log(lines.join('\n'));
  for (const item of cases) messung.unter(item.line, item.median, ZOOM_SHARP_LINE_MS);
});

test('dense plan A: 400 % by wheel and by preset, with and without a commit', { tag: '@private-slow' }, async ({ page }, testInfo) => {
  test.skip(!existsSync(densePlanA), MISSING_PRIVATE_PDF);
  test.setTimeout(600_000);
  await openFixture(page, densePlanA);
  const field = page.getByLabel('Page number', { exact: true }).first();
  await field.fill('2');
  await field.press('Enter');
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfInspectionSummary?.inspectedPageCount || 0),
    { timeout: 180_000 }).toBe(2);
  await page.waitForTimeout(1500);
  await resetView(page);
  const viewport = (await page.locator('.oo-pdf-viewport').boundingBox())!;
  await moveSomething(page, { x: viewport.x + viewport.width * 0.42, y: viewport.y + viewport.height * 0.55 });
  const messung = tempo.start();
  const cases = await measureCases(page, 'dense-plan-a', 2, 60_000, 4_000);
  await page.screenshot({ path: testInfo.outputPath('densePlanA-400.png') });
  const lines = cases.map(item => item.line);
  for (const line of lines) appendReport('time-budgets', line);
  await testInfo.attach('times.txt', { body: lines.join('\n'), contentType: 'text/plain' });
  console.log(lines.join('\n'));
  for (const item of cases) messung.unter(item.line, item.median, DENSE_PLAN_A_GUARD_MS);
});
