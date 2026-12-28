// The view goes where the user looks, seen by the user (shipped defaults, Writer export, real mouse):
// - PDF-F4: the first text commit leaves the view on its page (it threw the view to the last page);
// - Pages "Duplicate" on one page shows the copy it selects (the counter said 2 / 2 while the view stayed on page 1,
//   so the next drag hit the original).
import { expect, test, type Page } from '@playwright/test';
import { switchTab } from './util';
import { editorState, shippedDefaults } from './support/editor';
import { find, mouseClick, mouseDblclick, nativeObjects, openEveryday, pointOn, settle, toScreen } from './support/everyday';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), trace: 'off', video: 'off' });

const scrollTop = (page: Page) => page.locator('.oo-pdf-viewport').evaluate(node => node.scrollTop);

/** The page index of the sheet under the middle of the viewport, or null. */
const pageInView = (page: Page) => page.locator('.oo-pdf-viewport').evaluate(node => {
  const r = node.getBoundingClientRect();
  const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('.oo-pdf-sheet') as HTMLElement | null;
  return hit ? Number(hit.dataset.pageIndex) : null;
});

/** Watches the viewport's scrollTop over the whole commit, so a jump and back is seen too. */
const watchScroll = (page: Page) => page.locator('.oo-pdf-viewport').evaluate(node => {
  const w = window as any;
  w.__scrollTops = [node.scrollTop];
  node.addEventListener('scroll', () => w.__scrollTops.push(node.scrollTop));
});
const scrollRange = (page: Page) => page.evaluate(() => {
  const tops = (window as any).__scrollTops as number[];
  return Math.max(...tops) - Math.min(...tops);
});

test('PDF-F4: the first text commit on page 1 leaves the view where it was', async ({ page }) => {
  await openEveryday(page, 'office-report');
  const header = find(await nativeObjects(page), 'NORDLICHT PLANUNG GMBH');
  const before = await scrollTop(page);
  await watchScroll(page);
  await mouseDblclick(page, await pointOn(page, header, 0.3));
  await page.keyboard.press('End');
  await page.keyboard.type(' X');
  await page.waitForTimeout(500);
  await mouseClick(page, await toScreen(page, 650, 400), { wait: 1200 });
  await settle(page);
  expect(find(await nativeObjects(page), 'NORDLICHT PLANUNG GMBH').text.trim().endsWith('X'), 'the text was committed').toBeTruthy();
  await page.waitForTimeout(1000);
  expect((await editorState(page)).pageIndex, 'still on page 1').toBe(0);
  expect(await scrollRange(page), 'the view never scrolled during the commit').toBeLessThanOrEqual(8);
  expect(Math.abs((await scrollTop(page)) - before)).toBeLessThanOrEqual(8);
});

test('PDF-F4: the first text commit on page 2 leaves the view on page 2', async ({ page }) => {
  await openEveryday(page, 'office-report');
  const field = page.getByLabel('Page number', { exact: true }).first();
  await field.fill('2');
  await field.press('Enter');
  await expect.poll(async () => (await editorState(page)).pageIndex).toBe(1);
  await page.waitForTimeout(800);
  await settle(page);
  const line = page.locator('.oo-pdf-sheet[data-page-index="1"] .oo-pdf-textbox[data-source-text]').first();
  await expect(line).toBeVisible({ timeout: 30_000 });
  const box = (await line.boundingBox())!;
  const before = await scrollTop(page);
  await watchScroll(page);
  await mouseDblclick(page, { x: box.x + Math.min(40, box.width / 2), y: box.y + box.height / 2 });
  await page.keyboard.press('End');
  await page.keyboard.type(' X');
  await page.waitForTimeout(500);
  await mouseClick(page, { x: box.x + box.width + 400, y: box.y + box.height / 2 }, { wait: 1200 });
  await settle(page);
  await expect.poll(async () => (await editorState(page)).history?.past, { timeout: 30_000 }).toBeGreaterThan(0);
  await page.waitForTimeout(1000);
  expect((await editorState(page)).pageIndex, 'still on page 2').toBe(1);
  expect(await scrollRange(page), 'the view never scrolled during the commit').toBeLessThanOrEqual(8);
  expect(Math.abs((await scrollTop(page)) - before)).toBeLessThanOrEqual(8);
});

test('Pages: Duplicate on one page shows the copy it selects', async ({ page }) => {
  await openEveryday(page, 'office-everyday');
  await switchTab(page, 'document');
  await page.getByRole('button', { name: /^Duplicate$/ }).first().click();
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(2, { timeout: 60_000 });
  await expect.poll(async () => (await editorState(page)).pageIndex, { timeout: 15_000 }).toBe(1);
  await expect.poll(() => pageInView(page), { message: 'the copy (page 2) is in the middle of the view', timeout: 5_000 }).toBe(1);
});
