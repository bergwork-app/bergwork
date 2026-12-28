import { test, expect, type Page } from '@playwright/test';

// Owner bugs of the viewers styled by viewers-docs.css (Fernwork One) and the frame behaviour they rely on.

async function openCsv(page: Page, name: string, source: string) {
  await page.locator('#sheet-file').setInputFiles({ name, mimeType: 'text/csv', buffer: Buffer.from(source) });
  await expect(page.locator('.oo-sheet-cell[data-row="0"][data-col="0"]')).not.toHaveText('');
}

async function visibleInPrint(page: Page, selector: string) {
  return page.locator(selector).first().evaluate((el) => {
    const style = getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden' && el.getClientRects().length > 0;
  });
}

test.describe('print prints only the active viewer', () => {
  test('Sheets prints the grid only — no other viewer, no ribbon', async ({ page }) => {
    await page.goto('/tools/viewers#table');
    await openCsv(page, 'print.csv', 'name,value\nalpha,1\nbeta,2\n');
    await page.emulateMedia({ media: 'print' });
    for (const other of ['#tab-markdown', '#tab-svg', '#tab-database', '#tab-dxf']) {
      expect(await visibleInPrint(page, other), `${other} must not print`).toBe(false);
    }
    expect(await visibleInPrint(page, '#tab-table .oo-sheet')).toBe(true);
    expect(await visibleInPrint(page, '#tab-table .oo-ribbon')).toBe(false);
    expect(await visibleInPrint(page, '#tab-table .dv-officebar')).toBe(false);
    expect(await visibleInPrint(page, '.fw-appbar')).toBe(false);
  });

  test('Ctrl+P on Markdown does not print the office editors', async ({ page }) => {
    await page.goto('/tools/viewers#markdown');
    await page.emulateMedia({ media: 'print' });
    expect(await visibleInPrint(page, '#tab-table')).toBe(false);
  });
});

test.describe('"Open with Fernwork" reaches the office editors', () => {
  async function launchWith(page: Page, file: { name: string; type: string; text: string }) {
    // Slow office.js down so the file arrives before the editors exist (the real OS launch race).
    await page.route(/\/tools\/js\/office\.js/, async (route) => {
      await new Promise((r) => setTimeout(r, 700));
      await route.continue();
    });
    await page.addInitScript((f) => {
      // Chromium ships a read-only native launchQueue; replace it with one that hands over our file.
      if (!('LaunchParams' in window)) Object.defineProperty(window, 'LaunchParams', { value: function LaunchParams() {}, configurable: true });
      Object.defineProperty(window, 'launchQueue', {
        configurable: true,
        value: {
          setConsumer(cb: (p: unknown) => void) {
            const blob = new File([f.text], f.name, { type: f.type });
            cb({ files: [{ getFile: async () => blob }] });
          },
        },
      });
    }, file);
  }

  test('a CSV opened from the OS lands in Sheets', async ({ page }) => {
    await launchWith(page, { name: 'from-os.csv', type: 'text/csv', text: 'city,count\nKassel,3\n' });
    await page.goto('/tools/viewers');
    await expect(page).toHaveURL(/#table$/);
    await expect(page.locator('.oo-sheet-cell[data-row="0"][data-col="0"]')).toHaveText('Kassel');
    await expect(page.locator('#sheet-status')).toContainText('from-os');
  });

});

test('Sheets chart export has no automatic title (G2)', async ({ page }) => {
  await page.goto('/tools/viewers#table');
  await openCsv(page, 'chart.csv', 'label,value\nNorth,10\nSouth,20\nEast,15\n');
  await page.locator('.oo-sheet-cell[data-row="0"][data-col="0"]').click();
  await page.locator('.oo-sheet-cell[data-row="2"][data-col="1"]').click({ modifiers: ['Shift'] });
  await page.getByRole('tab', { name: 'Insert' }).click();
  for (const type of ['bar', 'column', 'line', 'pie']) {
    await page.locator('#sheet-chart-type').selectOption(type);
    const download = page.waitForEvent('download');
    await page.locator('#sheet-chart').click();
    const file = await download;
    const chunks: Buffer[] = [];
    for await (const chunk of await file.createReadStream()) chunks.push(Buffer.from(chunk));
    const svg = Buffer.concat(chunks).toString('utf8');
    const texts = [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]);
    // Only cell content (labels and values) — nothing like "chart — B".
    expect(texts.join(' ')).not.toMatch(/—|chart/i);
    expect(svg).not.toContain('font-size="22"');
    expect(texts.some((t) => t.includes('North'))).toBe(true);
  }
});

