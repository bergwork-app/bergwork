import { expect, test } from '@playwright/test';
import { clickAndDownload, clickDocTab, openPdfTools, openPropertySection, selectAllObjects, selectPdfTool, uploadPdf } from './util';

test('arrow rotation updates its endpoints and selection frame', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1300, height: 900 });
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'text-basic.pdf');
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });

  await selectPdfTool(page, 'Arrow');
  const surface = page.locator('.oo-pdf-page-surface').first();
  const surfaceBox = await surface.boundingBox();
  if (!surfaceBox) throw new Error('PDF page surface has no bounds.');
  await page.mouse.move(surfaceBox.x + 140, surfaceBox.y + 180);
  await page.mouse.down();
  await page.mouse.move(surfaceBox.x + 340, surfaceBox.y + 180, { steps: 8 });
  await page.mouse.up();

  await selectAllObjects(page);
  const arrow = page.locator('.oo-pdf-object.type-arrow').first();
  await expect(arrow).toBeVisible();
  await arrow.dblclick();
  const details = page.locator('.oo-pdf-layer-item').filter({ hasText: /^Arrow/ }).first().locator('.oo-pdf-layer-details');
  await openPropertySection(details, 'Position & size');
  await details.getByRole('button', { name: 'Rotate right' }).click();

  const line = arrow.locator('line');
  await expect.poll(async () => {
    const [x1, y1, x2, y2] = await Promise.all(['x1', 'y1', 'x2', 'y2'].map(name => line.getAttribute(name)));
    return {
      horizontalDelta: Math.abs(Number(x2) - Number(x1)),
      verticalDelta: Math.abs(Number(y2) - Number(y1)),
    };
  }).toEqual({ horizontalDelta: 0, verticalDelta: 200 });
  await expect.poll(async () => (await arrow.boundingBox())?.height || 0).toBeGreaterThan(150);
  await expect.poll(async () => (await arrow.boundingBox())?.width || Infinity).toBeLessThan(30);

  const handle = arrow.getByRole('button', { name: 'Rotate Arrow' });
  await handle.focus();
  await handle.press('Shift+ArrowRight');
  await expect.poll(async () => {
    const [x1, x2] = await Promise.all(['x1', 'x2'].map(name => line.getAttribute(name)));
    return Math.abs(Number(x2) - Number(x1));
  }).toBeGreaterThan(40);
});

test('axis-aligned arrows contain their tip and preserve the selected tip style', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1300, height: 900 });
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'text-basic.pdf');
  await selectPdfTool(page, 'Arrow');
  const surfaceBox = await page.locator('.oo-pdf-page-surface').first().boundingBox();
  if (!surfaceBox) throw new Error('PDF page surface has no bounds.');
  await page.mouse.move(surfaceBox.x + 120, surfaceBox.y + 160);
  await page.mouse.down();
  await page.mouse.move(surfaceBox.x + 320, surfaceBox.y + 160, { steps: 8 });
  await page.mouse.up();

  await selectAllObjects(page);
  const arrow = page.locator('.oo-pdf-object.type-arrow').first();
  await arrow.dblclick();
  const arrowSvg = arrow.locator('svg.oo-pdf-draw-svg');
  const svgGeometry = await arrowSvg.evaluate((svg) => {
    const line = svg.querySelector('line');
    const viewBox = (svg as SVGSVGElement).viewBox.baseVal;
    return {
      x1: Number(line?.getAttribute('x1')),
      y1: Number(line?.getAttribute('y1')),
      x2: Number(line?.getAttribute('x2')),
      y2: Number(line?.getAttribute('y2')),
      width: viewBox.width,
      height: viewBox.height,
    };
  });
  expect(svgGeometry.x1).toBeGreaterThan(0);
  expect(svgGeometry.x2).toBeLessThan(svgGeometry.width);
  expect(svgGeometry.y1).toBeGreaterThan(0);
  expect(svgGeometry.y2).toBeLessThan(svgGeometry.height);

  const details = page.locator('.oo-pdf-layer-item').filter({ hasText: /^Arrow/ }).first().locator('.oo-pdf-layer-details');
  await openPropertySection(details, 'Appearance');
  await details.getByRole('radio', { name: 'End tip: Open' }).click();
  await expect(arrowSvg).toHaveAttribute('data-arrow-end-tip', 'open');
  const exported = await clickAndDownload(page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'open-arrow-tip.pdf');
  await uploadPdf(page, exported.path);
  await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
  await selectAllObjects(page);
  const reopened = page.locator('.oo-pdf-object.type-arrow').first();
  await reopened.dblclick();
  const reopenedDetails = page.locator('.oo-pdf-layer-item').filter({ hasText: /^Arrow/ }).first().locator('.oo-pdf-layer-details');
  await openPropertySection(reopenedDetails, 'Appearance');
  await expect(reopenedDetails.getByRole('radio', { name: 'Start tip: None' })).toBeChecked();
  await expect(reopenedDetails.getByRole('radio', { name: 'End tip: Open' })).toBeChecked();
});

