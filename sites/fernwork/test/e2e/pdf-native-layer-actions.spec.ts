import { expect, Page, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { PDFArray, PDFDocument, PDFName, StandardFonts, rgb } from 'pdf-lib';
import { openPdfJsNodeDocument, openPdfTools, uploadPdf, openLayers, selectAllObjects, setSelectableType, clickDocTab, layerMenuItem, closeLayerMenu } from './util';

async function createOrderFixture(path: string, redOnTop = false) {
  const document = await PDFDocument.create();
  const page = document.addPage([420, 420]);
  const red = () => page.drawRectangle({
    x: 100, y: 150, width: 180, height: 140, color: rgb(0.88, 0.05, 0.06),
  });
  const blue = () => page.drawRectangle({
    x: 100, y: 150, width: 180, height: 140, color: rgb(0.04, 0.18, 0.88),
  });
  if (redOnTop) {
    blue();
    red();
  } else {
    red();
    blue();
  }
  writeFileSync(path, await document.save({ useObjectStreams: false }));
}

async function createDuplicateFixture(path: string, copies = false) {
  const document = await PDFDocument.create();
  const page = document.addPage([420, 420]);
  const font = await document.embedFont(StandardFonts.Courier);
  const image = await document.embedPng(readFileSync(`${process.cwd()}/test/fixtures/images/img-blue.png`));
  page.drawText('EXACT FONT COPY', {
    x: 60, y: 310, size: 22, font, color: rgb(0.08, 0.12, 0.18),
  });
  if (copies) {
    page.drawText('EXACT FONT COPY', {
      x: 76, y: 294, size: 22, font, color: rgb(0.08, 0.12, 0.18),
    });
  }
  page.drawImage(image, { x: 70, y: 90, width: 130, height: 90 });
  if (copies) page.drawImage(image, { x: 86, y: 74, width: 130, height: 90 });
  writeFileSync(path, await document.save({ useObjectStreams: false }));
}

async function createAmbiguousTextFixture(path: string) {
  const document = await PDFDocument.create();
  const page = document.addPage([420, 420]);
  const font = await document.embedFont(StandardFonts.Courier);
  for (let index = 0; index < 2; index += 1) {
    page.drawText('AMBIGUOUS TWIN', {
      x: 80, y: 250, size: 20, font, color: rgb(0.1, 0.1, 0.1),
    });
  }
  writeFileSync(path, await document.save({ useObjectStreams: false }));
}

async function createAnnotationOrderFixture(path: string, redOnTop = false) {
  const document = await PDFDocument.create();
  const page = document.addPage([420, 420]);
  const makeSquare = (name: string, color: [number, number, number]) => {
    const [r, g, b] = color;
    const appearance = document.context.flateStream(
      `q ${r} ${g} ${b} rg 0 0 180 140 re f Q`,
      {
        Type: 'XObject',
        Subtype: 'Form',
        BBox: [0, 0, 180, 140],
        Resources: {},
      },
    );
    const appearanceRef = document.context.register(appearance);
    return document.context.register(document.context.obj({
      Type: 'Annot',
      Subtype: 'Square',
      NM: name,
      Rect: [100, 150, 280, 290],
      C: [r, g, b],
      IC: [r, g, b],
      F: 4,
      AP: { N: appearanceRef },
    }));
  };
  const red = makeSquare('red-square', [0.88, 0.05, 0.06]);
  const blue = makeSquare('blue-square', [0.04, 0.18, 0.88]);
  page.node.set(PDFName.of('Annots'), document.context.obj(redOnTop ? [blue, red] : [red, blue]));
  writeFileSync(path, await document.save({ useObjectStreams: false }));
}

async function resetAndOpen(page: Page, path: string) {
  await page.goto('/');
  await page.evaluate(async () => {
    localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); }
    sessionStorage.clear();
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
    await Promise.all(['oo-pdf-workbench', 'oo-pdf-engine-journal'].map(name => new Promise<void>(resolve => {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = () => resolve();
      request.onerror = () => resolve();
      request.onblocked = () => resolve();
    })));
  });
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status',
    'open',
    { timeout: 30_000 },
  );
  await selectAllObjects(page);
  await setSelectableType(page, 'Paths', true);
  await page.evaluate(() => document.querySelectorAll('.toast, .oo-consent-notice').forEach(node => node.remove()));
}

