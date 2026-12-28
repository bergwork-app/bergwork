import { test, expect, type Page } from '@playwright/test';
import JSZip from 'jszip';
import { clickAndDownload, resetAppState } from './util';

function rejectExternalCodeRequests(page: Page) {
  const externalCode: string[] = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.protocol.startsWith('http')
      && !['127.0.0.1', 'localhost'].includes(url.hostname)
      && ['script', 'fetch', 'xhr', 'worker'].includes(request.resourceType())) {
      externalCode.push(request.url());
    }
  });
  page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, route => route.abort());
  return externalCode;
}

test.beforeEach(async ({ page }) => {
  await resetAppState(page);
});

test('converts YAML, TOML, XML and JSON5 with external requests blocked', async ({ page }) => {
  const external = rejectExternalCodeRequests(page);
  await page.goto('/tools/converters#data');

  const cases = [
    { from: 'yaml', input: 'name: Acme\ncount: 2', expected: /"name": "Acme"/ },
    { from: 'toml', input: 'name = "Beta"\ncount = 3', expected: /"name": "Beta"/ },
    { from: 'xml', input: '<company><name>Gamma</name></company>', expected: /"name": "Gamma"/ },
    { from: 'json5', input: "{name: 'Delta', trailing: true,}", expected: /"name": "Delta"/ },
  ];
  for (const item of cases) {
    await page.selectOption('#dc-from', item.from);
    await page.selectOption('#dc-to', 'json');
    await page.fill('#dc-in', item.input);
    await expect(page.locator('#dc-out')).toHaveValue(item.expected);
    await expect(page.locator('#dc-error')).toBeHidden();
  }
  expect(external).toEqual([]);
});

test('writes a real XLSX workbook with external requests blocked', async ({ page }) => {
  const external = rejectExternalCodeRequests(page);
  await page.goto('/tools/csv-to-xlsx');
  await page.locator('#tc-drop input[type="file"]').setInputFiles({
    name: 'people.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('name,age\nAda,36'),
  });

  const result = await clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Convert & download' }).click(),
    'offline-xlsx',
  );
  expect(result.name).toBe('people.xlsx');
  const zip = await JSZip.loadAsync(result.bytes);
  expect(Object.keys(zip.files)).toContain('xl/worksheets/sheet1.xml');
  expect(await zip.file('xl/worksheets/sheet1.xml')!.async('string')).toContain('Ada');
  expect(external).toEqual([]);
});

test('round-trips DOCX and creates PDF with external requests blocked', async ({ page }) => {
  const external = rejectExternalCodeRequests(page);
  await page.goto('/tools/markdown-to-pdf');
  await page.fill('#doc-in', '# Local document\n\nOffline **conversion** works.');
  await page.selectOption('#doc-to', 'docx');
  const docx = await clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Convert & download' }).click(),
    'offline-docx',
  );
  expect(docx.name).toBe('document.docx');
  expect(docx.bytes.subarray(0, 2).toString()).toBe('PK');

  await page.selectOption('#doc-from', 'docx');
  await page.selectOption('#doc-to', 'txt');
  await page.locator('#doc-dropzone input[type="file"]').setInputFiles({
    name: 'roundtrip.docx',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    buffer: docx.bytes,
  });
  await page.getByRole('button', { name: 'Preview' }).click();
  await expect(page.locator('#doc-preview-box')).toContainText('Local document');
  await expect(page.locator('#doc-preview-box')).toContainText('Offline conversion works');

  await page.selectOption('#doc-from', 'html');
  await page.selectOption('#doc-to', 'pdf');
  await page.fill('#doc-in', '<h1>Offline PDF</h1><p>Local rendering.</p>');
  const pdf = await clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Convert & download' }).click(),
    'offline-pdf',
  );
  expect(pdf.name).toBe('document.pdf');
  expect(pdf.bytes.subarray(0, 5).toString()).toBe('%PDF-');
  expect(external).toEqual([]);
});

test('sanitizes HTML previews without executing or fetching embedded content', async ({ page }) => {
  await page.addInitScript(() => {
    (window as Window & { __converterPreviewExecuted?: boolean }).__converterPreviewExecuted = false;
  });
  const embeddedRequests: string[] = [];
  page.on('request', request => {
    if (request.url().includes('preview-leak.invalid')) embeddedRequests.push(request.url());
  });
  await page.route('https://preview-leak.invalid/**', route => route.abort());
  await page.goto('/tools/converters#documents');
  await page.selectOption('#doc-from', 'html');
  await page.selectOption('#doc-to', 'html');
  await page.fill('#doc-in', '<h1>Safe heading</h1><img src="https://preview-leak.invalid/private" onerror="window.__converterPreviewExecuted=true"><svg><image href="https://preview-leak.invalid/svg-private"></image></svg><script>window.__converterPreviewExecuted=true</script>');
  await page.getByRole('button', { name: 'Preview' }).click();

  await expect(page.locator('#doc-preview-box')).toContainText('Safe heading');
  expect(await page.evaluate(() => (window as Window & { __converterPreviewExecuted?: boolean }).__converterPreviewExecuted)).toBe(false);
  expect(embeddedRequests).toEqual([]);
  await expect(page.locator('#doc-preview-box img[src], #doc-preview-box script')).toHaveCount(0);
});
