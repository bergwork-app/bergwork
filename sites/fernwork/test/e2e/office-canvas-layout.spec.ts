import { expect, test, type Page } from '@playwright/test';

async function expectNoPageHorizontalOverflow(page: Page) {
  const metrics = await page.evaluate(() => ({
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }));
  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 1);
}

async function drawRectangle(page: Page) {
  await page.locator('#draw-host [data-testid="toolbar-rectangle"]').check({ force: true });
  const host = await page.locator('#draw-host').boundingBox();
  expect(host).not.toBeNull();
  await page.mouse.move(host!.x + 460, host!.y + 260);
  await page.mouse.down();
  await page.mouse.move(host!.x + 740, host!.y + 480);
  await page.mouse.up();
}

test.describe('Office and Canvas layout guardrails', () => {
  test('tool shells stay inside desktop and narrow viewports', async ({ page }) => {
    const cases = [
      '/tools/viewers#table',
      '/tools/canvas#draw',
      '/tools/canvas#mindmap',
      '/tools/canvas#mermaid',
    ];

    for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      for (const path of cases) {
        await page.goto(path);
        await expect(page.locator('.tab-content.active').first()).toBeVisible();
        await expectNoPageHorizontalOverflow(page);
      }
    }
  });

  test('mobile canvas toolbars preserve a usable editor surface', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/tools/image-tools');
    await page.locator('.oo-img-workbench input[type="file"]').setInputFiles('test/fixtures/images/img-red.png');
    await expect(page.locator('.oo-img-canvas')).toBeVisible();
    await expect(page.locator('.oo-img-framebar')).toBeVisible();
    const imageTools = await page.evaluate(() => ({
      topbarHeight: document.querySelector('.oo-img-framebar')!.getBoundingClientRect().height,
      stageHeight: document.querySelector('.oo-img-stage')!.getBoundingClientRect().height,
    }));
    expect(imageTools.topbarHeight).toBeLessThanOrEqual(56);
    expect(imageTools.stageHeight).toBeGreaterThan(460);
    await expectNoPageHorizontalOverflow(page);

    await page.goto('/tools/canvas#draw');
    await expect(page.locator('#draw-host .excalidraw')).toBeVisible({ timeout: 15_000 });
    const drawHeight = await page.locator('#draw-host').evaluate((host) => host.getBoundingClientRect().height);
    expect(drawHeight).toBeGreaterThan(350);
  });

  test('mobile sheets preserve readable columns inside an internal scroller', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/tools/viewers#table');
    const metrics = await page.locator('#sheet-wrap').evaluate((wrap) => {
      const cell = wrap.querySelector('.oo-sheet-cell')!;
      return {
        clientWidth: wrap.clientWidth,
        scrollWidth: wrap.scrollWidth,
        cellWidth: cell.getBoundingClientRect().width,
        overflowX: getComputedStyle(wrap).overflowX,
      };
    });
    expect(metrics.scrollWidth).toBeGreaterThan(metrics.clientWidth);
    expect(metrics.cellWidth).toBeGreaterThanOrEqual(95);
    expect(metrics.overflowX).toBe('auto');
    await expectNoPageHorizontalOverflow(page);
  });

  test('canvas search uses Fernwork styling with a local-only library', async ({ page }) => {
    await page.setViewportSize({ width: 1628, height: 920 });
    await page.goto('/tools/canvas#draw');
    await expect(page.locator('#draw-host .excalidraw')).toBeVisible({ timeout: 15_000 });
    await page.locator('#draw-export').click();
    const exportDialog = page.getByRole('dialog', { name: 'Export' });
    await expect(exportDialog.locator('#canvas-export-format [data-value="scene"]')).toHaveAttribute('aria-checked', 'true');
    await expect(exportDialog).toContainText('Editable scene');
    await page.keyboard.press('Escape');
    await expect(exportDialog).toBeHidden();
    await expect(page.locator('#tab-draw')).not.toContainText(/excalidraw/i);
    await expect(page.locator('#draw-host input[aria-label="Library"]')).toHaveCount(1);
    await expect.poll(() => page.evaluate(() => {
      const expected = {
        'toolbar-hand': 'hand',
        'toolbar-selection': 'mouse-pointer-2',
        'toolbar-rectangle': 'square',
        'toolbar-diamond': 'diamond',
        'toolbar-ellipse': 'circle',
        'toolbar-arrow': 'arrow-right',
        'toolbar-line': 'minus',
        'toolbar-freedraw': 'pencil',
        'toolbar-text': 'type',
        'toolbar-image': 'image',
        'toolbar-eraser': 'eraser',
      };
      return Object.entries(expected).every(([testId, iconName]) => (
        document.querySelector(`[data-testid="${testId}"]`)?.closest('label')
          ?.querySelector('.ToolIcon__icon svg')?.getAttribute('data-oo-icon') === iconName
      )) && [
        ['[data-testid="main-menu-trigger"] svg', 'menu'],
        ['[data-testid="dropdown-menu-button"] svg', 'shapes'],
        ['.zoom-out-button svg', 'minus'],
        ['.zoom-in-button svg', 'plus'],
        ['[data-testid="button-undo"] svg', 'undo-2'],
        ['[data-testid="button-redo"] svg', 'redo-2'],
      ].every(([selector, iconName]) => (
        document.querySelector(selector)?.getAttribute('data-oo-icon') === iconName
      ));
    })).toBe(true);
    await page.evaluate(() => (window as any).OOTheme.set('dark'));
    await expect.poll(() => page.locator('#draw-host svg[data-oo-icon="square"]').evaluate(
      (svg) => getComputedStyle(svg).fill,
    )).toBe('none');

    const host = await page.locator('#draw-host').boundingBox();
    expect(host).not.toBeNull();
    await page.mouse.click(host!.x + host!.width / 2, host!.y + host!.height / 2);
    await page.keyboard.press('Control+f');

    await expect(page.locator('#draw-host .layer-ui__search')).toBeVisible();
    await expect(page.locator('#draw-host .sidebar-tab-trigger[aria-controls$="-content-library"]')).toBeVisible();
    await expectNoPageHorizontalOverflow(page);

    const colors = await page.locator('#draw-host .layer-ui__search-header .ExcTextField__input').evaluate((input) => {
      const probe = document.createElement('div');
      probe.style.background = 'var(--surface-color)';
      document.body.appendChild(probe);
      const expectedBackground = getComputedStyle(probe).backgroundColor;
      probe.remove();
      const style = getComputedStyle(input);
      return {
        background: style.backgroundColor,
        borderStyle: style.borderStyle,
        expectedBackground,
      };
    });

    expect(colors.background).toBe(colors.expectedBackground);
    expect(colors.borderStyle).toBe('solid');
  });

  test('canvas custom colors use a wheel picker and shapes can be stored locally', async ({ page }) => {
    await page.setViewportSize({ width: 1628, height: 920 });
    await page.goto('/tools/canvas#draw');
    await expect(page.locator('#draw-host .excalidraw')).toBeVisible({ timeout: 15_000 });
    await drawRectangle(page);

    await page.locator('#draw-host .properties-trigger[aria-label="Stroke"]').click();
    const trigger = page.locator('#draw-host .oo-color-wheel-trigger');
    await expect(trigger).toBeVisible();
    await expect(page.locator('#draw-host .oo-color-wheel-trigger svg')).toHaveCount(0);
    await expect(page.locator('#draw-host input[type="color"]')).toHaveCount(0);
    await trigger.click();
    const wheel = page.locator('.oo-wheel-popover');
    await expect(wheel).toBeVisible();
    const hex = wheel.locator('.oo-wheel-hex');
    await hex.evaluate((input: HTMLInputElement) => {
      input.value = '#123456';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await expect(page.locator('#draw-host .color-picker-input[aria-label="Stroke"]')).toHaveValue('123456');
    await expect(page.locator('#draw-host .properties-trigger[aria-label="Stroke"]')).toHaveAttribute(
      'style',
      /#123456/,
    );

    await page.keyboard.press('Escape');
    await page.locator('#draw-host input[aria-label="Library"]').click({ force: true });
    const library = page.locator('#draw-host .layer-ui__library');
    await expect(library).toBeVisible();
    await expect(library).not.toContainText(/Excalidraw Library|Browse libraries|public repository/i);
    await expect(library.locator('a[href*="libraries.excalidraw.com"]')).toHaveCount(0);

    const addToLibrary = library.locator('.library-unit__adder');
    await expect(addToLibrary).toBeVisible();
    await addToLibrary.click({ force: true });
    await expect(addToLibrary).toHaveCount(0);
    await expect(library.locator('.library-unit__dragger')).toHaveCount(1);
  });
});
