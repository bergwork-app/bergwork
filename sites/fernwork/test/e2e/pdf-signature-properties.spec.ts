import { expect, Page, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openPdfTools, uploadPdf, validatePdfWithRequiredQpdf, openLayers, openPropertySection, selectAllObjects, selectPdfTool, saveWorkspaceFromSettings } from './util';

async function resetAndOpen(page: Page) {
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
  await uploadPdf(page, 'text-basic.pdf');
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status',
    'open',
    { timeout: 30_000 },
  );
  await page.evaluate(() => {
    document.querySelectorAll('.toast, .oo-consent-notice').forEach(node => node.remove());
  });
}

async function revision(page: Page) {
  return page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
}

async function transactionCount(page: Page) {
  return page.evaluate(() => (
    ((window as any).__fernworkPdfSession?.transactionLog || []).length
  ));
}

async function waitForCommit(page: Page, previousRevision: number) {
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(previousRevision + 1);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(
    /is-live-committing/,
    { timeout: 30_000 },
  );
}

async function downloadTo(page: Page, destination: string, action: () => Promise<void>) {
  const downloadPromise = page.waitForEvent('download', { timeout: 30_000 });
  await action();
  const download = await downloadPromise;
  await download.saveAs(destination);
  return destination;
}

async function drawAndPlaceSvgSignature(page: Page) {
  await selectPdfTool(page, 'Visual signature');
  const options = page.getByLabel('Visual signature options');
  await options.getByRole('button', { name: 'Draw', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Draw signature' });
  const pad = dialog.locator('canvas[aria-label="Draw signature"]');
  await expect(pad).toBeVisible();
  const padBox = await pad.boundingBox();
  if (!padBox) throw new Error('The signature drawing pad has no visible bounds.');
  const points = [
    [0.16, 0.67],
    [0.25, 0.28],
    [0.34, 0.68],
    [0.43, 0.35],
    [0.52, 0.62],
    [0.63, 0.38],
    [0.77, 0.55],
  ];
  await page.mouse.move(
    padBox.x + padBox.width * points[0][0],
    padBox.y + padBox.height * points[0][1],
  );
  await page.mouse.down();
  for (const [x, y] of points.slice(1)) {
    await page.mouse.move(padBox.x + padBox.width * x, padBox.y + padBox.height * y, { steps: 4 });
  }
  await page.mouse.up();
  await dialog.getByRole('button', { name: 'Insert', exact: true }).click();
  await expect(dialog).toBeHidden();

  const surface = page.locator('.oo-pdf-page-surface').first();
  const surfaceBox = await surface.boundingBox();
  if (!surfaceBox) throw new Error('The PDF page surface has no visible bounds.');
  const before = await revision(page);
  await page.mouse.click(
    surfaceBox.x + surfaceBox.width * 0.58,
    surfaceBox.y + surfaceBox.height * 0.45,
  );
  await waitForCommit(page, before);
  const placed = page.locator('.oo-pdf-object.type-image');
  await expect(placed).toBeVisible();
  const placedBox = await placed.boundingBox();
  const viewport = page.viewportSize();
  if (!placedBox || !viewport) throw new Error('The placed signature has no visible bounds.');
  expect(placedBox.x).toBeGreaterThanOrEqual(0);
  expect(placedBox.y).toBeGreaterThanOrEqual(0);
  expect(placedBox.x + placedBox.width).toBeLessThanOrEqual(viewport.width);
  expect(placedBox.y + placedBox.height).toBeLessThanOrEqual(viewport.height);
}

async function openSignatureLayer(page: Page) {
  // Layers lists every object; clicking the row selects it and shows its
  // expanded properties on the Properties tab.
  const inspector = await openLayers(page, 'Layers');
  await inspector.getByRole('searchbox', { name: 'Find a layer' }).fill('Signature');
  const row = inspector.locator('.oo-pdf-layer-row').filter({ hasText: 'Signature' }).first();
  await expect(row).toBeVisible({ timeout: 30_000 });
  await row.click();
  await expect(inspector.getByRole('tab', { name: 'Properties', exact: true })).toHaveAttribute('aria-selected', 'true');
  const expanded = inspector.locator('.oo-pdf-layer-row[aria-expanded="true"]').filter({ hasText: 'Signature' }).first();
  await expect(expanded).toBeVisible();
  const item = expanded.locator('xpath=..');
  await openPropertySection(item, 'Appearance');
  return item;
}

function renderFirstPage(path: string) {
  // Windows' C stdout text mode translates LF bytes throughout binary PAM
  // output. A file target preserves the exact raster bytes.
  const renderDir = mkdtempSync(join(tmpdir(), 'fernwork-signature-pam-'));
  const outputPath = join(renderDir, 'page.pam');
  const bytes = (() => {
    try {
      execFileSync('mutool', [
        'draw', '-q', '-r', '144', '-F', 'pam', '-o', outputPath, path, '1',
      ], { stdio: 'pipe' });
      return readFileSync(outputPath);
    } finally {
      rmSync(renderDir, { recursive: true, force: true });
    }
  })();
  const headerPrefix = bytes.subarray(0, Math.min(bytes.byteLength, 1024)).toString('ascii');
  const marker = headerPrefix.match(/ENDHDR\r?\n/u);
  if (!marker || marker.index === undefined) throw new Error('MuPDF did not return a PAM image.');
  const headerEnd = marker.index + Buffer.byteLength(marker[0], 'ascii');
  const header = bytes.subarray(0, headerEnd).toString('ascii');
  const width = Number(header.match(/\bWIDTH (\d+)/u)?.[1]);
  const height = Number(header.match(/\bHEIGHT (\d+)/u)?.[1]);
  const depth = Number(header.match(/\bDEPTH (\d+)/u)?.[1]);
  if (!width || !height || depth !== 4) throw new Error(`Unexpected PAM header: ${header}`);
  const pixels = bytes.subarray(headerEnd);
  expect(pixels.byteLength).toBe(width * height * depth);
  return { width, height, depth, pixels };
}

function signatureColorDifference(beforePath: string, afterPath: string) {
  const before = renderFirstPage(beforePath);
  const after = renderFirstPage(afterPath);
  expect({ width: after.width, height: after.height, depth: after.depth }).toEqual({
    width: before.width,
    height: before.height,
    depth: before.depth,
  });
  let changedPixels = 0;
  let redPixels = 0;
  let maximumChannelDelta = 0;
  let minX = after.width;
  let minY = after.height;
  let maxX = -1;
  let maxY = -1;
  for (let offset = 0; offset < before.pixels.length; offset += before.depth) {
    let delta = 0;
    for (let channel = 0; channel < 3; channel += 1) {
      const channelDelta = Math.abs(before.pixels[offset + channel] - after.pixels[offset + channel]);
      delta += channelDelta;
      maximumChannelDelta = Math.max(maximumChannelDelta, channelDelta);
    }
    if (delta < 24) continue;
    changedPixels += 1;
    const pixelIndex = offset / before.depth;
    const x = pixelIndex % before.width;
    const y = Math.floor(pixelIndex / before.width);
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
    const red = after.pixels[offset];
    const green = after.pixels[offset + 1];
    const blue = after.pixels[offset + 2];
    if (red > green + 35 && red > blue + 35) redPixels += 1;
  }
  return {
    changedPixels,
    redPixels,
    maximumChannelDelta,
    bounds: { minX, minY, maxX, maxY },
    render: after,
  };
}

test('drawn SVG signature color is native while Keep proportions remains UI-only and project-portable', async ({ page, browser }, testInfo) => {
  test.setTimeout(180_000);
  await resetAndOpen(page);
  await drawAndPlaceSvgSignature(page);

  const baseline = await downloadTo(
    page,
    testInfo.outputPath('signature-baseline.pdf'),
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
  );
  validatePdfWithRequiredQpdf(baseline);

  let signatureLayer = await openSignatureLayer(page);
  const color = signatureLayer.getByLabel('Color', { exact: true });
  await expect(color).toHaveValue('#111111');
  const beforeColorRevision = await revision(page);
  await color.fill('#e02020');
  await waitForCommit(page, beforeColorRevision);
  const recolored = await downloadTo(
    page,
    testInfo.outputPath('signature-red.pdf'),
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
  );
  validatePdfWithRequiredQpdf(recolored);

  const difference = signatureColorDifference(baseline, recolored);
  expect(difference.changedPixels, 'the exported signature must visibly change color').toBeGreaterThan(150);
  expect(difference.maximumChannelDelta).toBeGreaterThan(100);
  expect(
    difference.redPixels / difference.changedPixels,
    'changed signature pixels must carry the requested red color',
  ).toBeGreaterThan(0.45);
  expect(difference.bounds.maxX - difference.bounds.minX).toBeGreaterThan(40);
  expect(difference.bounds.maxY - difference.bounds.minY).toBeGreaterThan(10);

  const beforeColorUndo = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await waitForCommit(page, beforeColorUndo);
  const restored = await downloadTo(
    page,
    testInfo.outputPath('signature-color-undone.pdf'),
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
  );
  validatePdfWithRequiredQpdf(restored);
  expect(
    renderFirstPage(restored).pixels.equals(renderFirstPage(baseline).pixels),
    'native Undo must restore the baseline signature pixels exactly',
  ).toBe(true);

  signatureLayer = await openSignatureLayer(page);
  const keepRatio = signatureLayer.getByLabel('Keep proportions', { exact: true });
  await expect(keepRatio).toBeChecked();
  const beforeRatioRevision = await revision(page);
  const beforeRatioTransactions = await transactionCount(page);
  await keepRatio.uncheck();
  await expect(keepRatio).not.toBeChecked();
  await page.waitForTimeout(500);
  expect(await revision(page)).toBe(beforeRatioRevision);
  expect(await transactionCount(page)).toBe(beforeRatioTransactions);

  // History may clear the selection; Properties then shows nothing, so the
  // signature is picked again from Layers (selection is not an edit).
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await openSignatureLayer(page);
  await expect(keepRatio).toBeChecked();
  expect(await revision(page)).toBe(beforeRatioRevision);
  expect(await transactionCount(page)).toBe(beforeRatioTransactions);
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await openSignatureLayer(page);
  await expect(keepRatio).not.toBeChecked();
  expect(await revision(page)).toBe(beforeRatioRevision);
  expect(await transactionCount(page)).toBe(beforeRatioTransactions);

  const projectPath = await downloadTo(
    page,
    testInfo.outputPath('signature-properties.fwdoc'),
    () => saveWorkspaceFromSettings(page),
  );
  const projectBytes = readFileSync(projectPath);
  const project = JSON.parse(projectBytes.toString('utf8'));
  const signature = project.docs?.[0]?.annotations?.find((annotation: any) => (
    annotation.type === 'image' && annotation.purpose === 'signature'
  ));
  expect(signature).toMatchObject({ mime: 'image/svg+xml', keepAspectRatio: false, color: '#111111' });
  expect(project.docs?.[0]?.nativeState).toBeTruthy();

  const context = await browser.newContext({
    baseURL: new URL(page.url()).origin,
    acceptDownloads: true,
  });
  try {
    const reopened = await context.newPage();
    await openPdfTools(reopened, 'document');
    await reopened.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles({
      name: 'signature-properties.fwdoc',
      mimeType: 'application/vnd.fernwork.pdf-project+json',
      buffer: projectBytes,
    });
    await expect(reopened.locator('.oo-pdf-viewport')).toHaveAttribute(
      'data-pdf-session-status',
      'open',
      { timeout: 30_000 },
    );
    await selectAllObjects(reopened);
    const reopenedLayer = await openSignatureLayer(reopened);
    await expect(reopenedLayer.getByLabel('Keep proportions', { exact: true })).not.toBeChecked();
    const reopenedPdf = await downloadTo(
      reopened,
      testInfo.outputPath('signature-project-reopened.pdf'),
      () => reopened.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    );
    validatePdfWithRequiredQpdf(reopenedPdf);
    expect(
      renderFirstPage(reopenedPdf).pixels.equals(renderFirstPage(baseline).pixels),
      'the self-contained project must reopen with the exact native signature appearance',
    ).toBe(true);
  } finally {
    await context.close();
  }
});
