import { expect, test, type Locator, type Page } from '@playwright/test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream,
  StandardFonts,
} from 'pdf-lib';
import { clickAndDownload, openLayers, openPdfTools, openPropertySection, selectAllObjects, uploadPdf, layerMenuItem, MISSING_PRIVATE_PDF, privatePdf, privateText } from './util';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
});

async function createGlyphFixture(path: string) {
  const document = await PDFDocument.create();
  const page = document.addPage([420, 260]);
  const font = await document.embedFont(StandardFonts.Helvetica);
  const context = document.context;
  const full = context.register(context.obj({ Type: 'ExtGState', ca: 1, CA: 0.8 }));
  const half = context.register(context.obj({ Type: 'ExtGState', ca: 0.5, CA: 0.3 }));
  page.node.set(PDFName.of('Resources'), context.obj({
    Font: { F1: font.ref },
    ExtGState: { Full: full, Half: half },
  }));
  const commands = [
    'q 0.95 0.82 0.2 rg 35 92 270 82 re f Q',
    'BT /F1 38 Tf',
  ];
  let x = 72;
  for (const [index, glyph] of [...'MULTI'].entries()) {
    commands.push(`/${index % 2 ? 'Half' : 'Full'} gs 0.05 0.1 0.18 rg 1 0 0 1 ${x} 122 Tm (${glyph}) Tj`);
    x += 35;
  }
  commands.push(
    'ET',
    'q 0.08 0.65 0.82 rg 130 105 175 62 re f Q',
  );
  page.node.addContentStream(context.register(context.flateStream(commands.join('\n'))));
  writeFileSync(path, await document.save({ useObjectStreams: false }));
}

function contentText(bytes: Uint8Array) {
  return PDFDocument.load(bytes, { updateMetadata: false }).then(document => {
    const contents = document.getPage(0).node.lookup(PDFName.of('Contents'));
    const streams = contents instanceof PDFArray
      ? contents.asArray().map(value => document.context.lookup(value))
      : [document.context.lookup(contents)];
    return streams.map(stream => {
      if (!(stream instanceof PDFRawStream)) throw new Error('Expected a raw page content stream.');
      return Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1');
    }).join('\n');
  });
}

async function effectiveAlphaPairs(bytes: Uint8Array) {
  const document = await PDFDocument.load(bytes, { updateMetadata: false });
  const content = await contentText(bytes);
  const resources = document.getPage(0).node.Resources();
  const states = resources?.lookupMaybe(PDFName.of('ExtGState'), PDFDict);
  if (!states) throw new Error('Export has no ExtGState resources.');
  const names = [...content.matchAll(/q\s+([\s\S]*?)BT[\s\S]*?Tj[\s\S]*?ET\s+Q/gu)].map(object => {
    const references = [...object[1].matchAll(/\/([^\s/<>()\[\]]+)\s+gs\b/gu)];
    const name = references.at(-1)?.[1];
    if (!name) throw new Error('A text object has no effective ExtGState.');
    return name;
  });
  return names.map(name => {
    const state = states.lookup(PDFName.of(name), PDFDict);
    return {
      fill: state.lookupMaybe(PDFName.of('ca'), PDFNumber)?.asNumber() ?? 1,
      stroke: state.lookupMaybe(PDFName.of('CA'), PDFNumber)?.asNumber() ?? 1,
    };
  });
}

async function revision(page: Page) {
  return page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
}

async function transactionCount(page: Page) {
  return page.evaluate(() => ((window as any).__fernworkPdfSession?.transactionLog || []).length);
}

async function renderedPageCanvasDigest(page: Page) {
  return page.locator('.oo-pdf-sheet[data-page-index="0"] canvas').evaluateAll(nodes => nodes.map(node => {
    const canvas = node as HTMLCanvasElement;
    if (!canvas.width || !canvas.height) return 'empty';
    const pixels = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
    let hash = 2166136261;
    for (let index = 0; index < pixels.length; index += 1) {
      hash = Math.imul(hash ^ pixels[index], 16777619) >>> 0;
    }
    return `${canvas.width}x${canvas.height}:${hash}`;
  }));
}