test.describe('frame behaviour', () => {
  test('Markdown export menu toggles, closes on Escape and shortcuts stay with the visible viewer', async ({ page }) => {
    await page.goto('/tools/viewers#markdown');
    await page.locator('#mdv-drop input[type="file"]').setInputFiles({ name: 'notes.md', mimeType: 'text/markdown', buffer: Buffer.from('# Notes\n\ntext') });
    await expect(page.locator('#mdv-preview h1')).toHaveText('Notes');
    const exportBtn = page.locator('#mdv-shell [data-export]');
    await exportBtn.click();
    await expect(page.getByRole('menuitem', { name: /Markdown file/ })).toBeVisible();
    await expect(exportBtn).toHaveAttribute('aria-expanded', 'true');
    await exportBtn.click();
    await expect(page.getByRole('menuitem', { name: /Markdown file/ })).toHaveCount(0);
    await exportBtn.click();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menuitem', { name: /Markdown file/ })).toHaveCount(0);
    await expect(exportBtn).toBeFocused();

    // View modes
    await page.getByRole('radio', { name: 'Preview' }).click();
    await expect(page.locator('#mdv-editor')).toBeHidden();
    await page.getByRole('radio', { name: 'Source' }).click();
    await expect(page.locator('#mdv-preview')).toBeHidden();
    await page.getByRole('radio', { name: 'Split' }).click();
    await expect(page.locator('#mdv-preview')).toBeVisible();

    // Ctrl + on another tab must not zoom the hidden Markdown preview.
    await page.goto('/tools/viewers#markdown');
    await expect(page.locator('#mdv-shell')).toBeVisible();
    await page.evaluate(() => { location.hash = 'svg'; });
    await expect(page.locator('#tab-svg')).toBeVisible();
    await page.locator('body').click({ position: { x: 5, y: 300 } });
    await page.keyboard.press('Control+Equal');
    await page.evaluate(() => { location.hash = 'markdown'; });
    await expect(page.locator('#mdv-zoom-label')).toHaveText('100 %');
  });

  test('SVG: zoom HUD, Source panel and PNG scales in the Export menu', async ({ page }) => {
    await page.goto('/tools/viewers#svg');
    await page.locator('#svgv-drop input[type="file"]').setInputFiles({
      name: 'shape.svg', mimeType: 'image/svg+xml',
      buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20"><rect width="40" height="20" fill="red"/></svg>'),
    });
    await expect(page.locator('#svgv-canvas-wrap svg')).toBeVisible();
    await expect(page.locator('#svgv-status')).toContainText('40 × 20');
    await page.locator('#svgv-shell .gv-zoom [data-zoom="in"]').click();
    await expect(page.locator('#svgv-zoom-level')).toHaveText('120 %');
    await page.locator('#svgv-shell .gv-zoom [data-zoom="fit"]').click();
    await expect(page.locator('#svgv-zoom-level')).toHaveText('100 %');

    await page.locator('#svgv-source').click();
    await expect(page.locator('#svgv-source')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#svgv-source-edit')).toBeVisible();
    await page.locator('#svgv-source-edit').fill('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 20"><rect width="80" height="20" fill="blue"/></svg>');
    await expect(page.locator('#svgv-status')).toContainText('80 × 20');

    await page.locator('#svgv-shell [data-export]').click();
    await expect(page.locator('#svgv-download-png-8')).toContainText('640 × 160 px');
    const download = page.waitForEvent('download');
    await page.locator('#svgv-download-png-4').click();
    expect((await download).suggestedFilename()).toBe('shape.png');
  });
});

// ─── Review findings (reviews/viewers-docs.md) ───

test('review #4: the storage notice never reaches a printout', async ({ page }) => {
  await page.goto('/tools/viewers#table');
  await page.locator('.oo-sheet').waitFor();
  await expect(page.locator('.oo-consent-notice')).toBeVisible();
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('.oo-consent-notice')).toBeHidden();
  await page.goto('/tools/viewers#markdown');
  await expect(page.locator('.oo-consent-notice')).toBeHidden();
  await page.emulateMedia({ media: 'screen' });
  await expect(page.locator('.oo-consent-notice')).toBeVisible();
});

test('review #5: Sheets context menus close on Escape and return focus', async ({ page }) => {
  await page.goto('/tools/viewers#table');
  const cell = page.locator('.oo-sheet-cell[data-row="1"][data-col="1"]');
  await cell.click({ button: 'right' });
  const menu = page.locator('.oo-sheet-context-menu');
  await expect(menu).toBeVisible();
  await expect(menu).toHaveAttribute('role', 'menu');
  await expect(page.getByRole('menuitem', { name: 'Cut' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: 'Copy' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(cell).toBeFocused();

  // Row and column header menus behave the same.
  await page.locator('.oo-sheet th[data-col-head="0"]').click({ button: 'right' });
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
});
