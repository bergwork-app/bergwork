// Delete and a move of more than 256 objects at once (bulk-action-over-256-objects-rejected). Ctrl+A on a dense plan
// selects thousands of objects (the map of dense plan A: 36 227); Delete then did nothing but show "The selected
// object could not be deleted.", a drag "The selected objects could not be moved atomically.": the worker refused every
// transaction over 256 commands. Up to 2000 objects each gesture is one transaction and one Undo step. Checked on 2000
// path objects: the editor's history, the exported PDF (how many paths, where) after the gesture, its Undo and its Redo,
// and how much the gesture adds to the recovery journal. More are refused at once with the limit, before anything
// changes (36 000: Delete and a drag).
import { test, expect, Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { clickAndDownload } from './util';
import { systemFixture } from './support/system-fixtures.mjs';
import { gotoEditor, openPdf, editorState, busyNotices, resetChrome, waitIdle, recordToasts, dense36kFixture } from './support/editor';

test.use({ trace: 'off', video: 'off' });

const COUNT = 2000;
const PAGE = { w: 842, h: 595 };
const usable = async (page: Page) => (await busyNotices(page)).length === 0 &&
  await page.locator('.oo-pdf-tool-group-select > .oo-pdf-split-main').isEnabled();
const selectedCount = async (page: Page) => Number((await editorState(page)).selection?.count ?? 0);
const past = async (page: Page) => (await editorState(page)).history?.past ?? 0;

async function at(page: Page, point: { x: number, y: number }) {
  const box = (await page.locator('.oo-pdf-sheet').first().boundingBox())!;
  const scale = box.width / PAGE.w;
  return { x: box.x + point.x * scale, y: box.y + (PAGE.h - point.y) * scale };
}

/** The start point of every stroked path of the saved PDF in page space (mutool trace), sorted. */
async function savedPaths(page: Page, name: string) {
  const saved = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), name);
  const file = test.info().outputPath(`${name}.pdf`);
  writeFileSync(file, saved.bytes);
  const trace = execFileSync('mutool', ['draw', '-q', '-F', 'trace', '-o', '-', file, '1'], { encoding: 'utf8', maxBuffer: 256 << 20 });
  const points: [number, number][] = [];
  for (const match of trace.matchAll(/<stroke_path [^>]*transform="([^"]+)">\s*<moveto x="([^"]+)" y="([^"]+)"/g)) {
    const [a, b, c, d, e, f] = match[1].split(' ').map(Number);
    const x = Number(match[2]);
    const y = Number(match[3]);
    // The trace's transform maps into device space (y down); back to PDF page space (y up).
    points.push([Math.round((a * x + c * y + e) * 100) / 100, Math.round((PAGE.h - (b * x + d * y + f)) * 100) / 100]);
  }
  return points.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
}

