import { expect, test, type Page } from '@playwright/test';
import { resetAppState } from './util';

// Calc Paper: calculator and grapher side by side (≥1024 px) with a draggable divider.

async function graphBounds(page: Page) {
  return page.locator('#graph-board').evaluate((board) => (
    (board.dataset.boundingBox || '').split(',').map(Number)
  ));
}

async function svgWidth(page: Page) {
  return page.locator('#graph-board svg').first().evaluate((svg) => Number(svg.getAttribute('width')));
}

async function countResizes(page: Page) {
  await page.evaluate(() => {
    const proto = (window as any).JXG.Board.prototype;
    const original = proto.resizeContainer;
    (window as any).__resizeCalls = 0;
    proto.resizeContainer = function (...args: unknown[]) {
      (window as any).__resizeCalls += 1;
      return original.apply(this, args);
    };
  });
}

/** Scale (px per unit), screen position of the origin, CSS scale and coverage of the visible board. */
async function boardGeometry(page: Page) {
  return page.evaluate(() => {
    const JXG = (window as any).JXG;
    const board: any = Object.values(JXG.boards)[0];
    const el = document.getElementById('graph-board') as HTMLElement;
    const wrap = document.querySelector('.graph-board-wrap') as HTMLElement;
    const rect = el.getBoundingClientRect();
    const wrapRect = wrap.getBoundingClientRect();
    const transform = getComputedStyle(el).transform;
    const matrix = transform === 'none' ? [1, 0, 0, 1] : transform.slice(7, -1).split(',').map(Number);
    return {
      unitX: board.unitX,
      unitY: board.unitY,
      originX: rect.left + board.origin.scrCoords[1],
      originY: rect.top + board.origin.scrCoords[2],
      cssScaleX: matrix[0],
      cssScaleY: matrix[3],
      coversWrap: rect.left <= wrapRect.left + 0.5 && rect.right >= wrapRect.right - 0.5 && rect.top <= wrapRect.top + 0.5 && rect.bottom >= wrapRect.bottom - 0.5,
      wrapWidth: wrap.clientWidth,
      bounds: board.getBoundingBox() as number[],
    };
  });
}

/** Start from empty storage once; later reloads in the test keep what the page saved. */
async function openPaper(page: Page, hash = '#calculate') {
  await page.goto(`/tools/calculator${hash}`);
  await page.evaluate(() => {
    localStorage.clear();
    sessionStorage.clear();
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
  });
  await page.reload();
  await expect(page.locator('#calc-status')).toHaveText('Ready');
  await expect(page.locator('#graph-board svg')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('#graph-status')).toContainText('plotted');
}

