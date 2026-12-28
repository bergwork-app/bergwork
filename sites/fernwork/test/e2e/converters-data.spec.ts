import { test, expect, type Page } from '@playwright/test';
import { resetAppState } from './util';

/** The converter settings sit behind "More options" (an inline disclosure); open it once. */
async function openMoreOptions(page: Page, id: string) {
  const button = page.locator(`#${id}-more`);
  if ((await button.getAttribute('aria-expanded')) !== 'true') await button.click();
}


test.beforeEach(async ({ page }) => {
  await resetAppState(page);
  await page.goto('/tools/csv-to-json');
});

test('preserves identifier strings by default and makes inference optional', async ({ page }) => {
  await page.fill('#dc-in', 'zip,active,amount\n01234,true,12.50');
  await expect(page.locator('#dc-out')).toHaveValue(/"zip": "01234"/);
  await expect(page.locator('#dc-out')).toHaveValue(/"active": "true"/);

  await openMoreOptions(page, 'dc');
  await page.check('#dc-infer-types');
  await expect(page.locator('#dc-out')).toHaveValue(/"zip": 1234/);
  await expect(page.locator('#dc-out')).toHaveValue(/"active": true/);
});

test('auto-detects semicolon CSV and decodes Windows-1252 files', async ({ page }) => {
  await page.locator('#dc-open').setInputFiles({
    name: 'customers.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from([0x7a,0x69,0x70,0x3b,0x6e,0x61,0x6d,0x65,0x0a,0x30,0x31,0x32,0x33,0x34,0x3b,0x4a,0xfc,0x72,0x67,0x65,0x6e]),
  });
  await expect(page.locator('#dc-out')).toHaveValue(/"zip": "01234"/);
  await expect(page.locator('#dc-out')).toHaveValue(/"name": "Jürgen"/);
  await expect(page.locator('#dc-error')).toBeHidden();
});

test('loads a sample matching the preselected conversion intent', async ({ page }) => {
  await expect(page.locator('#dc-from')).toHaveValue('csv');
  await expect(page.locator('#dc-to')).toHaveValue('json');
  await expect(page.locator('#dc-in')).toHaveValue(/^name,employees,active\n/);
  await expect(page.locator('#dc-out')).toHaveValue(/"name": "Acme"/);
  await expect(page.locator('#dc-error')).toBeHidden();
});

test('does not restore an opened file after the user replaces its text', async ({ page }) => {
  await page.locator('#dc-open').setInputFiles({
    name: 'first.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('name,amount\nOld,1'),
  });
  await expect(page.locator('#dc-out')).toHaveValue(/"name": "Old"/);

  await page.fill('#dc-in', 'name,amount\nNew,2');
  await expect(page.locator('#dc-out')).toHaveValue(/"name": "New"/);
  await openMoreOptions(page, 'dc');
  await page.selectOption('#dc-encoding', 'windows-1252');

  await expect(page.locator('#dc-in')).toHaveValue('name,amount\nNew,2');
  await expect(page.locator('#dc-out')).toHaveValue(/"name": "New"/);
  await expect(page.locator('#dc-out')).not.toHaveValue(/"name": "Old"/);
});

test('keeps auto-detection active for every newly opened data file', async ({ page }) => {
  await page.goto('/tools/converters#data');
  await page.selectOption('#dc-to', 'json');
  const input = page.locator('#dc-open');
  await input.setInputFiles({
    name: 'first.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('name,amount\nFirst,1'),
  });
  await expect(page.locator('#dc-from')).toHaveValue('auto');
  await expect(page.locator('#dc-out')).toHaveValue(/"name": "First"/);

  await input.setInputFiles({
    name: 'second.ndjson',
    mimeType: 'application/x-ndjson',
    buffer: Buffer.from('{"name":"Second","amount":2}\n{"name":"Third","amount":3}'),
  });
  await expect(page.locator('#dc-from')).toHaveValue('auto');
  await expect(page.locator('#dc-out')).toHaveValue(/"name": "Second"/);
  await expect(page.locator('#dc-out')).toHaveValue(/"name": "Third"/);
  await expect(page.locator('#dc-error')).toBeHidden();
});

test('preserves blank, duplicate and special CSV headers without losing columns', async ({ page }) => {
  await page.fill('#dc-in', '__proto__,__proto__,name,\nfirst,second,Ada,36');
  await expect(page.locator('#dc-out')).toHaveValue(/"__proto__": "first"/);
  await expect(page.locator('#dc-out')).toHaveValue(/"__proto__ \(2\)": "second"/);
  await expect(page.locator('#dc-out')).toHaveValue(/"name": "Ada"/);
  await expect(page.locator('#dc-out')).toHaveValue(/"Column 4": "36"/);
});

test('preserves scalar JSON array items when converting to CSV', async ({ page }) => {
  await page.goto('/tools/json-to-csv');
  await page.fill('#dc-in', '[1, "two", null]');
  await expect(page.locator('#dc-out')).toHaveValue('value\n1\ntwo\n');
});

test('auto-detects a multi-row single-column CSV', async ({ page }) => {
  await page.goto('/tools/converters#data');
  await page.selectOption('#dc-to', 'json');
  await page.fill('#dc-in', 'name\nAda\nGrace');
  await expect(page.locator('#dc-in-label')).toHaveText('Input (csv)');
  await expect(page.locator('#dc-out')).toHaveValue(/"name": "Ada"/);
  await expect(page.locator('#dc-out')).toHaveValue(/"name": "Grace"/);
});

test('only infers XML value types when inference is enabled', async ({ page }) => {
  await page.goto('/tools/converters#data');
  await page.selectOption('#dc-from', 'xml');
  await page.selectOption('#dc-to', 'json');
  await page.fill('#dc-in', '<record id="01234"><zip>01234</zip><amount>1.125</amount></record>');
  await expect(page.locator('#dc-out')).toHaveValue(/"@_id": "01234"/);
  await expect(page.locator('#dc-out')).toHaveValue(/"zip": "01234"/);
  await expect(page.locator('#dc-out')).toHaveValue(/"amount": "1.125"/);

  await openMoreOptions(page, 'dc');
  await page.check('#dc-infer-types');
  await expect(page.locator('#dc-out')).toHaveValue(/"zip": 1234/);
  await expect(page.locator('#dc-out')).toHaveValue(/"amount": 1.125/);
});

test('keeps JSON and NDJSON integers beyond 2^53 digit for digit (T-CONV-3)', async ({ page }) => {
  await page.goto('/tools/converters#data');
  await page.selectOption('#dc-to', 'yaml');
  await page.fill('#dc-in', '{"id":9007199254740993,"nested":{"items":[-9007199254740995]}}');
  await expect(page.locator('#dc-out')).toHaveValue('id: 9007199254740993\nnested:\n  items:\n    - -9007199254740995\n');

  await page.selectOption('#dc-to', 'json');
  await page.fill('#dc-in', '{"id":9007199254740993}\n{"id":-9007199254740993}');
  await expect(page.locator('#dc-in-label')).toHaveText('Input (ndjson)');
  await expect(page.locator('#dc-out')).toHaveValue('[\n  {\n    "id": 9007199254740993\n  },\n  {\n    "id": -9007199254740993\n  }\n]');

  await page.selectOption('#dc-to', 'csv');
  await expect(page.locator('#dc-out')).toHaveValue(/^id\n9007199254740993\n-9007199254740993\n?$/);
});
