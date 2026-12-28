import { expect, test, type Page } from '@playwright/test';

test.describe('Calculator and angle conversion', () => {
  test('converts structured DMS angles to decimal degrees', async ({ page }) => {
    await page.goto('/tools/unit-converter#angle');
    await page.locator('#from-unit-angle').selectOption('dms');
    await page.locator('#to-unit-angle').selectOption('deg');

    const dms = page.locator('.converter-composite[data-side="from"][data-kind="dms"]');
    await dms.locator('[data-part="deg"]').fill('12');
    await dms.locator('[data-part="min"]').fill('34');
    await dms.locator('[data-part="sec"]').fill('56.7');

    await expect(page.locator('#from-unit-angle')).toHaveValue('dms');
    await expect(page.locator('#from-value-angle')).toHaveValue(`12° 34' 56.7"`);
    await expect(page.locator('#to-value-angle')).toHaveValue('12.58241667');

    await dms.locator('[data-part="min"]').fill('61');
    await dms.locator('[data-part="sec"]').fill('99');
    await dms.locator('[data-part="sec"]').blur();
    await expect(dms.locator('[data-part="min"]')).toHaveValue('59');
    await expect(dms.locator('[data-part="sec"]')).toHaveValue('59.999');
  });

  test('evaluates expressions and renders a separate touch-friendly graph page', async ({ page }) => {
    await page.goto('/tools/calculator#calculate');
    await page.locator('#calc-query').fill('sqrt(3^2 + 4^2)');
    await page.locator('#calc-evaluate').click();
    await expect(page.locator('#calc-results')).toContainText('5');

    await page.locator('#calc-query').fill('2 × 3 + 4²');
    await page.locator('#calc-evaluate').click();
    await expect(page.locator('#calc-results')).toContainText('22');

    await page.locator('#calc-query').fill('26x3');
    await page.locator('#calc-evaluate').click();
    await expect(page.locator('#calc-results')).toContainText('78');

    await page.locator('#calc-query').fill('');
    // Calc Paper: the keypad panel is switched on from the frame bar on wide screens.
    await page.locator('#calc-keypad-toggle').click();
    for (const key of ['2', '6', ' × ', '3']) {
      await page.locator(`#calc-keypad [data-insert="${key}"]`).click();
    }
    await expect(page.locator('#calc-query')).toHaveValue('26 × 3');
    await page.locator('#calc-evaluate').click();
    await expect(page.locator('#calc-results')).toContainText('78');

    await page.locator('#calc-query').fill('sin(x)');
    await page.locator('#calc-to-graph').click();
    await expect(page).toHaveURL(/#graph$/);
    await expect(page.locator('#graph-board.jxgbox')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('#graph-board svg')).toBeVisible();
    await expect(page.locator('#graph-functions input').first()).toHaveValue('sin(x)');
    await expect(page.locator('#graph-zoom-out')).toBeVisible();
    await expect(page.locator('#graph-fit')).toBeVisible();
    await expect(page.locator('#graph-zoom-in')).toBeVisible();

    const firstFunction = page.locator('#graph-functions input').first();
    await firstFunction.fill('1+27x²+3x');
    await page.locator('#graph-plot').click();
    await expect(page.locator('[data-graph-error]').first()).toBeHidden();

    await firstFunction.fill('1+');
    await page.locator('#graph-plot').click();
    await expect(page.locator('[data-graph-error]').first()).toBeVisible();
    await expect(page.locator('#graph-status')).toContainText('need attention');

    await firstFunction.fill('1+27x²+3x');
    await page.locator('#graph-plot').click();
    await expect(page.locator('[data-graph-error]').first()).toBeHidden();

    const beforeZoom = await graphBounds(page);
    await page.locator('#graph-zoom-in').click();
    await expect.poll(() => graphBounds(page)).not.toEqual(beforeZoom);
    await page.locator('#graph-fit').click();

    await page.locator('#graph-functions input').nth(1).fill('');
    await firstFunction.fill('1000 + sin(x)');
    await expect.poll(async () => {
      const [, yMax, , yMin] = await graphBounds(page);
      return yMin > 900 && yMax > 1000;
    }).toBe(true);

    await page.setViewportSize({ width: 760, height: 844 });
    await expect.poll(() => graphWidthDelta(page)).toBeLessThanOrEqual(1);
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect.poll(() => graphWidthDelta(page)).toBeLessThanOrEqual(1);

    await page.setViewportSize({ width: 390, height: 844 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
    await expect(page.locator('#graph-board')).toHaveCSS('touch-action', 'none');
  });

  test('manual graph plot does not let the input debounce reset a later zoom', async ({ page }) => {
    await page.goto('/tools/calculator#graph');
    await expect(page.locator('#graph-board svg')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('#graph-status')).toContainText('plotted');

    await page.clock.install();
    const graphClockNow = await page.evaluate(() => Date.now());
    await page.clock.pauseAt(graphClockNow + 60_000);

    const initialBounds = await graphBounds(page);
    await page.locator('#graph-functions input').first().fill('1+27x²+3x');
    await page.locator('#graph-plot').evaluate((button: HTMLButtonElement) => button.click());
    await expect.poll(() => graphBounds(page)).not.toEqual(initialBounds);

    const beforeZoom = await graphBounds(page);
    await page.locator('#graph-zoom-in').evaluate((button: HTMLButtonElement) => button.click());
    await expect.poll(() => graphBounds(page)).not.toEqual(beforeZoom);
    const zoomedBounds = await graphBounds(page);

    await page.clock.runFor(400);
    await expect.poll(() => graphBounds(page)).toEqual(zoomedBounds);
  });
});

async function graphBounds(page: Page) {
  return page.locator('#graph-board').evaluate((board) => (
    (board.dataset.boundingBox || '').split(',').map(Number)
  ));
}

async function graphWidthDelta(page: Page) {
  return page.evaluate(() => {
    const wrap = document.querySelector('.graph-board-wrap');
    const board = document.querySelector('#graph-board');
    if (!(wrap instanceof HTMLElement) || !(board instanceof HTMLElement)) return Number.POSITIVE_INFINITY;
    return Math.abs(wrap.clientWidth - board.clientWidth);
  });
}
