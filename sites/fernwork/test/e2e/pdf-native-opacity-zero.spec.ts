import { expect, test, type Locator, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDict, PDFDocument, PDFName, PDFNumber } from 'pdf-lib';
import { clickAndDownload, openPdfTools, uploadPdf, openLayers, openPropertySection, selectAllObjects, clickDocTab } from './util';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
});

async function createFixture(path: string) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([260, 140]);
  const state = pdf.context.register(pdf.context.obj({
    Type: 'ExtGState', ca: 0.4, CA: 0.8, BM: 'Multiply',
  }));
  const siblingState = pdf.context.register(pdf.context.obj({
    Type: 'ExtGState', ca: 0.3, CA: 0.6,
  }));
  page.node.set(PDFName.of('Resources'), pdf.context.obj({
    ExtGState: { TargetState: state, SiblingState: siblingState },
  }));
  page.node.addContentStream(pdf.context.register(pdf.context.flateStream([
    'q /TargetState gs .1 .2 .3 .4 k 20 35 90 45 re B Q',
    'q /SiblingState gs 0 1 0 rg 160 35 55 45 re f Q',
  ].join('\n'))));
  writeFileSync(path, await pdf.save({ useObjectStreams: false }));
}

async function revision(page: Page) {
  return page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision));
}

async function openOriginalLayers(page: Page) {
  const inspector = page.getByRole('complementary', { name: 'Layers and properties' });
  if (!await inspector.isVisible()) await openLayers(page);
  await expect(inspector).toBeVisible();
  const original = inspector.getByRole('tab', { name: 'Layers', exact: true });
  if (await original.isVisible()) await original.click();
  return inspector.getByRole('tree', { name: 'PDF layers' });
}

async function activePathRow(tree: Locator) {
  const rows = tree.getByRole('treeitem').filter({ hasText: /Path|Shape|Line/i });
  await expect(rows).toHaveCount(2);
  const row = rows.first();
  await row.locator('.oo-pdf-layer-row').click();
  await expect(row.locator('.oo-pdf-layer-row')).toHaveAttribute('aria-pressed', 'true');
  await openPropertySection(row, 'Appearance');
  return row;
}

// The index stands in the row's Object info; read it there, not from the row's whole text (other values follow it).
async function objectIndexOf(row: Locator) {
  return Number(/Object index:\s*(\d+)/u.exec(await row.locator('.oo-pdf-layer-info').first().textContent() || '')?.[1]);
}

async function nativeObjectRowByIndex(tree: Locator, label: RegExp, objectIndex: number) {
  const rows = tree.getByRole('treeitem').filter({ hasText: label });
  await expect(rows).toHaveCount(2);
  const count = await rows.count();
  for (let index = 0; index < count; index += 1) {
    await rows.nth(index).locator('.oo-pdf-layer-row').click();
    // A click in Layers opens the object's properties; its Appearance section holds the object index.
    const active = tree.locator('.oo-pdf-layer-item.is-active');
    await expect(active.locator('.oo-pdf-layer-details')).toBeAttached();
    await openPropertySection(active, 'Appearance');
    if (await objectIndexOf(active) === objectIndex) return active;
    await tree.page().getByRole('complementary', { name: 'Layers and properties' }).getByRole('tab', { name: 'Layers', exact: true }).click();
  }
  throw new Error(`No ${label} Layers row resolved to native object index ${objectIndex}.`);
}

async function hasZeroGraphicsState(bytes: Uint8Array) {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  const resources = pdf.getPage(0).node.Resources();
  if (!resources) return false;
  const states = resources.lookup(PDFName.of('ExtGState'), PDFDict);
  return states.values().some(value => {
    const state = pdf.context.lookup(value, PDFDict);
    const fill = state.lookupMaybe(PDFName.of('ca'), PDFNumber)?.asNumber();
    const stroke = state.lookupMaybe(PDFName.of('CA'), PDFNumber)?.asNumber();
    return fill === 0 && stroke === 0;
  });
}

async function createImageFixture(path: string) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([260, 140]);
  const png = Uint8Array.from(Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lW1Z4QAAAABJRU5ErkJggg==',
    'base64',
  ));
  const image = await pdf.embedPng(png);
  const state = pdf.context.register(pdf.context.obj({
    Type: 'ExtGState', ca: 0.4, CA: 0.8, BM: 'Multiply',
  }));
  page.node.set(PDFName.of('Resources'), pdf.context.obj({
    XObject: { SourceImage: image.ref }, ExtGState: { SourceState: state },
  }));
  page.node.addContentStream(pdf.context.register(pdf.context.flateStream(
    'q /SourceState gs 90 0 0 60 45 40 cm /SourceImage Do Q',
  )));
  writeFileSync(path, await pdf.save({ useObjectStreams: false }));
}

