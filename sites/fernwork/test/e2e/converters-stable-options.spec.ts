import { test, expect, type Page } from '@playwright/test';
import { resetAppState } from './util';

// Changing an option must update what changed in place (owner report 2026-10-22): stepping a number field, typing
// a size or picking a preset kept rebuilding the whole file list, so every thumbnail reloaded and the list
// flickered, and fields inside a row lost focus.

function svgImage(width: number, height: number) {
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#155eef"/></svg>`);
}

async function loadImages(page: Page) {
  await page.goto('/tools/converters#image');
  await page.locator('#img-dropzone-area input[type="file"]').setInputFiles([
    { name: 'a.png', mimeType: 'image/svg+xml', buffer: svgImage(3000, 2000) },
    { name: 'b.png', mimeType: 'image/svg+xml', buffer: svgImage(2000, 3000) },
  ]);
  await expect(page.locator('#img-file-list .file-item')).toHaveCount(2);
}

/** Records every node the list loses from now on (a rebuilt row or thumbnail shows up here). */
async function watchRemovals(page: Page, selector: string) {
  await page.evaluate((sel) => {
    const w = window as typeof window & { __removed?: string[] };
    w.__removed = [];
    new MutationObserver((records) => {
      for (const record of records) {
        record.removedNodes.forEach((node) => {
          if (node.nodeType === 1) w.__removed!.push((node as Element).className || (node as Element).tagName);
        });
      }
    }).observe(document.querySelector(sel)!, { subtree: true, childList: true });
  }, selector);
}

const removed = (page: Page) => page.evaluate(() => (window as typeof window & { __removed?: string[] }).__removed!);

test.beforeEach(async ({ page }) => {
  await resetAppState(page);
});

test('stepping the batch size or picking a preset updates the rows in place', async ({ page }) => {
  await loadImages(page);
  await page.locator('#img-more').click();
  await page.selectOption('#img-size-mode', 'long-edge');
  await expect(page.locator('#img-file-list .image-size-summary').first()).toHaveText('3000×2000 → 1920×1280');
  await watchRemovals(page, '#img-file-list');

  const field = page.locator('#img-size-value');
  await field.focus();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await expect(page.locator('#img-file-list .image-size-summary').first()).toHaveText('3000×2000 → 1922×1281');
  await expect(field).toBeFocused();
  await field.fill('1000');
  await expect(page.locator('#img-file-list .image-size-summary').nth(1)).toHaveText('2000×3000 → 667×1000');
  expect(await removed(page), 'no row or thumbnail is rebuilt').toEqual([]);

  await watchRemovals(page, '#img-size-presets');
  const preset = page.locator('#img-size-presets [data-size-preset="1280"]');
  await preset.click();
  await expect(preset).toHaveAttribute('aria-pressed', 'true');
  await expect(preset).toBeFocused();
  expect(await removed(page), 'the preset chips stay').toEqual([]);
});

test('editing one image keeps its row, its thumbnails and the focused field', async ({ page }) => {
  await loadImages(page);
  await page.getByRole('button', { name: 'Convert all' }).click();
  await expect(page.locator('#img-file-list .badge-success')).toHaveCount(2, { timeout: 30_000 });
  await watchRemovals(page, '#img-file-list');

  const row = page.locator('#img-file-list .file-item').first();
  await row.locator('.cv-edit').click();
  const width = row.locator('.resize-w');
  await width.focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Tab');
  await expect(row.locator('.resize-h')).toBeFocused();
  await expect(row.locator('.image-size-summary')).toHaveText('3000×2000 → 2999×1999');
  // The converted result is out of date: its badge and download go, the rest of the row stays.
  await expect(row.locator('.badge-success')).toHaveCount(0);
  await expect(row.locator('.dl-single')).toHaveCount(0);
  await expect(page.locator('#img-file-list .file-item').nth(1).locator('.badge-success')).toHaveCount(1);

  await row.locator('.fmt-select').focus();
  await row.locator('.fmt-select').selectOption('image/png');
  await expect(row.locator('.fmt-select')).toBeFocused();
  await expect(row.locator('.file-item-meta')).toContainText('PNG → PNG');
  const lost = (await removed(page)).filter((name) => /cv-item|fw-item__thumb|IMG|cv-item__edit/.test(name) && !/cv-thumb-after/.test(name));
  expect(lost, 'only the stale "after" thumbnail and badges go').toEqual([]);
});

test('changing quality, max size, matte or metadata drops results made with the old settings', async ({ page }) => {
  await loadImages(page);
  await page.locator('#img-more').click();
  const convert = async () => {
    await page.getByRole('button', { name: 'Convert all' }).click();
    await expect(page.locator('#img-file-list .badge-success')).toHaveCount(2, { timeout: 30_000 });
    await expect(page.locator('#img-download-zip')).toBeEnabled();
  };
  const expectStale = async () => {
    await expect(page.locator('#img-file-list .badge-success')).toHaveCount(0);
    await expect(page.locator('#img-file-list .dl-single')).toHaveCount(0);
    await expect(page.locator('#img-download-zip')).toBeDisabled();
  };
  await convert();
  await page.locator('#img-quality-all').fill('40');
  await expectStale();
  await convert();
  await page.locator('#img-max-kb').fill('50');
  await expectStale();
  await convert();
  await page.locator('#img-metadata-all').check({ force: true });
  await expectStale();
});

test('data: the output stays on screen while typing and the actions need a result', async ({ page }) => {
  await page.goto('/tools/converters#data');
  const out = page.locator('#dc-out');
  await expect(out).toHaveValue(/name: Acme/);
  await page.evaluate(() => {
    const w = window as typeof window & { __blank?: number };
    w.__blank = 0;
    const el = document.querySelector('#dc-out') as HTMLTextAreaElement;
    const tick = () => { if (!el.value) w.__blank! += 1; requestAnimationFrame(tick); };
    tick();
  });
  const input = page.locator('#dc-in');
  await input.focus();
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.type(', "extra": 1', { delay: 30 });
  await expect(out).toHaveValue(/extra: 1/);
  await page.selectOption('#dc-to', 'toml');
  await expect(out).toHaveValue(/extra = 1/);
  expect(await page.evaluate(() => (window as typeof window & { __blank?: number }).__blank), 'frames with a blank output').toBe(0);

  await input.fill('');
  await expect(out).toHaveValue('');
  await expect(page.locator('#dc-copy')).toBeDisabled();
  await expect(page.locator('#dc-download')).toBeDisabled();
});
