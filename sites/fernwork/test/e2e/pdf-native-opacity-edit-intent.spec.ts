import { expect, test, type Locator, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import {
  decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, StandardFonts,
} from 'pdf-lib';
import { clickAndDownload, openPdfTools, uploadPdf, openLayers, selectAllObjects } from './util';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
});

async function fixture(path: string, kind: 'text' | 'path') {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([300, 160]);
  const context = pdf.context;
  const targetState = context.register(context.obj({ Type: 'ExtGState', ca: 0.4, CA: 0.8, BM: 'Multiply' }));
  const siblingState = context.register(context.obj({ Type: 'ExtGState', ca: 0.25, CA: 0.65, BM: 'Normal' }));
  const resources = context.obj({ ExtGState: { TargetGS: targetState, SiblingGS: siblingState } });
  let content: string;
  if (kind === 'text') {
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    resources.set(PDFName.of('Font'), context.obj({ F1: font.ref }));
    content = [
      'q /TargetGS gs /Target BMC BT /F1 22 Tf 1 0 0 1 25 100 Tm (SPLIT ALPHA TARGET) Tj ET EMC Q',
      'q /SiblingGS gs /Sibling BMC BT /F1 20 Tf 1 0 0 1 25 45 Tm (SPLIT ALPHA SIBLING) Tj ET EMC Q',
    ].join('\n');
  } else {
    content = [
      'q /TargetGS gs /Target BMC .1 .2 .3 .4 k 25 90 95 40 re B EMC Q',
      'q /SiblingGS gs /Sibling BMC 0 1 0 rg 175 35 70 42 re f EMC Q',
    ].join('\n');
  }
  page.node.set(PDFName.of('Resources'), resources);
  page.node.addContentStream(context.register(context.flateStream(content)));
  writeFileSync(path, await pdf.save({ useObjectStreams: false }));
}

async function revision(page: Page) {
  return page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision));
}

/** The selected object's row with its controls: the Properties tab. */
async function openSelectionProperties(page: Page) {
  const inspector = await openLayers(page, 'Properties');
  return inspector.getByRole('tree', { name: 'PDF layers' });
}

async function drag(page: Page, target: Locator) {
  const box = await target.boundingBox();
  expect(box).toBeTruthy();
  const before = await revision(page);
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
  await page.mouse.down();
  await page.mouse.move(box!.x + box!.width / 2 + 36, box!.y + box!.height / 2 + 24, { steps: 6 });
  await page.mouse.up();
  await expect.poll(() => revision(page)).toBe(before + 1);
}

function contentText(pdf: PDFDocument) {
  const contents = pdf.getPage(0).node.lookup(PDFName.of('Contents'));
  const streams = contents instanceof PDFArray
    ? contents.asArray().map(value => pdf.context.lookup(value))
    : [pdf.context.lookup(contents)];
  return streams.map(stream => {
    if (!(stream instanceof PDFRawStream)) throw new Error('Expected a page content stream.');
    return Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1');
  }).join('\n');
}

async function markedObjectAlpha(bytes: Uint8Array, marker: 'Target' | 'Sibling') {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  const content = contentText(pdf);
  const markerOffset = content.search(new RegExp(`/${marker}\\s+BMC\\b`, 'u'));
  expect(markerOffset, `${marker} marked-content identity must survive export`).toBeGreaterThanOrEqual(0);
  // PDFium emits object-local graphics state inside the marked-content span.
  // Resolve the final state before that exact object's paint, not the page's
  // default state immediately before its BMC identity marker.
  const endOffset = content.indexOf('EMC', markerOffset);
  expect(endOffset).toBeGreaterThan(markerOffset);
  const prefix = content.slice(Math.max(0, markerOffset - 512), endOffset);
  const references = [...prefix.matchAll(/\/([^\s/<>()\[\]]+)\s+gs\b/gu)];
  const resourceName = references.at(-1)?.[1];
  expect(resourceName, `${marker} must have an effective ExtGState reference`).toBeTruthy();
  const resources = pdf.getPage(0).node.Resources();
  expect(resources).toBeTruthy();
  const states = resources!.lookup(PDFName.of('ExtGState'), PDFDict);
  const state = states.lookup(PDFName.of(resourceName!), PDFDict);
  return {
    fill: state.lookupMaybe(PDFName.of('ca'), PDFNumber)?.asNumber() ?? 1,
    stroke: state.lookupMaybe(PDFName.of('CA'), PDFNumber)?.asNumber() ?? 1,
  };
}