async function revision(page: Page) {
  return page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
}

async function transactionCount(page: Page) {
  return page.evaluate(() => ((window as any).__fernworkPdfSession?.transactionLog || []).length);
}

async function oneCommit(page: Page, action: () => Promise<unknown>) {
  const beforeRevision = await revision(page);
  const beforeTransactions = await transactionCount(page);
  await action();
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(beforeRevision + 1);
  await expect.poll(() => transactionCount(page), { timeout: 30_000 }).toBe(beforeTransactions + 1);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
  expect(await page.evaluate(() => (window as any).__fernworkLastLivePdfError || '')).toBe('');
}

async function openOriginalLayer(page: Page, label: string) {
  const inspector = page.locator('.oo-pdf-inspector');
  if (!await inspector.isVisible()) await openLayers(page);
  await expect(inspector).toBeVisible();
  const original = inspector.getByRole('tab', { name: 'Layers', exact: true });
  if (await original.getAttribute('aria-selected') !== 'true') await original.click();
  await inspector.getByRole('searchbox', { name: 'Find a layer' }).fill(label);
  const row = inspector.locator('.oo-pdf-layer-row').filter({ hasText: label }).first();
  await expect(row).toBeVisible({ timeout: 30_000 });
  if (await row.getAttribute('aria-expanded') !== 'true') await row.click();
  return row.locator('xpath=..');
}

async function exportTo(page: Page, destination: string) {
  const downloadPromise = page.waitForEvent('download', { timeout: 30_000 });
  await page.getByRole('button', { name: 'Save PDF', exact: true }).click();
  const download = await downloadPromise;
  await download.saveAs(destination);
  return destination;
}

function renderedPixels(path: string) {
  // Windows MuPDF stdout is text-mode: pixel byte 0x0a becomes 0x0d,0x0a.
  // A binary output file preserves channels; never "repair" the pixel buffer
  // by stripping CRLF, which would also corrupt genuine pixel sequences.
  const output = test.info().outputPath(`${basename(path)}.pam`);
  execFileSync('mutool', ['draw', '-q', '-r', '96', '-F', 'pam', '-o', output, path, '1'], {
    maxBuffer: 12 * 1024 * 1024,
  });
  return readFileSync(output);
}

function expectSameRender(actual: string, expected: string) {
  expect(
    renderedPixels(actual).equals(renderedPixels(expected)),
    'MuPDF render must match the independently authored paint order and geometry',
  ).toBe(true);
}

type PathPaint = { color: number[]; transform: number[]; vertices: string[] };

function pathPaints(path: string): PathPaint[] {
  const trace = execFileSync('mutool', ['draw', '-q', '-F', 'trace', '-o', '-', path, '1'], {
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024,
  });
  return [...trace.matchAll(/<fill_path\b([^>]*)>([\s\S]*?)<\/fill_path>/gu)].map(match => {
    const attributes = match[1];
    expect(attributes).toContain('winding="nonzero"');
    expect(attributes).toContain('colorspace="DeviceRGB"');
    const color = attributes.match(/\bcolor="([^"]+)"/u)?.[1];
    const transform = attributes.match(/\btransform="([^"]+)"/u)?.[1];
    expect(color).toBeTruthy();
    expect(transform).toBeTruthy();
    const points = [...match[2].matchAll(/<(?:moveto|lineto)\s+x="([^"]+)"\s+y="([^"]+)"\/>/gu)]
      .map(point => `${Number(point[1])},${Number(point[2])}`);
    // The page writer keeps a path point by point (first-write-shortens-zero-height-paths, 2026-11-27): a closed
    // rectangle comes back as m l l l l h, its last line back at the start. That line is what `h` draws anyway; the
    // geometry is the same, so it does not count as a vertex.
    if (/<closepath\/>\s*$/u.test(match[2]) && points.length > 1 && points.at(-1) === points[0]) points.pop();
    const vertices = points.sort();
    return {
      color: color!.trim().split(/\s+/u).map(Number),
      transform: transform!.trim().split(/\s+/u).map(Number),
      vertices,
    };
  });
}

