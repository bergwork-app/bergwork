import { expect, Page, test } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { PDFDocument, rgb } from 'pdf-lib';
import { clickAndDownload, openPdfTools, uploadPdf, openLayers, selectAllObjects, redoFromChrome, layerMenuItem, layerAction, closeLayerMenu } from './util';

// Shows a tab of Properties/Layers; on phones the panel is a sheet that first
// has to be raised from its peek state (the tabs are hidden while it peeks).
async function showInspectorTab(page: Page, tab: 'Properties' | 'Layers') {
  const inspector = await openLayers(page);
  const peek = inspector.locator('.oo-pdf-sheet-peek-title');
  if (await peek.isVisible()) await peek.click();
  const button = inspector.getByRole('tab', { name: tab, exact: true });
  if (await button.getAttribute('aria-selected') !== 'true') await button.click();
  await expect(button).toHaveAttribute('aria-selected', 'true');
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
});

test('Layers exposes editable native Form children with exact delete history', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'text-basic.pdf');
  await selectAllObjects(page);
  const originalTextCount = await page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-textbox').count();
  expect(originalTextCount).toBeGreaterThan(1);
  await page.locator('.oo-pdf-textbox[data-source-text="Hello World"]').focus();
  await page.keyboard.press('ControlOrMeta+a');
  const beforeGroup = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision));
  await page.getByRole('button', { name: 'Group', exact: true }).click();
  await expect.poll(() => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision))).toBe(beforeGroup + 1);

  const tools = page.locator('.oo-pdf-drawer');
  if (await tools.evaluate(node => node.classList.contains('is-open'))) {
    await tools.getByRole('button', { name: 'Close', exact: true }).click();
  }
  await showInspectorTab(page, 'Layers');
  const inspector = page.getByRole('complementary', { name: 'Layers and properties' });
  const tree = inspector.getByRole('tree', { name: 'PDF layers' });
  await expect(tree).toBeVisible();
  const parent = tree.getByRole('treeitem').filter({ has: page.locator('.oo-pdf-native-group-toggle') }).first();
  const parentKey = await parent.getAttribute('data-layer-key');
  if (!parentKey) throw new Error('Native group row has no stable layer key.');
  const stableParent = tree.locator(`[role="treeitem"][data-layer-key=${JSON.stringify(parentKey)}]`);
  const expand = stableParent.locator('.oo-pdf-native-group-toggle');
  const expandBox = await expand.boundingBox();
  expect(expandBox?.width).toBeGreaterThanOrEqual(44);
  expect(expandBox?.height).toBeGreaterThanOrEqual(44);
  await expand.focus();
  await page.keyboard.press('Enter');
  await expect(expand).toHaveAttribute('aria-expanded', 'true');

  const children = tree.locator('[role="treeitem"][aria-level="2"]');
  await expect(children.first()).toBeVisible();
  await expect(children.first()).toHaveAttribute('aria-level', '2');
  const childRow = children.first().locator('.oo-pdf-layer-row');
  const childKey = await children.first().getAttribute('data-layer-key');
  if (!childKey) throw new Error('Native group child row has no stable layer key.');
  // Choosing a row in Layers selects it and shows it under Properties.
  await childRow.click();
  await expect(inspector.getByRole('tab', { name: 'Properties', exact: true })).toHaveAttribute('aria-selected', 'true');
  const childItem = tree.locator(`[role="treeitem"][data-layer-key=${JSON.stringify(childKey)}]`);
  const childProperties = childItem.locator('fieldset.oo-pdf-layer-details');
  await expect(childProperties).toHaveJSProperty('disabled', false);
  expect(await childProperties.locator('input:enabled, select:enabled, textarea:enabled, button:enabled').count()).toBeGreaterThan(0);
  await expect(childItem.getByRole('button', { name: 'Hide layer in editor', exact: true })).toBeEnabled();
  await expect(childItem.getByRole('button', { name: 'Lock layer', exact: true })).toBeEnabled();
  await expect(await layerMenuItem(childItem, 'Duplicate')).toBeEnabled();
  await expect(childItem).not.toContainText(/inside a group.*cannot be edited separately/i);
  const beforeDelete = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision));
  await layerAction(childItem, 'Delete');
  await expect.poll(() => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision))).toBe(beforeDelete + 1);
  await page.getByRole('button', { name: 'Undo', exact: true }).last().click();
  await expect.poll(() => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision))).toBe(beforeDelete + 2);

  // Keyboard navigation of the hierarchy happens in the Layers list.
  await showInspectorTab(page, 'Layers');
  if (await expand.getAttribute('aria-expanded') !== 'true') await expand.click();
  await expect(expand).toHaveAttribute('aria-expanded', 'true');
  await childRow.focus();
  await page.keyboard.press('Escape');
  await expect(stableParent.locator('.oo-pdf-layer-row')).toHaveAttribute('aria-pressed', 'true');
  await expect(stableParent).toHaveAttribute('aria-expanded', 'true');
  await expect(stableParent.locator('.oo-pdf-layer-row')).toBeFocused();
  await expect(stableParent).toHaveAttribute('aria-selected', 'true');
  await expect(stableParent).not.toContainText('Objects inside PDF groups cannot be reordered separately');
  await expect(stableParent).not.toContainText('This PDF content is not uniquely matched to one reorderable object');
  await expect(tree.locator('[role="treeitem"][aria-level="1"]')).toHaveCount(1);
  await page.keyboard.press('ArrowRight');
  await expect(childRow).toBeFocused();
  await expect(children.first()).toHaveAttribute('aria-selected', 'true');
  await expect(stableParent).toHaveAttribute('aria-selected', 'false');
  await page.keyboard.press('ArrowDown');
  const secondChild = children.nth(1);
  await expect(secondChild.locator('.oo-pdf-layer-row')).toBeFocused();
  await expect(secondChild).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowLeft');
  await expect(stableParent.locator('.oo-pdf-layer-row')).toBeFocused();
  await expect(stableParent).toHaveAttribute('aria-selected', 'true');
  const screenshot = testInfo.outputPath('native-group-hierarchy-390.png');
  await page.screenshot({ path: screenshot, fullPage: true });
  await testInfo.attach('native-group-hierarchy-390', { path: screenshot, contentType: 'image/png' });

  await expand.focus();
  await page.keyboard.press('Enter');
  await expect(expand).toHaveAttribute('aria-expanded', 'false');
  await expect(children).toHaveCount(0);
  // Undo must restore source rows, while Redo must hide their stale aliases
  // again. The group never becomes an extra row alongside its own members.
  await page.getByRole('button', { name: 'Undo', exact: true }).last().click();
  await expect.poll(() => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision))).toBe(beforeDelete + 3);
  await showInspectorTab(page, 'Layers');
  await expect(tree.locator('[role="treeitem"][aria-level="1"]')).toHaveCount(originalTextCount);
  await expect(tree.locator('.oo-pdf-native-group-toggle')).toHaveCount(0);
  await redoFromChrome(page);
  await expect.poll(() => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision))).toBe(beforeDelete + 4);
  await showInspectorTab(page, 'Layers');
  await expect(tree.locator('[role="treeitem"][aria-level="1"]')).toHaveCount(1);
  await expect(tree.locator('.oo-pdf-native-group-toggle')).toHaveCount(1);
});

