import { expect, type Page } from '@playwright/test';
import { clickAndDownload } from './util';

export type CanvasMode = 'draw' | 'mindmap' | 'mermaid';

/** Open the editor's Export dialog, choose a format and download the file it shows. */
export async function exportVia(page: Page, mode: CanvasMode, format: string, prefix: string = mode) {
  await page.locator(`#${mode}-export`).click();
  const dialog = page.getByRole('dialog', { name: 'Export' });
  await expect(dialog).toBeVisible();
  await dialog.locator(`#canvas-export-format [data-value="${format}"]`).click();
  await expect(dialog.locator(`#canvas-export-format [data-value="${format}"]`)).toHaveAttribute('aria-checked', 'true');
  const result = await clickAndDownload(page, () => dialog.locator('#canvas-export-download').click(), prefix);
  await expect(dialog).toBeHidden();
  return result;
}

/** Number of stored versions, read from the Version history popover of the editor. */
export async function versionCount(page: Page, mode: CanvasMode) {
  const tab = page.locator(`#tab-${mode}`);
  await tab.locator('[data-board-history]').click();
  const popover = page.getByRole('dialog', { name: 'Version history' });
  await expect(popover).toBeVisible();
  const count = await popover.locator('[data-board-version]').count();
  await tab.locator('[data-board-history]').click();
  await expect(popover).toBeHidden();
  return count;
}

/** Open the board menu and return its board entries (radio items). */
export async function openBoardMenu(page: Page, mode: CanvasMode) {
  await page.locator(`#tab-${mode} [data-board-menu]`).click();
  const menu = page.getByRole('menu', { name: 'Board' });
  await expect(menu).toBeVisible();
  return menu;
}

export async function drawRectangle(page: Page, from = { x: 380, y: 220 }, to = { x: 520, y: 340 }) {
  const host = await page.locator('#draw-host').boundingBox();
  expect(host).not.toBeNull();
  await page.locator('[data-testid="toolbar-rectangle"]').check({ force: true });
  await page.mouse.move(host!.x + from.x, host!.y + from.y);
  await page.mouse.down();
  await page.mouse.move(host!.x + to.x, host!.y + to.y, { steps: 8 });
  await page.mouse.up();
}
