import { expect, test } from '@playwright/test';

test.describe('Utilities — strict timestamp text input', () => {
  test.use({ locale: 'de-DE' });

  test('rejects normalized-away calendar dates and ambiguous non-RFC text', async ({ page }) => {
    await page.goto('/tools/utilities#timestamp');

    await page.locator('#ts-iso').fill('2026-02-30T12:00:00Z');
    await expect(page.locator('#ts-error')).toContainText('valid ISO 8601');
    await expect(page.locator('#ts-unix-s')).toHaveValue('');
    await expect(page.locator('#ts-iso')).toHaveValue('2026-02-30T12:00:00Z');

    await page.locator('#ts-rfc').fill('01/02/2026');
    await expect(page.locator('#ts-error')).toContainText('valid RFC 2822');
    await expect(page.locator('#ts-unix-s')).toHaveValue('');

    await page.locator('#ts-rfc').fill('Fri, 17 Apr 2026 12:34:56 GMT');
    await expect(page.locator('#ts-error')).toBeHidden();
    await expect(page.locator('#ts-iso')).toHaveValue('2026-04-17T12:34:56.000Z');
  });
});
