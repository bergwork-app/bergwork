// Sheets editor (Viewers → Tables / Sheets): the keyboard behaves like a desktop spreadsheet. A selected cell is in
// "ready" mode (typing replaces it, arrows move between cells, Delete clears the range, Ctrl+Z undoes in place),
// long text stays on one line unless the cell wraps, and ribbon formatting hands the keyboard back to the cell.
import { test, expect, type Page } from '@playwright/test';

const rows = ['id,name,description,price'];
for (let i = 0; i < 120; i++) rows.push(`${i},Item ${i},A long description text that goes on and on and on and on,${i}.5`);

async function openSheet(page: Page) {
  await page.addInitScript(() => { try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch { /* ignore */ } });
  await page.goto('/tools/viewers#table');
  await page.locator('#sheet-file').setInputFiles({ name: 'items.csv', mimeType: 'text/csv', buffer: Buffer.from(rows.join('\n')) });
  await expect(page.locator('.oo-sheet-cell[data-row="119"][data-col="1"]')).toHaveText('Item 119');
}
const cell = (page: Page, r: number, c: number) => page.locator(`.oo-sheet-cell[data-row="${r}"][data-col="${c}"]`);
const active = (page: Page) => page.evaluate(() => {
  const el = document.activeElement as HTMLElement;
  return `${el?.dataset?.row}:${el?.dataset?.col}`;
});

test.describe('sheet keyboard', () => {
  test('typing on a selected cell replaces its value instead of appending to it', async ({ page }) => {
    await openSheet(page);
    await cell(page, 4, 1).click();
    await page.keyboard.type('New');
    await page.keyboard.press('Enter');
    await expect(cell(page, 4, 1)).toHaveText('New');
    expect(await active(page)).toBe('5:1');
  });

  test('arrow keys move between filled cells; F2 edits in place', async ({ page }) => {
    await openSheet(page);
    await cell(page, 2, 1).click();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowRight');
    expect(await active(page)).toBe('4:2');
    await cell(page, 6, 1).click();
    await page.keyboard.press('F2');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.type('_');
    await page.keyboard.press('Enter');
    await expect(cell(page, 6, 1)).toHaveText('Item _6');
  });

  test('Tab and Enter move on without losing fast typing', async ({ page }) => {
    await openSheet(page);
    await cell(page, 10, 0).click();
    for (const ch of ['a', 'b', 'c']) { await page.keyboard.type(ch); await page.keyboard.press('Tab'); }
    await expect(cell(page, 10, 0)).toHaveText('a');
    await expect(cell(page, 10, 1)).toHaveText('b');
    await expect(cell(page, 10, 2)).toHaveText('c');
  });

  test('Escape cancels the edit and keeps the cell selected', async ({ page }) => {
    await openSheet(page);
    await cell(page, 3, 1).click();
    await page.keyboard.type('oops');
    await page.keyboard.press('Escape');
    await expect(cell(page, 3, 1)).toHaveText('Item 3');
    expect(await active(page)).toBe('3:1');
  });

  test('Shift+arrows select a range, Delete clears it, Ctrl+Z restores it without jumping to A1', async ({ page }) => {
    await openSheet(page);
    await page.locator('#sheet-wrap').evaluate((w) => { w.scrollTop = 1200; });
    const target = cell(page, 60, 1);
    await target.click();
    await page.keyboard.press('Shift+ArrowRight');
    await page.keyboard.press('Shift+ArrowDown');
    await expect(page.locator('.oo-sheet-cell.in-range')).toHaveCount(3);
    await page.keyboard.press('Delete');
    for (const [r, c] of [[60, 1], [60, 2], [61, 1], [61, 2]]) await expect(cell(page, r, c)).toHaveText('');
    const top = await page.locator('#sheet-wrap').evaluate((w) => w.scrollTop);
    await page.keyboard.press('Control+z');
    await expect(cell(page, 61, 1)).toHaveText('Item 61');
    expect(await active(page)).toBe('60:1');
    expect(Math.abs((await page.locator('#sheet-wrap').evaluate((w) => w.scrollTop)) - top)).toBeLessThan(40);
  });

  test('Shift+click extends the range from the active cell', async ({ page }) => {
    await openSheet(page);
    await cell(page, 10, 1).click();
    await cell(page, 12, 3).click({ modifiers: ['Shift'] });
    await expect(page.locator('.oo-sheet-cell.in-range')).toHaveCount(8);
    await expect(page.locator('#sheet-selection-stats, .oo-statusbar').first()).toContainText('B11:D13');
  });

  test('after Bold from the ribbon the next keystrokes type into the active cell', async ({ page }) => {
    await openSheet(page);
    await cell(page, 5, 1).click();
    await page.locator('#sheet-bold').click();
    await page.keyboard.type('Q');
    await page.keyboard.press('Enter');
    await expect(cell(page, 5, 1)).toHaveText('Q');
  });

  test('a selected formula cell keeps showing its result; F2 shows the formula, Escape the result again', async ({ page }) => {
    await openSheet(page);
    await cell(page, 0, 3).click();
    await page.keyboard.type('=2*21');
    await page.keyboard.press('Enter');
    await cell(page, 0, 3).click();
    await expect(cell(page, 0, 3)).toHaveText('42');
    await expect(page.locator('#sheet-formula')).toHaveValue('=2*21');
    await page.keyboard.press('F2');
    await expect(cell(page, 0, 3)).toHaveText('=2*21');
    await page.keyboard.press('Escape');
    await expect(cell(page, 0, 3)).toHaveText('42');
    await page.keyboard.press('ArrowDown');
    await expect(cell(page, 0, 3)).toHaveText('42');
  });

  test('long text stays on one line: rows keep their height', async ({ page }) => {
    await openSheet(page);
    const h = await cell(page, 1, 2).evaluate((el) => el.getBoundingClientRect().height);
    const plain = await cell(page, 1, 0).evaluate((el) => el.getBoundingClientRect().height);
    expect(h).toBeLessThanOrEqual(plain + 1);
    expect(h).toBeLessThan(40);
  });
});