test.describe('Calc Paper workbench', () => {
  test('shows the calculator and the graph side by side on wide screens', async ({ page }) => {
    await openPaper(page);
    const calc = await page.locator('#tab-calculate').boundingBox();
    const graph = await page.locator('#tab-graph').boundingBox();
    expect(calc && graph).toBeTruthy();
    expect((calc?.x || 0) + (calc?.width || 0)).toBeLessThanOrEqual((graph?.x || 0) + 1);
    expect(Math.abs((calc?.y || 0) - (graph?.y || 0))).toBeLessThan(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);

    // The graph pane can be closed and reopened; the choice is remembered.
    await page.locator('#calc-graph-toggle').click();
    await expect(page.locator('#tab-graph')).toBeHidden();
    await expect(page.locator('#calc-graph-toggle')).toHaveAttribute('aria-pressed', 'false');
    await page.reload();
    await expect(page.locator('#tab-graph')).toBeHidden();
    // Opening the Grapher sub-tool brings the pane back.
    await page.evaluate(() => { location.hash = 'graph'; });
    await expect(page.locator('#tab-graph')).toBeVisible();
    await expect(page.locator('#calc-graph-toggle')).toHaveAttribute('aria-pressed', 'true');
    // Closing it while on #graph makes Calculate the current sub-tool again.
    await page.locator('#calc-graph-toggle').click();
    await expect(page).toHaveURL(/#calculate$/);
  });

  test('the keypad panel is optional on wide screens and remembered', async ({ page }) => {
    await openPaper(page);
    await expect(page.locator('#calc-keypad')).toBeHidden();
    await page.locator('#calc-keypad-toggle').click();
    await expect(page.locator('#calc-keypad')).toBeVisible();
    await expect(page.locator('#calc-scientific-grid .calc-scientific-key')).toHaveCount(22);
    await expect(page.locator('#calc-memory-controls [data-action]')).toHaveCount(4);
    await page.reload();
    await expect(page.locator('#calc-keypad')).toBeVisible();
    await expect(page.locator('#calc-keypad-toggle')).toHaveAttribute('aria-pressed', 'true');
  });

  test('G1: dragging the divider neither re-renders nor distorts the graph', async ({ page }) => {
    await openPaper(page);
    await countResizes(page);
    const before = await boardGeometry(page);
    const divider = page.locator('#calc-divider');
    const box = await divider.boundingBox();
    if (!box) throw new Error('divider not visible');
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + box.width / 2, y);
    await page.mouse.down();
    // One render into an oversized buffer when the drag starts …
    await expect.poll(() => page.evaluate(() => (window as any).__resizeCalls)).toBe(1);
    for (let step = 1; step <= 12; step++) {
      await page.mouse.move(box.x + box.width / 2 - step * 20, y);
      await page.waitForTimeout(30);
      if (step % 4 === 0) {
        // … and while the pane grows: same scale on both axes (no stretching), the origin stays where it was,
        // the buffer covers the whole pane (real graph content revealed) and nothing re-renders.
        const during = await boardGeometry(page);
        expect(during.cssScaleX).toBe(1);
        expect(during.cssScaleY).toBe(1);
        expect(during.unitX).toBeCloseTo(before.unitX, 6);
        expect(during.unitY).toBeCloseTo(before.unitY, 6);
        expect(Math.abs(during.originX - before.originX)).toBeLessThanOrEqual(1);
        expect(Math.abs(during.originY - before.originY)).toBeLessThanOrEqual(1);
        expect(during.coversWrap).toBe(true);
      }
    }
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => (window as any).__resizeCalls)).toBe(1);
    await expect(page.locator('#graph-board svg')).toBeVisible();

    await page.mouse.up();
    await expect.poll(() => page.evaluate(() => (window as any).__resizeCalls)).toBe(2);
    const wrapWidth = await page.locator('.graph-board-wrap').evaluate((wrap) => wrap.clientWidth);
    await expect.poll(() => svgWidth(page)).toBe(wrapWidth);
    expect(wrapWidth).toBeGreaterThan(before.wrapWidth + 100);
    // Settled render: same scale and origin position, the wider pane simply shows more of the x range.
    const after = await boardGeometry(page);
    expect(after.unitX).toBeCloseTo(before.unitX, 6);
    expect(after.unitY).toBeCloseTo(before.unitY, 6);
    expect(Math.abs(after.originX - before.originX)).toBeLessThanOrEqual(1);
    const [left, , right] = await graphBounds(page);
    expect(right - left).toBeGreaterThan(before.bounds[2] - before.bounds[0]);
    await page.waitForTimeout(400);
    expect(await page.evaluate(() => (window as any).__resizeCalls)).toBe(2);

    // The split is keyboard-operable and remembered.
    const ratio = Number(await divider.getAttribute('aria-valuenow'));
    await divider.focus();
    await page.keyboard.press('ArrowRight');
    await expect(divider).toHaveAttribute('aria-valuenow', String(ratio + 2));
    await page.reload();
    await expect(page.locator('#calc-divider')).toHaveAttribute('aria-valuenow', String(ratio + 2));
  });

  test('G1: a continuous resize renders twice at most and never distorts the graph', async ({ page }) => {
    await openPaper(page);
    await countResizes(page);
    const before = await boardGeometry(page);
    // Shrink the workbench a little on every animation frame (like a window or panel resize).
    const during = await page.evaluate(async () => {
      const paper = document.getElementById('calc-paper') as HTMLElement;
      const start = paper.getBoundingClientRect().width;
      let maxGap = 0;
      let previous = performance.now();
      for (let frame = 1; frame <= 24; frame++) {
        await new Promise(requestAnimationFrame);
        const now = performance.now();
        maxGap = Math.max(maxGap, now - previous);
        previous = now;
        paper.style.width = `${start - frame * 8}px`;
      }
      await new Promise(requestAnimationFrame);
      const board = document.getElementById('graph-board') as HTMLElement;
      const transform = getComputedStyle(board).transform;
      const matrix = transform === 'none' ? [1, 0, 0, 1] : transform.slice(7, -1).split(',').map(Number);
      return { calls: (window as any).__resizeCalls, scaleX: matrix[0], scaleY: matrix[3], maxGap };
    });
    // One buffer render when the resize starts. (Only on a machine so busy that a frame takes longer than the
    // 120 ms settle time may it settle in between — still far from one render per frame.)
    if (during.maxGap < 100) expect(during.calls).toBeLessThanOrEqual(1);
    else expect(during.calls).toBeLessThan(12);
    expect(during.scaleX).toBe(1);
    expect(during.scaleY).toBe(1);
    await expect.poll(() => page.evaluate(() => (window as any).__resizeCalls)).toBe(during.calls + 1);
    await page.waitForTimeout(400);
    expect(await page.evaluate(() => (window as any).__resizeCalls)).toBe(during.calls + 1);
    const wrapWidth = await page.locator('.graph-board-wrap').evaluate((wrap) => wrap.clientWidth);
    await expect.poll(() => svgWidth(page)).toBe(wrapWidth);
    const after = await boardGeometry(page);
    expect(after.unitX).toBeCloseTo(before.unitX, 6);
    expect(after.unitY).toBeCloseTo(before.unitY, 6);

    // A real window resize ends with the board matching its pane as well.
    await page.setViewportSize({ width: 1280, height: 900 });
    await expect.poll(async () => (await svgWidth(page)) === await page.locator('.graph-board-wrap').evaluate((wrap) => wrap.clientWidth)).toBe(true);
  });

  test('editing a function keeps the zoomed or panned view until Fit is pressed', async ({ page }) => {
    await openPaper(page, '#graph');
    const fitted = await graphBounds(page);
    await page.locator('#graph-zoom-in').click();
    const zoomed = await graphBounds(page);
    expect(zoomed).not.toEqual(fitted);

    const firstFunction = page.locator('#graph-functions input').first();
    await firstFunction.fill('1000 + sin(x)');
    await expect(page.locator('#graph-status')).toContainText('plotted');
    await page.waitForTimeout(500);
    expect(await graphBounds(page)).toEqual(zoomed);

    // Fit frames the curves again, and from then on edits follow the curves.
    await page.locator('#graph-fit').click();
    await expect.poll(async () => (await graphBounds(page))[1]).toBeGreaterThan(1000);
    await firstFunction.fill('sin(x)');
    await expect.poll(async () => (await graphBounds(page))[1]).toBeLessThan(100);

    // Dragging the board also counts as choosing a view.
    const board = await page.locator('#graph-board').boundingBox();
    if (!board) throw new Error('board not visible');
    await page.mouse.move(board.x + board.width / 2, board.y + board.height / 2);
    await page.mouse.down();
    await page.mouse.move(board.x + board.width / 2 + 120, board.y + board.height / 2 + 40, { steps: 6 });
    await page.mouse.up();
    const panned = await graphBounds(page);
    await firstFunction.fill('500 + x');
    await page.locator('#graph-plot').click();
    await page.waitForTimeout(450);
    expect(await graphBounds(page)).toEqual(panned);
  });

  test('a function can be hidden and shown again from its colour swatch', async ({ page }) => {
    await openPaper(page, '#graph');
    await expect(page.locator('#graph-status')).toHaveText('2 functions plotted');
    const swatch = page.locator('[data-graph-index="1"] [data-toggle-visible]');
    await expect(swatch).toHaveAttribute('aria-pressed', 'true');
    await swatch.click();
    await expect(page.locator('#graph-status')).toHaveText('1 function plotted');
    await expect(page.locator('[data-graph-index="1"] [data-toggle-visible]')).toHaveAttribute('aria-pressed', 'false');
    await page.reload();
    await expect(page.locator('#graph-status')).toHaveText('1 function plotted');
    await page.locator('[data-graph-index="1"] [data-toggle-visible]').click();
    await expect(page.locator('#graph-status')).toHaveText('2 functions plotted');
  });

  test('Plot in graph sends the expression to the open graph pane', async ({ page }) => {
    await openPaper(page);
    await page.locator('#calc-query').fill('x^3 - 2');
    await page.locator('#calc-to-graph').click();
    await expect(page).toHaveURL(/#graph$/);
    await expect(page.locator('#graph-functions input').first()).toHaveValue('x^3 - 2');
    await expect(page.locator('#graph-status')).toContainText('plotted');
  });

  test('the Simplified row only shows a genuinely different, readable form', async ({ page }) => {
    await openPaper(page);
    const query = page.locator('#calc-query');
    await query.fill('sin(pi/6)');
    await query.press('Enter');
    await expect(page.locator('#calc-results .calc-result-value').first()).toHaveText('0.5');
    await expect(page.locator('#calc-results')).not.toContainText('Simplified');
    await expect(page.locator('#calc-results')).not.toContainText('6666666666666666');
  });

  test.describe('in dark mode', () => {
    test.use({ colorScheme: 'dark' });
    test('axis numbers use the readable chart label colour', async ({ page }) => {
      await page.addInitScript(() => { try { localStorage.setItem('oo-theme', 'dark'); } catch {} });
      await openPaper(page, '#graph');
      const fill = await page.locator('#graph-board text').first().evaluate((text) => getComputedStyle(text).fill);
      expect(fill).toBe('rgb(180, 180, 187)');
    });
  });
});

