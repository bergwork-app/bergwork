// XC-7 round 1 (renderer step 6, PDF-A11): native objects hit as data. The page answers "which objects are under this
// point" from its inspection (geometry index + each object's hit shape, interaction/native-object-hits.js) instead of
// asking the browser which object nodes lie there. Oracle: on real pages, for every point of a grid, the data answer is
// the DOM answer of today's hit rule (selection-stack.js `rankedStackAt`): the same native objects, the same order, the
// same click target. A point within a pixel of an object's hit edge may differ (the browser rounds its stroke and box
// to device pixels); such points are counted and reported, not failed, as long as they stay few.
import { MISSING_PRIVATE_PDF } from './util';
import { existsSync } from 'node:fs';
import { test, expect, Page } from '@playwright/test';
import { gotoEditor, openPdf, DENSE_PLAN_A, cadFixture, planFixture, colourPlanFixture, editorState, resetChrome } from './support/editor';
import { selectionFixture } from './support/selection-fixtures.mjs';
import { appendReport } from './support/editor';
import { tempo } from '../support/tempo';

test.use({ trace: 'off', video: 'off' });

type Candidate = { key: string, paint: number, stroke: boolean, text: boolean, distance: number, area: number, background: boolean, margin?: number };

async function startEditPdf(page: Page) {
  const main = page.locator('.oo-pdf-tool-group-select > .oo-pdf-split-main, .oo-pdf-tool-group-select > .oo-pdf-chrome-button').filter({ visible: true }).first();
  await expect(main).toBeEnabled({ timeout: 60_000 });
  if (await main.getAttribute('aria-pressed') !== 'true') await main.click();
  await expect.poll(async () => (await editorState(page)).tool).toBe('select');
}

/** Compares the DOM and the data answer on a grid over the visible part of the sheet `index`. */
async function compareGrid(page: Page, name: string, index: number, { cols = 28, rows = 20 } = {}) {
  const sheet = (await page.locator('.oo-pdf-sheet').nth(index).boundingBox())!;
  const view = (await page.locator('.oo-pdf-viewport').boundingBox())!;
  const left = Math.max(sheet.x, view.x) + 4;
  const top = Math.max(sheet.y, view.y) + 4;
  const right = Math.min(sheet.x + sheet.width, view.x + view.width) - 4;
  const bottom = Math.min(sheet.y + sheet.height, view.y + view.height) - 4;
  let points = 0;
  let withObjects = 0;
  let boundary = 0;
  let capped = 0;
  let covered = 0;
  let ties = 0;
  const mismatches: string[] = [];
  const dataMs: number[] = [];
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      // A slightly sheared grid: rows do not run along the same horizontal lines of a plan.
      const x = left + (right - left) * ((col + 0.5 + (row % 3) * 0.17) / cols);
      const y = top + (bottom - top) * ((row + 0.5 + (col % 5) * 0.09) / rows);
      // The pointer's way mounts the objects near it on a dense page (as for a user).
      await page.mouse.move(x, y);
      const answer = await page.evaluate(([px, py]) => {
        const w = window as any;
        // Only points where the page itself is under the pointer (not a floating bar or menu above it).
        const top = document.elementFromPoint(px, py);
        if (!top?.closest('.oo-pdf-page-surface')) return null;
        // Selected and edited objects answer as nodes in the data mode too: the data answers for the others.
        const asNodes = new Set([...document.querySelectorAll('.oo-pdf-native-object.is-selected, .oo-pdf-native-object.is-edited')]
          .map(node => node.getAttribute('data-selection-key')));
        const dom = (w.__fernworkPdfStackAt(px, py) as Candidate[])
          .filter(candidate => candidate.key.startsWith('nativeObject:') && !asNodes.has(candidate.key));
        const t0 = performance.now();
        const data = w.__fernworkPdfNativeStackAt(px, py) as Candidate[];
        const ms = performance.now() - t0;
        const near = w.__fernworkPdfNativeStackAt(px, py, { near: 1.5 }) as Candidate[];
        return { dom, data, near, ms, mounted: w.__fernworkPdfNativeMountCapped?.(px, py) || false };
      }, [x, y]);
      points += 1;
      if (!answer) { covered += 1; continue; }
      dataMs.push(answer.ms);
      if (answer.dom.length || answer.data.length) withObjects += 1;
      if (answer.mounted) { capped += 1; continue; }
      const marginOf = (key: string) => answer.near.find(candidate => candidate.key === key)?.margin;
      const unsure = (key: string) => { const m = marginOf(key); return m !== undefined && Math.abs(m) < 1; };
      const domKeys = answer.dom.map(candidate => candidate.key);
      const dataKeys = answer.data.map(candidate => candidate.key);
      const onlyDom = domKeys.filter(key => !dataKeys.includes(key));
      const onlyData = dataKeys.filter(key => !domKeys.includes(key));
      // The DOM order of the natives alone (the rule's order does not depend on other kinds, only on paint among them).
      const sameOrder = domKeys.length === dataKeys.length && domKeys.every((key, at) => key === dataKeys[at]);
      const differs = onlyDom.length || onlyData.length || !sameOrder;
      // Within a pixel of a hit edge the browser's rounding decides: an object in one answer only, or (for the order) any
      // object of the point that close to its edge.
      if (differs && ([...onlyDom, ...onlyData].some(key => unsure(key)) ||
        (!onlyDom.length && !onlyData.length && answer.data.some(candidate => (candidate.margin ?? 9) < 1)))) {
        boundary += 1;
        continue;
      }
      // Two lines at the same distance (coincident or parallel linework): sub-pixel rounding orders them; a tie.
      if (differs && !onlyDom.length && !onlyData.length) {
        const byKey = new Map(answer.data.map(candidate => [candidate.key, candidate]));
        const inverted: [Candidate, Candidate][] = [];
        for (let i = 0; i < domKeys.length; i += 1) {
          for (let j = i + 1; j < domKeys.length; j += 1) {
            if (dataKeys.indexOf(domKeys[i]) > dataKeys.indexOf(domKeys[j])) inverted.push([byKey.get(domKeys[i])!, byKey.get(domKeys[j])!]);
          }
        }
        if (inverted.every(([a, b]) => a.stroke && b.stroke && Math.abs(a.distance - b.distance) <= 0.1)) {
          ties += 1;
          continue;
        }
      }
      if (differs) {
        mismatches.push(`(${x.toFixed(1)}, ${y.toFixed(1)}) dom ${JSON.stringify(answer.dom)} data ${JSON.stringify(answer.data)}`);
      }
    }
  }
  dataMs.sort((a, b) => a - b);
  if (!dataMs.length) dataMs.push(NaN);
  const line = `${name}: ${points} points (${withObjects} on objects), ${mismatches.length} differ, ${boundary} within a pixel of an edge, ` +
    `${capped} over the mount cap, ${covered} under a bar, ${ties} ties of equally near lines; data hit test median ${dataMs[Math.floor(dataMs.length / 2)].toFixed(2)} ms, max ${dataMs.at(-1)!.toFixed(2)} ms`;
  appendReport('native-hit-data', line);
  for (const mismatch of mismatches.slice(0, 60)) console.log(`MISMATCH ${name} ${mismatch}`);
  await test.info().attach(`${name}.txt`, { body: [line, ...mismatches.slice(0, 40)].join('\n'), contentType: 'text/plain' });
  return { line, mismatches, boundary, points, withObjects, dataMs, ties };
}

