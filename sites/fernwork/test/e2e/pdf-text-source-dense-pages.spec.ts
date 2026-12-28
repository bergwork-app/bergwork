// Umbau U1c part 2 (docs/pdf/UMBAU-2026-11.md, "U1"): with `textSource=pdfium` a page over 50 000 objects is inspected
// in batches the user loads one by one ("Load more editable objects"; dense plan B's map: 71 886 objects in 72
// batches). Its text lines came with the last batch only, so until then the page kept its PDF.js rows. The worker now
// describes and binds the page's text objects in one request of their own (`textOnly`): the lines are there right after
// Edit PDF, without Load more, and a click there selects the line under its key.
// Private PDF, @private-slow.
import { MISSING_PRIVATE_PDF } from './util';
import { test, expect, type Page } from '@playwright/test';
import { existsSync } from 'node:fs';
import { gotoEditor, openPdf, editorState, DENSE_PLAN_B } from './support/editor';

test.use({ trace: 'off', video: 'off' });

async function withPdfiumTextSource(page: Page) {
}

/** Click surfaces of texts on page 2 (source id, screen box). */
async function textSurfaces(page: Page) {
  return page.evaluate(() => [...document.querySelectorAll('.oo-pdf-sheet[data-page-index="1"] [data-source-id*=":txt:"]')]
    .map(node => {
      const r = node.getBoundingClientRect();
      return { id: node.getAttribute('data-source-id') || '', x: r.x, y: r.y, w: r.width, h: r.height };
    }));
}

async function workerQuiet(page: Page, timeout = 90_000) {
  await expect.poll(() => page.evaluate(() => {
    const entries = (globalThis as any).__fernworkDebugLog?.entries || [];
    const last = [...entries].reverse().find((entry: any) => entry.event === 'engine.response');
    return !last || Date.now() - last.t > 800;
  }), { timeout, intervals: [200] }).toBe(true);
}

test('U1c: the map with 71 886 objects has its PDFium lines after Edit PDF without Load more; a click selects the line by its key', { tag: '@private-slow' }, async ({ page }) => {
  test.skip(!existsSync(DENSE_PLAN_B), MISSING_PRIVATE_PDF);
  test.setTimeout(300_000);
  await withPdfiumTextSource(page);
  await gotoEditor(page);
  await openPdf(page, DENSE_PLAN_B, { timeout: 180_000 });
  const field = page.getByLabel('Page number', { exact: true }).first();
  await field.fill('2');
  await field.press('Enter');
  const edit = page.locator('.oo-pdf-tool-group-select > .oo-pdf-split-main');
  await expect(edit).toBeEnabled({ timeout: 120_000 });
  if (await edit.getAttribute('aria-pressed') !== 'true') await edit.click();
  const banner = page.locator('.oo-pdf-progressive-inspection').filter({ visible: true }).first();
  await expect(banner, 'the page is inspected in batches').toBeVisible({ timeout: 120_000 });
  // No Load more: the lines come by themselves.
  await expect.poll(async () => (await textSurfaces(page)).filter(entry => entry.id.includes(':txt:native:')).length,
    { timeout: 60_000, message: 'PDFium lines on the map without Load more' }).toBeGreaterThan(500);
  const surfaces = await textSurfaces(page);
  const native = surfaces.filter(entry => entry.id.includes(':txt:native:'));
  const legacy = surfaces.filter(entry => !entry.id.includes(':txt:native:'));
  expect(legacy, `no PDF.js rows beside the PDFium lines: ${legacy.slice(0, 3).map(entry => entry.id).join(', ')}`).toHaveLength(0);
  await expect(banner.getByRole('button', { name: /Load more editable objects/ }), 'still in batches').toBeVisible();
  await workerQuiet(page);
  // A line inside the viewport, wide enough to grab.
  const view = (await page.locator('.oo-pdf-viewport').boundingBox())!;
  const line = native.find(entry => entry.w > 30 && entry.h > 6 && entry.x > view.x + 40 && entry.x + entry.w < view.x + view.width - 80 &&
    entry.y > view.y + 80 && entry.y + entry.h < view.y + view.height - 80);
  expect(line, 'a text line of the map inside the viewport').toBeTruthy();
  const at = { x: line!.x + line!.w / 2, y: line!.y + line!.h / 2 };
  await page.mouse.click(at.x, at.y);
  await expect.poll(async () => (await editorState(page)).selection, { timeout: 30_000 }).not.toBeNull();
  const selection = (await editorState(page)).selection;
  expect(JSON.stringify(selection), 'the click selects that line').toContain(line!.id.split(':txt:native:')[1]);
  // No edit here: the first edit on this map is pdf-dense-first-edit.spec.ts.
});
