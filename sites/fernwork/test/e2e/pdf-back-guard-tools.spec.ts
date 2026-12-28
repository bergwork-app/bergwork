// back-guard-asks-on-tool-change: with unsaved changes a change of the address's hash (another tool of the PDF page)
// fired popstate, the Back guard took it for the Back key and asked "Unsaved changes". Now only Back asks, once, and
// "Don't save" leaves the page also after several tools.
import { expect, test } from '@playwright/test';
import { openPdfTools, switchTab, uploadPdf } from './util';

test('another PDF tool with unsaved changes asks nothing and keeps them; Back asks, "Don\'t save" leaves', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/'); // an earlier entry in the tab
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'form-simple.pdf');
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  const field = page.locator('.oo-pdf-form-layer input[data-field-name="name"]');
  await field.click();
  await page.keyboard.type('Max');
  await page.keyboard.press('Tab');
  await expect(page.locator('.oo-pdf-doc-tab.is-active .oo-pdf-unsaved')).toHaveCount(1);
  const question = page.getByRole('dialog', { name: 'Unsaved changes' });
  for (const tool of ['forms', 'metadata', 'optimize']) {
    await switchTab(page, tool);
    await page.waitForTimeout(300);
    await expect(question, `choosing ${tool}`).toHaveCount(0);
    await expect(field).toHaveValue('Max');
  }
  // Back closes what is open (the drawer, …) one by one, then asks.
  const back = async () => {
    await page.keyboard.press('Shift'); // a press puts the guard up
    await page.evaluate(() => new Promise<void>(resolve => {
      window.addEventListener('popstate', () => setTimeout(resolve, 0), { once: true });
      history.back();
    }));
    await page.waitForTimeout(300);
  };
  for (let i = 0; i < 6 && !await question.count(); i += 1) await back();
  await expect(question).toBeVisible();
  await question.getByRole('button', { name: 'Keep editing', exact: true }).click();
  await expect(question).toHaveCount(0);
  await expect(field).toHaveValue('Max');
  await back();
  await expect(question).toBeVisible();
  await question.getByRole('button', { name: 'Don\'t save', exact: true }).click();
  await expect(page).not.toHaveURL(/pdf-tools/);
});