function expectSame(result: Awaited<ReturnType<typeof compareGrid>>, minObjects = 20) {
  expect(result.withObjects, `${result.line}: the grid must reach objects`).toBeGreaterThanOrEqual(minObjects);
  expect(result.mismatches, `${result.line}\n${result.mismatches.slice(0, 5).join('\n')}`).toEqual([]);
  expect(result.boundary, `${result.line}: edge cases stay few`).toBeLessThanOrEqual(Math.max(3, result.withObjects * 0.1));
  expect(result.ties, `${result.line}: ties stay few`).toBeLessThanOrEqual(Math.max(3, result.withObjects * 0.05));
}

test.describe('native objects hit as data = the DOM hit rule (XC-7)', () => {
  test('stack fixture, plan, CAD and colour plan', { tag: '@critical' }, async ({ page }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    for (const [name, file] of [
      ['selection stack', await selectionFixture()],
      ['system-plan', await planFixture()],
      ['system-cad-scale', await cadFixture()],
      ['system-colour-plan', await colourPlanFixture()],
    ] as const) {
      await gotoEditor(page);
      await openPdf(page, file, { timeout: 90_000 });
      await resetChrome(page);
      await startEditPdf(page);
      await page.waitForTimeout(400);
      expectSame(await compareGrid(page, name, 0), 10);
    }
  });

  test('dense plan A map (43 518 objects): same answer, hit test under 5 ms', { tag: '@private-slow' }, async ({ page }) => {
    test.skip(!existsSync(DENSE_PLAN_A), MISSING_PRIVATE_PDF);
    test.setTimeout(400_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoEditor(page);
    await openPdf(page, DENSE_PLAN_A, { timeout: 120_000 });
    const field = page.getByLabel('Page number', { exact: true }).first();
    await field.fill('2');
    await field.press('Enter');
    await expect.poll(async () => (await editorState(page)).pageIndex).toBe(1);
    await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfInspectionSummary?.pages?.[1]?.objectCount || 0),
      { timeout: 120_000 }).toBeGreaterThan(40_000);
    await resetChrome(page);
    await startEditPdf(page);
    await page.waitForTimeout(1000);
    const messung = tempo.start();
    const result = await compareGrid(page, 'dense plan A page 2', 1, { cols: 24, rows: 16 });
    expectSame(result, 100);
    const median = result.dataMs[Math.floor(result.dataMs.length / 2)];
    messung.unter(result.line, median, 5);
  });
});
