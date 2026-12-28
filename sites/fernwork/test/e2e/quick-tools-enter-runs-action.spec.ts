import { expect, test } from '@playwright/test';
import { resetAppState } from './util';

// Enter in a single-line field did nothing: after typing the password users had to find the button (on phones the
// keyboard's Go key did nothing either). Enter now runs the panel's action.

test.beforeEach(async ({ page }) => resetAppState(page));

test('Enter in the password fields encrypts and decrypts', async ({ page }) => {
  await page.goto('/tools/crypto#encrypt');
  await page.locator('#encrypt-plain').fill('secret note');
  await page.locator('#encrypt-password').fill('correct horse battery');
  await page.locator('#encrypt-confirm').fill('correct horse battery');
  await page.locator('#encrypt-confirm').press('Enter');
  await expect(page.locator('#encrypt-output')).toHaveValue(/^FWENC1\./, { timeout: 15_000 });
  await page.locator('#decrypt-password').fill('correct horse battery');
  await page.locator('#decrypt-password').press('Enter');
  await expect(page.locator('#decrypt-output')).toHaveValue('secret note', { timeout: 15_000 });
});

test('Enter in UUID quantity and in Find runs Generate / Run', async ({ page }) => {
  await page.goto('/tools/crypto#uuid');
  await page.locator('#uuid-count').fill('3');
  await page.locator('#uuid-count').press('Enter');
  await expect(page.locator('#uuid-output')).toHaveValue(/^(?:[0-9a-f-]{36}\n){2}[0-9a-f-]{36}$/);

  await page.goto('/tools/text-tools#cleanup');
  await page.locator('#cleanup-input').fill('a-b-c');
  await page.locator('#cleanup-find').fill('-');
  await page.locator('#cleanup-replace').fill('+');
  await page.locator('#cleanup-replace').press('Enter');
  await expect(page.locator('#cleanup-output')).toHaveValue('a+b+c');
});
