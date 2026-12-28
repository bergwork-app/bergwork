// Every way a PDF leaves the editor besides Save, so that a rule for one of them is tested for all (redaction, attached files).
import { expect, type Page } from '@playwright/test';
import { chooseOptimizationMode, selectDrawerTool, switchTab } from '../util';

export const WAYS_OUT: Array<{ name: string; password?: string; zip?: number; start: (page: Page) => Promise<void> }> = [
  { name: 'Export protected copy', password: 'owner-pass', start: async page => {
    await switchTab(page, 'security');
    await page.getByLabel('Owner password').fill('owner-pass');
    await page.getByRole('button', { name: 'Export protected copy' }).click();
  } },
  { name: 'Optimize images', start: async page => {
    await switchTab(page, 'optimize');
    await chooseOptimizationMode(page, 'images');
    await page.getByRole('button', { name: 'Optimize images' }).click();
  } },
  { name: 'Export of a page range', start: async page => {
    await switchTab(page, 'organize');
    await page.getByLabel('Range', { exact: true }).fill('1');
    await page.getByRole('button', { name: 'Export range' }).click();
  } },
  { name: 'Split into files', zip: 2, start: async page => {
    await switchTab(page, 'organize');
    await page.getByRole('combobox', { name: 'Export', exact: true }).selectOption('count');
    await page.getByRole('textbox', { name: 'Pages per file' }).fill('1');
    await page.getByRole('button', { name: 'Split', exact: true }).click();
  } },
  { name: 'Batch', zip: 1, start: async page => {
    await switchTab(page, 'batch');
    const chosen = page.locator('#batch-doc-list input[type="checkbox"]').first();
    if (!(await chosen.isChecked())) await chosen.check();
    await page.selectOption('#batch-op', 'vector');
    await page.click('#batch-run');
  } },
  { name: 'Save form', start: async page => {
    await switchTab(page, 'forms');
    await page.locator('#forms-save').click();
  } },
  { name: 'Save as PDF/A', start: async page => {
    await page.getByRole('button', { name: 'More save options', exact: true }).click();
    await page.getByRole('group', { name: 'Save options' }).getByRole('button', { name: 'Save as PDF/A…' }).click();
  } },
  { name: 'Signing with a certificate', start: async page => {
    await selectDrawerTool(page, 'Sign');
    await page.locator('.oo-pdf-drawer').getByRole('radio', { name: 'Certificate' }).check();
    await page.locator('#certificate-signature-format').selectOption('generate');
    await page.locator('#certificate-generate-name').fill('Fernwork Test');
    await page.locator('#certificate-generate-email').fill('test@example.test');
    await page.locator('#certificate-generate-password').fill('test-secret');
    await page.locator('#certificate-generate-run').click();
    await expect(page.locator('#certificate-signature-status')).toContainText('Certificate created', { timeout: 90_000 });
    await page.locator('#certificate-signature-run').click();
  } },
];

/** The editor as the phone app mounts it, with a share sheet (`window.__testShare`) that keeps what it is given. */
export async function mountWithShare(page: Page) {
  await page.route('**/tools/js/pdf-tools-shell.js*', async route => {
    const response = await route.fetch();
    const source = await response.text();
    const mount = 'controller = bundle.mount(host, {';
    expect(source).toContain(mount);
    await route.fulfill({ response, body: source.replace(mount, `${mount} host: { capabilities: { shell: { version: 1, share: window.__testShare } } },`) });
  });
}
