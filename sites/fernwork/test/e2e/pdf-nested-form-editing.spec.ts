import { expect, Locator, Page, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import {
  PDFDocument, StandardFonts, concatTransformationMatrix, drawObject, popGraphicsState, pushGraphicsState,
} from 'pdf-lib';
import {
  clickAndDownload, clickDocTab, openLayers, openPdfTools, openPropertySection, selectAllObjects, uploadPdf,
  redoFromChrome, layerAction, layerMenuItem, closeLayerMenu } from './util';

const textBox = (page: Page, sourceText: string) =>
  page.locator(`.oo-pdf-textbox[data-source-text=${JSON.stringify(sourceText)}]`);
const revision = (page: Page) =>
  page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
const pdfText = (path: string) => execFileSync('pdftotext', ['-raw', path, '-'], { encoding: 'utf8' });
const raster = (path: string) => execFileSync(
  'pdftoppm', ['-f', '1', '-l', '1', '-singlefile', '-r', '72', path],
  { maxBuffer: 16 * 1024 * 1024 },
);
const rasterCrop = (path: string, x: number, y: number, width: number, height: number) => execFileSync(
  'pdftoppm', [
    '-f', '1', '-l', '1', '-singlefile', '-r', '72',
    '-x', String(x), '-y', String(y), '-W', String(width), '-H', String(height), path,
  ],
  { maxBuffer: 4 * 1024 * 1024 },
);

async function openFixture(page: Page, path: string) {
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await selectAllObjects(page);
  const drawer = page.locator('.oo-pdf-drawer');
  if (await drawer.evaluate(node => node.classList.contains('is-open'))) {
    await drawer.getByRole('button', { name: 'Close', exact: true }).click();
  }
}

async function replaceText(page: Page, sourceText: string, replacement: string) {
  const item = textBox(page, sourceText).first();
  await expect(item).toBeVisible({ timeout: 30_000 });
  const before = await revision(page);
  await item.dblclick();
  const editor = page.locator('.oo-pdf-textbox textarea');
  await expect(editor).toHaveValue(sourceText);
  await editor.fill(replacement);
  await editor.press('Control+Enter');
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(before + 1);
}

async function writeTextFixture(path: string) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([600, 800]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const form = (content: string, bbox: number[], resources = {}) => pdf.context.register(
    pdf.context.stream(content, { Type: 'XObject', Subtype: 'Form', BBox: bbox, Resources: resources }),
  );
  const textForm = (text: string, shade: string) => form(
    `${shade} rg 0 0 220 54 re f 0 0 0 rg BT /F1 20 Tf 12 18 Td (${text}) Tj ET`,
    [0, 0, 220, 54],
    { Font: { F1: font.ref } },
  );
  const single = page.node.newXObject('Single', textForm('Single use', '0.85 0.95 1'));
  const sharedRef = textForm('Shared form', '1 0.92 0.82');
  const shared = page.node.newXObject('Shared', sharedRef);
  const innerRef = textForm('Depth two', '0.9 1 0.86');
  const outerRef = form('q 1 0 0 1 0 0 cm /Inner Do Q', [0, 0, 220, 54], { XObject: { Inner: innerRef } });
  const outer = page.node.newXObject('Outer', outerRef);
  const place = (name: any, x: number, y: number) => page.pushOperators(
    pushGraphicsState(), concatTransformationMatrix(1, 0, 0, 1, x, y), drawObject(name), popGraphicsState(),
  );
  place(single, 40, 690);
  place(shared, 40, 520);
  place(shared, 320, 420);
  place(outer, 40, 280);
  page.drawText('Top-level sentinel', { x: 40, y: 100, size: 16, font });
  writeFileSync(path, await pdf.save({ useObjectStreams: false }));
}

async function writePathFixture(path: string) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([420, 320]);
  const pathForm = pdf.context.register(pdf.context.stream(
    '0.1 0.3 0.9 rg 20 20 140 90 re f\n0.9 0.15 0.15 rg 80 20 140 90 re f',
    { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 320, 140], Resources: {} },
  ));
  const name = page.node.newXObject('Paths', pathForm);
  page.pushOperators(
    pushGraphicsState(), concatTransformationMatrix(1, 0, 0, 1, 50, 100), drawObject(name), popGraphicsState(),
  );
  writeFileSync(path, await pdf.save({ useObjectStreams: false }));
}

