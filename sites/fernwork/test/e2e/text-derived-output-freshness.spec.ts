import { test, expect } from '@playwright/test';
import { resetAppState } from './util';

test.describe('Text Tools — derived output freshness', () => {
  test.beforeEach(async ({ page }) => resetAppState(page));

  test('invalidates JSON output and errors when the source changes, re-runs on formatting changes', async ({ page }) => {
    await page.goto('/tools/text-tools#json');
    const input = page.locator('#json-input');
    const output = page.locator('#json-output');

    await input.fill('{"first":1}');
    await page.locator('#json-format').click();
    await expect(output).not.toHaveValue('');
    await input.fill('{"second":2}');
    await expect(output).toHaveValue('');

    await page.locator('#json-validate').click();
    await input.fill('{');
    await page.locator('#json-validate').click();
    await expect(page.locator('#json-error')).toBeVisible();
    await input.fill('{}');
    await expect(page.locator('#json-error')).toBeHidden();

    // Formatting options re-run the last action instead of emptying the result.
    await input.fill('{"b":1,"a":2}');
    await page.locator('#json-format').click();
    await page.locator('#json-indent').selectOption('4');
    await expect(output).toHaveValue('{\n    "b": 1,\n    "a": 2\n}');
    await page.locator('#json-sort').check();
    await expect(output).toHaveValue('{\n    "a": 2,\n    "b": 1\n}');
    await page.locator('#json-minify').click();
    await page.locator('#json-sort').uncheck();
    await expect(output).toHaveValue('{"b":1,"a":2}');
  });

  test('hides an obsolete diff after either compared text changes', async ({ page }) => {
    await page.goto('/tools/text-tools#diff');
    await page.locator('#diff-a').fill('old');
    await page.locator('#diff-b').fill('new');
    await page.locator('#diff-compare').click();
    await expect(page.locator('#diff-result')).toBeVisible();

    await page.locator('#diff-a').fill('different');
    await expect(page.locator('#diff-result')).toBeHidden();
    await expect(page.locator('#diff-output')).toBeEmpty();
  });

  test('keeps case and cleanup results current when their inputs or options change', async ({ page }) => {
    await page.goto('/tools/text-tools#case');
    await page.locator('#case-input').fill('first value');
    await page.getByRole('button', { name: 'UPPERCASE' }).click();
    await expect(page.locator('#case-output')).toHaveValue('FIRST VALUE');
    // The picked case stays applied while the input changes.
    await page.locator('#case-input').fill('second value');
    await expect(page.locator('#case-output')).toHaveValue('SECOND VALUE');

    await page.goto('/tools/text-tools#cleanup');
    await page.locator('#cleanup-input').fill('b\na');
    await page.locator('#cleanup-action').selectOption('sort');
    await page.locator('#cleanup-run').click();
    await expect(page.locator('#cleanup-output')).toHaveValue('a\nb');
    await page.locator('#cleanup-desc').check();
    await expect(page.locator('#cleanup-output')).toHaveValue('b\na');
    await page.locator('#cleanup-input').fill('c\nb\na\nd');
    await expect(page.locator('#cleanup-output')).toHaveValue('d\nc\nb\na');

    await page.locator('#cleanup-action').selectOption('replace');
    await page.locator('#cleanup-regex').check();
    await page.locator('#cleanup-find').fill('[');
    await page.locator('#cleanup-run').click();
    await expect(page.locator('#cleanup-error')).toBeVisible();
    await page.locator('#cleanup-find').fill('a');
    await expect(page.locator('#cleanup-error')).toBeHidden();
  });

  test('keeps the newest file load and Clear wins over a pending read', async ({ page }) => {
    await page.addInitScript(() => {
      class DelayedFileReader {
        result: string | null = null;
        onload: null | (() => void) = null;
        onerror: null | (() => void) = null;
        readAsText(file: File) {
          file.text().then(text => {
            setTimeout(() => {
              this.result = text;
              this.onload?.();
            }, file.name.startsWith('slow') ? 300 : 0);
          }).catch(() => this.onerror?.());
        }
      }
      Object.defineProperty(window, 'FileReader', { value: DelayedFileReader });
    });
    await page.goto('/tools/text-tools#wordcount');
    const file = page.locator('#wc-file');
    const input = page.locator('#wc-input');
    await file.setInputFiles({ name: 'slow.txt', mimeType: 'text/plain', buffer: Buffer.from('stale') });
    await file.setInputFiles({ name: 'fast.txt', mimeType: 'text/plain', buffer: Buffer.from('fresh') });
    await expect(input).toHaveValue('fresh');
    await page.waitForTimeout(400);
    await expect(input).toHaveValue('fresh');

    await file.setInputFiles({ name: 'slow-clear.txt', mimeType: 'text/plain', buffer: Buffer.from('returns') });
    await page.locator('#wc-clear').click();
    await page.waitForTimeout(400);
    await expect(input).toHaveValue('');
    await expect(page.locator('#wc-words')).toHaveText('0');
  });
});
