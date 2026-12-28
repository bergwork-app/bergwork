import { expect, test } from '@playwright/test';
import { resolve } from 'node:path';
import { FIXTURES } from './util';

// Viewers restore their last file in the background, hidden sub-viewers too. An "IFC loaded" confirmation popping up
// while someone works in Tables / Sheets (or another viewer) is noise: only the viewer on screen confirms a load.

test('a viewer restored in the background does not toast over another tool', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto('/tools/viewers#ifc');
  await page.locator('input[type=file][accept*="ifc"]').first().setInputFiles(resolve(FIXTURES, 'geo', 'walls.ifc'));
  await expect(page.getByText(/^IFC loaded/)).toBeVisible({ timeout: 30_000 });
  await page.goto('/tools/viewers#table');
  const toasts: string[] = [];
  await page.exposeFunction('reportToast', (text: string) => toasts.push(text));
  await page.evaluate(() => new MutationObserver(() => document.querySelectorAll('.toast, .fw-toast').forEach((t) => (window as any).reportToast(t.textContent || ''))).observe(document.body, { childList: true, subtree: true }));
  await page.waitForTimeout(6000);
  expect(toasts.filter((text) => /IFC loaded/.test(text))).toEqual([]);
});