async function writeWordLikeFragmentFixture(path: string) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([600, 800]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const form = pdf.context.register(pdf.context.stream([
    'BT /F1 20 Tf 20 96 Td (Au) Tj (\\337) Tj (enanlagen:) Tj ET',
    'BT /F1 15 Tf 20 62 Td (Unchanged first line) Tj ET',
    'BT /F1 15 Tf 20 34 Td (Unchanged second line) Tj ET',
  ].join('\n'), {
    Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 500, 140], Resources: { Font: { F1: font.ref } },
  }));
  const name = page.node.newXObject('WordPage', form);
  page.pushOperators(
    pushGraphicsState(), concatTransformationMatrix(1, 0, 0, 1, 40, 600), drawObject(name), popGraphicsState(),
  );
  writeFileSync(path, await pdf.save({ useObjectStreams: false }));
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
});

test('single-use, shared, and depth-two Form text survives history, copy-on-write, and cold re-edit', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const fixture = testInfo.outputPath('nested-form-text.pdf');
  await writeTextFixture(fixture);
  await openFixture(page, fixture);
  const baseline = await clickAndDownload(
    page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'nested-text-baseline',
  );

  await replaceText(page, 'Single use', 'Single edited');
  await replaceText(page, 'Depth two', 'Depth edited');
  let before = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).last().click();
  await expect.poll(() => revision(page)).toBe(before + 1);
  let exported = await clickAndDownload(
    page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'nested-text-undo',
  );
  expect(pdfText(exported.path)).toContain('Depth two');
  before = await revision(page);
  await redoFromChrome(page);
  await expect.poll(() => revision(page)).toBe(before + 1);

  await replaceText(page, 'Shared form', 'Shared changed');
  exported = await clickAndDownload(
    page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'nested-text-edited',
  );
  const text = pdfText(exported.path);
  expect(text).toContain('Single edited');
  expect(text).toContain('Depth edited');
  expect(text).toContain('Top-level sentinel');
  expect(text.match(/Shared form/gu)).toHaveLength(1);
  expect(text.match(/Shared changed/gu)).toHaveLength(1);
  // At 72 dpi PDF points equal pixels. The unedited second placement remains
  // byte-identical while the first placement visibly changes.
  expect(rasterCrop(exported.path, 320, 320, 220, 54).equals(
    rasterCrop(baseline.path, 320, 320, 220, 54),
  )).toBe(true);
  expect(rasterCrop(exported.path, 40, 226, 220, 54).equals(
    rasterCrop(baseline.path, 40, 226, 220, 54),
  )).toBe(false);

  await uploadPdf(page, exported.path);
  await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
  await selectAllObjects(page);
  await replaceText(page, 'Shared form', 'Shared cold');
  const reopened = await clickAndDownload(
    page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'nested-text-cold-reedit',
  );
  const reopenedText = pdfText(reopened.path);
  expect(reopenedText).toContain('Shared changed');
  expect(reopenedText).toContain('Shared cold');
});

test('nested path color and opacity edit, delete, Undo, and Redo regenerate the Form stream', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const fixture = testInfo.outputPath('nested-form-paths.pdf');
  await writePathFixture(fixture);
  await openFixture(page, fixture);
  const baseline = await clickAndDownload(
    page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'nested-path-baseline',
  );
  const inspector = await openLayers(page, 'Layers');
  const tree = inspector.getByRole('tree', { name: 'PDF layers' });
  const parent = tree.getByRole('treeitem').filter({ has: page.locator('.oo-pdf-native-group-toggle') }).first();
  await parent.locator('.oo-pdf-native-group-toggle').click();
  let paths = tree.locator('[role="treeitem"][aria-level="2"]').filter({ hasText: /Path|Shape|Line/i });
  await expect(paths).toHaveCount(2);
  await paths.first().locator('.oo-pdf-layer-row').click();
  const firstDetails = paths.first().locator('fieldset.oo-pdf-layer-details');
  await expect(firstDetails).toHaveJSProperty('disabled', false);
  await openPropertySection(firstDetails, 'Appearance');
  let before = await revision(page);
  await firstDetails.getByLabel('Fill', { exact: true }).fill('#20c060');
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(before + 1);
  await openLayers(page, 'Layers');
  const refreshedParent = tree.getByRole('treeitem').filter({ has: page.locator('.oo-pdf-native-group-toggle') }).first();
  if (await refreshedParent.getAttribute('aria-expanded') !== 'true') {
    await refreshedParent.locator('.oo-pdf-native-group-toggle').click();
  }
  paths = tree.locator('[role="treeitem"][aria-level="2"]').filter({ hasText: /Path|Shape|Line/i });
  await paths.first().locator('.oo-pdf-layer-row').click();
  await openLayers(page, 'Properties');
  before = await revision(page);
  const opacity = inspector.locator('.oo-pdf-layer-item.is-active fieldset.oo-pdf-layer-details')
    .getByLabel('Opacity', { exact: true });
  await opacity.fill('0.45');
  await opacity.blur();
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(before + 1);
  const styled = await clickAndDownload(
    page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'nested-path-styled',
  );
  expect(raster(styled.path).equals(raster(baseline.path))).toBe(false);

  await openLayers(page, 'Layers');
  const deleteParent = tree.getByRole('treeitem').filter({ has: page.locator('.oo-pdf-native-group-toggle') }).first();
  if (await deleteParent.getAttribute('aria-expanded') !== 'true') {
    await deleteParent.locator('.oo-pdf-native-group-toggle').click();
  }
  paths = tree.locator('[role="treeitem"][aria-level="2"]').filter({ hasText: /Path|Shape|Line/i });
  await expect(paths).toHaveCount(2);
  await paths.nth(1).locator('.oo-pdf-layer-row').click();
  before = await revision(page);
  await layerAction(inspector.locator('.oo-pdf-layer-item.is-active'), 'Delete');
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(before + 1);
  const deleted = await clickAndDownload(
    page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'nested-path-deleted',
  );
  expect(raster(deleted.path).equals(raster(styled.path))).toBe(false);

  before = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).last().click();
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(before + 1);
  const restored = await clickAndDownload(
    page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'nested-path-restored',
  );
  expect(raster(restored.path).equals(raster(styled.path))).toBe(true);
  before = await revision(page);
  await redoFromChrome(page);
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(before + 1);
  const redone = await clickAndDownload(
    page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'nested-path-redone',
  );
  expect(raster(redone.path).equals(raster(deleted.path))).toBe(true);
});

