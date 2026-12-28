import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFString, PDFHexString } from 'pdf-lib';
import { clickAndDownload, fixturePath, openPdfTools, uploadPdf, selectAllObjects, selectPdfTool, openLayers as showLayersPanel } from './util';

// Blanks the file identifier of the final trailer so two saves of the same
// document compare byte for byte. Exports are repacked with cross-reference
// streams, where the trailer is the dictionary of the last XRef stream (found
// through startxref) instead of a `trailer` keyword.
function pdfBytesWithoutTrailerId(bytes: Buffer) {
  const binary = bytes.toString('latin1');
  let trailerStart = binary.lastIndexOf('\ntrailer');
  let trailerEnd = binary.length;
  if (trailerStart < 0) {
    const startxref = /startxref\s+(\d+)\s+%%EOF\s*$/u.exec(binary);
    expect(startxref, 'final startxref').toBeTruthy();
    trailerStart = Number(startxref![1]);
    trailerEnd = binary.indexOf('stream', trailerStart);
    expect(trailerEnd).toBeGreaterThan(trailerStart);
    expect(binary.slice(trailerStart, trailerEnd)).toMatch(/\/Type\s*\/XRef\b/u);
  }
  expect(trailerStart).toBeGreaterThan(0);
  const trailer = binary.slice(trailerStart, trailerEnd);
  const matches = [...trailer.matchAll(/\/ID\s*\[\s*<[0-9A-Fa-f]+>\s*<[0-9A-Fa-f]+>\s*\]/gu)];
  expect(matches).toHaveLength(1);
  return Buffer.from(binary.slice(0, trailerStart) +
    trailer.replace(matches[0][0], ' '.repeat(matches[0][0].length)) +
    binary.slice(trailerEnd), 'latin1');
}

async function nativeTextAnnotations(bytes: Buffer) {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  return pdf.getPages().flatMap(page => {
    const annots = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    return (annots?.asArray() || []).flatMap(ref => {
      const annotation = pdf.context.lookup(ref, PDFDict);
      if (annotation.get(PDFName.of('Subtype'))?.toString() !== '/Text') return [];
      const contents = annotation.lookupMaybe(PDFName.of('Contents'), PDFString, PDFHexString)?.decodeText() || '';
      const flags = annotation.lookupMaybe(PDFName.of('F'), PDFNumber)?.asNumber() || 0;
      const rect = annotation.lookupMaybe(PDFName.of('Rect'), PDFArray)?.asArray()
        .map(value => pdf.context.lookup(value, PDFNumber).asNumber()) || [];
      return [{ contents, flags, rect }];
    });
  });
}

// Properties lists only the selected object (expanded). A layer that is not
// selected (e.g. just hidden, or after Undo) is reached through the Layers
// tab: clicking its row selects it and shows its expanded properties.
async function expandLayer(page: import('@playwright/test').Page, item: import('@playwright/test').Locator) {
  const inspector = await showLayersPanel(page);
  const row = item.locator('.oo-pdf-layer-row');
  if (await row.isVisible() && await row.getAttribute('aria-expanded') === 'true') return;
  await inspector.getByRole('tab', { name: 'Layers', exact: true }).click();
  await row.click();
  await expect(inspector.getByRole('tab', { name: 'Properties', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(row).toHaveAttribute('aria-expanded', 'true');
}

async function openLayers(page: import('@playwright/test').Page) {
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document'); await uploadPdf(page, 'text-basic.pdf');
  const trigger = page.getByRole('button', { name: 'Properties', exact: true }).last();
  await trigger.click(); await expect(page.getByRole('complementary', { name: 'Layers and properties' })).toBeVisible();
  return trigger;
}

test('closing mobile Layers returns focus to its direct opener', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 }); const trigger = await openLayers(page);
  await page.getByRole('button', { name: 'Close layers', exact: true }).click();
  await expect(page.getByRole('complementary', { name: 'Layers and properties' })).toBeHidden();
  await expect(trigger).toBeFocused();
});