async function graphicsStateChannels(bytes: Uint8Array) {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  const resources = pdf.getPage(0).node.Resources();
  if (!resources) return [];
  const states = resources.lookupMaybe(PDFName.of('ExtGState'), PDFDict);
  if (!states) return [];
  return states.values().map(value => {
    const state = pdf.context.lookup(value, PDFDict);
    return {
      fill: state.lookupMaybe(PDFName.of('ca'), PDFNumber)?.asNumber() ?? 1,
      stroke: state.lookupMaybe(PDFName.of('CA'), PDFNumber)?.asNumber() ?? 1,
    };
  });
}

test('native object reaches zero, remains selectable in Layers, restores fully and survives Undo plus cold reopen', async ({ page }, testInfo) => {
  const fixture = testInfo.outputPath('native-opacity-zero-source.pdf');
  await createFixture(fixture);
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);
  await selectAllObjects(page);
  let tree = await openOriginalLayers(page);
  let row = await activePathRow(tree);
  const selectedObjectIndex = await objectIndexOf(row);
  expect(Number.isSafeInteger(selectedObjectIndex)).toBe(true);
  const stableLayerKey = await row.getAttribute('data-layer-key');
  expect(stableLayerKey).toBeTruthy();
  // Bind the current-document identity immediately. `.first()` is a live
  // locator and the edited row may move within the Original stack.
  row = tree.locator(`[role="treeitem"][data-layer-key=${JSON.stringify(stableLayerKey)}]`);
  const layerOrderBeforeOpacity = await tree.getByRole('treeitem').evaluateAll(items =>
    items.map(item => item.getAttribute('data-layer-key')));
  let opacity = row.getByLabel('Opacity', { exact: true });
  await expect(opacity).toHaveAttribute('min', '0');

  let before = await revision(page);
  await opacity.focus();
  await opacity.press('Home');
  await opacity.blur();
  await expect.poll(() => revision(page)).toBe(before + 1);
  await expect(opacity).toHaveValue('0');
  expect(await tree.getByRole('treeitem').evaluateAll(items =>
    items.map(item => item.getAttribute('data-layer-key')))).toEqual(layerOrderBeforeOpacity);
  await expect(row).toBeVisible();
  await expect(row.locator('.oo-pdf-layer-row')).toHaveAttribute('aria-pressed', 'true');
  await page.screenshot({ path: testInfo.outputPath('native-path-zero-selected.png') });

  before = await revision(page);
  await opacity.focus();
  await opacity.press('End');
  await opacity.blur();
  await expect.poll(() => revision(page)).toBe(before + 1);
  await expect(opacity).toHaveValue('1');

  before = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).last().click();
  await expect.poll(() => revision(page)).toBe(before + 1);
  row = tree.locator(`[role="treeitem"][data-layer-key=${JSON.stringify(stableLayerKey)}]`);
  await expect(row.locator('.oo-pdf-layer-row')).toHaveAttribute('aria-pressed', 'true');
  await expect(row.locator('.oo-pdf-layer-row')).toHaveAttribute('aria-expanded', 'true');
  opacity = row.getByLabel('Opacity', { exact: true });
  await expect(opacity).toHaveValue('0');

  const exported = await clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    'native-opacity-zero',
  );
  expect(await hasZeroGraphicsState(exported.bytes)).toBe(true);

  await uploadPdf(page, exported.path);
  await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
  await selectAllObjects(page);
  tree = await openOriginalLayers(page);
  // A reopened document has a new random page component in its layer key.
  // Resolve the fixture's unique physical identity instead of reusing it.
  row = await nativeObjectRowByIndex(tree, /Path|Shape|Line/i, selectedObjectIndex);
  await expect(row).toBeVisible({ timeout: 30_000 });
  await expect(row.locator('.oo-pdf-layer-row')).toHaveAttribute('aria-pressed', 'true');
  opacity = row.getByLabel('Opacity', { exact: true });
  await expect(opacity).toHaveValue('0');

  before = await revision(page);
  await opacity.focus();
  await opacity.press('End');
  await opacity.blur();
  await expect.poll(() => revision(page)).toBe(before + 1);
  await expect(opacity).toHaveValue('1');
  before = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).last().click();
  await expect.poll(() => revision(page)).toBe(before + 1);
  await expect(row.locator('.oo-pdf-layer-row')).toHaveAttribute('aria-pressed', 'true');
  await expect(row.locator('.oo-pdf-layer-row')).toHaveAttribute('aria-expanded', 'true');
  await expect(row.getByLabel('Opacity', { exact: true })).toHaveValue('0');
});