test('Word-like fragmented Form text replaces with an outside-font glyph through Undo, Redo, and cold re-edit', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const fixture = testInfo.outputPath('word-like-fragmented-form.pdf');
  await writeWordLikeFragmentFixture(fixture);
  await openFixture(page, fixture);
  const source = 'Außenanlagen:';
  const replacement = 'Außenanlagen: Süd Ω';
  const before = await revision(page);
  await replaceText(page, source, replacement);
  expect(await revision(page)).toBe(before + 1);
  let exported = await clickAndDownload(
    page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'word-like-replaced',
  );
  let text = pdfText(exported.path);
  expect(text.match(/Außenanlagen: Süd Ω/gu)).toHaveLength(1);
  expect(text).toContain('Unchanged first line');
  expect(text).toContain('Unchanged second line');
  execFileSync('qpdf', ['--check', exported.path]);

  let current = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).last().click();
  await expect.poll(() => revision(page)).toBe(current + 1);
  exported = await clickAndDownload(
    page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'word-like-undo',
  );
  expect(pdfText(exported.path)).toContain(source);
  current = await revision(page);
  await redoFromChrome(page);
  await expect.poll(() => revision(page)).toBe(current + 1);
  exported = await clickAndDownload(
    page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'word-like-redo',
  );
  expect(pdfText(exported.path).match(/Außenanlagen: Süd Ω/gu)).toHaveLength(1);

  await uploadPdf(page, exported.path);
  await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
  await selectAllObjects(page);
  await replaceText(page, replacement, 'Außenanlagen: Süd Ω neu');
  const cold = await clickAndDownload(
    page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'word-like-cold-reedit',
  );
  expect(pdfText(cold.path).match(/Außenanlagen: Süd Ω neu/gu)).toHaveLength(1);
  execFileSync('qpdf', ['--check', cold.path]);
});

test('font conversion and duplicate insert replacement children into the same Form', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const fixture = testInfo.outputPath('nested-form-font-duplicate.pdf');
  await writeTextFixture(fixture);
  await openFixture(page, fixture);

  await textBox(page, 'Single use').click();
  let inspector = await openLayers(page, 'Properties');
  let details = inspector.locator('.oo-pdf-layer-item.is-active fieldset.oo-pdf-layer-details');
  const font = details.getByRole('combobox', { name: 'Font', exact: true });
  await expect(font).toBeEnabled();
  const originalFont = await font.getAttribute('data-value');
  await font.click();
  const picker = page.getByRole('listbox', { name: 'Font' });
  const replacementFont = await picker.locator('[role="option"]:not([disabled])').evaluateAll((options, current) =>
    options.map(option => (option as HTMLElement).dataset.value || '').find(value => value && value !== current) || '', originalFont);
  expect(replacementFont).not.toBe('');
  let before = await revision(page);
  await picker.locator(`[role="option"][data-value="${replacementFont}"]`).click();
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(before + 1);

  await textBox(page, 'Single use').click();
  inspector = await openLayers(page, 'Properties');
  const duplicate = await layerMenuItem(inspector.locator('.oo-pdf-layer-item.is-active'), 'Duplicate');
  await expect(duplicate).toBeEnabled();
  before = await revision(page);
  await duplicate.click();
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(before + 1);

  const exported = await clickAndDownload(
    page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'nested-font-duplicate',
  );
  expect(pdfText(exported.path).match(/Single use/gu)).toHaveLength(2);
  execFileSync('qpdf', ['--check', exported.path]);
});

