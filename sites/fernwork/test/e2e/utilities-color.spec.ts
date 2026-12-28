import { test, expect } from '@playwright/test';

test.describe('Utilities — color picker', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/tools/utilities#color');
  });

  test('keeps alpha and rejects invalid CSS colors without changing the result', async ({ page }) => {
    await page.locator('#col-hex').fill('#33669980');
    await expect(page.locator('#col-rgb')).toHaveValue('rgb(51 102 153 / 50%)');
    await expect(page.locator('#col-hsl')).toHaveValue(/\/ 50%\)$/);
    await expect(page.locator('#col-nA')).toHaveValue('50');

    const before = await page.locator('#col-hex').inputValue();
    await page.locator('#col-css').fill('definitely-not-a-color');
    await expect(page.locator('#col-message')).toContainText('valid CSS color');
    await expect(page.locator('#col-css')).toHaveAttribute('aria-invalid', 'true');
    await expect(page.locator('#col-hex')).toHaveValue(before);

    await page.locator('#col-css').fill('transparent');
    await expect(page.locator('#col-hex')).toHaveValue('#00000000');
    await expect(page.locator('#col-message')).toBeHidden();
  });

  test('warns about out-of-gamut OKLCH and evaluates a custom contrast pair', async ({ page }) => {
    await page.locator('#col-oklch').fill('oklch(80% 0.5 120)');
    await expect(page.locator('#col-message')).toContainText('outside sRGB');

    await page.locator('#col-hex').fill('#000000');
    await page.locator('#col-contrast-bg').fill('#ffffff');
    await expect(page.locator('#col-contrast')).toContainText('Custom pair');
    await expect(page.locator('#col-contrast')).toContainText('21.00:1');
    await page.getByRole('button', { name: 'Swap' }).click();
    await expect(page.locator('#col-hex')).toHaveValue('#ffffff');
    await expect(page.locator('#col-contrast-bg')).toHaveValue('#000000');
  });

  test('supports keyboard picking and exposes palette swatches as buttons', async ({ page }) => {
    const picker = page.locator('#cp-area');
    await picker.focus();
    await expect(picker).toBeFocused();
    const before = await page.locator('#col-hex').inputValue();
    await page.keyboard.press('ArrowLeft');
    await expect(page.locator('#col-hex')).not.toHaveValue(before);

    const swatch = page.locator('#col-tints button[data-col]').first();
    await expect(swatch).toHaveAttribute('aria-label', /Use #/);
    const target = await swatch.getAttribute('data-col');
    await swatch.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#col-hex')).toHaveValue(target!);
  });
});
