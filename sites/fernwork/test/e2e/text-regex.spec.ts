import { test, expect } from '@playwright/test';
import { resetAppState } from './util';

test.describe('Text Tools — regex', () => {
  test.beforeEach(async ({ page }) => {
    await resetAppState(page);
    await page.goto('/tools/text-tools#regex');
  });

  test('matches Unicode once per grapheme and labels named groups', async ({ page }) => {
    await page.getByLabel('Pattern').fill('(?<word>\\p{L}+)');
    await page.getByLabel('Test String').fill('Grüße שלום 中文 👩');
    await expect(page.locator('#regex-status')).toHaveText('3 matches');
    await expect(page.locator('#regex-output mark')).toHaveCount(3);
    await expect(page.locator('#regex-groups-body')).toContainText('word: Grüße');

    await page.getByLabel('Pattern').fill('.');
    await page.getByLabel('Test String').fill('👩');
    await expect(page.locator('#regex-output mark')).toHaveCount(1);
  });

  test('replaces and extracts matches', async ({ page }) => {
    await page.getByLabel('Pattern').fill('(?<word>\\p{L}+)');
    await page.getByLabel('Test String').fill('one 2 two');
    await page.getByLabel('Replacement').fill('<$<word>>');
    await expect(page.getByLabel('Replaced text')).toHaveValue('<one> 2 <two>');
    await expect(page.getByLabel('Extracted matches')).toHaveValue('one\ntwo');
  });

  test('caps dense match rendering and reports invalid patterns', async ({ page }) => {
    await page.getByLabel('Pattern').fill('a');
    await page.getByLabel('Test String').fill('a'.repeat(5000));
    await expect(page.locator('#regex-status')).toContainText('1,000+');
    await expect(page.locator('#regex-output mark')).toHaveCount(1000);

    await page.getByLabel('Pattern').fill('[');
    await expect(page.locator('#regex-error')).toBeVisible();
  });

  test('stops a catastrophic pattern after the time limit and stays usable (w13 regex freeze)', { tag: '@critical' }, async ({ page }) => {
    await page.getByLabel('Test String').fill(`${'a'.repeat(40)}b`);
    const started = Date.now();
    await page.getByLabel('Pattern').fill('(a+)+$');
    await expect(page.locator('#regex-error')).toContainText('Pattern too expensive', { timeout: 10_000 });
    await expect(page.locator('#regex-status')).toHaveText('Stopped');
    // The main thread answered while the worker was still backtracking.
    expect(await page.evaluate(() => 6 * 7)).toBe(42);
    expect(Date.now() - started).toBeLessThan(10_000);

    await page.getByLabel('Pattern').fill('a+b');
    await expect(page.locator('#regex-status')).toHaveText('1 match');
    await expect(page.locator('#regex-error')).toBeHidden();
  });
});
