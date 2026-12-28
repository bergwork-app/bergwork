import { expect, test } from '@playwright/test';
import { resetAppState } from './util';

// Every keystroke in the Hash Generator rebuilt the result table with spinners, then filled the hashes back in: the
// table flickered and its height jumped (one-line spinners vs. wrapped hashes). The rows now stay while typing.

test('typing more text swaps the hash values in place, without spinners', async ({ page }) => {
  await resetAppState(page);
  await page.goto('/tools/crypto#hash');
  const input = page.locator('#hash-input');
  await input.fill('abc');
  const sha = page.locator('[id="hash-SHA-256"]');
  await expect(sha).toHaveText('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  await page.evaluate(() => {
    (window as any).__spinners = 0;
    (window as any).__row = document.querySelector('#hash-results-body tr');
    new MutationObserver((records) => {
      for (const r of records) r.addedNodes.forEach((n) => {
        if (n instanceof Element && (n.matches('.spinner') || n.querySelector('.spinner'))) (window as any).__spinners++;
      });
    }).observe(document.querySelector('#hash-results-body')!, { childList: true, subtree: true });
  });
  await input.press('End');
  await input.pressSequentially('def');
  await expect(sha).toHaveText('bef57ec7f53a6d40beb640a780a639c83bc29ac8a9816f1fc6c5c6dcd93c4721');
  expect(await page.evaluate(() => (window as any).__spinners)).toBe(0);
  expect(await page.evaluate(() => document.querySelector('#hash-results-body tr') === (window as any).__row)).toBe(true);
});