function pamImage(path: string) {
  const bytes = renderedPixels(path);
  const end = bytes.subarray(0, 512).toString('ascii').match(/\bENDHDR\r?\n/u);
  if (!end || end.index == null) throw new Error('MuPDF returned a missing or oversized PAM header.');
  const headerEnd = end.index + end[0].length;
  const header = bytes.subarray(0, headerEnd).toString('ascii');
  const width = Number(header.match(/\bWIDTH (\d+)/u)?.[1]);
  const height = Number(header.match(/\bHEIGHT (\d+)/u)?.[1]);
  const depth = Number(header.match(/\bDEPTH (\d+)/u)?.[1]);
  expect({ width, height, depth }).toEqual({ width: 560, height: 560, depth: 4 });
  expect(bytes.length - headerEnd, 'PAM pixels must be complete and unchanged by text-mode decoding').toBe(width * height * depth);
  return { width, height, depth, pixels: bytes.subarray(headerEnd) };
}

function rgbaAt(image: ReturnType<typeof pamImage>, x: number, y: number) {
  const offset = (y * image.width + x) * image.depth;
  return [...image.pixels.subarray(offset, offset + image.depth)];
}

function expectEquivalentOrderRender(actual: string, expected: string, source: string) {
  const expectedPaints = pathPaints(expected);
  const actualPaints = pathPaints(actual);
  expect(expectedPaints).toHaveLength(2);
  expect(actualPaints).toHaveLength(2);
  expect(actualPaints.map(paint => paint.color)).toEqual([
    [0.04, 0.18, 0.88],
    [0.88, 0.05, 0.06],
  ]);
  expect(actualPaints.map(paint => paint.transform)).toEqual(
    expectedPaints.map(paint => paint.transform),
  );
  expect(actualPaints.map(paint => paint.vertices)).toEqual(
    expectedPaints.map(paint => paint.vertices),
  );

  const actualImage = pamImage(actual);
  const expectedImage = pamImage(expected);
  const sourceImage = pamImage(source);
  expect(rgbaAt(actualImage, 280, 280)).toEqual([224, 12, 15, 255]);
  expect(rgbaAt(sourceImage, 280, 280)).toEqual([10, 45, 224, 255]);
  let changedPixels = 0;
  let maximumChannelDelta = 0;
  let absoluteChannelDelta = 0;
  for (let offset = 0; offset < actualImage.pixels.length; offset += actualImage.depth) {
    let pixelChanged = false;
    for (let channel = 0; channel < 3; channel += 1) {
      const delta = Math.abs(actualImage.pixels[offset + channel] - expectedImage.pixels[offset + channel]);
      if (delta) pixelChanged = true;
      maximumChannelDelta = Math.max(maximumChannelDelta, delta);
      absoluteChannelDelta += delta;
    }
    if (pixelChanged) changedPixels += 1;
  }
  const meanChannelDelta = absoluteChannelDelta / (actualImage.width * actualImage.height * 3);
  expect(changedPixels, 'only the independently authored rectangle edge may differ in antialiasing').toBeLessThanOrEqual(200);
  expect(maximumChannelDelta).toBeLessThanOrEqual(20);
  expect(meanChannelDelta).toBeLessThanOrEqual(0.01);
}

async function annotationEntries(path: string) {
  const document = await PDFDocument.load(readFileSync(path), { updateMetadata: false });
  const annotsRef = document.getPage(0).node.get(PDFName.of('Annots'));
  const annots = annotsRef ? document.context.lookup(annotsRef) : null;
  expect(annots).toBeInstanceOf(PDFArray);
  return (annots as PDFArray).asArray().map(ref => {
    const annotation: any = document.context.lookup(ref);
    return {
      ref: ref.toString(),
      name: annotation.get(PDFName.of('NM'))?.decodeText?.() || '',
      subtype: annotation.get(PDFName.of('Subtype'))?.toString?.() || '',
      rect: annotation.get(PDFName.of('Rect'))?.toString?.() || '',
    };
  });
}

async function exportedTextItems(path: string) {
  const document = await openPdfJsNodeDocument(readFileSync(path));
  try {
    const content = await (await document.getPage(1)).getTextContent();
    return content.items.filter((item: any) => item.str === 'EXACT FONT COPY');
  } finally {
    await document.destroy();
  }
}

