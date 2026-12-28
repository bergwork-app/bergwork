import { expect, test } from '@playwright/test';
import { resetAppState } from './util';

// "Copy diff" in the default side-by-side view copied the table as a tab dump with line numbers and the column heads
// ("Original\tModified\n1\tone\t1\tone…"). Copy (and download) now give the unified text in either view.

test('Copy diff gives unified text in the side-by-side view too', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await resetAppState(page);
  await page.goto('/tools/text-tools#diff');
  await page.locator('#diff-a').fill('one\ntwo\nthree');
  await page.locator('#diff-b').fill('one\n2\nthree');
  await page.locator('#diff-compare').click();
  await expect(page.locator('#diff-layout')).toHaveValue('split');
  await page.locator('#diff-copy').click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('  one\n- two\n+ 2\n  three');
  const download = page.waitForEvent('download');
  await page.keyboard.press('Control+s');
  const file = await (await download).path();
  const { readFileSync } = await import('node:fs');
  expect(readFileSync(file!, 'utf8')).toBe('  one\n- two\n+ 2\n  three');
});
