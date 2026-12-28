import { test, expect, Locator, Page } from '@playwright/test';
import { existsSync } from 'node:fs';
import { openRealPdf } from './real-pdf-util';
import { privatePdf, clickZoom, selectableTypeState, rotatePage, MISSING_PRIVATE_PDF, privateText } from './util';

const PLAN_PDF = privatePdf('cad-plan');

async function sourceTextBox(page: Page, needle: string) {
  await expect.poll(() => page.locator('.oo-pdf-textbox').evaluateAll((nodes, text) => (
    nodes.some(node => ((node as HTMLElement).dataset.sourceText || '').includes(String(text)))
  ), needle), { timeout: 30_000 }).toBe(true);
  const sourceId = await page.locator('.oo-pdf-textbox').evaluateAll((nodes, text) => (
    (nodes.find(node => ((node as HTMLElement).dataset.sourceText || '').includes(String(text))) as HTMLElement | undefined)
      ?.dataset.sourceId || ''
  ), needle);
  return page.locator(`.oo-pdf-textbox[data-source-id="${sourceId.replace(/"/g, '\\"')}"]`).first();
}

async function surfaceHealth(page: Page) {
  return page.evaluate(() => {
    const viewport = document.querySelector<HTMLElement>('.oo-pdf-viewport');
    const surface = document.querySelector<HTMLElement>('.oo-pdf-page-surface');
    const base = surface?.querySelector<HTMLCanvasElement>('.oo-pdf-page-canvas');
    if (!viewport || !surface || !base) return null;
    const view = viewport.getBoundingClientRect();
    const pageRect = surface.getBoundingClientRect();
    const visibleReadyTiles = [...surface.querySelectorAll<HTMLCanvasElement>('.oo-pdf-page-tile.is-ready')]
      .filter(tile => {
        const rect = tile.getBoundingClientRect();
        return rect.right > Math.max(view.left, pageRect.left) &&
          rect.left < Math.min(view.right, pageRect.right) &&
          rect.bottom > Math.max(view.top, pageRect.top) &&
          rect.top < Math.min(view.bottom, pageRect.bottom);
      });
    const style = getComputedStyle(surface);
    return {
      innerLeft: surface.scrollLeft,
      innerTop: surface.scrollTop,
      innerWidthOverflow: surface.scrollWidth - surface.clientWidth,
      innerHeightOverflow: surface.scrollHeight - surface.clientHeight,
      overflowX: style.overflowX,
      overflowY: style.overflowY,
      tileCovered: base.dataset.tileCovered,
      visibleReadyTiles: visibleReadyTiles.length,
      basePixels: base.width * base.height,
    };
  });
}

async function expectHealthySurface(page: Page) {
  await expect.poll(async () => {
    const health = await surfaceHealth(page);
    return Boolean(health &&
      health.innerLeft === 0 &&
      health.innerTop === 0 &&
      health.innerWidthOverflow <= 1 &&
      health.innerHeightOverflow <= 1 &&
      health.overflowX === 'clip' &&
      health.overflowY === 'clip' &&
      health.tileCovered === 'true' &&
      health.visibleReadyTiles > 0 &&
      health.basePixels > 0);
  }, { timeout: 30_000 }).toBe(true);
  expect(await surfaceHealth(page)).toMatchObject({
    innerLeft: 0,
    innerTop: 0,
    overflowX: 'clip',
    overflowY: 'clip',
    tileCovered: 'true',
  });
}

async function expectActiveSearchHit(page: Page) {
  const hit = page.locator('.oo-pdf-search-hit.is-active');
  await expect(hit).toHaveCount(1, { timeout: 30_000 });
  await expect(hit).toBeInViewport();
}

async function focusWithoutInnerScroll(target: Locator, page: Page) {
  await target.focus();
  await expect(target).toBeFocused();
  await expectHealthySurface(page);
}

test('keeps the original ultrawide plan visible through focus, find, zoom, and rotation', async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  test.skip(!existsSync(PLAN_PDF), MISSING_PRIVATE_PDF);
  await openRealPdf(page, PLAN_PDF);

  await expect(await selectableTypeState(page, 'Paths')).toBe(true);
  await expect.poll(() => page.locator('.oo-pdf-native-object[data-object-type="path"]').count(), {
    timeout: 30_000,
  }).toBeGreaterThan(0);
  await expect.poll(() => page.locator('.oo-pdf-native-object[data-object-type="path"][data-path-editable="true"]').count(), {
    timeout: 30_000,
  }).toBeGreaterThan(0);
  await expectHealthySurface(page);

  await focusWithoutInnerScroll(await sourceTextBox(page, privateText('cad-plan', 'company')), page);

  await page.getByRole('button', { name: 'Find in PDF', exact: true }).click();
  const search = page.getByPlaceholder('Find in PDF', { exact: true });
  await search.fill('Hauptsitz');
  await expect(page.locator('.oo-pdf-search-count')).toHaveText(/^[1-9]\d*\/\d+\+?$/u, { timeout: 30_000 });
  await expectActiveSearchHit(page);
  await expectHealthySurface(page);
  const searchScreenshot = testInfo.outputPath('original-plan-search-visible.png');
  await page.screenshot({ path: searchScreenshot, fullPage: false });
  await testInfo.attach('original-plan-search-visible', { path: searchScreenshot, contentType: 'image/png' });

  await clickZoom(page, 'in');
  await expectActiveSearchHit(page);
  await expectHealthySurface(page);
  await clickZoom(page, 'out');
  await expectActiveSearchHit(page);
  await expectHealthySurface(page);

  const beforeRotation = await page.locator('.oo-pdf-page-surface').evaluate(node => ({
    width: node.clientWidth,
    height: node.clientHeight,
  }));
  await rotatePage(page, 'right');
  await expect.poll(() => page.evaluate(() =>
    (window as any).__fernworkLastPdfRotationNormalize?.pages?.[0]?.rotation ?? -1,
  ), { timeout: 60_000 }).toBe(90);
  await expect.poll(() => page.locator('.oo-pdf-page-surface').evaluate(node => ({
    width: node.clientWidth,
    height: node.clientHeight,
  })), { timeout: 30_000 }).toEqual({ width: beforeRotation.height, height: beforeRotation.width });
  await expectActiveSearchHit(page);
  await expectHealthySurface(page);
  await focusWithoutInnerScroll(await sourceTextBox(page, 'Hauptsitz'), page);
});
