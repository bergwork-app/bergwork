import { expect, test } from '@playwright/test';

// Image Pro is the layered editor Fernwork shares with berg:work Image (packages/image-editor), on its own page next
// to the simple Image Tools; the two link to each other.

test('Image Tools links to Image Pro, which opens the layered editor under Fernwork names', async ({ page }) => {
  const problems: string[] = [];
  page.on('pageerror', error => problems.push(String(error)));
  page.on('response', response => { if (response.status() >= 400) problems.push(`${response.status()} ${response.url()}`); });

  await page.goto('/tools/image-tools');
  await page.getByRole('link', { name: 'Open Image Pro' }).click();
  await expect(page).toHaveURL(/\/tools\/image-pro(\.html)?$/);
  await expect(page).toHaveTitle('Image Pro | Fernwork');
  await expect(page.locator('#image-pro-root [data-editor-profile]')).toBeVisible({ timeout: 60_000 });
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);

  await page.getByRole('button', { name: 'Help' }).first().click();
  await expect(page.getByTestId('menu-about')).toHaveText('About Fernwork Image Pro');
  await page.keyboard.press('Escape');

  // The editor takes Fernwork's accent from the kit tokens, not berg:work's.
  const accents = await page.evaluate(() => {
    const root = document.getElementById('image-pro-root')!;
    const kit = getComputedStyle(document.documentElement).getPropertyValue('--accent-fill').trim();
    return { kit, editor: getComputedStyle(root).getPropertyValue('--bw-accent').trim() };
  });
  expect(accents.editor).toBe(accents.kit);
  expect(problems).toEqual([]);
});

test('Image is one entry in the navigation with Image Tools and Image Pro as its sub-tools (T-SITE-3)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.addInitScript(() => { localStorage.setItem('oo-cookie-dismissed-v1', '1'); });
  await page.goto('/tools/image-pro');
  // One rail item for the pair, named Image; no second top-level item for either tool.
  const rail = page.locator('.fw-rail');
  await expect(rail.locator('.fw-rail__item[data-cat="image"]')).toHaveCount(1);
  await expect(rail.locator('.fw-rail__item[data-cat="image-pro"], .fw-rail__item[data-cat="image-tools"]')).toHaveCount(0);
  await expect(page.locator('.fw-switcher-btn__label')).toHaveText('Image');
  const item = rail.locator('.fw-rail__item[data-cat="image"]');
  await expect(item).toHaveAttribute('aria-current', 'true');
  await item.hover();
  const flyout = page.getByRole('group', { name: 'Image', exact: true });
  await expect(flyout.getByRole('link')).toHaveText(['Image Tools', 'Image Pro']);
  await expect(flyout.getByRole('link', { name: 'Image Pro' })).toHaveAttribute('aria-current', 'page');
  await flyout.getByRole('link', { name: 'Image Tools' }).click();
  await expect(page).toHaveURL(/\/tools\/image-tools(\.html)?$/);
  await expect(page.locator('.oo-img-workbench')).toBeVisible();
  await page.locator('.fw-rail__item[data-cat="image"]').hover();
  await expect(page.getByRole('group', { name: 'Image', exact: true }).getByRole('link', { name: 'Image Tools' })).toHaveAttribute('aria-current', 'page');
});

