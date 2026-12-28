import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { clickAndDownload, fixturePath, resetAppState } from './util';

// Startcheck 13.11.2026 (w13-fix-basics): everyday inputs that gave wrong results or raw error texts on
// fernwork.net. Each test is the auditor's step, run in the real page.

const NOT_AN_IMAGE = { name: 'notes.txt', mimeType: 'image/png', buffer: Buffer.from('plain text, not a picture') };

test('Grapher plots ln(x) like log, exp and sqrt', { tag: '@critical' }, async ({ page }) => {
  await resetAppState(page);
  await page.goto('/tools/calculator#graph');
  const input = page.getByRole('textbox', { name: 'Function 1' });
  for (const expression of ['ln(x)', 'log2(x) + |x|', 'x(x+1)']) {
    await input.fill(expression);
    await input.press('Enter');
    await expect(page.locator('#graph-status')).toHaveText('2 functions plotted');
    await expect(page.locator('[data-graph-index="0"] [data-graph-error]')).toBeHidden();
  }
  await input.fill('foo(x)');
  await input.press('Enter');
  await expect(page.locator('[data-graph-index="0"] [data-graph-error]')).toHaveText('Unknown name “foo”. Check the spelling or define it first.');
});

test('Case Converter: snake_case to camelCase, Title Case keeps punctuation and iPhone', async ({ page }) => {
  await resetAppState(page);
  await page.goto('/tools/text-tools#case');
  await page.locator('#case-input').fill('user_name_field');
  await page.locator('.case-btn[data-case="camel"]').click();
  await expect(page.locator('#case-output')).toHaveValue('userNameField');
  await page.locator('#case-input').fill('the quick brown fox. it jumps! iPhone and McDonald');
  await page.locator('.case-btn[data-case="title"]').click();
  await expect(page.locator('#case-output')).toHaveValue('The Quick Brown Fox. It Jumps! iPhone and McDonald');
});

test('Image to ASCII and QR Reader say a text file is not an image', async ({ page }) => {
  await resetAppState(page);
  await page.goto('/tools/text-tools#image-ascii');
  await page.locator('#asc-img-file').setInputFiles(NOT_AN_IMAGE);
  await expect(page.locator('.toast-error')).toHaveText(/Could not load notes\.txt\. This file is not an image the browser can open\./);
  await expect(page.locator('#asc-img-thumb img')).toHaveCount(0);

  await page.goto('/tools/utilities#qr-scan');
  await page.locator('#qr-scan-input').setInputFiles(NOT_AN_IMAGE);
  await expect(page.locator('.toast-error')).toHaveText(/Could not read a QR code from notes\.txt\. This file is not an image the browser can open\./);
  await expect(page.locator('.toast-error')).not.toContainText('undefined');
});

test('SVG without viewBox shows and exports at its full size', { tag: '@critical' }, async ({ page }) => {
  await resetAppState(page);
  await page.goto('/tools/viewers#svg');
  await page.locator('#svgv-drop input[type="file"]').setInputFiles(fixturePath('smoke/drawing.svg'));
  await expect(page.locator('#svgv-canvas-wrap svg')).toHaveAttribute('viewBox', '0 0 320 240');
  await expect(page.locator('#svgv-status')).toContainText('320 × 240');
  const box = (await page.locator('#svgv-canvas-wrap svg').boundingBox())!;
  expect(box.width / box.height).toBeCloseTo(320 / 240, 2);

  await page.locator('#tab-svg [data-export]').click();
  await expect(page.locator('#svgv-download-png-1')).toContainText('320 × 240 px');
  const png = await clickAndDownload(page, () => page.locator('#svgv-download-png-1').click(), 'startcheck-svg');
  expect([png.bytes.readUInt32BE(16), png.bytes.readUInt32BE(20)]).toEqual([320, 240]);
});

test('broken SVG, DXF and STL files get a red, readable message', async ({ page }) => {
  await resetAppState(page);
  await page.goto('/tools/viewers#svg');
  await page.locator('#svgv-drop input[type="file"]').setInputFiles({ name: 'broken.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg>kaputt<') });
  await expect(page.locator('.toast-error')).toHaveText(/Could not open “broken\.svg”: it is not valid SVG markup/);
  await expect(page.locator('#svgv-drop')).toBeVisible();

  await page.goto('/tools/viewers#dxf');
  await page.locator('#tab-dxf input[type="file"]').first().setInputFiles({ name: 'garbage.dxf', mimeType: 'application/dxf', buffer: Buffer.from('this is not a drawing\n'.repeat(20)) });
  // The viewers share one page: earlier toasts may still be up, so each check names its file.
  await expect(page.locator('.toast-error').filter({ hasText: 'garbage.dxf' })).toHaveText(/Could not open “garbage\.dxf”: it contains no drawing/);
  await expect(page.locator('.toast-success').filter({ hasText: 'DXF loaded' })).toHaveCount(0);

  await page.goto('/tools/viewers#stl');
  const random = Buffer.alloc(4096);
  for (let index = 0; index < random.length; index++) random[index] = (index * 7919 + 13) % 256;
  await page.locator('#stlv-drop input[type="file"]').setInputFiles({ name: 'garbage.stl', mimeType: 'model/stl', buffer: random });
  await expect(page.locator('.toast-error').filter({ hasText: 'garbage.stl' })).toHaveText(/Could not open “garbage\.stl”: the file is damaged or is not a valid STL file\./, { timeout: 60_000 });
  await expect(page.locator('#stlv-drop')).toBeVisible();
});

test('Units quick conversion reads gal, sq ft and mpg', async ({ page }) => {
  await resetAppState(page);
  for (const [category, query, result] of [
    ['volume', '1 gal in l', /^= 3[.,]785/],
    ['area', '1 sq ft in m2', /^= 0[.,]0929/],
    ['fuel', '30 mpg in l/100km', /^= 7[.,]84/],
    ['length', '1 kg in m', /kg” is a weight unit/],
  ] as const) {
    await page.goto(`/tools/unit-converter#${category}`);
    await page.locator(`#unit-query-${category}`).fill(query);
    await page.locator(`#unit-query-${category}`).press('Enter');
    await expect(page.locator(`#unit-query-result-${category}`)).toHaveText(result);
  }
});

test('a drawing fixture is what the SVG test expects', () => {
  expect(readFileSync(fixturePath('smoke/drawing.svg'), 'utf8')).toMatch(/width="320" height="240"/);
  expect(readFileSync(fixturePath('smoke/drawing.svg'), 'utf8')).not.toMatch(/viewBox/);
});