test('Forward and Backward move a child only within its Form paint stack', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const fixture = testInfo.outputPath('nested-form-reorder.pdf');
  await writePathFixture(fixture);
  await openFixture(page, fixture);
  const baseline = await clickAndDownload(
    page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'nested-reorder-baseline',
  );
  const inspector = await openLayers(page, 'Layers');
  const tree = inspector.getByRole('tree', { name: 'PDF layers' });
  const group = tree.getByRole('treeitem').filter({ has: page.locator('.oo-pdf-native-group-toggle') }).first();
  await group.locator('.oo-pdf-native-group-toggle').click();
  let children = tree.locator('[role="treeitem"][aria-level="2"]').filter({ hasText: /Path|Shape|Line/u });
  await expect(children).toHaveCount(2);
  await children.first().locator('.oo-pdf-layer-row').click();
  let active = inspector.locator('.oo-pdf-layer-item.is-active');
  const forward = await layerMenuItem(active, 'Bring forward');
  await expect(forward).toBeEnabled();
  let before = await revision(page);
  await forward.click();
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(before + 1);
  const moved = await clickAndDownload(
    page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'nested-reorder-forward',
  );
  expect(raster(moved.path).equals(raster(baseline.path))).toBe(false);

  await openLayers(page, 'Layers');
  const refreshedGroup = tree.getByRole('treeitem').filter({ has: page.locator('.oo-pdf-native-group-toggle') }).first();
  if (await refreshedGroup.getAttribute('aria-expanded') !== 'true') await refreshedGroup.locator('.oo-pdf-native-group-toggle').click();
  children = tree.locator('[role="treeitem"][aria-level="2"]').filter({ hasText: /Path|Shape|Line/u });
  let backward: Locator | null = null;
  for (let index = 0; index < await children.count(); index += 1) {
    await children.nth(index).locator('.oo-pdf-layer-row').click();
    active = inspector.locator('.oo-pdf-layer-item.is-active');
    backward = await layerMenuItem(active, 'Send backward');
    if (await backward.isEnabled()) break;
    await closeLayerMenu(page);
    await openLayers(page, 'Layers');
  }
  if (!backward) throw new Error('No child of the group to send backward.');
  await expect(backward).toBeEnabled();
  before = await revision(page);
  await backward.click();
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(before + 1);
  const restored = await clickAndDownload(
    page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'nested-reorder-backward',
  );
  expect(raster(restored.path).equals(raster(baseline.path))).toBe(true);
  execFileSync('qpdf', ['--check', restored.path]);
});

test('text edited inside a Form with its own /Matrix stays in place', async ({ page }, testInfo) => {
  // PDFium writes a regenerated Form's children with /Matrix folded in while
  // /Matrix stays in the dictionary; the edited line moved by the matrix again.
  test.setTimeout(180_000);
  const fixture = testInfo.outputPath('nested-form-matrix.pdf');
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([600, 800]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const form = pdf.context.register(pdf.context.stream(
    'BT /F1 20 Tf 12 18 Td (Matrix form line) Tj ET',
    { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 260, 60], Matrix: [1.5, 0, 0, 1.5, 30, 20], Resources: { Font: { F1: font.ref } } },
  ));
  const name = sheet.node.newXObject('MatrixForm', form);
  sheet.pushOperators(pushGraphicsState(), concatTransformationMatrix(1, 0, 0, 1, 40, 600), drawObject(name), popGraphicsState());
  sheet.drawText('Top-level sentinel', { x: 40, y: 100, size: 16, font });
  writeFileSync(fixture, await pdf.save({ useObjectStreams: false }));
  const wordBox = (path: string, word: string) => {
    const xml = execFileSync('pdftotext', ['-bbox', path, '-'], { encoding: 'utf8' });
    // yMax: the word's bottom edge; its top depends on the replacement font's ascent.
    const match = xml.match(new RegExp(`<word xMin="([\\d.]+)" yMin="[\\d.]+" xMax="[\\d.]+" yMax="([\\d.]+)">${word}</word>`, 'u'));
    return match ? { x: Number(match[1]), y: Number(match[2]) } : null;
  };
  const original = wordBox(fixture, 'Matrix');
  expect(original).not.toBeNull();

  await openFixture(page, fixture);
  await replaceText(page, 'Matrix form line', 'Matrix form edited');
  const exported = await clickAndDownload(
    page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'nested-form-matrix-edited',
  );
  const edited = wordBox(exported.path, 'Matrix');
  expect(edited).not.toBeNull();
  expect(Math.abs(edited!.x - original!.x)).toBeLessThan(2);
  expect(Math.abs(edited!.y - original!.y)).toBeLessThan(2);
  expect(pdfText(exported.path)).toContain('Matrix form edited');
});
