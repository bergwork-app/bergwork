import { expect, Locator, Page, test } from '@playwright/test';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { clickAndDownload, openPdfTools, selectPdfTool, uploadPdf, clickZoom, selectAllObjects, rotatePage } from './util';

const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
async function fixture(path: string) {
  const pdf = await PDFDocument.create(); const page = pdf.addPage([600, 480]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  page.drawText('MULTI FONT NORM', { x: 60, y: 390, size: 20, font });
  const image = await pdf.embedPng(readFileSync(resolve('test/fixtures/images/img-blue.png')));
  page.drawImage(image, { x: 100, y: 160, width: 120, height: 80 });
  page.drawRectangle({ x: 350, y: 190, width: 80, height: 75, borderColor: rgb(0, .6, .2), borderWidth: 4 });
  writeFileSync(path, await pdf.save({ useObjectStreams: false }));
}
async function textScale(bytes: Uint8Array) {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false,
    standardFontDataUrl: resolve('tools/vendor/pdf-runtime/standard_fonts').replaceAll('\\', '/') + '/' }).promise;
  try {
    const items = (await (await pdf.getPage(1)).getTextContent()).items.filter((item: any) => item.str?.trim());
    expect(items.map((item: any) => item.str).join('').replace(/\s+/g, '')).toBe('MULTIFONTNORM');
    const scales = items.map((item: any) => Math.hypot(item.transform[0], item.transform[1]));
    expect(scales.length).toBeGreaterThan(0);
    for (const scale of scales) expect(scale).toBeCloseTo(scales[0], 5);
    return scales[0];
  } finally { await pdf.destroy(); }
}
// Scrolls the page area so `locator` sits between the floating top bar and the
// floating canvas toolbar (gestures that start under a bar hit the bar).
async function scrollIntoFreeArea(page: Page, locator: Locator) {
  const moved = await locator.evaluate((node: Element) => {
    const viewport = document.querySelector('.oo-pdf-viewport') as HTMLElement | null;
    if (!viewport) return false;
    const area = viewport.getBoundingClientRect();
    const topBar = document.querySelector('.oo-pdf-topbar')?.getBoundingClientRect();
    const toolbar = document.querySelector('.oo-pdf-toolbar')?.getBoundingClientRect();
    const top = Math.max(area.top, topBar ? topBar.bottom : area.top) + 16;
    const bottom = Math.min(area.bottom, toolbar ? toolbar.top : area.bottom) - 16;
    const rect = node.getBoundingClientRect();
    if (rect.top >= top && rect.bottom <= bottom) return false;
    const before = viewport.scrollTop;
    viewport.scrollTop += (rect.top + rect.height / 2) - (top + bottom) / 2;
    return viewport.scrollTop !== before;
  });
  if (moved) await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}