async function oneCommit(page: Page, action: () => Promise<unknown>) {
  const beforeRevision = await revision(page);
  const beforeTransactions = await transactionCount(page);
  await action();
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(beforeRevision + 1);
  await expect.poll(() => transactionCount(page), { timeout: 30_000 }).toBe(beforeTransactions + 1);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
}

async function openGenerated(page: Page, path: string) {
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await selectAllObjects(page);
  const target = page.locator('.oo-pdf-textbox').first();
  await expect(target).toBeVisible({ timeout: 30_000 });
  await target.click();
  const inspector = await openLayers(page, 'Properties');
  const item = inspector.locator('.oo-pdf-layer-item.is-active');
  await expect(item).toBeVisible();
  return { target, inspector, item };
}

async function exportPdf(page: Page, name: string) {
  return clickAndDownload(page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), name);
}

function expectPairs(actual: Array<{ fill: number; stroke: number }>, expected: Array<{ fill: number; stroke: number }>) {
  const unique = actual.filter((pair, index) => actual.findIndex(candidate =>
    Math.abs(candidate.fill - pair.fill) < 1e-6 && Math.abs(candidate.stroke - pair.stroke) < 1e-6) === index);
  expect(unique).toHaveLength(expected.length);
  for (const pair of expected) {
    expect(unique.some(candidate => Math.abs(candidate.fill - pair.fill) < 1e-6 &&
      Math.abs(candidate.stroke - pair.stroke) < 1e-6)).toBe(true);
  }
}

function textFillColors(content: string) {
  return [...content.matchAll(/q\s+([\s\S]*?)BT[\s\S]*?Tj[\s\S]*?ET\s+Q/gu)].map(object => {
    const colors = [...object[1].matchAll(/([.\d]+)\s+([.\d]+)\s+([.\d]+)\s+rg\b/gu)];
    const color = colors.at(-1);
    if (!color) throw new Error('A text object has no effective RGB fill.');
    return color.slice(1).map(Number);
  });
}

test('generated one-Tj-per-glyph line hides, scales alpha relatively, recolors every member and restores exact alpha on Undo', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const source = testInfo.outputPath('multiobject-glyphs.pdf');
  await createGlyphFixture(source);
  const { inspector } = await openGenerated(page, source);

  await inspector.getByRole('tab', { name: 'Layers', exact: true }).click();
  let layer = inspector.locator('.oo-pdf-layer-item').filter({ hasText: /MU/u }).first();
  const beforeHide = await renderedPageCanvasDigest(page);
  await layer.getByRole('button', { name: 'Hide layer in editor', exact: true }).click();
  await expect.poll(() => renderedPageCanvasDigest(page), { timeout: 30_000 }).not.toEqual(beforeHide);
  await page.getByRole('button', { name: 'Undo', exact: true }).last().click();
  await expect.poll(() => renderedPageCanvasDigest(page), { timeout: 30_000 }).toEqual(beforeHide);
  await layer.locator('.oo-pdf-layer-row').click();
  await inspector.getByRole('tab', { name: 'Properties', exact: true }).click();
  const item = inspector.locator('.oo-pdf-layer-item.is-active');
  await expect(item).toBeVisible();

  await openPropertySection(item, 'Appearance');
  const opacity = item.getByLabel('Opacity', { exact: true });
  await expect(opacity).toHaveValue('1');
  const beforeOpacity = await revision(page);
  await opacity.fill('0.5');
  await opacity.blur();
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(beforeOpacity + 1);
  const half = await exportPdf(page, 'multiobject-half-alpha');
  expectPairs(await effectiveAlphaPairs(half.bytes), [
    { fill: 0.5, stroke: 0.4 },
    { fill: 0.25, stroke: 0.15 },
  ]);

  await oneCommit(page, () => page.getByRole('button', { name: 'Undo', exact: true }).last().click());
  const restored = await exportPdf(page, 'multiobject-alpha-undone');
  expectPairs(await effectiveAlphaPairs(restored.bytes), [
    { fill: 1, stroke: 0.8 },
    { fill: 0.5, stroke: 0.3 },
  ]);

  await oneCommit(page, () => page.getByRole('button', { name: 'Redo', exact: true }).last().click());
  await expect(item.getByLabel('Opacity', { exact: true })).toHaveValue('0.5');
  await openPropertySection(item, 'Font');
  const color = item.getByLabel('Color', { exact: true });
  await oneCommit(page, () => color.fill('#c02040'));
  const recolored = await exportPdf(page, 'multiobject-recolored');
  const recoloredContent = await contentText(recolored.bytes);
  const colors = textFillColors(recoloredContent);
  expect(colors).toHaveLength(5);
  for (const [red, green, blue] of colors) {
    expect(red).toBeCloseTo(192 / 255, 6);
    expect(green).toBeCloseTo(32 / 255, 6);
    expect(blue).toBeCloseTo(64 / 255, 6);
  }

  const duplicate = await layerMenuItem(item, 'Duplicate');
  await expect(duplicate).toBeEnabled();
  await oneCommit(page, () => duplicate.click());
  expect((await contentText((await exportPdf(page, 'multiobject-duplicated')).bytes)).match(/\bTj\b/gu))
    .toHaveLength(10);
  await oneCommit(page, () => page.getByRole('button', { name: 'Undo', exact: true }).last().click());
  expect((await contentText((await exportPdf(page, 'multiobject-duplicate-undone')).bytes)).match(/\bTj\b/gu))
    .toHaveLength(5);

});

