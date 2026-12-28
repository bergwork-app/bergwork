import { test, expect } from '@playwright/test';

test.describe('Viewers defect regressions', () => {
  test('Markdown and SVG open with external network requests blocked', async ({ page }) => {
    await page.route(/^https?:\/\//, async route => {
      const url = new URL(route.request().url());
      if (url.hostname === '127.0.0.1' || url.hostname === 'localhost') await route.continue();
      else await route.abort();
    });

    await page.goto('/tools/viewers#markdown');
    await page.locator('#mdv-drop input[type="file"]').setInputFiles({
      name: 'offline.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('# Offline Markdown'),
    });
    await expect(page.locator('#mdv-preview')).toContainText('Offline Markdown');

    await page.goto('/tools/viewers#svg');
    await page.locator('#svgv-drop input[type="file"]').setInputFiles({
      name: 'offline.svg',
      mimeType: 'image/svg+xml',
      buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="green"/></svg>'),
    });
    await expect(page.locator('#svgv-canvas-wrap svg')).toBeVisible();
  });

  test('a corrupt XLSX is rejected before SheetJS can invent a workbook', async ({ page }) => {
    await page.goto('/tools/viewers#table');
    await page.locator('#sheet-file').setInputFiles({
      name: 'broken.xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      buffer: Buffer.from('definitely not an Office ZIP'),
    });
    await expect(page.getByRole('alert')).toContainText('not a valid Office package');
    await expect(page.locator('.oo-sheet-cell[data-row="0"][data-col="0"]')).not.toContainText('definitely');
  });

  test('Markdown opens at the top and resolves a dropped relative image offline', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    await page.goto('/tools/viewers#markdown');
    const markdown = `${'# Heading\n\nparagraph\n'.repeat(180)}\n![chart](images/chart.png)`;
    await page.locator('#mdv-drop input[type="file"]').setInputFiles([
      { name: 'report.md', mimeType: 'text/markdown', buffer: Buffer.from(markdown) },
      { name: 'chart.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z0HkAAAAASUVORK5CYII=', 'base64') },
    ]);
    await expect(page.locator('#mdv-shell')).toBeVisible();
    await expect(page.locator('#mdv-preview img')).toHaveAttribute('src', /^blob:/);
    await expect.poll(() => page.locator('#mdv-editor').evaluate(el => el.scrollTop)).toBe(0);
    await expect.poll(() => page.locator('#mdv-preview').evaluate(el => el.scrollTop)).toBe(0);
    expect(pageErrors).toEqual([]);
  });

  test('Markdown HTML downloads and clipboard copies embed attached images', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto('/tools/viewers#markdown');
    const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z0HkAAAAASUVORK5CYII=', 'base64');
    await page.locator('#mdv-drop input[type="file"]').setInputFiles([
      { name: 'report.md', mimeType: 'text/markdown', buffer: Buffer.from('# Report\n\n![chart](images/chart.png)') },
      { name: 'chart.png', mimeType: 'image/png', buffer: image },
    ]);
    await expect(page.locator('#mdv-preview img')).toHaveAttribute('src', /^blob:/);

    const downloadPromise = page.waitForEvent('download');
    await page.locator('#mdv-shell [data-export]').click();
    await page.getByRole('menuitem', { name: /HTML page/ }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe('report.html');
    const stream = await download.createReadStream();
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(Buffer.from(chunk));
    const html = Buffer.concat(chunks).toString('utf8');
    expect(html).not.toContain('blob:');
    expect(html).toContain('src="data:image/png;base64,');

    await page.locator('#mdv-shell [data-export]').click();
    await page.getByRole('menuitem', { name: /Copy HTML/ }).click();
    // The copy is made after the click, the images are read first. Read too early, the clipboard still holds what an earlier test of this
    // browser copied ("152.4 cm" from the unit converter): red in every full run from 2026-12-19 to 24, green alone.
    const copied = () => page.evaluate(() => navigator.clipboard.readText());
    await expect.poll(copied).toContain('src="data:image/png;base64,');
    expect(await copied()).not.toContain('blob:');
  });

});
