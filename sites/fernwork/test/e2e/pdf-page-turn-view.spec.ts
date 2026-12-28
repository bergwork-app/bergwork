// PDF-F39: turning a page (Rotate page, its Undo) on a dense plan. The native page turns when its transaction commits,
// the editor's page geometry when the editor has the result (seconds later on a dense page). Contract:
//   1. Every frame shows the page undistorted: a page raster is never drawn into a box of the other orientation
//      (before: for ~1.5 s the turned bitmap squashed into the old landscape box, and back on Undo).
//   2. A page that was fitted (Fit page) is fitted and centred again after the turn and after its Undo; the Undo puts
//      the view back where it was (before: the turned page's top under the islands, after Undo the page in the upper
//      half above 400 px of empty canvas).
// Times until the page shows turned are reported (test-results/system-checks/time-budgets.md) and held to a
// regression guard.
import { test, expect, Page } from '@playwright/test';
import { gotoEditor, openPdf, denseFixture, busyNotices, editorState, appendReport, resetChrome } from './support/editor';
import { tempo } from '../support/tempo';

test.use({ trace: 'off', video: 'off' });

// Turned (sheet in the new orientation, editor usable) on the dense synthetic page: measured 2026-11-06.
const TURN_GUARD_MS = 6_000;

const usable = async (page: Page) => (await busyNotices(page)).length === 0 &&
  await page.locator('.oo-pdf-tool-group-select > .oo-pdf-split-main').isEnabled();

/** Records, in the page, every frame in which a canvas of the sheet holds a raster of the other orientation. */
async function watchDistortion(page: Page) {
  await page.evaluate(() => {
    const w = window as any;
    w.__turnFrames = { distorted: [] as string[], frames: 0, stop: false };
    const tick = () => {
      const state = w.__turnFrames;
      if (state.stop) return;
      state.frames += 1;
      const sheet = document.querySelector('.oo-pdf-sheet[data-page-index="0"]');
      for (const canvas of sheet?.querySelectorAll('canvas') || []) {
        const c = canvas as HTMLCanvasElement;
        const box = c.getBoundingClientRect();
        if (!c.width || !c.height || box.width < 40 || box.height < 40) continue;
        if (getComputedStyle(c).visibility === 'hidden' || getComputedStyle(c).display === 'none') continue;
        const raster = c.width / c.height, shown = box.width / box.height;
        if (Math.abs(raster - shown) / shown > 0.08) {
          state.distorted.push(`${c.className || 'canvas'} raster ${c.width}x${c.height} in ${Math.round(box.width)}x${Math.round(box.height)}`);
        }
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}
const stopWatch = (page: Page) => page.evaluate(() => {
  const state = (window as any).__turnFrames;
  state.stop = true;
  return { frames: state.frames, distorted: [...new Set(state.distorted)] as string[], count: state.distorted.length };
});

async function placement(page: Page) {
  return page.evaluate(() => {
    const viewport = document.querySelector('.oo-pdf-viewport') as HTMLElement;
    const sheet = document.querySelector('.oo-pdf-sheet[data-page-index="0"]') as HTMLElement;
    const v = viewport.getBoundingClientRect(), r = sheet.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height, viewTop: v.top, viewBottom: v.bottom,
      zoom: (window as any).__fernworkDebugLog?.snapshot?.()?.pdf?.zoom as number };
  });
}

async function turned(page: Page, landscape: boolean, limit = 120_000) {
  const started = Date.now();
  while (Date.now() - started < limit) {
    const p = await placement(page);
    if ((p.w > p.h) === landscape && await usable(page)) return Date.now() - started;
    await page.waitForTimeout(25);
  }
  return Infinity;
}

test('a page turn and its Undo show the dense page undistorted, fitted and in place (PDF-F39)', { tag: '@critical' }, async ({ page }) => {
  test.setTimeout(300_000);
  await gotoEditor(page);
  await openPdf(page, await denseFixture(), { timeout: 120_000 });
  await expect.poll(() => usable(page), { timeout: 120_000 }).toBe(true);
  await resetChrome(page);
  await page.keyboard.press('Shift+Digit1');
  await page.waitForTimeout(1500);
  await expect.poll(() => usable(page), { timeout: 120_000 }).toBe(true);
  const before = await placement(page);
  expect(before.w).toBeGreaterThan(before.h);

  const messung = tempo.start();
  await watchDistortion(page);
  await page.getByRole('button', { name: 'Rotate page right', exact: true }).first().click({ noWaitAfter: true });
  const turnMs = await turned(page, false);
  await page.waitForTimeout(800);
  const turn = await stopWatch(page);
  const after = await placement(page);

  await watchDistortion(page);
  await page.keyboard.press('Control+z');
  const undoMs = await turned(page, true);
  await page.waitForTimeout(800);
  const undo = await stopWatch(page);
  const back = await placement(page);
  messung.ende();

  const line = `system-dense.pdf: rotate page shows turned after ${(turnMs / 1000).toFixed(2)} s, its Undo after ` +
    `${(undoMs / 1000).toFixed(2)} s (guard ${(TURN_GUARD_MS / 1000).toFixed(1)} s; distorted frames ${turn.count} / ${undo.count})`;
  appendReport('time-budgets', line);
  await test.info().attach('page-turn.txt', { body: `${line}\n${JSON.stringify({ before, after, back, turn, undo }, null, 2)}`, contentType: 'text/plain' });

  // 1. Never a raster of the other orientation.
  expect(turn.distorted, line).toEqual([]);
  expect(undo.distorted, line).toEqual([]);
  // 2. Fitted and whole after the turn, back in place after the Undo.
  expect(after.y, JSON.stringify(after)).toBeGreaterThanOrEqual(after.viewTop - 1);
  expect(after.y + after.h, JSON.stringify(after)).toBeLessThanOrEqual(after.viewBottom + 1);
  expect(after.zoom).toBeLessThan(before.zoom);
  expect(Math.abs(back.zoom - before.zoom), JSON.stringify({ before, back })).toBeLessThan(0.005);
  expect(Math.abs(back.y - before.y), JSON.stringify({ before, back })).toBeLessThanOrEqual(3);
  expect(Math.abs(back.x - before.x), JSON.stringify({ before, back })).toBeLessThanOrEqual(3);
  // Times: a regression guard (the native turn of 52 000 objects and the page's inspection), reported above.
  messung.unter(`turn; ${line}`, turnMs, TURN_GUARD_MS);
  messung.unter(`undo; ${line}`, undoMs, TURN_GUARD_MS);
  expect((await editorState(page)).history?.future ?? 0).toBeGreaterThan(0);
});
