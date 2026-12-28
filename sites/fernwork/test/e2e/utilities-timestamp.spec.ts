import { test, expect } from '@playwright/test';

test.describe('Utilities — timestamp', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/tools/utilities#timestamp');
    await page.locator('#ts-zone').selectOption('Europe/Berlin');
  });

  test('uses correct ISO weeks and does not turn an empty field into epoch zero', async ({ page }) => {
    await page.locator('#ts-unix-s').fill('0');
    await expect(page.locator('#ts-week')).toHaveValue('1970-W01');
    await expect(page.locator('#ts-local')).toHaveValue('1970-01-01T01:00');

    await page.locator('#ts-iso').fill('2026-03-29T12:00:00Z');
    await expect(page.locator('#ts-week')).toHaveValue('2026-W13');
    await page.locator('#ts-unix-s').fill('');
    await expect(page.locator('#ts-iso')).toHaveValue('');
    await expect(page.locator('#ts-unix-ms')).toHaveValue('');
  });

  test('rejects DST gaps, exposes overlaps and validates explicit ISO zones', async ({ page }) => {
    await page.locator('#ts-local').fill('2026-03-29T02:30');
    await expect(page.getByRole('alert')).toContainText('does not exist');
    await expect(page.locator('#ts-unix-s')).toHaveValue('');

    await page.locator('#ts-local').fill('2026-10-25T02:30');
    await expect(page.locator('#ts-warning')).toContainText('occurs twice');
    await expect(page.locator('#ts-unix-s')).toHaveValue('1792888200');
    await page.locator('#ts-disambiguation').selectOption('later');
    await expect(page.locator('#ts-unix-s')).toHaveValue('1792891800');

    await page.locator('#ts-iso').fill('2026-01-01T12:00:00');
    await expect(page.getByRole('alert')).toContainText('explicit UTC offset');
    await expect(page.locator('#ts-unix-s')).toHaveValue('');
  });
});