async function expandedTextLayer(page: Page, inspector: Locator) {
  await inspector.getByRole('tab', { name: 'Layers', exact: true }).click();
  const layer = inspector.locator('.oo-pdf-layer-item').filter({ hasText: /MU/u }).first();
  const row = layer.locator('.oo-pdf-layer-row');
  if (await row.getAttribute('aria-expanded') !== 'true') await row.click();
  return layer;
}

test('logical glyph line moves to front/back and by layer drag as one transaction with one-step Undo', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const source = testInfo.outputPath('multiobject-order.pdf');
  await createGlyphFixture(source);
  const { inspector } = await openGenerated(page, source);
  let layer = await expandedTextLayer(page, inspector);

  const toBack = await layerMenuItem(layer, 'Send to back');
  await oneCommit(page, () => toBack.click());
  let ordered = await contentText((await exportPdf(page, 'multiobject-to-back')).bytes);
  expect(ordered.indexOf('BT')).toBeLessThan(ordered.indexOf(' re'));
  await oneCommit(page, () => page.getByRole('button', { name: 'Undo', exact: true }).last().click());

  layer = await expandedTextLayer(page, inspector);
  const toFront = await layerMenuItem(layer, 'Bring to front');
  await oneCommit(page, () => toFront.click());
  ordered = await contentText((await exportPdf(page, 'multiobject-to-front')).bytes);
  expect(ordered.lastIndexOf('BT')).toBeGreaterThan(ordered.lastIndexOf(' re'));
  await oneCommit(page, () => page.getByRole('button', { name: 'Undo', exact: true }).last().click());

  await inspector.getByRole('tab', { name: 'Layers', exact: true }).click();
  const rows = inspector.locator('.oo-pdf-layer-item');
  const sourceRow = rows.filter({ hasText: /MU/u }).first();
  const targetRow = rows.filter({ hasText: /Path|Shape|Line/u }).last();
  const sourceBox = await sourceRow.locator('.oo-pdf-layer-grip').boundingBox();
  const targetBox = await targetRow.boundingBox();
  expect(sourceBox).toBeTruthy();
  expect(targetBox).toBeTruthy();
  await oneCommit(page, async () => {
    await page.mouse.move(sourceBox!.x + 8, sourceBox!.y + 8);
    await page.mouse.down();
    await page.mouse.move(targetBox!.x + 8, targetBox!.y + 8, { steps: 5 });
    await page.mouse.up();
  });
  await oneCommit(page, () => page.getByRole('button', { name: 'Undo', exact: true }).last().click());
});