test('native image opacity preserves source channels through move, reaches zero with visible handles and survives Undo plus cold reopen', async ({ page }, testInfo) => {
  const fixture = testInfo.outputPath('native-image-opacity-source.pdf');
  await createImageFixture(fixture);
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);
  await selectAllObjects(page);
  let tree = await openOriginalLayers(page);
  let row = tree.getByRole('treeitem').filter({ hasText: /Image/i }).first();
  await expect(row).toBeVisible();
  await row.locator('.oo-pdf-layer-row').click();
  await openPropertySection(row, 'Appearance');
  const stableLayerKey = await row.getAttribute('data-layer-key');
  expect(stableLayerKey).toBeTruthy();
  row = tree.locator(`[role="treeitem"][data-layer-key=${JSON.stringify(stableLayerKey)}]`);
  let opacity = row.getByLabel('Opacity', { exact: true });
  await expect(opacity).toHaveAttribute('min', '0');
  await expect(opacity).toHaveValue(/0\.4/);

  const imageBox = page.locator('.oo-pdf-imagebox').first();
  await expect(imageBox).toBeVisible();
  const beforeMoveBox = await imageBox.boundingBox();
  expect(beforeMoveBox).toBeTruthy();
  let before = await revision(page);
  await page.mouse.move(beforeMoveBox!.x + beforeMoveBox!.width / 2, beforeMoveBox!.y + beforeMoveBox!.height / 2);
  await page.mouse.down();
  await page.mouse.move(beforeMoveBox!.x + beforeMoveBox!.width / 2 + 24, beforeMoveBox!.y + beforeMoveBox!.height / 2 + 18, { steps: 5 });
  await page.mouse.up();
  await expect.poll(() => revision(page)).toBe(before + 1);
  await expect(opacity).toHaveValue(/0\.4/);
  await expect(imageBox).toHaveCSS('opacity', '1');
  const moved = await clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    'native-image-opacity-moved',
  );
  expect((await graphicsStateChannels(moved.bytes)).some(channel =>
    Math.abs(channel.fill - 0.4) < 0.001 && Math.abs(channel.stroke - 0.8) < 0.001)).toBe(true);

  before = await revision(page);
  await opacity.focus();
  await opacity.press('Home');
  await opacity.blur();
  await expect.poll(() => revision(page)).toBe(before + 1);
  await expect(opacity).toHaveValue('0');
  await expect(imageBox).toHaveCSS('opacity', '1');
  await expect(imageBox.locator('.oo-pdf-resize')).toHaveCount(4);
  await expect(imageBox.locator('.oo-pdf-resize').first()).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('native-image-zero-selected.png') });

  before = await revision(page);
  await opacity.focus();
  await opacity.press('End');
  await opacity.blur();
  await expect.poll(() => revision(page)).toBe(before + 1);
  await expect(opacity).toHaveValue('1');
  before = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).last().click();
  await expect.poll(() => revision(page)).toBe(before + 1);
  row = tree.locator(`[role="treeitem"][data-layer-key=${JSON.stringify(stableLayerKey)}]`);
  await expect(row.locator('.oo-pdf-layer-row')).toHaveAttribute('aria-pressed', 'true');
  await expect(row.locator('.oo-pdf-layer-row')).toHaveAttribute('aria-expanded', 'true');
  opacity = row.getByLabel('Opacity', { exact: true });
  await expect(opacity).toHaveValue('0');

  const zero = await clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    'native-image-opacity-zero',
  );
  expect((await graphicsStateChannels(zero.bytes)).some(channel => channel.fill === 0 && channel.stroke === 0)).toBe(true);
  await uploadPdf(page, zero.path);
  await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
  await selectAllObjects(page);
  tree = await openOriginalLayers(page);
  // This fixture has exactly one physical Image layer. Its document-scoped
  // layer key is intentionally regenerated on cold upload.
  row = tree.getByRole('treeitem').filter({ hasText: /Image/i }).first();
  await expect(row).toBeVisible({ timeout: 30_000 });
  await row.locator('.oo-pdf-layer-row').click();
  await expect(row.getByLabel('Opacity', { exact: true })).toHaveValue('0');
  await expect(page.locator('.oo-pdf-imagebox').first()).toHaveCSS('opacity', '1');
});