function fontDescriptors(path: string) {
  return execFileSync('pdffonts', ['-f', '1', '-l', '1', path], { encoding: 'utf8' })
    .trim()
    .split(/\r?\n/u)
    .slice(2)
    .filter(Boolean)
    .map(line => line.trim().split(/\s{2,}/u).slice(0, 6));
}

test.describe('native layer actions persist in PDF paint order', () => {
  test('Forward/Backward is one native transaction and Undo/Redo/export/reopen preserve paint order', async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    const source = testInfo.outputPath('order-blue-top.pdf');
    const expectedRed = testInfo.outputPath('order-red-top.pdf');
    await createOrderFixture(source, false);
    await createOrderFixture(expectedRed, true);
    await resetAndOpen(page, source);

    const blueTop = await openOriginalLayer(page, 'Shape');
    const backward = await layerMenuItem(blueTop, 'Send backward');
    await expect(backward).toBeEnabled();
    await oneCommit(page, () => backward.click());

    const reordered = await exportTo(page, testInfo.outputPath('reordered.pdf'));
    expectEquivalentOrderRender(reordered, expectedRed, source);
    await oneCommit(page, () => page.getByRole('button', { name: 'Undo', exact: true }).click());
    const undone = await exportTo(page, testInfo.outputPath('reordered-undone.pdf'));
    expectSameRender(undone, source);
    await oneCommit(page, () => page.getByRole('button', { name: 'Redo', exact: true }).click());
    const redone = await exportTo(page, testInfo.outputPath('reordered-redone.pdf'));
    expectEquivalentOrderRender(redone, expectedRed, source);

    await uploadPdf(page, redone);
    await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
    const reopened = await exportTo(page, testInfo.outputPath('reordered-reopened.pdf'));
    expectEquivalentOrderRender(reopened, expectedRed, source);
  });

  test('To back / To front jump the whole stack in one native transaction', async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    const red: [number, number, number] = [0.88, 0.05, 0.06];
    const green: [number, number, number] = [0.05, 0.6, 0.2];
    const yellow: [number, number, number] = [0.95, 0.8, 0.1];
    const blue: [number, number, number] = [0.04, 0.18, 0.88];
    const stackFixture = async (path: string, order: Array<[number, number, number]>) => {
      const document = await PDFDocument.create();
      const pdfPage = document.addPage([420, 420]);
      // Overlapping but distinct shapes, keyed by colour so both fixtures agree.
      const shapes: Record<string, { x: number; y: number; width: number; height: number }> = {
        [String(red)]: { x: 80, y: 130, width: 180, height: 140 },
        [String(green)]: { x: 110, y: 160, width: 170, height: 120 },
        [String(yellow)]: { x: 140, y: 110, width: 150, height: 150 },
        [String(blue)]: { x: 170, y: 150, width: 160, height: 130 },
      };
      for (const colour of order) pdfPage.drawRectangle({ ...shapes[String(colour)], color: rgb(...colour) });
      writeFileSync(path, await document.save({ useObjectStreams: false }));
    };
    const source = testInfo.outputPath('stack-blue-top.pdf');
    const blueAtBack = testInfo.outputPath('stack-blue-back.pdf');
    await stackFixture(source, [red, green, yellow, blue]);
    await stackFixture(blueAtBack, [blue, red, green, yellow]);
    await resetAndOpen(page, source);

    // The layer list is front-first: the first Path row is the blue rectangle.
    const inspector = page.locator('.oo-pdf-inspector');
    if (!await inspector.isVisible()) await openLayers(page);
    const original = inspector.getByRole('tab', { name: 'Layers', exact: true });
    if (await original.getAttribute('aria-selected') !== 'true') await original.click();
    await inspector.getByRole('searchbox', { name: 'Find a layer' }).fill('Path');
    const items = inspector.locator('.oo-pdf-layer-item');
    await expect(items).toHaveCount(4);
    const expand = async (item: ReturnType<typeof items.first>) => {
      const row = item.locator('.oo-pdf-layer-row').first();
      if (await row.getAttribute('aria-expanded') !== 'true') await row.click();
      return item;
    };
    const paintOrder = (path: string) => pathPaints(path).map(paint => paint.color.map(value => Math.round(value * 100) / 100));

    const front = await expand(items.first());
    // To front / To back sit in the head's „…“ menu (Variant A).
    await expect(await layerMenuItem(front, 'Bring to front')).toBeDisabled();
    // Three layers lie in between; it is still exactly one commit.
    const toBack = await layerMenuItem(front, 'Send to back');
    await oneCommit(page, () => toBack.click());
    const sentBack = await exportTo(page, testInfo.outputPath('stack-sent-back.pdf'));
    // PDFium rewrites the numbers, so compare the paint order, not the pixels.
    expect(paintOrder(sentBack)).toEqual(paintOrder(blueAtBack));

    await oneCommit(page, () => page.getByRole('button', { name: 'Undo', exact: true }).click());
    expectSameRender(await exportTo(page, testInfo.outputPath('stack-undone.pdf')), source);
    await oneCommit(page, () => page.getByRole('button', { name: 'Redo', exact: true }).click());

    // And straight back to the front from the very back (a row click showed
    // its Properties; the whole stack is under Layers).
    await openLayers(page, 'Layers');
    await expect(items).toHaveCount(4);
    const back = await expand(items.last());
    await expect(await layerMenuItem(back, 'Send to back')).toBeDisabled();
    const toFront = await layerMenuItem(back, 'Bring to front');
    await oneCommit(page, () => toFront.click());
    expect(paintOrder(await exportTo(page, testInfo.outputPath('stack-front-again.pdf')))).toEqual(paintOrder(source));
  });

  test('fast mouse and touch long-press sorting commit on release while Escape cancels', async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    const source = testInfo.outputPath('longpress-blue-top.pdf');
    const expectedRed = testInfo.outputPath('longpress-red-top.pdf');
    await createOrderFixture(source, false);
    await createOrderFixture(expectedRed, true);
    await resetAndOpen(page, source);

    const inspector = page.locator('.oo-pdf-inspector');
    if (!await inspector.isVisible()) await openLayers(page);
    const original = inspector.getByRole('tab', { name: 'Layers', exact: true });
    if (await original.getAttribute('aria-selected') !== 'true') await original.click();
    await inspector.getByRole('searchbox', { name: 'Find a layer' }).fill('Path');
    const rows = inspector.locator('.oo-pdf-layer-item');
    await expect(rows).toHaveCount(2);
    const sourceRow = rows.first();
    const targetRow = rows.last();
    const sourceBox = await sourceRow.locator('.oo-pdf-layer-grip').boundingBox();
    const targetBox = await targetRow.boundingBox();
    expect(sourceBox).toBeTruthy();
    expect(targetBox).toBeTruthy();

    const beforeRevision = await revision(page);
    const beforeTransactions = await transactionCount(page);
    await page.mouse.move(sourceBox!.x + 8, sourceBox!.y + 8);
    await page.mouse.down();
    await page.mouse.move(targetBox!.x + 8, targetBox!.y + 8, { steps: 4 });
    expect(await revision(page)).toBe(beforeRevision);
    expect(await transactionCount(page)).toBe(beforeTransactions);
    await page.mouse.up();
    await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(beforeRevision + 1);
    await expect.poll(() => transactionCount(page), { timeout: 30_000 }).toBe(beforeTransactions + 1);
    const reordered = await exportTo(page, testInfo.outputPath('mouse-reordered.pdf'));
    expectEquivalentOrderRender(reordered, expectedRed, source);

    await oneCommit(page, () => page.getByRole('button', { name: 'Undo', exact: true }).click());
    const cancelRevision = await revision(page);
    const cancelTransactions = await transactionCount(page);
    const refreshedRows = inspector.locator('.oo-pdf-layer-item');
    const cancelSourceBox = await refreshedRows.first().locator('.oo-pdf-layer-grip').boundingBox();
    const cancelTargetBox = await refreshedRows.last().boundingBox();
    expect(cancelSourceBox).toBeTruthy();
    expect(cancelTargetBox).toBeTruthy();
    await refreshedRows.first().locator('.oo-pdf-layer-row').focus();
    await page.mouse.move(cancelSourceBox!.x + 8, cancelSourceBox!.y + 8);
    await page.mouse.down();
    await page.mouse.move(cancelTargetBox!.x + 8, cancelTargetBox!.y + 8, { steps: 4 });
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await page.waitForTimeout(200);
    expect(await revision(page)).toBe(cancelRevision);
    expect(await transactionCount(page)).toBe(cancelTransactions);
    const cancelled = await exportTo(page, testInfo.outputPath('mouse-escape-cancelled.pdf'));
    expectSameRender(cancelled, source);

    const touchSourceBox = await refreshedRows.first().locator('.oo-pdf-layer-grip').boundingBox();
    const touchTargetBox = await refreshedRows.last().boundingBox();
    expect(touchSourceBox).toBeTruthy();
    expect(touchTargetBox).toBeTruthy();
    const touchRevision = await revision(page);
    const touchTransactions = await transactionCount(page);
    const cdp = await page.context().newCDPSession(page);
    const touchPoint = (box: NonNullable<typeof touchSourceBox>, id: number) => ({
      x: box.x + Math.min(8, box.width / 2),
      y: box.y + Math.min(8, box.height / 2),
      radiusX: 2,
      radiusY: 2,
      force: 1,
      id,
    });
    try {
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [touchPoint(touchSourceBox!, 1)],
      });
      await page.waitForTimeout(320);
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [touchPoint(touchTargetBox!, 1)],
      });
      expect(await revision(page)).toBe(touchRevision);
      expect(await transactionCount(page)).toBe(touchTransactions);
      await page.waitForTimeout(18);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(touchRevision + 1);
      await expect.poll(() => transactionCount(page), { timeout: 30_000 }).toBe(touchTransactions + 1);
    } finally {
      await cdp.detach();
    }
    const touchReordered = await exportTo(page, testInfo.outputPath('touch-reordered.pdf'));
    expectEquivalentOrderRender(touchReordered, expectedRed, source);
    await oneCommit(page, () => page.getByRole('button', { name: 'Undo', exact: true }).click());
    const touchUndone = await exportTo(page, testInfo.outputPath('touch-undone.pdf'));
    expectSameRender(touchUndone, source);
  });

  test('pristine one-to-one text and image rows duplicate exact native objects with exact Undo/Redo', async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    const source = testInfo.outputPath('duplicate-source.pdf');
    const expected = testInfo.outputPath('duplicate-expected.pdf');
    await createDuplicateFixture(source, false);
    await createDuplicateFixture(expected, true);
    await resetAndOpen(page, source);

    const textLayer = await openOriginalLayer(page, 'EXACT FONT COPY');
    const textDuplicate = await layerMenuItem(textLayer, 'Duplicate');
    await expect(textDuplicate).toBeEnabled();
    await oneCommit(page, () => textDuplicate.click());

    const imageLayer = await openOriginalLayer(page, 'Image');
    const imageDuplicate = await layerMenuItem(imageLayer, 'Duplicate');
    await expect(imageDuplicate).toBeEnabled();
    await oneCommit(page, () => imageDuplicate.click());

    const duplicated = await exportTo(page, testInfo.outputPath('duplicated.pdf'));
    expectSameRender(duplicated, expected);
    const textItems = await exportedTextItems(duplicated);
    expect(textItems).toHaveLength(2);
    const duplicateFonts = fontDescriptors(duplicated);
    expect(duplicateFonts).toHaveLength(2);
    expect(duplicateFonts[1]).toEqual(duplicateFonts[0]);
    expect(duplicateFonts[0]).toEqual(fontDescriptors(source)[0]);
    expect(textItems[1].transform.slice(0, 4)).toEqual(textItems[0].transform.slice(0, 4));
    expect(textItems[1].transform[4] - textItems[0].transform[4]).toBeCloseTo(16, 4);
    expect(textItems[1].transform[5] - textItems[0].transform[5]).toBeCloseTo(-16, 4);

    await oneCommit(page, () => page.getByRole('button', { name: 'Undo', exact: true }).click());
    await oneCommit(page, () => page.getByRole('button', { name: 'Undo', exact: true }).click());
    const undone = await exportTo(page, testInfo.outputPath('duplicate-undone.pdf'));
    expectSameRender(undone, source);
    await oneCommit(page, () => page.getByRole('button', { name: 'Redo', exact: true }).click());
    await oneCommit(page, () => page.getByRole('button', { name: 'Redo', exact: true }).click());
    const redone = await exportTo(page, testInfo.outputPath('duplicate-redone.pdf'));
    expectSameRender(redone, expected);

    await uploadPdf(page, redone);
    await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
    const reopened = await exportTo(page, testInfo.outputPath('duplicate-reopened.pdf'));
    expectSameRender(reopened, expected);
  });

  test('ambiguous overlapping native text objects never enable a guessed duplicate target', async ({ page }, testInfo) => {
    const source = testInfo.outputPath('ambiguous-text.pdf');
    await createAmbiguousTextFixture(source);
    await resetAndOpen(page, source);
    const inspector = page.locator('.oo-pdf-inspector');
    if (!await inspector.isVisible()) await openLayers(page);
    const original = inspector.getByRole('tab', { name: 'Layers', exact: true });
    if (await original.getAttribute('aria-selected') !== 'true') await original.click();
    await inspector.getByRole('searchbox', { name: 'Find a layer' }).fill('AMBIGUOUS TWIN');
    const rows = inspector.locator('.oo-pdf-layer-row').filter({ hasText: 'AMBIGUOUS TWIN' });
    await expect(rows.first()).toBeVisible();
    const before = await revision(page);
    for (let index = 0; index < await rows.count(); index += 1) {
      const row = rows.nth(index);
      if (await row.getAttribute('aria-expanded') !== 'true') await row.click();
      await expect(await layerMenuItem(row.locator('xpath=..'), 'Duplicate')).toBeDisabled();
      await closeLayerMenu(page);
    }
    expect(await revision(page)).toBe(before);
  });

  test('native annotation Forward/Backward rewrites only /Annots order and Undo restores exact rendering', async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    const source = testInfo.outputPath('annotations-blue-top.pdf');
    const expectedRed = testInfo.outputPath('annotations-red-top.pdf');
    await createAnnotationOrderFixture(source, false);
    await createAnnotationOrderFixture(expectedRed, true);
    await resetAndOpen(page, source);

    const inspector = page.locator('.oo-pdf-inspector');
    if (!await inspector.isVisible()) await openLayers(page);
    await inspector.getByRole('searchbox', { name: 'Find a layer' }).fill('Rect');
    const rows = inspector.locator('.oo-pdf-layer-row').filter({ hasText: 'Rect' });
    await expect(rows).toHaveCount(2);
    const blueTop = rows.first();
    if (await blueTop.getAttribute('aria-expanded') !== 'true') await blueTop.click();
    const backward = await layerMenuItem(blueTop.locator('xpath=..'), 'Send backward');
    await expect(backward).toBeEnabled();
    await oneCommit(page, () => backward.click());

    const reordered = await exportTo(page, testInfo.outputPath('annotations-reordered.pdf'));
    expectSameRender(reordered, expectedRed);
    const sourceEntries = await annotationEntries(source);
    const reorderedEntries = await annotationEntries(reordered);
    // pdf-lib may renumber indirect objects while serializing the snapshot, so
    // /NM is the stable annotation identity across files. The dictionaries must
    // keep their subtype and rectangle while only their array order changes;
    // the exact render assertion above covers each appearance stream.
    expect(reorderedEntries.map(entry => entry.name)).toEqual(sourceEntries.map(entry => entry.name).reverse());
    expect(
      reorderedEntries.map(({ ref: _ref, ...entry }) => entry).sort((left, right) => left.name.localeCompare(right.name)),
    ).toEqual(
      sourceEntries.map(({ ref: _ref, ...entry }) => entry).sort((left, right) => left.name.localeCompare(right.name)),
    );
    expect(new Set(reorderedEntries.map(entry => entry.ref)).size).toBe(reorderedEntries.length);
    await oneCommit(page, () => page.getByRole('button', { name: 'Undo', exact: true }).click());
    const undone = await exportTo(page, testInfo.outputPath('annotations-undone.pdf'));
    expectSameRender(undone, source);
    await oneCommit(page, () => page.getByRole('button', { name: 'Redo', exact: true }).click());
    const redone = await exportTo(page, testInfo.outputPath('annotations-redone.pdf'));
    expectSameRender(redone, expectedRed);

    await uploadPdf(page, redone);
    await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
    const reopened = await exportTo(page, testInfo.outputPath('annotations-reopened.pdf'));
    expectSameRender(reopened, expectedRed);
  });
});
