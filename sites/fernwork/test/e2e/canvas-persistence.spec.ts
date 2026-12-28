import { test, expect } from '@playwright/test';
import { openBoardMenu, versionCount } from './canvas-helpers';

test('Mind Map autosaves, manages multiple boards and restores a version', async ({ page }) => {
  await page.goto('/tools/canvas#mindmap');
  const mindmap = page.locator('#tab-mindmap');
  await expect(mindmap.locator('[data-board-status]')).toHaveText('Saved', { timeout: 15_000 });

  const source = page.locator('#mindmap-source');
  await source.fill('# Persisted first board\n## Original branch');
  await expect(mindmap.locator('[data-board-status]')).toHaveText('Saved', { timeout: 5_000 });
  expect(await versionCount(page, 'mindmap')).toBe(1);

  await page.reload();
  await expect(mindmap.locator('[data-board-status]')).toHaveText('Saved', { timeout: 15_000 });
  await expect(source).toHaveValue('# Persisted first board\n## Original branch');

  await openBoardMenu(page, 'mindmap');
  await page.locator('#mindmap-board-new').click();
  const dialog = page.getByRole('dialog', { name: 'New board' });
  await dialog.locator('input').fill('Planning board');
  await dialog.getByRole('button', { name: 'Create board' }).click();
  await expect(mindmap.locator('[data-board-name]')).toHaveText('Planning board');
  const menu = await openBoardMenu(page, 'mindmap');
  await expect(menu.getByRole('menuitemradio')).toHaveCount(2);
  await expect(source).toContainText('# Fernwork');

  await menu.getByRole('menuitemradio', { name: /Untitled Mind Map/ }).click();
  await expect(source).toHaveValue('# Persisted first board\n## Original branch');
  await source.fill('# Newer content');
  await expect(mindmap.locator('[data-board-status]')).toHaveText('Saved', { timeout: 5_000 });
  await mindmap.locator('[data-board-history]').click();
  await page.getByRole('dialog', { name: 'Version history' }).locator('[data-board-restore]').first().click();
  await expect(source).toHaveValue('# Persisted first board\n## Original branch');
  await expect(page.locator('.toast, .oo-toast').last()).toContainText('version restored');
});

test('Draw and Mermaid recover their latest local work after reload', async ({ page }) => {
  await page.goto('/tools/canvas#draw');
  const draw = page.locator('#tab-draw');
  await expect(page.locator('#draw-host .excalidraw')).toBeVisible({ timeout: 20_000 });
  await expect(draw.locator('[data-board-status]')).toHaveText('Saved', { timeout: 15_000 });
  const host = await page.locator('#draw-host').boundingBox();
  expect(host).not.toBeNull();
  await page.locator('[data-testid="toolbar-rectangle"]').check({ force: true });
  await page.mouse.move(host!.x + 380, host!.y + 220);
  await page.mouse.down();
  await page.mouse.move(host!.x + 520, host!.y + 340, { steps: 8 });
  await page.mouse.up();
  await expect(page.locator('#draw-status')).toContainText('1 object');
  await expect(draw.locator('[data-board-status]')).toHaveText('Saved', { timeout: 5_000 });
  await page.reload();
  await expect(page.locator('#draw-status')).toContainText('1 object', { timeout: 20_000 });

  await page.goto('/tools/canvas#mermaid');
  const mermaid = page.locator('#tab-mermaid');
  await expect(mermaid.locator('[data-board-status]')).toHaveText('Saved', { timeout: 15_000 });
  const mermaidSource = page.locator('#mermaid-source');
  await mermaidSource.fill('flowchart LR\n  Local --> Durable');
  await expect(mermaid.locator('[data-board-status]')).toHaveText('Saved', { timeout: 5_000 });
  await page.reload();
  await expect(mermaid.locator('[data-board-status]')).toHaveText('Saved', { timeout: 15_000 });
  await expect(mermaidSource).toHaveValue('flowchart LR\n  Local --> Durable');
  await expect(page.locator('#mermaid-preview')).toContainText('Local');
});