async function download(page: Page, name: string) {
  return clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), name);
}
async function createRect(page: Page, start = { x: 250, y: 300 }, end = { x: 310, y: 345 }) {
  await selectPdfTool(page, 'Rect');
  const surface = page.locator('.oo-pdf-page-surface').first(); const box = await surface.boundingBox();
  const before = await revision(page); await page.mouse.move(box!.x + start.x, box!.y + start.y); await page.mouse.down();
  await page.mouse.move(box!.x + end.x, box!.y + end.y); await page.mouse.up();
  await expect.poll(() => revision(page)).toBe(before + 1); await selectAllObjects(page);
}
async function selectMixed(page: Page) {
  // Start a fresh selection so the just-created rectangle's rotate handle
  // does not intentionally intercept a neighbouring text hit at mobile scale.
  await page.keyboard.press('Escape');
  // Leave room between the floating top bar and the selection, so the
  // selection's action bar sits above it rather than over the fourth target.
  await page.locator('.oo-pdf-viewport').evaluate(viewport => { viewport.scrollTop -= 90; });
  const targets = [page.locator('.oo-pdf-textbox').first(), page.locator('.oo-pdf-imagebox').first(), page.locator('.oo-pdf-native-object.type-path').first(), page.locator('.oo-pdf-object.type-rect').last()];
  await targets[0].click();
  await page.keyboard.down('Shift'); await targets[1].click(); await page.keyboard.up('Shift');
  const pathBox = await targets[2].boundingBox();
  if (!pathBox) throw new Error('Native path has no hit bounds.');
  const pathHit = pathBox.width < 50
    ? { x: 0.5, y: pathBox.height / 2 }
    : { x: pathBox.width / 2, y: 2 };
  await page.keyboard.down('Shift'); await targets[2].click({ position: pathHit }); await page.keyboard.up('Shift');
  await targets[3].scrollIntoViewIfNeeded();
  const annotationBox = await targets[3].boundingBox();
  if (!annotationBox) throw new Error('Annotation has no hit bounds.');
  const annotationPoint = { x: annotationBox.x + 5, y: annotationBox.y + Math.max(5, annotationBox.height - 5) };
  expect(await targets[3].evaluate((node, point) => {
    const hit = document.elementFromPoint(point.x, point.y);
    return !!hit && (hit === node || node.contains(hit) || !!hit.closest('.oo-pdf-multi-selection'));
  }, annotationPoint), 'fourth target is reached through the current multi-selection overlay').toBe(true);
  await page.keyboard.down('Shift');
  await page.mouse.move(annotationPoint.x, annotationPoint.y);
  await page.mouse.down(); await page.mouse.up();
  await page.keyboard.up('Shift');
  await expect(page.locator('.oo-pdf-multi-selection')).toBeVisible();
  for (const target of targets) await expect(target).toHaveClass(/is-selected/);
  await expect(page.locator('.oo-pdf-textbox.is-selected, .oo-pdf-imagebox.is-selected, .oo-pdf-native-object.is-selected, .oo-pdf-object.is-selected'))
    .toHaveCount(4);
  await expect(page.locator('.oo-pdf-selection-actions').getByRole('button', { name: 'Group' })).toBeDisabled();
  const groupStatus = page.locator('.oo-pdf-selection-actions').getByRole('status');
  await expect(groupStatus).toContainText('mixed PDF content and annotations');
  await expect(groupStatus).toHaveAccessibleName(/different object stacks/);
}

test('desktop PDF shell continues to fill the main content width', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document');
  const main = await page.locator('.main-content.pdf-tools-layout').boundingBox();
  const root = await page.locator('#pdf-workbench-root').boundingBox();
  const shell = await page.locator('.oo-pdf-shell').boundingBox();
  expect(main).toBeTruthy(); expect(root).toBeTruthy(); expect(shell).toBeTruthy();
  expect(main!.width).toBeGreaterThan(1200);
  expect(root!.width).toBeGreaterThanOrEqual(main!.width - 1);
  expect(shell!.width).toBeGreaterThanOrEqual(root!.width - 1);
});

test('mixed resize is one transaction, preserves native font scale, undoes and reopens', async ({ page }, info) => {
  test.setTimeout(120_000); const source = info.outputPath('mixed.pdf'); await fixture(source);
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1')); await openPdfTools(page, 'document'); await uploadPdf(page, source);
  await selectAllObjects(page); await createRect(page); await selectMixed(page);
  const baseline = await download(page, 'mixed-before'); const fontBefore = await textScale(baseline.bytes); const before = await revision(page);
  await page.locator('.oo-pdf-multi-selection').getByRole('button', { name: 'Resize selection' }).press('ArrowUp');
  await expect.poll(() => page.evaluate(() => ({
    revision: Number((window as any).__fernworkPdfSession?.revision || 0),
    error: String((window as any).__fernworkLastLivePdfError || ''),
  })), { timeout: 30_000 }).toEqual({ revision: before + 1, error: '' });
  expect(await page.evaluate(() => (window as any).__fernworkLastLivePdfTransaction?.commandCount)).toBe(4);
  const resized = await download(page, 'mixed-resized'); expect(await textScale(resized.bytes)).toBeCloseTo(fontBefore, 3);
  await page.getByRole('button', { name: 'Undo', exact: true }).click(); await expect.poll(() => revision(page)).toBe(before + 2);
  const undone = await download(page, 'mixed-undone'); expect(await textScale(undone.bytes)).toBeCloseTo(fontBefore, 3);
  await page.getByRole('button', { name: 'Redo', exact: true }).click(); await expect.poll(() => revision(page)).toBe(before + 3);
  const redone = await download(page, 'mixed-redone'); expect(await textScale(redone.bytes)).toBeCloseTo(fontBefore, 3);
  await uploadPdf(page, redone.path); await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
});

