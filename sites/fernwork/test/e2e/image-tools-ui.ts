import { expect, type Page } from '@playwright/test';

// Navigation helpers for the Image Tools workbench (Fernwork One layout): a frame bar with one tab per
// mode (Edit · Markup · Resize · Compress · Inspect · Export, a bottom tab bar on phones), the panel
// ("Image tools", complementary) and the filmstrip ("Open images", listbox).

export type ImageMode = 'Edit' | 'Markup' | 'Resize' | 'Compress' | 'Inspect' | 'Export';

/** Where today's ten image actions (and the canvas tools) live in the new modes. */
export const ACTION_MODE: Record<string, ImageMode> = {
  Transform: 'Edit',
  Adjust: 'Edit',
  Crop: 'Edit',
  Background: 'Edit',
  Resize: 'Resize',
  Compress: 'Compress',
  Metadata: 'Inspect',
  Colors: 'Inspect',
  OCR: 'Inspect',
  Favicons: 'Export',
  Export: 'Export',
  Layers: 'Markup',
  Markup: 'Markup',
};

export function imagePanel(page: Page) {
  return page.getByRole('complementary', { name: 'Image tools' });
}

/** Show a mode in the panel (frame bar tabs on desktop, bottom tab bar on phones). */
export async function openImageMode(page: Page, mode: ImageMode) {
  const tab = page.getByRole('tab', { name: mode, exact: true });
  const panel = imagePanel(page);
  if (await tab.getAttribute('aria-selected') === 'true' && await panel.isVisible()) return panel;
  await tab.click();
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('heading', { name: mode, exact: true })).toBeVisible();
  return panel;
}

/** Open the mode that holds one of today's actions (Transform, Compress, OCR …). */
export async function openImageAction(page: Page, action: keyof typeof ACTION_MODE | string) {
  const mode = ACTION_MODE[action];
  if (!mode) throw new Error(`Unknown image action: ${action}`);
  return openImageMode(page, mode);
}

/** Pick a canvas tool: Crop lives in Edit, every other tool in Markup. */
export async function chooseImageTool(page: Page, tool: string) {
  if (tool === 'Crop') {
    const panel = await openImageMode(page, 'Edit');
    await panel.getByRole('button', { name: 'Crop', exact: true }).click();
    return panel;
  }
  const panel = await openImageMode(page, 'Markup');
  await panel.getByRole('group', { name: 'Markup tools' }).getByRole('button', { name: tool, exact: true }).click();
  return panel;
}

export async function closeImagePanel(page: Page) {
  await imagePanel(page).getByRole('button', { name: 'Close image tools' }).click();
  await expect(imagePanel(page)).toBeHidden();
}

export function filmstrip(page: Page) {
  return page.getByRole('listbox', { name: 'Open images' });
}

/** Switch images through the filmstrip (the only way to switch, by design). */
export async function selectImage(page: Page, index: number) {
  await filmstrip(page).locator('.oo-img-tab-select').nth(index).click();
  await expect(filmstrip(page).getByRole('option').nth(index)).toHaveAttribute('aria-selected', 'true');
}

export async function expectActiveImage(page: Page, name: string | RegExp) {
  const title = page.locator('.oo-img-file-name');
  if (typeof name === 'string') await expect(title).toHaveText(name);
  else await expect(title).toHaveText(name);
}
