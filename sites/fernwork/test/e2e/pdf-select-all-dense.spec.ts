// Ctrl+A on a dense page (ctrl-a-dense-map-over-a-minute): the map of the real plan has 36 227 selectable objects in
// view, and Ctrl+A took 80 s there because every member of the selection was mounted as its own node (outline,
// listeners, layout). system-dense-36k.pdf has 36 000 path objects, all in view. The selection stays the same (all of
// them); above 200 members one outline layer draws them, and Delete, a move and Undo still act on every member.
// (Delete or a move of up to 2000 objects at once is one step; more are refused with that limit before anything
// changes: bulk-action-over-256-objects-rejected, pdf-bulk-over-256.spec.ts.)
import { test, expect, Page } from '@playwright/test';
import { gotoEditor, openPdf, dense36kFixture, editorState, busyNotices, resetChrome, waitIdle } from './support/editor';

test.use({ trace: 'off', video: 'off' });

const PAGE = { w: 842, h: 595 };
const usable = async (page: Page) => (await busyNotices(page)).length === 0 &&
  await page.locator('.oo-pdf-tool-group-select > .oo-pdf-split-main').isEnabled();
const selectedCount = async (page: Page) => Number((await editorState(page)).selection?.count ?? 0);
const past = async (page: Page) => (await editorState(page)).history?.past ?? 0;
const outlined = (page: Page) => page.locator('.oo-pdf-dense-selection-outline');

/** Screen point of a PDF point (origin bottom left) on the page. */
async function at(page: Page, point: { x: number, y: number }) {
  const box = (await page.locator('.oo-pdf-sheet').first().boundingBox())!;
  const scale = box.width / PAGE.w;
  return { x: box.x + point.x * scale, y: box.y + (PAGE.h - point.y) * scale };
}

async function openDense(page: Page) {
  await gotoEditor(page);
  await openPdf(page, await dense36kFixture(), { timeout: 240_000 });
  await expect.poll(() => usable(page), { timeout: 240_000 }).toBe(true);
  await resetChrome(page);
  await page.locator('.oo-pdf-tool-group-select > .oo-pdf-split-main').click();
  const view = (await page.locator('.oo-pdf-viewport').boundingBox())!;
  await page.mouse.move(view.x + view.width / 2, view.y + view.height / 2);
  // As after a click elsewhere: the focus leaves the tool button (Delete on a button is ignored).
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
}

/** All selectable objects of the page, counted by Ctrl+A; the selection is cleared again. */
async function countAll(page: Page) {
  await page.keyboard.press('Control+a');
  await expect.poll(() => selectedCount(page), { timeout: 120_000 }).toBeGreaterThan(0);
  await page.waitForTimeout(500);
  const count = await selectedCount(page);
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await editorState(page)).selection, { timeout: 60_000 }).toBeNull();
  return count;
}

test('Ctrl+A on 36 000 objects selects them all, outlined by one layer; Delete, a move and Undo act on every member', async ({ page }, info) => {
  test.setTimeout(600_000);
  await openDense(page);
  await page.keyboard.press('Control+a');
  await expect.poll(() => selectedCount(page), { timeout: 120_000 }).toBeGreaterThanOrEqual(36_000);
  const all = await selectedCount(page);
  // 36 000 paths, perhaps the page's title line.
  expect(all).toBeLessThanOrEqual(36_001);
  // One layer outlines the path members; only the objects near the pointer have their own node; the group frame shows.
  await expect(outlined(page)).toHaveCount(1);
  expect((await outlined(page).locator('path:not(.is-halo)').getAttribute('d'))!.match(/M/g)?.length).toBe(36_000);
  expect(await page.locator('.oo-pdf-native-object').count()).toBeLessThan(400);
  await expect(page.locator('.oo-pdf-multi-selection')).toHaveCount(1);
  await page.screenshot({ path: info.outputPath('ctrl-a-36k.png') });
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await editorState(page)).selection, { timeout: 60_000 }).toBeNull();
  await expect(outlined(page)).toHaveCount(0);

  // A marquee over 60 columns of four rows (240 line pieces, x 20…139.5, y 194…209 in PDF points): above the outline
  // threshold, below the worker's limit. It starts left of the grid, where no piece is within reach.
  const from = await at(page, { x: 5, y: 209.5 });
  const to = await at(page, { x: 139.75, y: 193.5 });
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up();
  await expect.poll(() => selectedCount(page), { timeout: 60_000 }).toBeGreaterThan(200);
  const some = await selectedCount(page);
  expect(some).toBeLessThanOrEqual(256);
  await expect(outlined(page)).toHaveCount(1);
  expect(await page.locator('.oo-pdf-native-object').count(), 'the members are not mounted').toBeLessThan(some);
  await page.screenshot({ path: info.outputPath('marquee-outlined.png') });
  const before = await past(page);

  // Dragging the selection by one of its members moves every member in one step, and the outline follows.
  const d0 = await outlined(page).locator('path:not(.is-halo)').getAttribute('d');
  const grab = await at(page, { x: 80.75, y: 201 });
  await page.mouse.move(grab.x - 4, grab.y);
  await page.mouse.move(grab.x, grab.y, { steps: 3 });
  await page.waitForTimeout(300);
  await page.mouse.down();
  await page.mouse.move(grab.x + 40, grab.y + 20, { steps: 10 });
  await page.mouse.up();
  await waitIdle(page, 240_000);
  await expect.poll(() => past(page), { timeout: 120_000 }).toBe(before + 1);
  await expect.poll(() => outlined(page).locator('path:not(.is-halo)').getAttribute('d'), { timeout: 60_000 }).not.toBe(d0);
  await page.keyboard.press('Control+z');
  await waitIdle(page, 240_000);
  await expect.poll(() => past(page), { timeout: 120_000 }).toBe(before);

  // Delete removes every member in one step; one Undo brings them all back.
  await expect.poll(() => selectedCount(page), { timeout: 60_000 }).toBe(some);
  await page.keyboard.press('Delete');
  await expect.poll(async () => (await editorState(page)).selection, { timeout: 240_000 }).toBeNull();
  await waitIdle(page, 240_000);
  await expect.poll(() => past(page), { timeout: 120_000 }).toBe(before + 1);
  await expect(page.locator('.toast-error')).toHaveCount(0);
  expect(await countAll(page), 'Delete removed every member').toBe(all - some);
  await page.keyboard.press('Control+z');
  await waitIdle(page, 240_000);
  await expect.poll(() => past(page), { timeout: 120_000 }).toBe(before);
  expect(await countAll(page), 'Undo brought every member back').toBe(all);
});
