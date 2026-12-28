import { test, expect } from '@playwright/test';
import { clickAndDownload } from './util';

test.describe('Text Tools — common workflow', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  });

  test('restores local input after reload and Clear removes it', async ({ page }) => {
    await page.goto('/tools/text-tools#json');
    const input = page.locator('#json-input');
    await input.fill('{"keep":9007199254740993}');
    await page.waitForTimeout(250);
    await page.reload();
    await expect(input).toHaveValue('{"keep":9007199254740993}');

    await page.getByRole('button', { name: 'Clear' }).click();
    await page.reload();
    await expect(input).toHaveValue('');
  });

  test('loads a generated text file and updates word statistics', async ({ page }) => {
    await page.goto('/tools/text-tools#wordcount');
    await page.locator('#wc-file').setInputFiles({
      name: 'sample.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Hello 👩‍💻 world'),
    });
    await expect(page.locator('#wc-input')).toHaveValue('Hello 👩‍💻 world');
    await expect(page.locator('#wc-words')).toHaveText('2');
  });

  test('runs and downloads JSON with keyboard shortcuts', async ({ page }) => {
    await page.goto('/tools/text-tools#json');
    await page.locator('#json-input').fill('{"big":9007199254740993}');
    await page.locator('#json-input').press('Control+Enter');
    await expect(page.locator('#json-output')).toHaveValue(/9007199254740993/);

    const result = await clickAndDownload(
      page,
      () => page.locator('#json-input').press('Control+s'),
      'text-json',
    );
    expect(result.name).toBe('formatted.json');
    expect(result.bytes.toString('utf8')).toContain('9007199254740993');
  });

  test('swaps diff sides and labels focus their controls', async ({ page }) => {
    await page.goto('/tools/text-tools#diff');
    await page.getByLabel('Original Text').fill('left');
    await page.getByLabel('Modified Text').fill('right');
    await page.getByRole('button', { name: 'Swap', exact: true }).click();
    await expect(page.getByLabel('Original Text')).toHaveValue('right');
    await expect(page.getByLabel('Modified Text')).toHaveValue('left');

    await page.getByText('Original Text', { exact: true }).click();
    await expect(page.getByLabel('Original Text')).toBeFocused();
  });
});