// Image Pro looks like the other Fernwork tools (T-IMG-4): its panels, buttons, text and lines take the kit's colours in
// both themes, not the design base's warm stone greys (berg:work keeps those in its own app).
for (const theme of ['light', 'dark'] as const) {
  test(`Image Pro uses Fernwork's surfaces, text and lines in the ${theme} theme`, async ({ page }) => {
    await page.addInitScript(() => { localStorage.setItem('oo-cookie-dismissed-v1', '1'); });
    await page.emulateMedia({ colorScheme: theme });
    await page.goto('/tools/image-pro');
    await page.evaluate(value => document.documentElement.setAttribute('data-theme', value), theme);
    await expect(page.getByTestId('layers-panel')).toBeVisible({ timeout: 60_000 });
    await expect(page.locator('.fw-image-editor')).toHaveAttribute('data-theme', theme);
    // The panel fades in; read the colours once it is painted.
    await expect.poll(() => page.getByTestId('layers-panel').evaluate(node => getComputedStyle(node).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
    const seen = await page.evaluate(() => {
      // A probe resolves a kit token to the colour the browser computes for it.
      const probe = document.createElement('span');
      document.body.append(probe);
      const kit = (token: string, property: 'backgroundColor' | 'color' | 'borderTopColor') => {
        probe.style.cssText = `background:var(${token});color:var(${token});border:1px solid var(${token})`;
        return getComputedStyle(probe)[property];
      };
      const panel = getComputedStyle(document.querySelector('[data-testid="layers-panel"]')!);
      const button = document.querySelector('.fw-image-editor button') as HTMLElement;
      const buttonStyle = getComputedStyle(button);
      const editor = getComputedStyle(document.querySelector('.fw-image-editor')!);
      const result = {
        // The panel is the kit surface drawn slightly translucent; compare the opaque channels.
        panel: panel.backgroundColor.replace(/ \/ [\d.]+\)$/, ')'), kitSurface: kit('--surface-1', 'backgroundColor'),
        panelText: panel.color, kitText: kit('--text-1', 'color'),
        panelBorder: panel.borderTopColor, kitBorder: kit('--border-subtle', 'borderTopColor'),
        button: buttonStyle.backgroundColor, kitButton: kit('--surface-2', 'backgroundColor'),
        stage: getComputedStyle(document.querySelector('.fw-image-pro')!).backgroundColor, kitStage: kit('--stage', 'backgroundColor'),
        editorSurface: editor.getPropertyValue('--bw-surface').trim(), editorChecker: editor.getPropertyValue('--bw-checker-a').trim(),
        kitChecker: getComputedStyle(document.documentElement).getPropertyValue('--checker-a').trim(),
      };
      probe.remove();
      return result;
    });
    const srgb = (value: string) => value.replace(/^color\(srgb ([\d.]+) ([\d.]+) ([\d.]+)\)$/, (_, r, g, b) =>
      `rgb(${Math.round(+r * 255)}, ${Math.round(+g * 255)}, ${Math.round(+b * 255)})`);
    expect(srgb(seen.panel), 'panel background').toBe(seen.kitSurface);
    expect(seen.panelText, 'panel text').toBe(seen.kitText);
    expect(seen.panelBorder, 'panel border').toBe(seen.kitBorder);
    expect(seen.button, 'button background').toBe(seen.kitButton);
    expect(seen.stage, 'stage behind the image').toBe(seen.kitStage);
    expect(seen.editorChecker, 'checkerboard').toBe(seen.kitChecker);

    // Fields: the kit's field surface and a visible border (no holes in dark, no borderless selects in light).
    await page.getByRole('button', { name: /Create canvas/ }).click();
    const field = page.locator('.fw-image-editor input[aria-label="X"]');
    await expect(field).toBeVisible();
    const fieldSeen = await field.evaluate(node => {
      const probe = document.createElement('span');
      document.body.append(probe);
      probe.style.cssText = 'background:var(--surface-1);border:1px solid var(--border-strong)';
      const kit = getComputedStyle(probe);
      const result = { bg: getComputedStyle(node).backgroundColor, border: getComputedStyle(node).borderTopColor,
        kitBg: kit.backgroundColor, kitBorder: kit.borderTopColor };
      probe.remove();
      return result;
    });
    expect(fieldSeen.bg, 'field background').toBe(fieldSeen.kitBg);
    expect(fieldSeen.border, 'field border').toBe(fieldSeen.kitBorder);
  });
}

test.describe('on a German browser', () => {
  test.use({ locale: 'de-DE' });

  test('Image Pro speaks English like the rest of Fernwork (T-IMG-3)', async ({ page }) => {
    await page.goto('/tools/image-pro');
    await expect(page.getByTestId('layers-panel')).toBeVisible({ timeout: 60_000 });
    expect(await page.evaluate(() => navigator.language)).toBe('de-DE');
    await expect(page.getByTestId('layers-panel')).toHaveAttribute('aria-label', 'Layers');
  });
});

// T-IMG-2: Image Pro's wheel zooms at the pointer by default, like Image Tools and PDF Tools; the status bar switch
// "Mouse wheel: Scroll | Zoom" returns to a scrolling wheel and is remembered.
test('Image Pro: the wheel zooms by default and the Mouse wheel switch is remembered', async ({ page }) => {
  await page.addInitScript(() => { localStorage.setItem('oo-cookie-dismissed-v1', '1'); });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/tools/image-pro');
  await expect(page.getByTestId('layers-panel')).toBeVisible({ timeout: 60_000 });
  await page.getByTestId('widthInput').fill('400');
  await page.getByTestId('heightInput').fill('300');
  await page.getByTestId('createCanvas').click();
  const zoomText = async () => parseFloat((await page.getByTestId('zoomStatus').textContent())!);
  await expect.poll(zoomText).toBeGreaterThan(0);
  const group = page.getByRole('radiogroup', { name: 'Mouse wheel' });
  await expect(group.getByRole('radio', { name: 'Zoom' })).toHaveAttribute('aria-checked', 'true');

  const box = (await page.getByTestId('canvas-pane').boundingBox())!;
  await page.mouse.move(box.x + box.width / 2 + 40, box.y + box.height / 2 + 20);
  const start = await zoomText();
  await page.mouse.wheel(0, -100);
  await expect.poll(zoomText).toBeGreaterThan(start * 1.1);

  await group.getByRole('radio', { name: 'Scroll' }).click();
  const scrolled = await zoomText();
  await page.mouse.wheel(0, -100);
  await page.waitForTimeout(300);
  expect(await zoomText()).toBe(scrolled);

  await page.reload();
  await expect(page.getByTestId('layers-panel')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('radiogroup', { name: 'Mouse wheel' }).getByRole('radio', { name: 'Scroll' })).toHaveAttribute('aria-checked', 'true');
});
