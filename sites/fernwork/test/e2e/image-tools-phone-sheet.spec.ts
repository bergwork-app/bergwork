import { expect, test, type Browser, type Page } from '@playwright/test';
import { closeImagePanel, filmstrip, imagePanel, openImageMode, type ImageMode } from './image-tools-ui';
import { imageRect, openImage, settledView, touchDrag, touchSession } from './image-tools-touch';

// Phone layout (owner report 2026-10-16, modelled on PDF Tools): the tool panel is a bottom sheet that floats
// over the stage, the filmstrip dock gives way while it is open, and the image stays large, fully visible
// above the sheet and interactive. The sheet collapses to its header (peek) and expands to full height.

const MODES: ImageMode[] = ['Edit', 'Markup', 'Resize', 'Compress', 'Inspect', 'Export'];
const VIEWPORTS = [
  { name: 'iPhone 13', viewport: { width: 390, height: 664 }, minShare: 0.2 },
  { name: 'small phone', viewport: { width: 320, height: 640 }, minShare: 0.18 },
];
const W = 2400;
const H = 1600;

async function phonePage(browser: Browser, viewport: { width: number; height: number }) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  return { context, page };
}

async function box(page: Page, selector: string) {
  return (await page.locator(selector).boundingBox())!;
}

test.describe('Image Tools phone sheet', () => {
  for (const { name, viewport, minShare } of VIEWPORTS) {
    test(`${name}: every function leaves the image large and uncovered above the sheet`, async ({ browser }) => {
      const { context, page } = await phonePage(browser, viewport);
      await openImage(page, W, H);
      const closed = await imageRect(page, W, H);
      for (const mode of MODES) {
        const panel = await openImageMode(page, mode);
        await expect(panel).toBeVisible();
        // The dock gives way while a function is open.
        await expect(page.locator('.oo-img-dock')).toBeHidden();
        await settledView(page);
        const image = await imageRect(page, W, H);
        const sheet = await box(page, '.oo-img-inspector');
        const frame = await box(page, '.oo-img-framebar');
        expect(image.y, `${mode}: image below the frame bar`).toBeGreaterThanOrEqual(frame.y + frame.height - 1);
        expect(image.y + image.h, `${mode}: image above the sheet`).toBeLessThanOrEqual(sheet.y + 1);
        expect(image.x).toBeGreaterThanOrEqual(-1);
        expect(image.x + image.w).toBeLessThanOrEqual(viewport.width + 1);
        const share = (image.w * image.h) / (viewport.width * viewport.height);
        expect(share, `${mode}: image share of the screen`).toBeGreaterThanOrEqual(minShare);
        expect(image.w, `${mode}: image keeps most of its closed-panel width`).toBeGreaterThanOrEqual(closed.w * 0.75);
        // The zoom pill gives way too (pinch and double-tap still zoom); it comes back on a collapsed sheet.
        await expect(page.locator('.oo-img-zoom')).toBeHidden();
        expect(sheet.height, `${mode}: half sheet`).toBeLessThanOrEqual(viewport.height * 0.45);
      }
      await closeImagePanel(page);
      await expect(filmstrip(page)).toBeVisible();
      await expect(page.getByRole('button', { name: 'Download current image' })).toBeVisible();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(1);
      await context.close();
    });
  }

  test('the sheet collapses to its header and expands again; a fitted image follows', async ({ browser }) => {
    const { context, page } = await phonePage(browser, { width: 390, height: 664 });
    await openImage(page, W, H);
    const panel = await openImageMode(page, 'Edit');
    const half = await box(page, '.oo-img-inspector');
    const halfView = await settledView(page);

    await panel.getByRole('button', { name: 'Collapse panel' }).click();
    await expect(panel.getByRole('heading', { name: 'Edit', exact: true })).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Rotate left' })).toBeHidden();
    const peek = await box(page, '.oo-img-inspector');
    expect(peek.height).toBeLessThanOrEqual(64);
    const peekView = await settledView(page);
    expect(peekView.scale).toBeGreaterThanOrEqual(halfView.scale);
    const image = await imageRect(page, W, H);
    expect(image.y + image.h).toBeLessThanOrEqual(peek.y + 1);
    const zoom = await box(page, '.oo-img-zoom');
    expect(zoom.y + zoom.height, 'zoom control above the collapsed sheet').toBeLessThanOrEqual(peek.y + 1);

    // Tapping the active tab of a collapsed sheet opens it again instead of closing it.
    await page.getByRole('tablist', { name: 'Image tools' }).getByRole('tab', { name: 'Edit', exact: true }).click();
    await expect(panel.getByRole('button', { name: 'Rotate left' })).toBeVisible();
    expect((await box(page, '.oo-img-inspector')).height).toBeCloseTo(half.height, -1);

    await panel.getByRole('button', { name: 'Show all options' }).click();
    const full = await box(page, '.oo-img-inspector');
    expect(full.height).toBeGreaterThan(half.height + 100);
    // The full sheet does not shrink the image to a stripe behind it.
    expect((await settledView(page)).scale).toBeCloseTo(halfView.scale, 5);
    await panel.getByRole('button', { name: 'Show less' }).click();
    expect((await box(page, '.oo-img-inspector')).height).toBeCloseTo(half.height, -1);
    await context.close();
  });

  test('cropping collapses the sheet; Apply crop sits in its header', async ({ browser }) => {
    const { context, page } = await phonePage(browser, { width: 390, height: 664 });
    await openImage(page, 1500, 2000, 'portrait.png');
    const panel = await openImageMode(page, 'Edit');
    const half = await settledView(page);
    await panel.getByRole('button', { name: 'Crop', exact: true }).click();
    await expect(page.locator('.oo-img-canvas')).toHaveClass(/tool-crop/);
    const sheet = await box(page, '.oo-img-inspector');
    expect(sheet.height).toBeLessThanOrEqual(64);
    const cropView = await settledView(page);
    expect(cropView.scale, 'portrait photo grows when the sheet collapses').toBeGreaterThan(half.scale * 1.5);
    const apply = panel.getByRole('button', { name: 'Apply crop' });
    await expect(apply).toBeVisible();
    const applyBox = (await apply.boundingBox())!;
    expect(applyBox.height).toBeGreaterThanOrEqual(44);
    await apply.click();
    await expect(page.locator('.oo-img-file-meta')).toContainText('1200×1600');
    await context.close();
  });

  test('swiping the sheet header collapses and expands it', async ({ browser }) => {
    const { context, page } = await phonePage(browser, { width: 390, height: 664 });
    await openImage(page, W, H);
    const panel = await openImageMode(page, 'Markup');
    const client = await touchSession(page);
    const head = await box(page, '.oo-img-inspector-head');
    await touchDrag(client, { x: head.x + 120, y: head.y + 20 }, { x: head.x + 120, y: head.y + 140 });
    await expect(panel.getByRole('group', { name: 'Markup tools' })).toBeHidden();
    const peekHead = await box(page, '.oo-img-inspector-head');
    await touchDrag(client, { x: peekHead.x + 120, y: peekHead.y + 20 }, { x: peekHead.x + 120, y: peekHead.y - 120 });
    await expect(panel.getByRole('group', { name: 'Markup tools' })).toBeVisible();
    await expect(imagePanel(page)).toBeVisible();
    await context.close();
  });

  test('a phone turned sideways keeps a usable stage: the dock gives way to an open panel', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 844, height: 390 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    const page = await context.newPage();
    await openImage(page, W, H);
    await expect(page.getByRole('button', { name: 'Download current image' })).toBeVisible();
    const panel = await openImageMode(page, 'Export');
    await expect(page.locator('.oo-img-dock')).toBeHidden();
    await expect(panel.getByRole('button', { name: 'Download active' })).toBeInViewport();
    await settledView(page);
    const stage = await box(page, '.oo-img-stage');
    expect(stage.height).toBeGreaterThanOrEqual(260);
    const image = await imageRect(page, W, H);
    expect(image.y + image.h).toBeLessThanOrEqual(stage.y + stage.height + 1);
    await closeImagePanel(page);
    await expect(page.getByRole('button', { name: 'Download current image' })).toBeVisible();
    await context.close();
  });

  test('tablet keeps the docked panel beside a large stage', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 820, height: 1180 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    const page = await context.newPage();
    await openImage(page, W, H);
    await openImageMode(page, 'Edit');
    await settledView(page);
    const image = await imageRect(page, W, H);
    const stage = await box(page, '.oo-img-stage');
    const panel = await box(page, '.oo-img-inspector');
    expect(image.x + image.w).toBeLessThanOrEqual(panel.x + 1);
    expect(image.w).toBeGreaterThanOrEqual(stage.width * 0.8);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
    await context.close();
  });
});