test.describe('mobile Layers discoverability', () => {
  test.use({ isMobile: true, hasTouch: true });
  for (const width of [320, 375, 381, 387, 388, 390]) test(`visible Layers label and full touch target at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 844 });
    await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');
    await expect.poll(() => page.evaluate(() => {
      const session = (window as any).__fernworkPdfSession;
      return Boolean(session && typeof session.sessionId === 'string' && session.sessionId);
    }), { timeout:30_000 }).toBe(true);
    const firstSheet = page.locator('.oo-pdf-sheet[data-page-index="0"]:not(.oo-pdf-sheet-placeholder)');
    await expect(firstSheet).toBeVisible({ timeout:30_000 });
    const firstCanvas = firstSheet.locator('canvas').first();
    await expect.poll(() => firstCanvas.evaluate((canvas: HTMLCanvasElement) => {
      if (!canvas.width || !canvas.height) return 0;
      const pixels = canvas.getContext('2d')?.getImageData(0, 0, canvas.width, canvas.height).data;
      if (!pixels) return 0;
      let ink = 0;
      for (let index = 0; index < pixels.length; index += 4) {
        if (pixels[index + 3] > 0 && (pixels[index] < 245 || pixels[index + 1] < 245 || pixels[index + 2] < 245)) ink += 1;
      }
      return ink;
    }), { timeout:30_000 }).toBeGreaterThan(20);
    await expect(page.locator('.toast').filter({ hasText:/Opening PDF safely|Opened 1 document/u }))
      .toHaveCount(0, { timeout:15_000 });
    // Phones use the floating top bar and canvas toolbar: neither scrolls
    // sideways, and every visible control is a full 44 px touch target
    // inside the viewport (40 px on the narrowest phones, ≤ 340 px, where
    // 44 px would not fit the canvas toolbar). Layers stays a direct top bar button.
    const minTarget = width <= 340 ? 40 : 44;
    const topbar = page.locator('.oo-pdf-topbar');
    const canvasTools = page.locator('.oo-pdf-toolbar');
    for (const bar of [topbar, canvasTools]) {
      const barMetrics = await bar.evaluate(node => ({
        clientWidth:(node as HTMLElement).clientWidth,
        scrollWidth:(node as HTMLElement).scrollWidth,
      }));
      expect(barMetrics.scrollWidth).toBeLessThanOrEqual(barMetrics.clientWidth);
      const visibleActionBounds = await bar.locator('button:visible').evaluateAll(buttons => buttons.map(button => {
        const bounds = button.getBoundingClientRect();
        return { left:bounds.left, right:bounds.right, top:bounds.top, bottom:bounds.bottom,
          width:bounds.width, height:bounds.height };
      }));
      expect(visibleActionBounds.length).toBeGreaterThan(0);
      for (const actionBounds of visibleActionBounds) {
        expect(actionBounds.width).toBeGreaterThanOrEqual(minTarget);
        expect(actionBounds.height).toBeGreaterThanOrEqual(minTarget);
        expect(actionBounds.left).toBeGreaterThanOrEqual(0);
        expect(actionBounds.right).toBeLessThanOrEqual(width + 0.01);
        expect(actionBounds.top).toBeGreaterThanOrEqual(0);
        expect(actionBounds.bottom).toBeLessThanOrEqual(844 + 1);
      }
    }
    const trigger = topbar.getByRole('button', { name: 'Properties', exact: true });
    await expect(trigger).toBeVisible();
    await expect(trigger).toHaveAttribute('title', 'Properties and layers');
    const bounds = await trigger.boundingBox();
    expect(bounds).toBeTruthy();
    expect(bounds!.width).toBeGreaterThanOrEqual(minTarget);
    expect(bounds!.height).toBeGreaterThanOrEqual(minTarget);
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(844);
    await page.screenshot({ path: info.outputPath(`mobile-layers-label-${width}.png`), fullPage: true });
    await trigger.tap();
    const inspector = page.getByRole('complementary', { name: 'Layers and properties' });
    await expect(inspector).toBeVisible();
    await page.getByRole('button', { name: 'Close layers', exact: true }).tap();
    await expect(inspector).toBeHidden();
    await expect(trigger).toBeFocused();
  });
});

test('window blur cancels a pending layer long press without reorder state', async ({ page }) => {
  await openLayers(page);
  const rows = page.locator('.oo-pdf-layer-row'); await expect(rows).toHaveCount(3);
  const box = await rows.first().boundingBox(); if (!box) throw new Error('Layer row has no pointer bounds.');
  await page.mouse.move(box.x + 20, box.y + box.height / 2); await page.mouse.down();
  await page.evaluate(() => window.dispatchEvent(new Event('blur'))); await page.waitForTimeout(320);
  await expect(page.locator('.oo-pdf-layer-item.is-dragging')).toHaveCount(0);
  await expect(page.locator('.oo-pdf-layer-item.is-drop-target')).toHaveCount(0);
  await page.mouse.up();
});

test('every Layers row exposes visibility and lock actions in an unboxed list', async ({ page }) => {
  await openLayers(page);
  const inspector = page.getByRole('complementary', { name: 'Layers and properties' });
  await inspector.getByRole('tab', { name: 'Layers', exact: true }).click();
  const rows = inspector.locator('.oo-pdf-layer-item');
  await expect(rows).toHaveCount(3);
  for (const item of await rows.all()) {
    const actions = item.locator(':scope > .oo-pdf-layer-quick');
    await expect(actions).toBeVisible();
    await expect(actions.getByRole('button', { name: /^(Hide|Show) layer in editor$/u })).toBeVisible();
    await expect(actions.getByRole('button', { name: /^(Lock|Unlock) layer$/u })).toBeVisible();
  }
  const list = inspector.locator('.oo-pdf-layer-list');
  await expect(list).toBeVisible();
  expect(await list.evaluate(node => ({
    previousClass: node.previousElementSibling?.className || '',
    borderTop: getComputedStyle(node).borderTopWidth,
    borderRight: getComputedStyle(node).borderRightWidth,
    background: getComputedStyle(node).backgroundColor,
  }))).toEqual({
    previousClass: 'oo-pdf-layer-filters',
    borderTop: '0px',
    borderRight: '0px',
    background: 'rgba(0, 0, 0, 0)',
  });
  await expect(rows.nth(0)).toHaveCSS('border-bottom-width', '1px');
});

test('layer presentation rename hide and lock are ordered UI history without changing export', async ({ page }, testInfo) => {
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'text-basic.pdf');
  const baseline = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'layer-baseline');
  await openLayers(page);
  const inspector = page.getByRole('complementary', { name: 'Layers and properties' });
  await inspector.getByRole('tab', { name: 'Layers', exact: true }).click();
  const initialItem = inspector.locator('.oo-pdf-layer-item[data-layer-key^="text:"]', { hasText: 'Hello World' }).first();
  const layerKey = await initialItem.getAttribute('data-layer-key');
  if (!layerKey) throw new Error('Hello World layer has no stable UI key.');
  const item = inspector.locator(`.oo-pdf-layer-item[data-layer-key=${JSON.stringify(layerKey)}]`);
  const row = item.locator('.oo-pdf-layer-row');
  await expect(row).toBeVisible();
  await row.click();
  await expect(row).toHaveAttribute('aria-pressed', 'true');
  const ensureExpanded = () => expandLayer(page, item);

  const currentRevision = async () => page.evaluate(() => {
    const revision = (window as any).__fernworkPdfSession?.revision;
    if (!Number.isSafeInteger(revision)) throw new Error('PDF session revision is not exposed.');
    return revision;
  });

  const revision = await currentRevision();
  await item.getByRole('button', { name: 'Lock layer' }).click();
  await expect(item.getByRole('button', { name: 'Unlock layer' })).toBeVisible();
  await expect(row).toHaveAttribute('aria-pressed', 'true');
  await row.focus();
  await page.keyboard.press('Delete');
  await expect(item).toBeVisible();
  await expect.poll(currentRevision).toBe(revision);
  await item.getByRole('button', { name: 'Unlock layer' }).click();
  await page.getByRole('button', { name: 'Undo', exact: true }).last().click();
  await ensureExpanded();
  await expect(item.getByRole('button', { name: 'Unlock layer' })).toBeVisible();
  await page.getByRole('button', { name: 'Undo', exact: true }).last().click();
  await ensureExpanded();
  await expect(item.getByRole('button', { name: 'Lock layer' })).toBeVisible();

  // Renaming is behind the toolbar's pencil; Escape and Enter close the field.
  const rename = item.getByRole('button', { name: 'Rename layer', exact: true });
  const name = item.getByRole('textbox', { name: 'Layer name' });
  await rename.click();
  await name.fill('Renamed source text');
  await name.press('Escape');
  await expect(row).not.toContainText('Renamed source text');
  await rename.click();
  await name.fill('Renamed source text');
  await name.press('Enter');
  await expect(row).toContainText('Renamed source text');

  const canvas = page.locator('.oo-pdf-sheet canvas').first();
  await canvas.evaluate((node: HTMLCanvasElement) => {
    (window as any).__layerRasterBefore = node.getContext('2d')?.getImageData(0, 0, node.width, node.height);
  });
  await item.getByRole('button', { name: 'Hide layer in editor' }).click();
  await ensureExpanded();
  await expect(item.getByRole('note')).toHaveText('Hidden in the editor only; export unchanged.');
  await expect.poll(() => canvas.evaluate((node: HTMLCanvasElement) => {
    const before = (window as any).__layerRasterBefore as ImageData | undefined;
    const after = node.getContext('2d')?.getImageData(0, 0, node.width, node.height);
    if (!before || !after || before.width !== after.width || before.height !== after.height) return null;
    const x0 = Math.floor(node.width * 45 / 595);
    const x1 = Math.ceil(node.width * 220 / 595);
    const y0 = Math.floor(node.height * 30 / 842);
    const y1 = Math.ceil(node.height * 90 / 842);
    let textRegion = 0;
    let outside = 0;
    for (let y = 0; y < node.height; y += 1) for (let x = 0; x < node.width; x += 1) {
      const offset = (y * node.width + x) * 4;
      const changed = before.data[offset] !== after.data[offset] || before.data[offset + 1] !== after.data[offset + 1] ||
        before.data[offset + 2] !== after.data[offset + 2] || before.data[offset + 3] !== after.data[offset + 3];
      if (!changed) continue;
      if (x >= x0 && x <= x1 && y >= y0 && y <= y1) textRegion += 1;
      else outside += 1;
    }
    return outside === 0 ? textRegion : -outside;
  })).toBeGreaterThan(0);
  const hiddenExport = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), `layer-hidden-${testInfo.workerIndex}`);
  expect(hiddenExport.bytes.equals(baseline.bytes)).toBe(true);

  // Undo and Redo of the hiding keep the layer hidden after Redo and in the saved file (PDF-F5).
  await page.getByRole('button', { name: 'Undo', exact: true }).last().click();
  await ensureExpanded();
  await expect(item.getByRole('button', { name: 'Hide layer in editor' })).toBeVisible();
  await page.getByRole('button', { name: 'Redo', exact: true }).last().click();
  await ensureExpanded();
  await expect(item.getByRole('note')).toHaveText('Hidden in the editor only; export unchanged.');
  await expect(item.getByRole('button', { name: 'Show layer in editor' })).toBeVisible();
  await expect.poll(() => canvas.evaluate((node: HTMLCanvasElement) => {
    const before = (window as any).__layerRasterBefore as ImageData | undefined;
    const after = node.getContext('2d')?.getImageData(0, 0, node.width, node.height);
    if (!before || !after) return -1;
    let changed = 0;
    for (let i = 0; i < after.data.length; i += 4) if (before.data[i] !== after.data[i]) changed += 1;
    return changed;
  })).toBeGreaterThan(0);
  const redoExport = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), `layer-redo-${testInfo.workerIndex}`);
  expect(redoExport.bytes.equals(baseline.bytes)).toBe(true);
  await page.getByRole('button', { name: 'Undo', exact: true }).last().click();
  await ensureExpanded();
  await expect(item.getByRole('button', { name: 'Hide layer in editor' })).toBeVisible();
  await page.getByRole('button', { name: 'Undo', exact: true }).last().click();
  await ensureExpanded();
  await expect(row).not.toContainText('Renamed source text');
});

test('locked visible source text rejects pointer keyboard property and mixed-selection mutations', async ({ page }) => {
  await openLayers(page);
  await selectAllObjects(page);
  const inspector = page.getByRole('complementary', { name: 'Layers and properties' });
  await inspector.getByRole('tab', { name: 'Layers', exact: true }).click();
  const initial = inspector.locator('.oo-pdf-layer-item[data-layer-key^="text:"]', { hasText: 'Hello World' }).first();
  const key = await initial.getAttribute('data-layer-key');
  if (!key) throw new Error('Hello World layer has no stable key.');
  const item = inspector.locator(`.oo-pdf-layer-item[data-layer-key=${JSON.stringify(key)}]`);
  const row = item.locator('.oo-pdf-layer-row');
  await row.click();
  await item.getByRole('button', { name: 'Lock layer' }).click();
  const properties = item.locator('fieldset.oo-pdf-layer-details');
  await expect(properties).toHaveJSProperty('disabled', true);
  const propertyControls = properties.locator('input, select, button, textarea');
  expect(await propertyControls.count()).toBeGreaterThan(0);
  expect(await propertyControls.evaluateAll(nodes => nodes.every(node => node.matches(':disabled')))).toBe(true);
  await item.getByRole('button', { name: 'Rename layer', exact: true }).click();
  await expect(item.getByRole('textbox', { name: 'Layer name' })).toBeEnabled();
  await page.getByRole('button', { name: 'Close layers', exact: true }).click();

  const hello = page.locator('.oo-pdf-textbox[data-source-text*="Hello World"]').first();
  const second = page.locator('.oo-pdf-textbox[data-source-text*="basic fixture"]').first();
  const before = await hello.boundingBox();
  if (!before) throw new Error('Locked text has no pointer bounds.');
  const revision = await page.evaluate(() => {
    const value = (window as any).__fernworkPdfSession?.revision;
    if (!Number.isSafeInteger(value)) throw new Error('PDF session revision is not exposed.');
    return value;
  });
  await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
  await page.mouse.down();
  await page.mouse.move(before.x + before.width / 2 + 36, before.y + before.height / 2 + 24, { steps: 5 });
  expect(await hello.boundingBox()).toEqual(before);
  await page.mouse.up();
  expect(await hello.boundingBox()).toEqual(before);
  await hello.focus();
  await page.keyboard.press('ArrowRight');
  expect(await hello.boundingBox()).toEqual(before);

  // A double click on a locked object opens no editor and says why (PDF-F5).
  await hello.dblclick();
  await expect(page.getByText(/locked/i).filter({ visible: true }).first()).toBeVisible();
  await expect(page.locator('[contenteditable="true"]:visible, .oo-pdf-textbox.is-editing')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.revision)).toBe(revision);

  await hello.click();
  await second.click({ modifiers: ['Shift'] });
  await expect(page.locator('.oo-pdf-multi-selection')).toBeVisible();
  const helloBeforeMulti = await hello.boundingBox();
  const secondBeforeMulti = await second.boundingBox();
  const multi = await page.locator('.oo-pdf-multi-selection').boundingBox();
  if (!multi) throw new Error('Mixed selection has no pointer bounds.');
  await page.mouse.move(multi.x + multi.width / 2, multi.y + multi.height / 2);
  await page.mouse.down();
  await page.mouse.move(multi.x + multi.width / 2 + 30, multi.y + multi.height / 2 + 18, { steps: 5 });
  expect(await hello.boundingBox()).toEqual(helloBeforeMulti);
  expect(await second.boundingBox()).toEqual(secondBeforeMulti);
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.revision)).toBe(revision);
  expect(await hello.boundingBox()).toEqual(before);

  await expandLayer(page, item);
  await item.getByRole('button', { name: 'Unlock layer' }).click();
});

test('native annotation rename hide and lock remain editor-only and survive presentation history', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'text-basic.pdf');
  const surface = page.locator('.oo-pdf-page-surface').first();
  await selectPdfTool(page, 'Comment');
  await surface.evaluate(node => {
    const target = node as HTMLElement;
    (window as any).__commentPlacementPointer = null;
    target.addEventListener('pointerdown', event => {
      const rect = target.getBoundingClientRect();
      (window as any).__commentPlacementPointer = {
        clientX: event.clientX,
        clientY: event.clientY,
        rect: {
          left: rect.left,
          top: rect.top,
          width: rect.width,
          height: rect.height,
        },
      };
    }, { capture: true, once: true });
  });
  const box = await surface.boundingBox();
  if (!box) throw new Error('PDF page has no placement bounds.');
  await page.mouse.click(box.x + box.width * 0.72, box.y + box.height * 0.3);
  const placementPointer = await page.evaluate(() => (window as any).__commentPlacementPointer as {
    clientX: number;
    clientY: number;
    rect: { left: number; top: number; width: number; height: number };
  } | null);
  if (!placementPointer) throw new Error('Comment placement pointer was not captured.');
  const sourcePdf = await PDFDocument.load(readFileSync(fixturePath('text-basic.pdf')), {
    updateMetadata: false,
  });
  const pageSize = sourcePdf.getPage(0).getSize();
  const centerX = (placementPointer.clientX - placementPointer.rect.left) *
    pageSize.width / placementPointer.rect.width;
  const centerY = (placementPointer.clientY - placementPointer.rect.top) *
    pageSize.height / placementPointer.rect.height;
  // The upper left corner of the 24 pt mark under the pointer; the icon's size from there is PDFium's.
  const expectedCorner = { left: centerX - 12, top: pageSize.height - centerY + 12 };
  const popover = page.locator('.oo-pdf-comment-popover textarea').first();
  await expect(popover).toBeVisible();
  await popover.fill('NATIVE LAYER NOTE');
  await popover.blur();
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
  // The comment's layer row carries the same name; the object is the one on the page.
  const annotation = page.locator('.oo-pdf-viewport').getByRole('button', { name: 'Comment: NATIVE LAYER NOTE', exact: true });
  await expect(annotation).toBeVisible();
  const annotationId = await annotation.getAttribute('data-annotation-id');
  if (!annotationId) throw new Error('Created annotation has no durable UI id.');
  const baseline = await clickAndDownload(page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'annotation-layer-baseline');

  await showLayersPanel(page);
  const inspector = page.getByRole('complementary', { name: 'Layers and properties' });
  const item = inspector.locator(`.oo-pdf-layer-item[data-layer-key=${JSON.stringify(`ann:${annotationId}`)}]`);
  const row = item.locator('.oo-pdf-layer-row');
  await expandLayer(page, item);
  await item.getByRole('button', { name: 'Rename layer', exact: true }).click();
  const name = item.getByRole('textbox', { name: 'Layer name' });
  await expect(name).toBeVisible({ timeout: 10_000 });
  await name.fill('Review annotation');
  await name.press('Enter');
  await expect(row).toContainText('Review annotation');

  await item.getByRole('button', { name: 'Hide layer in editor' }).click();
  await expect(annotation).toHaveCount(0);
  await expandLayer(page, item);
  await expect(item.getByRole('button', { name: 'Show layer in editor' })).toBeVisible();
  const hiddenExport = await clickAndDownload(page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), `annotation-layer-hidden-${testInfo.workerIndex}`);
  expect(pdfBytesWithoutTrailerId(hiddenExport.bytes).equals(pdfBytesWithoutTrailerId(baseline.bytes))).toBe(true);
  const baselineAnnotations = await nativeTextAnnotations(baseline.bytes);
  const hiddenAnnotations = await nativeTextAnnotations(hiddenExport.bytes);
  expect(baselineAnnotations).toHaveLength(1);
  // A note our Comment tool creates prints like Acrobat's (Print + NoZoom + NoRotate); hiding its layer in the
  // editor does not touch the file's flags.
  expect(baselineAnnotations[0]).toMatchObject({ contents: 'NATIVE LAYER NOTE', flags: 28 });
  expect(baselineAnnotations[0].rect).toHaveLength(4);
  const [left, bottom, right, top] = baselineAnnotations[0].rect;
  expect(left, 'native comment left edge from the actual placement pointer').toBeCloseTo(expectedCorner.left, 4);
  expect(top, 'native comment top edge from the actual placement pointer').toBeCloseTo(expectedCorner.top, 4);
  expect(right - left).toBeCloseTo(top - bottom, 4);
  expect(right - left).toBeGreaterThanOrEqual(19.99);
  expect(right - left).toBeLessThanOrEqual(24.01);
  expect(hiddenAnnotations).toEqual(baselineAnnotations);

  await expandLayer(page, item);
  await item.getByRole('button', { name: 'Show layer in editor' }).click();
  const visibleAnnotation = page.locator(`.oo-pdf-object[data-annotation-id=${JSON.stringify(annotationId)}]`);
  await expect(visibleAnnotation).toBeVisible();
  await item.getByRole('button', { name: 'Lock layer' }).click();
  await expect(item.getByRole('button', { name: 'Unlock layer' })).toBeVisible();
  const revision = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision));
  await expect(item.locator('fieldset.oo-pdf-layer-details')).toHaveJSProperty('disabled', true);
  const lockedBox = await visibleAnnotation.boundingBox();
  if (!lockedBox) throw new Error('Locked annotation has no pointer bounds.');
  await page.mouse.move(lockedBox.x + lockedBox.width / 2, lockedBox.y + lockedBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(lockedBox.x + lockedBox.width / 2 + 32, lockedBox.y + lockedBox.height / 2 + 18, { steps: 4 });
  await page.mouse.up();
  expect(await visibleAnnotation.boundingBox()).toEqual(lockedBox);
  await row.focus();
  await page.keyboard.press('Delete');
  expect(await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision))).toBe(revision);

  await page.getByRole('button', { name: 'Undo', exact: true }).last().click();
  await expandLayer(page, item);
  await expect(item.getByRole('button', { name: 'Lock layer' })).toBeVisible();
  await page.getByRole('button', { name: 'Undo', exact: true }).last().click();
  await expect(visibleAnnotation).toHaveCount(0);
  await expandLayer(page, item);
  await expect(item.getByRole('button', { name: 'Show layer in editor' })).toBeVisible();
  await page.getByRole('button', { name: 'Redo', exact: true }).last().click();
  await expect(visibleAnnotation).toBeVisible();
  await page.getByRole('button', { name: 'Redo', exact: true }).last().click();
  await expandLayer(page, item);
  await expect(item.getByRole('button', { name: 'Unlock layer' })).toBeVisible();
  await item.getByRole('button', { name: 'Unlock layer' }).click();
  await expect(visibleAnnotation).toBeVisible();
  await expect(row).toContainText('Review annotation');
});

for (const width of [320, 390]) {
  test(`layer presentation controls remain 44px touch targets at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 844 });
    await openLayers(page);
    const inspector = page.getByRole('complementary', { name: 'Layers and properties' });
    await inspector.getByRole('tab', { name: 'Layers', exact: true }).click();
    const item = inspector.locator('.oo-pdf-layer-item[data-layer-key^="text:"]').first();
    await item.locator('.oo-pdf-layer-row').click();
    for (const name of ['Hide layer in editor', 'Lock layer']) {
      const box = await item.getByRole('button', { name }).boundingBox();
      expect(box?.height).toBeGreaterThanOrEqual(44);
      expect(box?.x).toBeGreaterThanOrEqual(0);
      expect((box?.x || 0) + (box?.width || 0)).toBeLessThanOrEqual(width);
    }
    // Let the legitimate short-lived open notice complete its real lifecycle
    // before disabling animations for deterministic screenshot geometry.
    await expect(page.locator('.toast').filter({ hasText: 'Opened 1 document.' })).toHaveCount(0);
    await page.addStyleTag({ content: `
      .toast-container, .toast {
        animation: none !important;
        transition: none !important;
      }
    ` });
    await page.evaluate(async () => {
      const modulePath = '/assets/toast.js';
      const { showToast } = await import(modulePath);
      showToast('Layer presentation saved. Hidden layers stay visible in the exported PDF.', 'success', 60_000);
      showToast('You can show or unlock this layer again from the Layers panel.', 'info', 60_000);
    });
    await expect(page.locator('#toast-container')).toHaveCount(1);
    const toasts = page.locator('#toast-container .toast:visible');
    // Notices must not cover the floating canvas toolbar at the bottom.
    const canvasTools = page.locator('.oo-pdf-toolbar');
    await expect(toasts).toHaveCount(2);
    await expect(canvasTools).toBeVisible();
    const [toastBoxes, toolbarBox] = await Promise.all([
      toasts.evaluateAll(nodes => nodes.map(node => {
        const rect = node.getBoundingClientRect();
        return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
      })),
      canvasTools.boundingBox(),
    ]);
    expect(toolbarBox).not.toBeNull();
    for (const box of toastBoxes) {
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      expect(box.y + box.height).toBeLessThanOrEqual(toolbarBox!.y + 1);
    }
    for (let first = 0; first < toastBoxes.length; first += 1) {
      for (let second = first + 1; second < toastBoxes.length; second += 1) {
        const a = toastBoxes[first];
        const b = toastBoxes[second];
        const overlaps = a.x < b.x + b.width && a.x + a.width > b.x
          && a.y < b.y + b.height && a.y + a.height > b.y;
        expect(overlaps).toBe(false);
      }
    }
    const screenshot = testInfo.outputPath(`layers-presentation-${width}.png`);
    await page.screenshot({ path: screenshot, fullPage: true });
    await testInfo.attach(`layers-presentation-${width}`, { path: screenshot, contentType: 'image/png' });
  });
}