const privateFixture = privatePdf('type3-booklet');
test('Type 3 booklet logical text lines expose native multi-object operations', async ({ page }) => {
  test.setTimeout(600_000);
  test.skip(!existsSync(privateFixture), MISSING_PRIVATE_PDF);
  await openPdfTools(page, 'document');
  await uploadPdf(page, resolve(privateFixture));
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status', 'open', { timeout: 120_000 },
  );
  const inspector = await openLayers(page, 'Layers');
  const lineText = privateText('type3-booklet', 'line1');
  const line = () => inspector.locator('.oo-pdf-layer-item').filter({ hasText: lineText }).first();
  await expect(line()).toBeVisible({ timeout: 30_000 });
  await line().locator('.oo-pdf-layer-row').click();
  await inspector.getByRole('tab', { name: 'Layers', exact: true }).click();

  const beforeHide = await renderedPageCanvasDigest(page);
  await line().getByRole('button', { name: 'Hide layer in editor', exact: true }).click();
  await expect.poll(() => renderedPageCanvasDigest(page), { timeout: 30_000 }).not.toEqual(beforeHide);
  await page.getByRole('button', { name: 'Undo', exact: true }).last().click();
  await expect.poll(() => renderedPageCanvasDigest(page), { timeout: 30_000 }).toEqual(beforeHide);

  await line().locator('.oo-pdf-layer-row').click();
  await inspector.getByRole('tab', { name: 'Properties', exact: true }).click();
  await openPropertySection(inspector.locator('.oo-pdf-layer-item.is-active'), 'Appearance');
  const opacity = inspector.getByRole('slider', { name: 'Opacity', exact: true }).first();
  await expect(opacity).toBeVisible();
  await oneCommit(page, async () => { await opacity.fill('0.5'); await opacity.blur(); });
  await expect(page.locator('.toast.is-error')).toHaveCount(0);
  await oneCommit(page, () => page.getByRole('button', { name: 'Undo', exact: true }).last().click());

  await inspector.getByRole('tab', { name: 'Layers', exact: true }).click();
  await line().locator('.oo-pdf-layer-row').click();
  const lineToBack = await layerMenuItem(line(), 'Send to back');
  await expect(lineToBack).toBeEnabled();
  await oneCommit(page, () => lineToBack.click());
  await oneCommit(page, () => page.getByRole('button', { name: 'Undo', exact: true }).last().click());

  expect(readFileSync(privateFixture).byteLength).toBeGreaterThan(0);
});

test('Type 3 booklet untouched logical line supports layer drag and one-step Undo', async ({ page }) => {
  test.setTimeout(600_000);
  test.skip(!existsSync(privateFixture), MISSING_PRIVATE_PDF);
  await openPdfTools(page, 'document');
  await uploadPdf(page, resolve(privateFixture));
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status', 'open', { timeout: 120_000 },
  );
  const inspector = await openLayers(page, 'Layers');
  const source = inspector.locator('.oo-pdf-layer-item')
    .filter({ hasText: privateText('type3-booklet', 'line1') }).first();
  const destination = inspector.locator('.oo-pdf-layer-item')
    .filter({ hasText: privateText('type3-booklet', 'line2') }).first();
  await expect(source).toBeVisible({ timeout: 30_000 });
  const sourceBox = await source.locator('.oo-pdf-layer-grip').boundingBox();
  const destinationBox = await destination.boundingBox();
  expect(sourceBox).toBeTruthy();
  expect(destinationBox).toBeTruthy();
  await oneCommit(page, async () => {
    await page.mouse.move(sourceBox!.x + sourceBox!.width / 2, sourceBox!.y + sourceBox!.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(450);
    await page.mouse.move(destinationBox!.x + 40, destinationBox!.y + destinationBox!.height - 4, { steps: 12 });
    await page.mouse.up();
  });
  await oneCommit(page, () => page.getByRole('button', { name: 'Undo', exact: true }).last().click());
});
