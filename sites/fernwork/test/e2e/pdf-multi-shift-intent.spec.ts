import { expect, Locator, Page, test } from '@playwright/test';
import { openPdfTools, uploadPdf, selectAllObjects } from './util';

async function openForSelection(page: Page) {
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'text-basic.pdf');
  await selectAllObjects(page);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
}

const revision = (page: Page) => page.evaluate(
  () => Number((window as any).__fernworkPdfSession?.revision || 0),
);

async function shiftDrag(page: Page, target: Locator, dx: number, dy: number) {
  const box = await target.boundingBox();
  expect(box).toBeTruthy();
  const x = box!.x + box!.width / 2;
  const y = box!.y + box!.height / 2;
  await page.mouse.move(x, y);
  await page.keyboard.down('Shift');
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 8 });
  await page.mouse.up();
  await page.keyboard.up('Shift');
}

async function shiftClickAtCenter(page: Page, target: Locator) {
  const box = await target.boundingBox();
  expect(box).toBeTruthy();
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
  await page.keyboard.down('Shift');
  await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);
  await page.keyboard.up('Shift');
}

test('multi-selection distinguishes Shift-click toggling from constrained Shift-drag', async ({ page }) => {
  await openForSelection(page);
  const texts = page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-textbox');
  await expect(texts).toHaveCount(3);
  await texts.nth(0).click();
  await texts.nth(1).click({ modifiers: ['Shift'] });

  const selection = page.locator('.oo-pdf-multi-selection');
  await expect(selection).toBeVisible();
  const unchangedRevision = await revision(page);

  // The multi-selection owns the hit area. A Shift-click without crossing the
  // drag threshold must still reach and toggle the exact underlying member.
  await shiftClickAtCenter(page, texts.nth(1));
  await expect(selection).toHaveCount(0);
  await expect.poll(() => revision(page)).toBe(unchangedRevision);
  await shiftClickAtCenter(page, texts.nth(1));
  await expect(selection).toBeVisible();

  const before = await selection.boundingBox();
  const beforeRevision = await revision(page);
  await shiftDrag(page, selection, 38, 13);
  await expect.poll(() => revision(page), { timeout: 15_000 }).toBe(beforeRevision + 1);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);
  const after = await selection.boundingBox();
  expect(after!.x - before!.x).toBeCloseTo(38, 0);
  expect(after!.y - before!.y).toBeCloseTo(0, 0);
});
