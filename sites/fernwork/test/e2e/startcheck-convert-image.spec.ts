import { test, expect, type Page } from '@playwright/test';
import { createCanvas } from '@napi-rs/canvas';
import { readFileSync, writeFileSync } from 'node:fs';
import { clickAndDownload, resetAppState } from './util';
import { expectActiveImage } from './image-tools-ui';
import { tempo } from '../support/tempo';

// Start check w13, group convert-image: large CSV without a frozen page (C1), AVIF/JPEG XL in a worker with Cancel
// (I1), Canvas samples without Office (K1), Image Pro on a phone, and an unchanged Image Tools download that is not
// larger than the original.

/** Longest gap between animation frames from now until `stop()`: how long the page did not respond. */
async function startHeartbeat(page: Page) {
  await page.evaluate(() => {
    const w = window as Window & { __gap?: number; __beat?: boolean };
    w.__gap = 0;
    w.__beat = true;
    let last = performance.now();
    const tick = (now: number) => {
      w.__gap = Math.max(w.__gap!, now - last);
      last = now;
      if (w.__beat) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  return () => page.evaluate(() => {
    const w = window as Window & { __gap?: number; __beat?: boolean };
    w.__beat = false;
    return Math.round(w.__gap!);
  });
}

test.beforeEach(async ({ page }) => {
  await resetAppState(page);
});

test('a 200,000-row CSV converts to JSON in seconds while the page keeps responding', async ({ page }) => {
  const rows = ['id,name,city,amount,note'];
  for (let i = 0; i < 200_000; i += 1) rows.push(`${i},"Name ${i}",Köln,${(i * 1.37).toFixed(2)},"Zeile, mit Komma"`);
  // A file on disk, as a real file pick: a buffer would travel base64-encoded into the page and stall it by itself.
  const csv = test.info().outputPath('big.csv');
  writeFileSync(csv, `${rows.join('\n')}\n`);
  await page.goto('/tools/csv-to-json');
  await expect(page.locator('#dc-to')).toHaveValue('json');
  const messung = tempo.start();
  const stop = await startHeartbeat(page);
  const started = Date.now();
  await page.locator('#dc-open').setInputFiles(csv);
  // The page's sample is converted on load: wait for the file's result (too large to show whole).
  await expect(page.locator('#dc-info')).toContainText('first 256 KB shown', { timeout: 60_000 });
  await expect(page.locator('#dc-info')).toContainText('csv → json');
  const seconds = (Date.now() - started) / 1000;
  const gap = await stop();
  const measure = `200k CSV → JSON ${seconds.toFixed(1)} s, longest frame gap ${gap} ms`;
  test.info().annotations.push({ type: 'measure', description: measure });
  console.log(`[measure] ${measure}`);
  messung.unter('200k CSV to JSON', seconds * 1000, 15_000);
  messung.unter('longest frame gap', gap, 1000);
  // The boxes show the start only; Download takes the whole result.
  expect(await page.locator('#dc-in').evaluate((el: HTMLTextAreaElement) => el.value.length)).toBeLessThan(300_000);
  expect(await page.locator('#dc-out').evaluate((el: HTMLTextAreaElement) => el.value.length)).toBeLessThan(300_000);
  await expect(page.locator('#dc-in-meta')).toContainText('read-only');
  await page.screenshot({ path: test.info().outputPath('csv-200k-done.png') });
  const json = await clickAndDownload(page, () => page.locator('#dc-download').click(), 'startcheck-csv');
  const data = JSON.parse(json.bytes.toString('utf8'));
  expect(data).toHaveLength(200_000);
  expect(data[199_999]).toEqual({ id: '199999', name: 'Name 199999', city: 'Köln', amount: (199_999 * 1.37).toFixed(2), note: 'Zeile, mit Komma' });
});

test('AVIF encoding runs off the page and Cancel stops it', async ({ page }) => {
  const canvas = createCanvas(2400, 1600);
  const ctx = canvas.getContext('2d');
  // Noise makes the encoder work for seconds.
  const image = ctx.createImageData(2400, 1600);
  for (let i = 0; i < image.data.length; i += 4) {
    image.data[i] = (i * 7919) % 251; image.data[i + 1] = (i * 104_729) % 241; image.data[i + 2] = (i * 31) % 239; image.data[i + 3] = 255;
  }
  ctx.putImageData(image, 0, 0);
  await page.goto('/tools/converters#image');
  await page.locator('#img-dropzone-area input[type="file"]').setInputFiles({ name: 'noise.png', mimeType: 'image/png', buffer: canvas.toBuffer('image/png') });
  await expect(page.locator('#img-file-list .file-item')).toHaveCount(1);
  await page.selectOption('#img-format-all', 'image/avif');
  const messung = tempo.start();
  const stop = await startHeartbeat(page);
  await page.getByRole('button', { name: 'Convert all' }).click();
  const cancel = page.locator('#img-cancel');
  await expect(cancel).toBeVisible();
  await expect(page.locator('#img-progress-text')).toContainText('encoding', { timeout: 10_000 });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: test.info().outputPath('avif-encoding.png') });
  const gap = await stop();
  await cancel.click();
  await expect(page.locator('.toast, [role="status"]').filter({ hasText: 'Conversion cancelled' }).first()).toBeVisible({ timeout: 5000 });
  messung.unter('longest frame gap while encoding', gap, 1000);
  await expect(cancel).toBeHidden();
  await expect(page.getByRole('button', { name: 'Convert all' })).toBeEnabled();
});

test('Canvas samples and templates show no Office', async ({ page }) => {
  await page.goto('/tools/canvas#mindmap');
  await expect(page.locator('#mindmap-render-meta')).toContainText('rendered', { timeout: 15_000 });
  const mindmap = await page.locator('#mindmap-source').inputValue();
  expect(mindmap).toContain('# Fernwork');
  expect(mindmap).not.toMatch(/Office|Docs|Sheets/);
  await page.goto('/tools/canvas#mermaid');
  for (const label of ['Mindmap', 'Timeline']) {
    await page.locator('#mermaid-template').click();
    await page.getByRole('menuitem', { name: label }).click();
    await expect(page.locator('#mermaid-source')).toHaveValue(label === 'Mindmap' ? /^mindmap/ : /^timeline/);
    expect(await page.locator('#mermaid-source').inputValue()).not.toMatch(/Office|Docs|Sheets/);
  }
});

test('an unchanged JPEG downloads from Image Tools no larger than the original', async ({ page }) => {
  const canvas = createCanvas(640, 480);
  const ctx = canvas.getContext('2d');
  for (let y = 0; y < 480; y += 16) for (let x = 0; x < 640; x += 16) {
    ctx.fillStyle = `rgb(${(x * 3) % 256},${(y * 5) % 256},${((x + y) * 7) % 256})`;
    ctx.fillRect(x, y, 16, 16);
  }
  const original = canvas.toBuffer('image/jpeg', 75);
  await page.goto('/tools/image-tools');
  await page.locator('.oo-img-workbench input[type="file"]').setInputFiles({ name: 'photo.jpg', mimeType: 'image/jpeg', buffer: original });
  await expectActiveImage(page, 'photo.jpg');
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download current image' }).click();
  const bytes = readFileSync((await (await pending).path())!);
  expect(bytes.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
  expect(bytes.length).toBeLessThanOrEqual(original.length);
});

test('Image Pro on a phone: the preset list and the transform bar fit, the options open from More', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/tools/image-pro');
  const sheet = page.getByTestId('new-canvas-sheet');
  await expect(sheet).toBeVisible({ timeout: 60_000 });
  // The preset list sits under the title at the card's width, so "1080p · 1920 × 1080" is not cut.
  const preset = page.getByTestId('canvasPreset');
  const [presetBox, sheetBox] = [await preset.boundingBox(), await sheet.boundingBox()];
  expect(presetBox!.width).toBeGreaterThan(sheetBox!.width - 80);
  await page.getByTestId('createCanvas').click();
  await page.getByTestId('tool-move').click();
  const bar = page.getByTestId('context-bar');
  await expect(bar).toContainText('Transform');
  expect(await bar.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await expect(bar.getByText('Auto Select')).toHaveCount(0);
  await page.getByTestId('context-more').click();
  const more = page.getByTestId('context-more-panel');
  await expect(more).toBeVisible();
  await expect(more.getByText('Auto Select')).toBeVisible();
  await expect(more.getByTestId('transformW')).toBeVisible();
  const box = (await more.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  await page.screenshot({ path: test.info().outputPath('image-pro-phone-more.png') });
  await page.keyboard.press('Escape');
});