test('expanding a group keeps Forward bound to its page-level neighbor through export and undo', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const source = await PDFDocument.create();
  source.addPage([200, 120]).drawRectangle({ x: 0, y: 0, width: 200, height: 120, color: rgb(0, 0, 1) });
  const document = await PDFDocument.create();
  const embedded = (await document.embedPdf(await source.save(), [0]))[0];
  const sheet = document.addPage([420, 320]);
  sheet.drawPage(embedded, { x: 80, y: 80, width: 200, height: 120 });
  sheet.drawRectangle({ x: 120, y: 100, width: 140, height: 80, color: rgb(1, 0, 0) });
  const fixture = testInfo.outputPath('group-stack.pdf');
  writeFileSync(fixture, await document.save({ useObjectStreams: false }));
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);
  await selectAllObjects(page);
  await openLayers(page);
  const inspector = page.getByRole('complementary', { name: 'Layers and properties' });
  await inspector.getByRole('tab', { name: 'Layers', exact: true }).click();
  // The group is expanded in the Layers list; its actions are shown under Properties, which lists the selected
  // top-level group without its hierarchy (PDF-F47). The row keeps its key in both tabs.
  const groupKey = await inspector.locator('[role="treeitem"][aria-level="1"]')
    .filter({ has: page.locator('.oo-pdf-native-group-toggle') }).first().getAttribute('data-layer-key');
  if (!groupKey) throw new Error('Native group row has no stable layer key.');
  const group = inspector.locator(`[role="treeitem"][data-layer-key=${JSON.stringify(groupKey)}]`);
  await group.locator('.oo-pdf-layer-row').click();
  await expect(inspector.getByRole('tab', { name: 'Properties', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(await layerMenuItem(group, 'Bring forward')).toBeEnabled();
  await closeLayerMenu(page);
  await inspector.getByRole('tab', { name: 'Layers', exact: true }).click();
  await group.locator('.oo-pdf-native-group-toggle').click();
  await expect(group).toHaveAttribute('aria-expanded', 'true');
  await expect(inspector.locator('[role="treeitem"][aria-level="2"]').first()).toBeVisible();
  await inspector.getByRole('tab', { name: 'Properties', exact: true }).click();
  await expect(await layerMenuItem(group, 'Bring forward')).toBeEnabled();
  await closeLayerMenu(page);
  await expect(group).not.toContainText('Objects inside PDF groups cannot be reordered separately');
  const exportPdf = (label: string) => clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), label);
  const raster = (path: string) => execFileSync('pdftoppm', ['-f', '1', '-l', '1', '-singlefile', '-r', '72', path], { maxBuffer: 16 * 1024 * 1024 });
  const baseline = await exportPdf('group-stack-baseline');
  const baselineRaster = raster(baseline.path);
  const before = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision));
  await layerAction(group, 'Bring forward');
  await expect.poll(() => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision))).toBe(before + 1);
  const moved = await exportPdf('group-stack-forward');
  expect(raster(moved.path).equals(baselineRaster)).toBe(false);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(() => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision))).toBe(before + 2);
  const restored = await exportPdf('group-stack-restored');
  expect(raster(restored.path).equals(baselineRaster)).toBe(true);
});