test('selected arrows expose movable start and end points instead of box resize handles', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1300, height: 900 });
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'text-basic.pdf');
  await selectPdfTool(page, 'Arrow');
  const surfaceBox = await page.locator('.oo-pdf-page-surface').first().boundingBox();
  if (!surfaceBox) throw new Error('PDF page surface has no bounds.');
  await page.mouse.move(surfaceBox.x + 140, surfaceBox.y + 180);
  await page.mouse.down();
  await page.mouse.move(surfaceBox.x + 340, surfaceBox.y + 240, { steps: 8 });
  await page.mouse.up();
  await selectAllObjects(page);

  const arrow = page.locator('.oo-pdf-object.type-arrow').first();
  await arrow.dblclick();
  const selectedArrow = page.locator('.oo-pdf-object.type-arrow.is-selected');
  await expect(selectedArrow.locator('.oo-pdf-resize')).toHaveCount(0);
  const startHandle = selectedArrow.locator('.oo-pdf-arrow-endpoint[aria-label="Move arrow start"]');
  const endHandle = selectedArrow.locator('.oo-pdf-arrow-endpoint[aria-label="Move arrow end"]');
  await expect(startHandle).toBeVisible();
  await expect(endHandle).toBeVisible();

  const handleBox = await startHandle.boundingBox();
  const endBox = await endHandle.boundingBox();
  if (!handleBox) throw new Error('Arrow start handle has no bounds.');
  if (!endBox) throw new Error('Arrow end handle has no bounds.');
  await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(handleBox.x + handleBox.width / 2 - 35, handleBox.y + handleBox.height / 2 + 25, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => (await startHandle.boundingBox())?.x || 0).toBeLessThan(handleBox.x - 25);
  await expect.poll(async () => (await startHandle.boundingBox())?.y || 0).toBeGreaterThan(handleBox.y + 15);
  await expect.poll(async () => (await endHandle.boundingBox())?.x || 0).toBeCloseTo(endBox.x, 0);
  await expect.poll(async () => (await endHandle.boundingBox())?.y || 0).toBeCloseTo(endBox.y, 0);
});

test('arrow tip controls show previews and configure both ends independently', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1300, height: 900 });
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'text-basic.pdf');
  await selectPdfTool(page, 'Arrow');
  const surfaceBox = await page.locator('.oo-pdf-page-surface').first().boundingBox();
  if (!surfaceBox) throw new Error('PDF page surface has no bounds.');
  await page.mouse.move(surfaceBox.x + 140, surfaceBox.y + 180);
  await page.mouse.down();
  await page.mouse.move(surfaceBox.x + 340, surfaceBox.y + 180, { steps: 8 });
  await page.mouse.up();
  await selectAllObjects(page);

  const arrow = page.locator('.oo-pdf-object.type-arrow').first();
  await arrow.dblclick();
  const details = page.locator('.oo-pdf-layer-item').filter({ hasText: /^Arrow/ }).first().locator('.oo-pdf-layer-details');
  await openPropertySection(details, 'Appearance');
  await expect(details.getByRole('radiogroup', { name: 'Start tip' }).locator('svg')).toHaveCount(4);
  await expect(details.getByRole('radiogroup', { name: 'End tip' }).locator('svg')).toHaveCount(4);
  await expect(details.getByRole('radio', { name: 'Start tip: None' })).toBeChecked();
  await expect(details.getByRole('radio', { name: 'End tip: Filled' })).toBeChecked();
  await details.getByRole('radio', { name: 'Start tip: Circle' }).click();
  await details.getByRole('radio', { name: 'End tip: Filled' }).click();

  const arrowSvg = arrow.locator('svg.oo-pdf-draw-svg');
  await expect(arrowSvg).toHaveAttribute('data-arrow-start-tip', 'circle');
  await expect(arrowSvg).toHaveAttribute('data-arrow-end-tip', 'filled');
  await expect(arrowSvg.locator('path[data-tip="filled"]')).toHaveAttribute('d', /Z$/);
});