test.describe('Calc Paper on narrow screens', () => {
  test('shows one pane at a time and switches with the sub-tool chips', async ({ page }) => {
    await resetAppState(page);
    await page.setViewportSize({ width: 820, height: 1000 });
    await page.goto('/tools/calculator#calculate');
    await expect(page.locator('#calc-status')).toHaveText('Ready');
    await expect(page.locator('#tab-graph')).toBeHidden();
    await expect(page.locator('#calc-keypad')).toBeVisible();
    await expect(page.locator('#calc-graph-toggle')).toBeHidden();
    await page.locator('.fw-subchips a[data-leaf="grapher"]').click();
    await expect(page).toHaveURL(/#graph$/);
    await expect(page.locator('#tab-calculate')).toBeHidden();
    await expect(page.locator('#graph-board svg')).toBeVisible({ timeout: 15_000 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  });
});

test.describe('Calc Paper review fixes', () => {
  test.describe('on a touch phone', () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    test('graph zoom, Fit and Reset are 44 px touch targets', async ({ page }) => {
      await openPaper(page, '#graph');
      for (const id of ['#graph-zoom-out', '#graph-zoom-in', '#graph-fit', '#graph-reset']) {
        const box = await page.locator(id).boundingBox();
        expect(box?.width, id).toBeGreaterThanOrEqual(44);
        expect(box?.height, id).toBeGreaterThanOrEqual(44);
      }
    });
  });

  test('the decimal-comma hint wraps instead of being clipped at 320 px', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 844 });
    await page.goto('/tools/calculator#calculate');
    await page.evaluate(() => { localStorage.clear(); localStorage.setItem('oo-cookie-dismissed-v1', '1'); });
    await page.reload();
    await expect(page.locator('#calc-status')).toHaveText('Ready');
    await page.locator('[data-decimal-separator=","]').click();
    const status = page.locator('#calc-status');
    await expect(status).toHaveText('Decimal comma: 1,5 (1.000 = one thousand)');
    const fits = await status.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      const entry = (el.closest('.cp-entry') as HTMLElement).getBoundingClientRect();
      return rect.left >= entry.left && rect.right <= entry.right && el.scrollWidth <= el.clientWidth + 1;
    });
    expect(fits).toBe(true);
  });

  test('a narrow calculator pane keeps every keypad label readable', async ({ page }) => {
    await openPaper(page);
    await page.locator('#calc-keypad-toggle').click();
    await page.locator('#calc-divider').focus();
    await page.keyboard.press('Home');
    await expect(page.locator('#calc-divider')).toHaveAttribute('aria-valuenow', '28');
    await page.waitForTimeout(300);
    const problems = await page.locator('#calc-pad').evaluate((pad) => [...pad.querySelectorAll('button.calc-key, button.calc-scientific-key, button.calc-memory-key')]
      .filter((key) => key.scrollWidth > key.clientWidth + 1 || key.getBoundingClientRect().width < 36)
      .map((key) => `${key.textContent?.trim()} ${Math.round(key.getBoundingClientRect().width)}px`));
    expect(problems).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  });
});
