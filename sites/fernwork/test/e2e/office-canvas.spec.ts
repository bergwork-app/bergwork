import { test, expect } from '@playwright/test';

test.describe('Editors merged into Viewers and Canvas tools', () => {
  test('home links to Viewers and Canvas, with no separate Office card', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('#tool-map a.fw-catalog__head[href$="tools/viewers"]')).toBeVisible();
    await expect(page.locator('#tool-map a.fw-catalog__head[href$="tools/canvas"]')).toBeVisible();
    await expect(page.locator('a[href$="tools/office"]')).toHaveCount(0);
    await expect(page.locator('#tool-map [data-cat="office"]')).toHaveCount(0);
  });

  test('Viewers Tables edit mode edits cells and grows the grid', async ({ page }) => {
    await page.goto('/tools/viewers#table');
    await expect(page.locator('.oo-sheet')).toBeVisible();
    await page.locator('.oo-sheet-cell[data-row="0"][data-col="0"]').fill('Project');
    await page.locator('#sheet-add-col').click();
    await page.locator('#sheet-add-row').click();
    await expect(page.locator('.oo-sheet-cell[data-row="0"][data-col="0"]')).toContainText('Project');
    await expect(page.locator('.oo-sheet thead th')).toHaveCount(14);
    await expect(page.locator('#sheet-formula')).toBeVisible();
    await page.locator('.oo-sheet-cell[data-row="0"][data-col="0"]').focus();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+-' : 'Control+-');
    await expect(page.locator('#sheet-zoom-reset')).toContainText('91%');
    const toolbar = page.getByRole('toolbar', { name: 'Spreadsheet toolbar' });
    await toolbar.getByRole('tab', { name: 'Insert' }).click();
    await expect(page.locator('#sheet-link')).toBeVisible();
    await expect(page.locator('#sheet-chart')).toBeVisible();
    await toolbar.getByRole('tab', { name: 'View', exact: true }).click();
    await expect(page.locator('#sheet-add-sheet')).toBeVisible();
  });

  test('Canvas Draw exposes local drawing actions', async ({ page }) => {
    await page.goto('/tools/canvas#draw');
    await expect(page.locator('#tab-draw [data-board-menu]')).toBeVisible({ timeout: 15000 });
    await page.locator('#tab-draw [data-board-menu]').click();
    await expect(page.locator('#draw-board-new')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#draw-open')).toBeVisible();
    await expect(page.locator('#draw-export')).toBeVisible();
    await expect(page.locator('#draw-host')).toBeVisible();
    await expect(page.locator('#draw-host .excalidraw')).toBeVisible({ timeout: 15000 });
    await expect(page.locator('#draw-host button').first()).toBeVisible();
  });

  test('Image Tools exposes the unified canvas workbench', async ({ page }) => {
    await page.goto('/tools/image-tools');
    await expect(page.locator('.oo-img-workbench')).toBeVisible();
    await expect(page.locator('.oo-img-canvas')).toBeAttached();
    await page.locator('.oo-img-workbench input[type="file"]').setInputFiles('test/fixtures/images/img-red.png');
    await expect(page.locator('.oo-img-tab:not(.oo-img-tab-add)')).toHaveCount(1);
    await expect(page.locator('.oo-img-canvas')).toBeVisible();
    await expect(page.getByRole('tablist', { name: 'Image tools' })).toBeVisible();
    await expect(page.getByRole('toolbar', { name: 'Image document controls' })).toBeVisible();
    await page.getByRole('tab', { name: 'Markup', exact: true }).click();
    await expect(page.getByRole('group', { name: 'Markup tools' }).getByRole('button', { name: 'Brush' })).toBeVisible();
    await page.getByRole('tab', { name: 'Edit', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Crop', exact: true })).toBeVisible();
  });

  test('Canvas Mind Map renders markdown', async ({ page }) => {
    await page.goto('/tools/canvas#mindmap');
    await expect(page.locator('#mindmap-source')).toBeVisible();
    await expect(page.locator('#mindmap-preview')).toBeVisible();
    await expect(page.locator('#mindmap-preview svg')).toBeVisible({ timeout: 10000 });
    await expect(page.locator('#mindmap-export')).toBeVisible();
  });

  test('Canvas Mermaid renders diagrams', async ({ page }) => {
    await page.goto('/tools/canvas#mermaid');
    await expect(page.locator('#mermaid-source')).toBeVisible();
    await expect(page.locator('#mermaid-preview')).toBeVisible();
    await expect(page.locator('#mermaid-preview svg')).toBeVisible({ timeout: 10000 });
    await expect(page.locator('#mermaid-export')).toBeVisible();
  });
});