test('mixed rotation is one transaction with one undo', async ({ page }, info) => {
  const source = info.outputPath('mixed-rotate.pdf'); await fixture(source);
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1')); await openPdfTools(page, 'document'); await uploadPdf(page, source);
  await selectAllObjects(page); await createRect(page); await selectMixed(page);
  const before = await revision(page); await page.getByRole('button', { name: 'Rotate selection', exact: true }).press('Shift+ArrowRight');
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(before + 1);
  expect(await page.evaluate(() => (window as any).__fernworkLastLivePdfTransaction?.commandCount)).toBe(4);
  await download(page, 'mixed-rotated'); await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(() => revision(page)).toBe(before + 2); await download(page, 'mixed-rotate-undone');
  await page.getByRole('button', { name: 'Redo', exact: true }).click(); await expect.poll(() => revision(page)).toBe(before + 3);
  await download(page, 'mixed-rotate-redone');
});

test('multi handles returning to their start point create no history entry', async ({ page }, info) => {
  const source = info.outputPath('mixed-noop.pdf'); await fixture(source);
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1')); await openPdfTools(page, 'document'); await uploadPdf(page, source);
  await selectAllObjects(page); await createRect(page); await selectMixed(page);
  for (const width of [1024, 320]) {
    await page.setViewportSize({ width, height: width === 320 ? 844 : 768 });
    await page.screenshot({ path: info.outputPath(`mixed-selection-${width}.png`), fullPage: true });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  const selection = page.locator('.oo-pdf-multi-selection'); const before = await revision(page);
  for (const name of ['Resize selection', 'Rotate selection']) {
    const handle = name === 'Rotate selection'
      ? page.getByRole('button', { name, exact: true })
      : selection.getByRole('button', { name });
    const box = await handle.boundingBox();
    if (!box) throw new Error(`${name} has no pointer bounds.`);
    const start = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await page.mouse.move(start.x, start.y); await page.mouse.down();
    await page.mouse.move(start.x + 35, start.y + 25, { steps: 3 }); await page.mouse.move(start.x, start.y, { steps: 3 }); await page.mouse.up();
    await expect.poll(() => revision(page)).toBe(before);
  }
});

for (const initialWidth of [320, 390, 760]) {
test(`initial ${initialWidth}px mixed selection keeps its sheet and actions reachable`, async ({ page }, info) => {
  await page.setViewportSize({ width: initialWidth, height: 844 });
  const source = info.outputPath('mixed-mobile-initial.pdf'); await fixture(source);
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1')); await openPdfTools(page, 'document'); await uploadPdf(page, source);
  await selectAllObjects(page);
  // Keep the fixture on the PDF page even at the initial 320px fit scale.
  // The fourth hit still traverses the multi-selection overlay; an off-page
  // rectangle must not rely on programmatically scrolling the clipped surface.
  await createRect(page, { x: 20, y: 70 }, { x: 30, y: 105 }); await selectMixed(page);
  const sheet = await page.locator('.oo-pdf-sheet').first().boundingBox();
  const actions = await page.locator('.oo-pdf-selection-actions').boundingBox();
  const selection = await page.locator('.oo-pdf-multi-selection').boundingBox();
  expect(sheet).toBeTruthy(); expect(actions).toBeTruthy(); expect(selection).toBeTruthy();
  expect(sheet!.x).toBeGreaterThanOrEqual(0); expect(sheet!.x + sheet!.width).toBeLessThanOrEqual(initialWidth + 1);
  expect(actions!.x).toBeGreaterThanOrEqual(0); expect(actions!.x + actions!.width).toBeLessThanOrEqual(initialWidth + 1);
  await expect(page.locator('.oo-pdf-selection-actions').getByRole('button', { name: 'Group' })).toBeInViewport();
  // Chrome controls: 44 px for touch, 36 px for a mouse (as on the bars).
  const coarse = await page.evaluate(() => matchMedia('(pointer: coarse)').matches);
  for (const control of await page.locator('.oo-pdf-selection-actions').getByRole('button').all()) {
    expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(coarse ? 44 : 36);
  }
  // The group rotate handle lives on the frame, top centre, like every
  // single-object handle (51ac155 moved it out of the actions bar). Members
  // show no handles of their own.
  await expect(page.locator('.oo-pdf-multi-selection > .oo-pdf-rotate-handle:visible')).toHaveCount(1);
  await expect(page.locator('.oo-pdf-multi-selection .oo-pdf-rotate-handle:visible')).toHaveCount(1);
  await expect(page.locator('.oo-pdf-path-edit-trigger:visible')).toHaveCount(0);
  await page.mouse.move(310, 520);
  await expect(page.locator('.toast')).toHaveCount(0, { timeout: 12000 });
  const rotateHandle = page.getByRole('button', { name: 'Rotate selection', exact: true });
  const bar = await page.locator('.oo-pdf-selection-actions').boundingBox();
  const rotate = await rotateHandle.boundingBox();
  expect(bar).toBeTruthy(); expect(rotate).toBeTruthy();
  const overlap = (a: { x: number; y: number; width: number; height: number }, b: typeof a) =>
    Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
    Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  expect(overlap(rotate!, selection!), 'rotate handle sits outside the selection frame').toBe(0);
  expect(overlap(rotate!, bar!), 'actions bar does not cover the rotate handle').toBe(0);
  expect(Math.abs(rotate!.x + rotate!.width / 2 - (selection!.x + selection!.width / 2))).toBeLessThanOrEqual(1);
  await expect(rotateHandle).toBeInViewport();
  const rotateCenter = { x: rotate!.x + rotate!.width / 2, y: rotate!.y + rotate!.height / 2 };
  expect(await rotateHandle.evaluate((node, point) => {
    const hit = document.elementFromPoint(point.x, point.y);
    return hit === node || !!hit && node.contains(hit);
  }, rotateCenter), 'multi rotate handle is the top pointer hit').toBe(true);
  await page.screenshot({ path: info.outputPath(`mixed-selection-initial-${initialWidth}.png`), fullPage: true });
});
}

test('selection actions stay reachable for edge objects through zoom and scroll', async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 844 });
  const source = info.outputPath('multi-edge.pdf'); await fixture(source);
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1')); await openPdfTools(page, 'document'); await uploadPdf(page, source);
  await selectAllObjects(page);
  await createRect(page, { x: 2, y: 90 }, { x: 24, y: 115 });
  await createRect(page, { x: 28, y: 120 }, { x: 50, y: 145 });
  const rects = page.locator('.oo-pdf-object.type-rect');
  await rects.nth((await rects.count()) - 2).click({ position: { x: 4, y: 4 } });
  // The second rectangle's edge lies under the zone that turns the first: the press is the rectangle's.
  const beside = (await rects.last().boundingBox())!;
  await page.keyboard.down('Shift');
  await page.mouse.click(beside.x + 4, beside.y + 2);
  await page.keyboard.up('Shift');
  const assertReachable = async () => {
    await expect(page.locator('.oo-pdf-selection-actions')).toBeVisible();
    await expect.poll(async () => {
      const box = await page.locator('.oo-pdf-selection-actions').boundingBox();
      const viewportBox = await page.locator('.oo-pdf-viewport').boundingBox();
      return Boolean(box && viewportBox && box.x >= 0 && box.x + box.width <= 321 &&
        box.y >= viewportBox.y && box.y + box.height <= viewportBox.y + viewportBox.height + 1);
    }).toBe(true);
    await expect(page.locator('.oo-pdf-selection-actions').getByRole('button', { name: 'Arrange selection', exact: true })).toBeInViewport();
  };
  await assertReachable();
  await clickZoom(page, 'in');
  await clickZoom(page, 'in');
  const viewport = page.locator('.oo-pdf-viewport');
  // The page area has a margin of about one viewport on every side, so scroll
  // relative to the sheet: its right edge to the viewport's right edge (and
  // 120px down), then its top-left corner to the viewport's top-left corner.
  const scrollSheet = (edge: 'end' | 'start' | 'centre') => viewport.evaluate((element, edge) => {
    const sheet = element.querySelector('.oo-pdf-sheet')!.getBoundingClientRect();
    const area = element.getBoundingClientRect();
    if (edge === 'end') {
      element.scrollLeft += sheet.right - area.right;
      element.scrollTop += sheet.top - area.top + 120;
    } else if (edge === 'start') {
      element.scrollLeft += sheet.left - area.left;
      element.scrollTop += sheet.top - area.top;
    } else {
      element.scrollLeft += (sheet.left + sheet.right) / 2 - (area.left + area.right) / 2;
      element.scrollTop += (sheet.top + sheet.bottom) / 2 - (area.top + area.bottom) / 2;
    }
  }, edge);
  await scrollSheet('end');
  await assertReachable();
  await scrollSheet('start');
  await assertReachable();
  await page.screenshot({ path: info.outputPath('multi-actions-edge-320.png'), fullPage: true });
  // Returning to roomy desktop geometry must restore the normal anchor;
  // accumulated edge corrections must not strand the bar elsewhere.
  await page.setViewportSize({ width: 1440, height: 900 });
  // The margins keep the scrolled-away position; bring the page back into view.
  await scrollSheet('centre');
  await expect.poll(async () => {
    const bar = await page.locator('.oo-pdf-selection-actions').boundingBox();
    const selection = await page.locator('.oo-pdf-multi-selection').boundingBox();
    return bar && selection ? Math.abs(bar.x - selection.x) : Infinity;
  }).toBeLessThan(1);
  await expect(page.locator('.oo-pdf-selection-actions').getByRole('button', { name: 'Group' })).toBeInViewport();
  await page.screenshot({ path: info.outputPath('multi-actions-return-1440.png'), fullPage: true });
});