test('imported physical Form exposes editable depth-two descendants but no unsafe Ungroup authority', async ({ page }, testInfo) => {
  const source = await PDFDocument.create();
  const sourcePage = source.addPage([240, 120]);
  sourcePage.drawRectangle({ x: 20, y: 20, width: 180, height: 70, color: rgb(0.15, 0.55, 0.85) });
  sourcePage.drawText('Imported hierarchy', { x: 38, y: 49, size: 19 });
  const middle = await PDFDocument.create();
  const middleEmbedded = (await middle.embedPdf(await source.save(), [0]))[0];
  middle.addPage([320, 200]).drawPage(middleEmbedded, { x: 40, y: 30, width: 240, height: 120 });
  const target = await PDFDocument.create();
  const embedded = (await target.embedPdf(await middle.save(), [0]))[0];
  target.addPage([480, 320]).drawPage(embedded, { x: 80, y: 70, width: 320, height: 160 });
  const fixture = testInfo.outputPath('imported-native-form.pdf');
  writeFileSync(fixture, await target.save({ useObjectStreams: false }));

  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);
  await selectAllObjects(page);
  await showInspectorTab(page, 'Layers');
  const inspector = page.getByRole('complementary', { name: 'Layers and properties' });
  const tree = inspector.getByRole('tree', { name: 'PDF layers' });
  const parent = tree.getByRole('treeitem').filter({ has: page.locator('.oo-pdf-native-group-toggle') }).first();
  const key = await parent.getAttribute('data-layer-key');
  if (!key) throw new Error('Imported Form row has no stable layer key.');
  const stableParent = tree.locator(`[role="treeitem"][data-layer-key=${JSON.stringify(key)}]`);
  const baseline = await clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    'imported-nested-form-baseline',
  );
  const baselineRaster = execFileSync(
    'pdftoppm', ['-f', '1', '-l', '1', '-singlefile', '-r', '72', baseline.path],
    { maxBuffer: 16 * 1024 * 1024 },
  );
  await expect(stableParent.locator('.oo-pdf-native-group-toggle .oo-pdf-icon')).toHaveCSS('pointer-events', 'none');
  const parentToggle = stableParent.locator('.oo-pdf-native-group-toggle');
  await parentToggle.focus();
  await page.keyboard.press('Enter');
  await expect(stableParent).toHaveAttribute('aria-expanded', 'true');
  const child = tree.locator('[role="treeitem"][aria-level="2"]').first();
  await expect(child).toBeVisible();
  const childKey = await child.getAttribute('data-layer-key');
  if (!childKey) throw new Error('Nested imported Form row has no stable layer key.');
  const stableChild = tree.locator(`[role="treeitem"][data-layer-key=${JSON.stringify(childKey)}]`);
  // Choosing a row in Layers selects it and shows it under Properties;
  // the hierarchy is navigated in the Layers list.
  await stableChild.locator('.oo-pdf-layer-row').click();
  await expect(inspector.getByRole('tab', { name: 'Properties', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(stableChild.locator('.oo-pdf-layer-row')).toHaveAttribute('aria-pressed', 'true');
  await showInspectorTab(page, 'Layers');
  await expect(stableParent).toHaveAttribute('aria-expanded', 'true');
  await stableChild.locator('.oo-pdf-layer-row').focus();
  await expect(stableChild).toHaveAttribute('aria-selected', 'true');
  await expect(stableParent).toHaveAttribute('aria-selected', 'false');
  await expect(stableChild.locator('.oo-pdf-native-group-toggle')).toHaveCount(1);
  await page.keyboard.press('ArrowRight');
  await expect(stableChild).toHaveAttribute('aria-expanded', 'true');
  const grandchild = tree.locator('[role="treeitem"][aria-level="3"]').first();
  await expect(grandchild).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(grandchild.locator('.oo-pdf-layer-row')).toBeFocused();
  await expect(grandchild).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowLeft');
  await expect(stableChild.locator('.oo-pdf-layer-row')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(stableParent.locator('.oo-pdf-layer-row')).toBeFocused();
  await expect(stableParent).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowRight');
  await expect(stableChild.locator('.oo-pdf-layer-row')).toBeFocused();
  await expect(stableChild).toHaveAttribute('aria-selected', 'true');
  // The selected child's settings are shown under Properties.
  await showInspectorTab(page, 'Properties');
  const childProperties = stableChild.locator('fieldset.oo-pdf-layer-details');
  await expect(childProperties).toHaveJSProperty('disabled', false);
  await expect(stableChild).not.toContainText(/inside a group.*cannot be edited separately/i);
  await expect(stableChild.getByRole('button', { name: 'Hide layer in editor', exact: true })).toBeEnabled();
  await expect(stableChild.getByRole('button', { name: 'Lock layer', exact: true })).toBeEnabled();
  const beforeOpacity = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision));
  const opacity = childProperties.getByLabel('Opacity', { exact: true });
  await opacity.fill('0.55');
  await opacity.blur();
  await expect.poll(() => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision))).toBe(beforeOpacity + 1);
  const changed = await clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    'imported-nested-form-after-child-edit',
  );
  expect(execFileSync(
    'pdftoppm', ['-f', '1', '-l', '1', '-singlefile', '-r', '72', changed.path],
    { maxBuffer: 16 * 1024 * 1024 },
  ).equals(baselineRaster)).toBe(false);
  await showInspectorTab(page, 'Layers');
  // Under Properties the selected top-level Form is listed without its hierarchy (PDF-F47): find it by its key.
  const refreshedKey = await tree.getByRole('treeitem').filter({
    has: page.locator('.oo-pdf-native-group-toggle'),
  }).first().getAttribute('data-layer-key');
  if (!refreshedKey) throw new Error('Imported Form row has no stable layer key after the edit.');
  const refreshedParent = tree.locator(`[role="treeitem"][data-layer-key=${JSON.stringify(refreshedKey)}]`);
  await refreshedParent.locator('.oo-pdf-layer-row').click();
  await expect(inspector.getByRole('tab', { name: 'Properties', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(refreshedParent.getByRole('button', { name: 'Hide layer in editor', exact: true })).toBeEnabled();
  await expect(refreshedParent.getByRole('button', { name: 'Lock layer', exact: true })).toBeEnabled();
  await expect(refreshedParent.getByRole('button', { name: 'Ungroup', exact: true })).toHaveCount(0);
});
