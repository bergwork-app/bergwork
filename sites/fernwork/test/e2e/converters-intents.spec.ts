import { test, expect } from '@playwright/test';
import { resetAppState } from './util';

const intents = [
  ['mp4-to-mp3', 'video', 'mp3'],
  ['mov-to-mp4', 'video', 'mp4'],
  ['webm-to-mp4', 'video', 'mp4'],
  ['mp4-to-gif', 'video', 'gif'],
  ['mkv-to-mp4', 'video', 'mp4'],
  ['mp3-to-wav', 'audio', 'wav'],
  ['wav-to-mp3', 'audio', 'mp3'],
  ['m4a-to-mp3', 'audio', 'mp3'],
  ['flac-to-mp3', 'audio', 'mp3'],
  ['mp3-to-ogg', 'audio', 'ogg'],
  ['xlsx-to-csv', 'table-convert', 'xlsx', 'csv'],
  ['csv-to-xlsx', 'table-convert', 'csv', 'xlsx'],
  ['ods-to-xlsx', 'table-convert', 'ods', 'xlsx'],
  ['xlsx-to-ods', 'table-convert', 'xlsx', 'ods'],
  ['json-to-csv', 'data', 'json', 'csv'],
  ['csv-to-json', 'data', 'csv', 'json'],
  ['docx-to-pdf', 'documents', 'docx', 'pdf'],
  ['odt-to-pdf', 'documents', 'odt', 'pdf'],
  ['rtf-to-pdf', 'documents', 'rtf', 'pdf'],
  ['docx-to-txt', 'documents', 'docx', 'txt'],
  ['odt-to-docx', 'documents', 'odt', 'docx'],
  ['markdown-to-pdf', 'documents', 'md', 'pdf'],
  ['html-to-pdf', 'documents', 'html', 'pdf'],
] as const;

test.beforeEach(async ({ page }) => {
  await resetAppState(page);
});

test('every non-image landing page preselects its advertised conversion', async ({ page }) => {
  test.setTimeout(120_000);
  for (const [slug, tab, fromOrOutput, maybeOutput] of intents) {
    await page.goto(`/tools/${slug}`);
    const output = maybeOutput ?? fromOrOutput;
    if (tab === 'video') await expect(page.locator('#video-format'), slug).toHaveValue(output);
    if (tab === 'audio') await expect(page.locator('#audio-format'), slug).toHaveValue(output);
    if (tab === 'table-convert') {
      await expect(page.locator('#tc-from'), slug).toHaveValue(fromOrOutput);
      await expect(page.locator('#tc-to'), slug).toHaveValue(output);
    }
    if (tab === 'data') {
      await expect(page.locator('#dc-from'), slug).toHaveValue(fromOrOutput);
      await expect(page.locator('#dc-to'), slug).toHaveValue(output);
    }
    if (tab === 'documents') {
      await expect(page.locator('#doc-from'), slug).toHaveValue(fromOrOutput);
      await expect(page.locator('#doc-to'), slug).toHaveValue(output);
    }
  }
});

for (const viewport of [
  { name: 'desktop', width: 1600, height: 1000 },
  { name: 'phone', width: 390, height: 844 },
]) {
  test(`keeps non-image converter controls inside the ${viewport.name} viewport`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    for (const tab of ['video', 'audio', 'data', 'table-convert', 'documents']) {
      await page.goto(`/tools/converters#${tab}`);
      await expect(page.locator(`#tab-${tab}`)).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
    }
  });
}
