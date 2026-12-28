import { expect, test } from '@playwright/test';

test.describe('Clipboard file routing', () => {
  test('opens a pasted file through a unique Explorer input', async ({ page }) => {
    await page.goto('/tools/viewers#table');
    await expect(page.locator('.oo-sheet')).toBeVisible();

    await page.evaluate(() => {
      const transfer = new DataTransfer();
      transfer.items.add(new File(['note\nOpened from clipboard\n'], 'clipboard.csv', { type: 'text/csv' }));
      document.dispatchEvent(new ClipboardEvent('paste', {
        bubbles: true,
        cancelable: true,
        clipboardData: transfer,
      }));
    });

    await expect(page.locator('.oo-sheet-cell[data-row="0"][data-col="0"]')).toHaveText('Opened from clipboard');
  });

  test('does not intercept file paste while an editable control owns the clipboard', async ({ page }) => {
    await page.goto('/tools/calculator#calculate');
    const query = page.locator('#calc-query');
    await query.focus();

    const prevented = await query.evaluate((input) => {
      const transfer = new DataTransfer();
      transfer.items.add(new File(['image'], 'clipboard.png', { type: 'image/png' }));
      const event = new ClipboardEvent('paste', {
        bubbles: true,
        cancelable: true,
        clipboardData: transfer,
      });
      input.dispatchEvent(event);
      return event.defaultPrevented;
    });

    expect(prevented).toBe(false);
  });

  test('opens a new Image Tools tab from a pasted image', async ({ page }) => {
    await page.goto('/tools/image-tools');
    await expect(page.locator('.oo-img-workbench')).toBeVisible();
    await page.locator('.oo-img-workbench input[type="file"]').setInputFiles('test/fixtures/images/img-red.png');
    await expect(page.locator('.oo-img-tab:not(.oo-img-tab-add)')).toHaveCount(1);

    await page.evaluate(async () => {
      const response = await fetch('/test/fixtures/images/img-blue.png');
      const transfer = new DataTransfer();
      transfer.items.add(new File([await response.blob()], 'img-blue.png', { type: 'image/png' }));
      document.dispatchEvent(new ClipboardEvent('paste', {
        bubbles: true,
        cancelable: true,
        clipboardData: transfer,
      }));
    });

    await expect(page.locator('.oo-img-tab:not(.oo-img-tab-add)')).toHaveCount(2);
  });
});