/** Bytes of the document's recovery journal entries (IndexedDB, as structured clone keeps them; JSON length). */
async function journalBytes(page: Page) {
  return page.evaluate(async () => {
    const documentId = String((window as any).__fernworkPdfSession?.documentId || '');
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('oo-pdf-engine-journal', 2);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      const record = await new Promise<any>((resolve, reject) => {
        const request = database.transaction('sessions').objectStore('sessions').get(documentId);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const entries = record?.entries || [];
      return { entries: entries.length, bytes: JSON.stringify(entries).length,
        last: entries.length ? JSON.stringify(entries.at(-1)).length : 0 };
    } finally { database.close(); }
  });
}

test(`Delete and a drag of ${COUNT} objects are one step each; Undo and Redo; the saved PDF matches`, async ({ page }) => {
  test.setTimeout(600_000);
  const recorder = await recordToasts(page);
  // Save PDF downloads (no native save dialog), as in openPdfTools.
  await page.addInitScript(() => Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined }));
  const errors = () => recorder.toasts.filter(toast => toast.type === 'error').map(toast => toast.text);
  await gotoEditor(page);
  await openPdf(page, await systemFixture('system-dense-2k.pdf'), { timeout: 120_000 });
  await expect.poll(() => usable(page), { timeout: 120_000 }).toBe(true);
  await resetChrome(page);
  await page.locator('.oo-pdf-tool-group-select > .oo-pdf-split-main').click();
  const view = (await page.locator('.oo-pdf-viewport').boundingBox())!;
  await page.mouse.move(view.x + view.width / 2, view.y + view.height / 2);
  // As after a click elsewhere: the focus leaves the tool button (Delete on a button is ignored).
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
  const selectAll = async () => {
    await page.keyboard.press('Control+a');
    await expect.poll(() => selectedCount(page), { timeout: 60_000 }).toBe(COUNT);
  };
  const settle = async (steps: number) => {
    await waitIdle(page, 120_000);
    await expect.poll(() => past(page), { timeout: 120_000 }).toBe(steps);
    await waitIdle(page, 120_000);
    expect(errors()).toEqual([]);
  };

  const original = await savedPaths(page, 'bulk-original');
  expect(original).toHaveLength(COUNT);
  await selectAll();
  const journalBefore = await journalBytes(page);

  // A drag of the whole selection by one of its pieces (row 0, column 30: the stroke from (80, 30) to (81.5, 33)).
  const grab = await at(page, { x: 80.75, y: 31.5 });
  await page.mouse.move(grab.x - 4, grab.y);
  await page.mouse.move(grab.x, grab.y, { steps: 3 });
  await page.waitForTimeout(300);
  await page.mouse.down();
  await page.mouse.move(grab.x + 40, grab.y - 20, { steps: 10 });
  await page.mouse.up();
  await settle(1);
  const moved = await savedPaths(page, 'bulk-moved');
  expect(moved, 'every path is still there').toHaveLength(COUNT);
  const dx = moved[0][0] - original[0][0];
  const dy = moved[0][1] - original[0][1];
  expect(Math.abs(dx) > 10 && Math.abs(dy) > 5, `moved by ${dx}, ${dy}`).toBe(true);
  expect(moved, 'every path moved by the same offset').toEqual(original.map(([x, y]) =>
    [Math.round((x + dx) * 100) / 100, Math.round((y + dy) * 100) / 100]));
  const journalMove = await journalBytes(page);

  await page.keyboard.press('Control+z');
  await settle(0);
  expect(await savedPaths(page, 'bulk-move-undone')).toEqual(original);
  await page.keyboard.press('Control+Shift+z');
  await settle(1);
  expect(await savedPaths(page, 'bulk-move-redone')).toEqual(moved);
  await page.keyboard.press('Control+z');
  await settle(0);

  // Delete of every path in one step; one Undo brings them all back, Redo removes them again.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
  if (await selectedCount(page) !== COUNT) await selectAll();
  await page.keyboard.press('Delete');
  await expect.poll(async () => (await editorState(page)).selection, { timeout: 120_000 }).toBeNull();
  await settle(1);
  expect(await savedPaths(page, 'bulk-deleted')).toEqual([]);
  const journalDelete = await journalBytes(page);
  await page.keyboard.press('Control+z');
  await settle(0);
  expect(await savedPaths(page, 'bulk-delete-undone')).toEqual(original);
  await selectAll();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+Shift+z');
  await settle(1);
  expect(await savedPaths(page, 'bulk-delete-redone')).toEqual([]);

  const line = `system-dense-2k.pdf: recovery journal ${journalBefore.bytes} B before, ${journalMove.bytes} B after the move ` +
    `(its entry ${journalMove.last} B), ${journalDelete.bytes} B after move, Undo, Redo, Undo and delete (entry ${journalDelete.last} B)`;
  test.info().annotations.push({ type: 'journal', description: line });
  console.log(line);
  // Measured 2026-11-28 (JSON length, shared values counted each time): the move's entry 4.4 MB, the delete's 7.1 MB,
  // 19 MB after the five steps. The guards catch a record that grows faster than the objects (36 000 are refused).
  expect(journalDelete.last, line).toBeLessThan(12 << 20);
  expect(journalDelete.bytes, line).toBeLessThan(40 << 20);
});

test('Delete and a drag of 36 000 objects are refused at once with the limit; nothing changes', async ({ page }) => {
  test.setTimeout(600_000);
  const recorder = await recordToasts(page);
  await gotoEditor(page);
  await openPdf(page, await dense36kFixture(), { timeout: 240_000 });
  await expect.poll(() => usable(page), { timeout: 240_000 }).toBe(true);
  await resetChrome(page);
  await page.locator('.oo-pdf-tool-group-select > .oo-pdf-split-main').click();
  const view = (await page.locator('.oo-pdf-viewport').boundingBox())!;
  await page.mouse.move(view.x + view.width / 2, view.y + view.height / 2);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
  await page.keyboard.press('Control+a');
  await expect.poll(() => selectedCount(page), { timeout: 120_000 }).toBeGreaterThanOrEqual(36_000);
  const all = await selectedCount(page);
  await waitIdle(page, 120_000);
  const before = await past(page);
  const warnings = () => recorder.toasts.filter(toast => toast.type === 'warning').map(toast => toast.text.replace(/×$/u, ''));

  await page.keyboard.press('Delete');
  await expect.poll(warnings, { timeout: 10_000 }).toEqual([`At most 2,000 objects can be deleted at once; ${all.toLocaleString('en-US')} are selected.`]);
  expect(await past(page), 'nothing deleted').toBe(before);
  expect(await selectedCount(page), 'the selection stays').toBe(all);

  // A drag by one of the selected pieces: refused as it starts, the selection does not move.
  const frame = page.locator('.oo-pdf-multi-selection').first();
  const frameBefore = await frame.boundingBox();
  const grab = await at(page, { x: 80.75, y: 31.5 });
  await page.mouse.move(grab.x - 4, grab.y);
  await page.mouse.move(grab.x, grab.y, { steps: 3 });
  await page.waitForTimeout(300);
  await page.mouse.down();
  await page.mouse.move(grab.x + 40, grab.y - 20, { steps: 10 });
  await expect.poll(warnings, { timeout: 10_000 }).toHaveLength(2);
  expect(warnings()[1]).toBe(`At most 2,000 objects can be moved at once; ${all.toLocaleString('en-US')} are selected.`);
  expect(await frame.boundingBox(), 'the selection frame did not move').toEqual(frameBefore);
  await page.mouse.up();
  await waitIdle(page, 60_000);
  expect(await past(page), 'nothing moved').toBe(before);
  expect(recorder.toasts.filter(toast => toast.type === 'error')).toEqual([]);
});
