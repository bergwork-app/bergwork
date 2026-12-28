import { expect, test, type Page } from '@playwright/test';

const project = (page: Page, index: number) => page.evaluate((index) => {
  const { session } = (window as any).__editorForTests.workspace.tabs[index];
  return { modified: session.isModified, layers: JSON.stringify(session.document.layers.map((layer: any) => layer.runs ?? null)) };
}, index);

test('a text color left open does not reach the project behind another tab', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('createCanvas').click();
  await expect(page.getByTestId('layer-row')).toHaveCount(1);
  await page.getByTestId('new-canvas').click();
  await page.getByTestId('createCanvas').click();
  await page.getByTestId('tool-text').click();
  await expect(page.locator('[data-testid="text-bar"][data-engine="ready"]')).toBeVisible({ timeout: 90_000 });
  await page.mouse.click(420, 420);
  await page.keyboard.type('Karte');
  await page.getByTestId('text-commit').click();
  await expect(page.getByTestId('text-commit')).toHaveCount(0);
  const before = await project(page, 1);

  await page.getByTestId('text-color').click();
  await expect(page.getByTestId('color-picker')).toBeVisible();
  await page.locator('[data-tab-id] [role=tab]').first().click();
  await expect(page.locator('[data-tab-id] [role=tab]').first()).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('color-picker')).toHaveCount(0);

  await page.locator('[data-tab-id] [role=tab]').nth(1).click();
  await expect(page.getByTestId('color-picker')).toHaveCount(0);
  expect(await project(page, 1)).toEqual(before);
  // In its own project the picker works as before.
  await page.getByTestId('text-color').click();
  await page.getByTestId('color-hex').fill('FF8800');
  await page.getByTestId('color-hex').press('Enter');
  await page.getByTestId('color-ok').click();
  await expect.poll(async () => (await project(page, 1)).layers).toContain('"green":0.53');
});

for (const way of ['switch', 'close'] as const) test(`a foreground color left open goes away with its project (${way})`, async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('createCanvas').click();
  await expect(page.getByTestId('layer-row')).toHaveCount(1);
  await page.getByTestId('new-canvas').click();
  await page.getByTestId('createCanvas').click();
  await page.evaluate(() => (window as any).__editorForTests.loadAllFeatures?.());
  const tabs = page.locator('[data-tab-id] [role=tab]');
  const palette = (index: number) => page.evaluate((index) => {
    const { session } = (window as any).__editorForTests.workspace.tabs[index];
    return session.paletteColor(false);
  }, index);
  const before = await palette(1), first = await palette(0);
  await page.evaluate(() => (window as any).__editorForTests.openColorPicker(false));
  await expect(page.getByTestId('color-picker')).toBeVisible();
  await page.getByTestId('color-hex').fill('FF8800');
  await page.getByTestId('color-hex').press('Enter');
  if (way === 'switch') await tabs.first().click();
  else {
    await page.locator('[data-tab-id]').nth(1).getByRole('button', { name: /^Close/ }).click();
    const discard = page.getByRole('button', { name: /Don.t Save/ });
    if (await discard.isVisible().catch(() => false)) await discard.click();
    await expect(tabs).toHaveCount(1);
  }
  await expect(page.getByTestId('color-picker')).toHaveCount(0);
  expect(await palette(0)).toEqual(first);
  if (way === 'switch') expect(await palette(1)).toEqual(before);
});

test('OK stays in view in a low window, and Escape closes the color window before the text', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 640 });
  await page.goto('/');
  await page.getByTestId('createCanvas').click();
  await page.getByTestId('tool-text').click();
  await expect(page.locator('[data-testid="text-bar"][data-engine="ready"]')).toBeVisible({ timeout: 90_000 });
  await page.mouse.click(420, 320);
  await page.keyboard.type('Karte');
  await page.getByTestId('text-color').click();
  const picker = page.getByTestId('color-picker'), ok = page.getByTestId('color-ok');
  await expect(picker).toBeVisible();
  const panel = (await picker.boundingBox())!, button = (await ok.boundingBox())!;
  expect(button.y + button.height).toBeLessThanOrEqual(panel.y + panel.height);
  expect(await ok.evaluate((element) => { const r = element.getBoundingClientRect();
    return element.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); })).toBe(true);
  await page.locator('textarea').last().focus();
  await page.keyboard.press('Escape');
  await expect(picker).toHaveCount(0);
  await expect(page.getByTestId('text-commit')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('text-commit')).toHaveCount(0);
});