test('page 90 multi handles support real pointer commit and Escape cancellation', async ({ page }, info) => {
  test.setTimeout(120_000); const source = info.outputPath('mixed-pointer-90.pdf'); await fixture(source);
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1')); await openPdfTools(page, 'document'); await uploadPdf(page, source);
  await rotatePage(page, 'right');
  await selectAllObjects(page); await createRect(page); await selectMixed(page);

  const selection = page.locator('.oo-pdf-multi-selection');
  const rotate = page.getByRole('button', { name: 'Rotate selection', exact: true });
  await rotate.scrollIntoViewIfNeeded();
  await expect(rotate).toBeInViewport();
  const rotateBox = await rotate.boundingBox();
  if (!rotateBox) throw new Error('Multi rotate handle is not reachable.');
  const rotateCenter = { x: rotateBox.x + rotateBox.width / 2, y: rotateBox.y + rotateBox.height / 2 };
  expect(await rotate.evaluate((node, point) => {
    const hit = document.elementFromPoint(point.x, point.y);
    return hit === node || !!hit && node.contains(hit);
  }, rotateCenter), 'multi rotate handle is the top pointer hit').toBe(true);
  const beforeCancel = await revision(page);
  const selectionBeforeCancel = await selection.boundingBox();
  await page.mouse.move(rotateCenter.x, rotateCenter.y);
  await page.mouse.down(); await page.mouse.move(rotateBox.x + 70, rotateBox.y + 50, { steps: 4 });
  const selectionDuringCancel = await selection.boundingBox();
  expect(selectionBeforeCancel).toBeTruthy(); expect(selectionDuringCancel).toBeTruthy();
  expect(Math.max(...(['x', 'y', 'width', 'height'] as const).map(key =>
    Math.abs(selectionDuringCancel![key] - selectionBeforeCancel![key])))).toBeGreaterThan(0.5);
  await page.keyboard.press('Escape'); await page.mouse.up();
  await expect.poll(() => revision(page)).toBe(beforeCancel);
  await expect(selection, 'rotation cancellation preserves the four-object selection').toBeVisible();
  await expect(page.locator('.oo-pdf-textbox.is-selected, .oo-pdf-imagebox.is-selected, .oo-pdf-native-object.is-selected, .oo-pdf-object.is-selected'))
    .toHaveCount(4);

  const resizedSelection = page.locator('.oo-pdf-multi-selection');
  const resize = resizedSelection.getByRole('button', { name: 'Resize selection' });
  // The rotated page is taller than the free area; a drag that starts under
  // the floating canvas toolbar would hit the toolbar.
  await scrollIntoFreeArea(page, resize);
  const resizeBox = await resize.boundingBox();
  if (!resizeBox) throw new Error('Multi resize handle is not reachable.');
  await page.mouse.move(resizeBox.x + resizeBox.width / 2, resizeBox.y + resizeBox.height / 2);
  await page.mouse.down(); await page.mouse.move(resizeBox.x + resizeBox.width / 2 + 36, resizeBox.y + resizeBox.height / 2 + 30, { steps: 5 }); await page.mouse.up();
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(beforeCancel + 1);
  expect(await page.evaluate(() => (window as any).__fernworkLastLivePdfTransaction?.commandCount)).toBe(4);
  expect(await page.evaluate(() => (window as any).__fernworkPdfSession.transactionLog.at(-1).effects
    .filter((effect: any) => effect.semanticSourceId)
    .map((effect: any) => effect.action).sort())).toEqual([
    'annotation.update', 'object.transform', 'object.transform', 'text-block.replace',
  ]);

  const rotateAfterResize = page.getByRole('button', { name: 'Rotate selection', exact: true });
  await scrollIntoFreeArea(page, rotateAfterResize);
  const nextRotateBox = await rotateAfterResize.boundingBox();
  const nextSelectionBox = await resizedSelection.boundingBox();
  if (!nextRotateBox) throw new Error('Multi rotate handle disappeared after resize.');
  if (!nextSelectionBox) throw new Error('Multi selection disappeared after resize.');
  await page.keyboard.down('Shift');
  await page.mouse.move(nextRotateBox.x + nextRotateBox.width / 2, nextRotateBox.y + nextRotateBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(nextSelectionBox.x + nextSelectionBox.width / 2 + 90, nextSelectionBox.y + nextSelectionBox.height / 2, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.up('Shift');
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(beforeCancel + 2);
  expect(await page.evaluate(() => (window as any).__fernworkLastLivePdfTransaction?.commandCount)).toBe(4);
  expect(await page.evaluate(() => (window as any).__fernworkPdfSession.transactionLog.at(-1).effects
    .filter((effect: any) => effect.semanticSourceId)
    .map((effect: any) => effect.action).sort())).toEqual([
    'annotation.update', 'object.transform', 'object.transform', 'object.transform',
  ]);
  await download(page, 'mixed-pointer-90');
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(() => revision(page)).toBe(beforeCancel + 3);
});