for (const kind of ['text', 'path'] as const) {
  test(`moving imported native ${kind} preserves exact split alpha and its sibling`, async ({ page }, testInfo) => {
    const source = testInfo.outputPath(`native-${kind}-split-alpha.pdf`);
    await fixture(source, kind);
    await openPdfTools(page, 'document');
    await uploadPdf(page, source);
    await selectAllObjects(page);

    const target = kind === 'text'
      ? page.locator('.oo-pdf-textbox[data-source-text="SPLIT ALPHA TARGET"]')
      : page.locator('.oo-pdf-native-object.type-path[data-object-index="0"]');
    await expect(target).toBeVisible({ timeout: 30_000 });
    await target.click();
    const tree = await openSelectionProperties(page);
    const activeRow = tree.locator('[role="treeitem"].is-active');
    await expect(activeRow).toBeVisible();
    // Layer rows only carry a state badge (locked/hidden/deleted) since the
    // layer-row rework; the imported fill alpha is read from the object's own
    // Opacity control instead of a "40%" row summary.
    await expect(activeRow.getByLabel('Opacity', { exact: true })).toHaveValue('0.4');
    const stableLayerKey = await activeRow.getAttribute('data-layer-key');
    expect(stableLayerKey).toBeTruthy();

    await drag(page, target);
    const sameRow = tree.locator(`[role="treeitem"][data-layer-key=${JSON.stringify(stableLayerKey)}]`);
    await expect(sameRow.getByLabel('Opacity', { exact: true })).toHaveValue('0.4');

    const exported = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
      `native-${kind}-split-alpha-moved`,
    );
    const targetAlpha = await markedObjectAlpha(exported.bytes, 'Target');
    const siblingAlpha = await markedObjectAlpha(exported.bytes, 'Sibling');
    expect(targetAlpha.fill).toBeCloseTo(0.4, 6);
    expect(targetAlpha.stroke).toBeCloseTo(0.8, 6);
    expect(siblingAlpha.fill).toBeCloseTo(0.25, 6);
    expect(siblingAlpha.stroke).toBeCloseTo(0.65, 6);

    const beforeColor = await revision(page);
    await sameRow.getByLabel(kind === 'text' ? 'Color' : 'Fill', { exact: true }).fill('#d02030');
    await expect.poll(() => revision(page)).toBe(beforeColor + 1);
    const recolored = await clickAndDownload(page,
      () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), `native-${kind}-recolored`);
    const recoloredAlpha = await markedObjectAlpha(recolored.bytes, 'Target');
    expect(recoloredAlpha.fill).toBeCloseTo(0.4, 6);
    expect(recoloredAlpha.stroke).toBeCloseTo(0.8, 6);
    expect(await markedObjectAlpha(recolored.bytes, 'Sibling')).toEqual(siblingAlpha);

    const beforeUndo = await revision(page);
    await page.getByRole('button', { name: 'Undo', exact: true }).last().click();
    await expect.poll(() => revision(page)).toBe(beforeUndo + 1);
    const undone = await clickAndDownload(page,
      () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), `native-${kind}-recolor-undone`);
    expect(contentText(await PDFDocument.load(undone.bytes))).toBe(contentText(await PDFDocument.load(exported.bytes)));
  });
}
