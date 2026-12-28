import { expect, Locator, Page, test } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { extractPdfText, openPdfJsNodeDocument, openPdfTools, uploadPdf, selectAllObjects, rotatePage, openLayers, clickInDocumentMenu, openDetails, openPropertySection } from './util';

const LABELS = ['SAFE A', 'SAFE B', 'SAFE C', 'SAFE D'];

// `rows`: each label on its own baseline. Aligned left edges then stack the lines instead of laying four texts with
// the same 'SAFE ' prefix glyph on glyph, which PDF.js reads as one duplicated run ('SAFE B' comes back as 'B').
async function createSafetyFixture(path: string, { rows = false } = {}) {
  const document = await PDFDocument.create();
  const sheet = document.addPage([612, 792]);
  const font = await document.embedFont(StandardFonts.Courier);
  for (const [index, x] of [60, 130, 300, 500].entries()) {
    sheet.drawText(LABELS[index], {
      x,
      y: rows ? 650 - index * 40 : 650,
      size: 20,
      font,
      color: rgb(0.08, 0.12, 0.2),
    });
  }
  sheet.drawText('DELETE TARGET', {
    x: 80,
    y: 500,
    size: 18,
    font,
    color: rgb(0.5, 0.08, 0.08),
  });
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
  await page.evaluate(() => document.querySelectorAll('.toast, .oo-consent-notice').forEach(node => node.remove()));
}

async function revision(page: Page) {
  return page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
}

async function transactionCount(page: Page) {
  return page.evaluate(() => ((window as any).__fernworkPdfSession?.transactionLog || []).length);
}

async function waitForSingleCommit(page: Page, before: number) {
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(before + 1);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
  expect(await page.evaluate(() => (window as any).__fernworkLastLivePdfError || '')).toBe('');
}

function textObject(page: Page, label: string) {
  return page.locator(`.oo-pdf-textbox[data-source-text="${label}"]`);
}

async function openTextLayer(page: Page, label: string, section?: string) {
  // The Layers tab lists and searches every object; choosing a row selects it
  // and shows its Properties.
  const inspector = await openLayers(page, 'Layers');
  await inspector.getByRole('searchbox', { name: 'Find a layer' }).fill(label);
  const row = inspector.locator('.oo-pdf-layer-row').filter({ hasText: label }).first();
  await expect(row).toBeVisible();
  await row.click();
  await expect(inspector.getByRole('tab', { name: 'Properties', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(row.locator('xpath=..').locator('.oo-pdf-layer-details')).toBeVisible();
  if (section) await openPropertySection(row.locator('xpath=..'), section);
  return row;
}

async function inputDigits(input: Locator, value: number) {
  await input.focus();
  await input.press('Control+A');
  await input.pressSequentially(String(value));
}

async function rect(locator: Locator) {
  return locator.evaluate((node: HTMLElement) => ({
    x: Number.parseFloat(node.style.left),
    y: Number.parseFloat(node.style.top),
    w: Number.parseFloat(node.style.width),
    h: Number.parseFloat(node.style.height),
  }));
}

async function textRects(page: Page) {
  return Promise.all(LABELS.map(label => rect(textObject(page, label))));
}

async function selectAllSafetyText(page: Page) {
  await textObject(page, LABELS[0]).click();
  for (const label of LABELS.slice(1)) {
    await textObject(page, label).click({ modifiers: ['Shift'] });
  }
  await expect(page.locator('.oo-pdf-multi-selection')).toBeVisible();
}

function expectRectsClose(actual: Array<{ x: number; y: number; w: number; h: number }>, expected: Array<{ x: number; y: number; w: number; h: number }>) {
  expect(actual).toHaveLength(expected.length);
  for (let index = 0; index < actual.length; index += 1) {
    expect(actual[index].x).toBeCloseTo(expected[index].x, 2);
    expect(actual[index].y).toBeCloseTo(expected[index].y, 2);
    expect(actual[index].w).toBeCloseTo(expected[index].w, 2);
    expect(actual[index].h).toBeCloseTo(expected[index].h, 2);
  }
}

async function exportedTextGeometry(bytes: Buffer) {
  const document = await openPdfJsNodeDocument(bytes);
  try {
    const content = await (await document.getPage(1)).getTextContent();
    return LABELS.map(label => {
      const item = content.items.find((candidate: any) => candidate.str === label);
      expect(item, `${label} remains native text`).toBeTruthy();
      return { label, x: item.transform[4], width: item.width };
    });
  } finally {
    await document.destroy();
  }
}

async function exportedTextMatrix(bytes: Buffer, label: string) {
  const document = await openPdfJsNodeDocument(bytes);
  try {
    const content = await (await document.getPage(1)).getTextContent();
    let item = content.items.find((candidate: any) => candidate.str === label);
    if (!item) {
      let combined = '';
      let first: any = null;
      for (const candidate of content.items) {
        if (!first) first = candidate;
        combined += candidate.str;
        if (combined === label) {
          item = first;
          break;
        }
        if (!label.startsWith(combined)) {
          combined = candidate.str;
          first = candidate;
        }
      }
    }
    expect(item, `${label} remains native text`).toBeTruthy();
    return item.transform as [number, number, number, number, number, number];
  } finally {
    await document.destroy();
  }
}

async function downloadExport(page: Page, destination: string) {
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save PDF', exact: true }).click();
  const download = await downloadPromise;
  await download.saveAs(destination);
  return readFileSync(destination);
}

async function journalEntryExists(page: Page, documentKey: string) {
  return page.evaluate(async key => new Promise<boolean>((resolve) => {
    const request = indexedDB.open('oo-pdf-engine-journal');
    request.onerror = () => resolve(false);
    request.onsuccess = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains('sessions')) {
        database.close();
        resolve(false);
        return;
      }
      const lookup = database.transaction('sessions', 'readonly').objectStore('sessions').get(key);
      lookup.onerror = () => {
        database.close();
        resolve(false);
      };
      lookup.onsuccess = () => {
        const exists = Boolean(lookup.result);
        database.close();
        resolve(exists);
      };
    };
  }), documentKey);
}

async function createCheckpointSentinel(page: Page, documentKey: string) {
  return page.evaluate(async key => {
    let hash = 2166136261;
    for (const char of key) {
      hash ^= char.codePointAt(0) || 0;
      hash = Math.imul(hash, 16777619);
    }
    const prefix = (hash >>> 0).toString(16).padStart(8, '0');
    const fileName = `${prefix}-999-safety-test.pdf`;
    const storageRoot = await (navigator.storage as any).getDirectory();
    const directory = await storageRoot.getDirectoryHandle('fernwork-pdf-checkpoints', { create: true });
    const handle = await directory.getFileHandle(fileName, { create: true });
    const writable = await handle.createWritable();
    await writable.write(new Uint8Array([0x25, 0x50, 0x44, 0x46]));
    await writable.close();
    return fileName;
  }, documentKey);
}

async function checkpointExists(page: Page, fileName: string) {
  return page.evaluate(async name => {
    try {
      const storageRoot = await (navigator.storage as any).getDirectory();
      const directory = await storageRoot.getDirectoryHandle('fernwork-pdf-checkpoints');
      await directory.getFileHandle(name);
      return true;
    } catch (error) {
      return (error as DOMException)?.name !== 'NotFoundError';
    }
  }, fileName);
}

test.describe('PDF editing safety contracts', () => {
  test('dirty close can cancel or survive a failed export, then retains successful exported bytes', async ({ page }, testInfo) => {
    const fixture = testInfo.outputPath('editing-safety.pdf');
    await createSafetyFixture(fixture);
    await resetAndOpen(page, fixture);

    const source = textObject(page, 'SAFE A');
    await source.dblclick();
    const beforeEdit = await revision(page);
    await source.locator('textarea').fill('CLOSE SAVED');
    await source.locator('textarea').press('Control+Enter');
    await waitForSingleCommit(page, beforeEdit);
    await expect(page.locator('.oo-pdf-doc-tab').getByLabel('Unsaved changes')).toBeAttached();

    const closeDocument = page.getByRole('button', { name: 'Close editing-safety.pdf', exact: true });
    await page.locator('.oo-pdf-doc-menu-button').click();
    await closeDocument.focus();
    await closeDocument.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Keep your changes?' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button')).toHaveCount(3);
    await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeVisible();
    await expect(dialog.getByRole('button', { name: "Don't save", exact: true })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Save PDF & close', exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(1);
    await expect(page.locator('.oo-pdf-textbox[data-current-text="CLOSE SAVED"]')).toBeVisible();

    await clickInDocumentMenu(page.locator('.oo-pdf-doc-close'));
    await page.evaluate(() => {
      (window as any).__realCreateObjectUrl = URL.createObjectURL.bind(URL);
      URL.createObjectURL = () => { throw new Error('forced export failure'); };
    });
    await dialog.getByRole('button', { name: 'Save PDF & close', exact: true }).click();
    await expect(page.getByText('forced export failure', { exact: true })).toBeVisible();
    await expect(dialog).toBeVisible();
    await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(1);

    await page.evaluate(() => {
      URL.createObjectURL = (window as any).__realCreateObjectUrl;
      delete (window as any).__realCreateObjectUrl;
    });
    const downloadPromise = page.waitForEvent('download');
    await dialog.getByRole('button', { name: 'Save PDF & close', exact: true }).click();
    const download = await downloadPromise;
    const savedPath = testInfo.outputPath('close-exported.pdf');
    await download.saveAs(savedPath);
    const confirmation = page.getByRole('dialog', { name: 'Was the file saved?' });
    await expect(confirmation).toBeVisible();
    await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(1);
    await expect(page.locator('.oo-pdf-unsaved')).toHaveCount(1);
    await confirmation.getByRole('button', { name: 'File saved — close', exact: true }).click();
    await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(0);
    const savedBytes = readFileSync(savedPath);
    expect(savedBytes.byteLength).toBeGreaterThan(500);
    expect(await extractPdfText(savedBytes)).toContain('CLOSE SAVED');
  });

  test('typed Size values commit exactly once on Enter or blur; Undo, invalid and Escape are safe', async ({ page }, testInfo) => {
    const fixture = testInfo.outputPath('editing-safety.pdf');
    await createSafetyFixture(fixture);
    await resetAndOpen(page, fixture);
    await openTextLayer(page, 'SAFE A', 'Font');
    const size = page.getByLabel('Size', { exact: true });
    const original = Number(await size.inputValue());

    const enterBefore = await revision(page);
    await inputDigits(size, original + 6);
    await size.press('Enter');
    await waitForSingleCommit(page, enterBefore);
    // A neutral focus target in the panel (the already active Properties tab).
    await page.locator('.oo-pdf-inspector').getByRole('tab', { name: 'Properties', exact: true }).click();
    await page.waitForTimeout(250);
    expect(await revision(page)).toBe(enterBefore + 1);

    const undoEnter = await revision(page);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await waitForSingleCommit(page, undoEnter);
    await openTextLayer(page, 'SAFE A', 'Font');
    await expect(page.getByLabel('Size', { exact: true })).toHaveValue(String(original));

    const blurSize = page.getByLabel('Size', { exact: true });
    const blurBefore = await revision(page);
    await inputDigits(blurSize, original + 4);
    // A neutral focus target in the panel (the already active Properties tab).
    await page.locator('.oo-pdf-inspector').getByRole('tab', { name: 'Properties', exact: true }).click();
    await waitForSingleCommit(page, blurBefore);
    await page.waitForTimeout(250);
    expect(await revision(page)).toBe(blurBefore + 1);

    const undoBlur = await revision(page);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await waitForSingleCommit(page, undoBlur);
    await openTextLayer(page, 'SAFE A', 'Font');
    const restored = page.getByLabel('Size', { exact: true });
    await expect(restored).toHaveValue(String(original));

    const unchanged = await revision(page);
    await inputDigits(restored, -1);
    await restored.press('Enter');
    await expect(restored).toHaveAttribute('aria-invalid', 'true');
    expect(await revision(page)).toBe(unchanged);
    let invalidDownloads = 0;
    const countInvalidDownload = () => { invalidDownloads += 1; };
    page.on('download', countInvalidDownload);
    await page.getByRole('button', { name: 'Save PDF', exact: true }).click();
    await expect(page.getByText('Finish or cancel the invalid property value before saving.', { exact: true })).toBeVisible();
    expect(invalidDownloads).toBe(0);
    await expect(restored).toBeFocused();
    page.off('download', countInvalidDownload);
    await restored.press('Escape');
    await expect(restored).toHaveValue(String(original));

    await inputDigits(restored, original + 9);
    await restored.press('Escape');
    await expect(restored).toHaveValue(String(original));
    expect(await revision(page)).toBe(unchanged);
  });

  test('Inspector select and button focus protect content from Delete and Backspace; canvas focus deletes', async ({ page }, testInfo) => {
    const fixture = testInfo.outputPath('editing-safety.pdf');
    await createSafetyFixture(fixture);
    await resetAndOpen(page, fixture);
    const target = textObject(page, 'DELETE TARGET');
    await target.click();
    const row = await openTextLayer(page, 'DELETE TARGET');
    const before = await revision(page);

    const geometry = row.locator('xpath=..').locator('.oo-pdf-geometry-section');
    await openDetails(geometry);
    const units = geometry.getByLabel('Position units', { exact: true });
    await units.focus();
    await units.press('Delete');
    expect(await revision(page)).toBe(before);
    await expect(target).toHaveAttribute('aria-pressed', 'true');

    await row.focus();
    await row.press('Backspace');
    expect(await revision(page)).toBe(before);
    await expect(target).toHaveAttribute('aria-pressed', 'true');

    await target.focus();
    await target.press('Delete');
    await waitForSingleCommit(page, before);
    await expect(target).toHaveCount(0);
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Save PDF', exact: true }).click();
    const download = await downloadPromise;
    const deletedPath = testInfo.outputPath('canvas-delete-exported.pdf');
    await download.saveAs(deletedPath);
    expect(await extractPdfText(readFileSync(deletedPath))).not.toContain('DELETE TARGET');
  });

  test('alignment and distribution each use one transaction; one Undo restores and export/reopen keeps geometry', async ({ page }, testInfo) => {
    const fixture = testInfo.outputPath('editing-safety.pdf');
    await createSafetyFixture(fixture, { rows: true });
    await resetAndOpen(page, fixture);
    const original = await textRects(page);

    await selectAllSafetyText(page);
    const alignRevision = await revision(page);
    const alignTransactions = await transactionCount(page);
    await page.getByRole('button', { name: 'Arrange selection', exact: true }).click();
    await page.getByRole('group', { name: 'Arrange selection' }).getByRole('button', { name: 'Align left edges', exact: true }).click();
    await waitForSingleCommit(page, alignRevision);
    expect(await transactionCount(page)).toBe(alignTransactions + 1);
    const aligned = await textRects(page);
    expect(new Set(aligned.map(item => item.x.toFixed(2))).size).toBe(1);
    expect(aligned.filter((item, index) => Math.abs(item.x - original[index].x) > 0.1).length).toBeGreaterThanOrEqual(2);

    const undoAlign = await revision(page);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await waitForSingleCommit(page, undoAlign);
    expectRectsClose(await textRects(page), original);

    await selectAllSafetyText(page);
    const distributeRevision = await revision(page);
    const distributeTransactions = await transactionCount(page);
    await page.getByRole('button', { name: 'Arrange selection', exact: true }).click();
    await page.getByRole('group', { name: 'Arrange selection' }).getByRole('button', { name: 'Space horizontally', exact: true }).click();
    await waitForSingleCommit(page, distributeRevision);
    expect(await transactionCount(page)).toBe(distributeTransactions + 1);
    const distributed = await textRects(page);
    expect(distributed.filter((item, index) => Math.abs(item.x - original[index].x) > 0.1).length).toBeGreaterThanOrEqual(2);
    const ordered = [...distributed].sort((left, right) => left.x - right.x);
    const gaps = ordered.slice(1).map((item, index) => item.x - (ordered[index].x + ordered[index].w));
    for (const gap of gaps.slice(1)) expect(gap).toBeCloseTo(gaps[0], 2);

    const undoDistribution = await revision(page);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await waitForSingleCommit(page, undoDistribution);
    expectRectsClose(await textRects(page), original);
    const redoDistribution = await revision(page);
    await page.getByRole('button', { name: 'Redo', exact: true }).click();
    await waitForSingleCommit(page, redoDistribution);
    expectRectsClose(await textRects(page), distributed);

    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Save PDF', exact: true }).click();
    const download = await downloadPromise;
    const arrangedPath = testInfo.outputPath('arranged-exported.pdf');
    await download.saveAs(arrangedPath);
    const exported = await exportedTextGeometry(readFileSync(arrangedPath));
    // Spacing evens the gaps between the selection frames (the glyphs' box), not between PDF.js advance widths
    // (Courier: 72 pt for every label), so the file keeps the distributed left edges, as fractions of their span.
    const exportedOrdered = [...exported].sort((left, right) => left.x - right.x);
    const exportedSpan = exportedOrdered.at(-1)!.x - exportedOrdered[0].x;
    const distributedSpan = ordered.at(-1)!.x - ordered[0].x;
    for (let index = 1; index < ordered.length; index += 1) {
      expect((exportedOrdered[index].x - exportedOrdered[0].x) / exportedSpan)
        .toBeCloseTo((ordered[index].x - ordered[0].x) / distributedSpan, 3);
    }

    await uploadPdf(page, arrangedPath);
    await selectAllObjects(page);
    await expect(textObject(page, 'SAFE D')).toBeVisible({ timeout: 30_000 });
    const reopened = await textRects(page);
    expectRectsClose(reopened, distributed);
  });

  test('a plain click on a multi-selection member narrows to it; dragging a member moves the group', async ({ page }, testInfo) => {
    const fixture = testInfo.outputPath('editing-safety.pdf');
    await createSafetyFixture(fixture);
    await resetAndOpen(page, fixture);
    const selected = page.locator('.oo-pdf-textbox.is-selected');

    await selectAllSafetyText(page);
    await expect(selected).toHaveCount(4);
    const clickRevision = await revision(page);
    await textObject(page, 'SAFE C').click();
    await expect(page.locator('.oo-pdf-multi-selection')).toHaveCount(0);
    await expect(selected).toHaveCount(1);
    await expect(textObject(page, 'SAFE C')).toHaveClass(/is-selected/);
    expect(await revision(page)).toBe(clickRevision);

    await selectAllSafetyText(page);
    const original = await textRects(page);
    const box = await textObject(page, 'SAFE C').boundingBox();
    const dragRevision = await revision(page);
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await page.mouse.down();
    await page.mouse.move(box!.x + box!.width / 2 + 30, box!.y + box!.height / 2 + 40, { steps: 6 });
    await page.mouse.up();
    await waitForSingleCommit(page, dragRevision);
    await expect(page.locator('.oo-pdf-multi-selection')).toBeVisible();
    await expect(selected).toHaveCount(4);
    const moved = await textRects(page);
    for (let index = 0; index < moved.length; index += 1) {
      expect(moved[index].y - original[index].y).toBeCloseTo(moved[0].y - original[0].y, 2);
      expect(moved[index].y - original[index].y).toBeGreaterThan(10);
    }

    // Shift+drag that starts on a member moves the whole group along the
    // dominant axis instead of pulling that member out of the selection.
    const shiftBox = await textObject(page, 'SAFE B').boundingBox();
    const shiftRevision = await revision(page);
    await page.mouse.move(shiftBox!.x + shiftBox!.width / 2, shiftBox!.y + shiftBox!.height / 2);
    await page.keyboard.down('Shift');
    await page.mouse.down();
    await page.mouse.move(shiftBox!.x + shiftBox!.width / 2 + 40, shiftBox!.y + shiftBox!.height / 2 + 12, { steps: 6 });
    await page.mouse.up();
    await page.keyboard.up('Shift');
    await waitForSingleCommit(page, shiftRevision);
    await expect(selected).toHaveCount(4);
    const shifted = await textRects(page);
    for (let index = 0; index < shifted.length; index += 1) {
      expect(shifted[index].x - moved[index].x).toBeGreaterThan(10);
      expect(shifted[index].x - moved[index].x).toBeCloseTo(shifted[0].x - moved[0].x, 2);
      expect(shifted[index].y).toBeCloseTo(moved[index].y, 2);
    }

    // A Shift+click without drag on a member still removes just that member.
    const toggleRevision = await revision(page);
    await textObject(page, 'SAFE B').click({ modifiers: ['Shift'] });
    await expect(selected).toHaveCount(3);
    await expect(textObject(page, 'SAFE B')).not.toHaveClass(/is-selected/);
    expect(await revision(page)).toBe(toggleRevision);
  });

  test('numeric object rotation is clockwise and distinct from page rotation', async ({ page }, testInfo) => {
    const fixture = testInfo.outputPath('editing-safety.pdf');
    await createSafetyFixture(fixture);
    await resetAndOpen(page, fixture);
    await textObject(page, 'SAFE A').click();
    await openTextLayer(page, 'SAFE A');
    const geometry = page.locator('.oo-pdf-layer-details .oo-pdf-geometry-section');
    await openDetails(geometry);

    const objectRevision = await revision(page);
    const objectTransactions = await transactionCount(page);
    const rotateBy = geometry.getByLabel('Angle (°)', { exact: true });
    await rotateBy.fill('30');
    await rotateBy.press('Escape');
    await expect(rotateBy).toHaveValue('0');
    expect(await revision(page)).toBe(objectRevision);
    expect(await transactionCount(page)).toBe(objectTransactions);
    await rotateBy.fill('30');
    await rotateBy.press('Enter');
    await waitForSingleCommit(page, objectRevision);
    expect(await transactionCount(page)).toBe(objectTransactions + 1);
    await expect(geometry.getByLabel('Selection angle')).toHaveText('Angle: 30°');

    const objectRotatedPath = testInfo.outputPath('object-rotated.pdf');
    const objectRotatedBytes = await downloadExport(page, objectRotatedPath);
    const objectDocument = await PDFDocument.load(objectRotatedBytes);
    expect(objectDocument.getPage(0).getRotation().angle).toBe(0);
    const [targetMatrix, untouchedMatrix] = await Promise.all([
      exportedTextMatrix(objectRotatedBytes, 'SAFE A'),
      exportedTextMatrix(objectRotatedBytes, 'SAFE B'),
    ]);
    const targetAngle = Math.atan2(targetMatrix[1], targetMatrix[0]) * 180 / Math.PI;
    const untouchedAngle = Math.atan2(untouchedMatrix[1], untouchedMatrix[0]) * 180 / Math.PI;
    expect(targetAngle).toBeCloseTo(-30, 0);
    expect(untouchedAngle).toBeCloseTo(0, 2);

    const pageRevision = await revision(page);
    const pageTransactions = await transactionCount(page);
    await rotatePage(page, 'right');
    await waitForSingleCommit(page, pageRevision);
    expect(await transactionCount(page)).toBe(pageTransactions + 1);
    const pageRotatedBytes = await downloadExport(page, testInfo.outputPath('page-rotated.pdf'));
    const pageDocument = await PDFDocument.load(pageRotatedBytes);
    expect(pageDocument.getPage(0).getRotation().angle).toBe(90);
  });

  test('save shortcuts commit the focused property before PDF downloads', async ({ page }, testInfo) => {
    // Ctrl/⌘+S saves the PDF, Ctrl/⌘+Shift+S saves it under a new name.
    const fixture = testInfo.outputPath('editing-safety.pdf');
    await createSafetyFixture(fixture);
    await resetAndOpen(page, fixture);
    const row = await openTextLayer(page, 'SAFE A', 'Font');
    const size = row.locator('xpath=..').getByLabel('Size', { exact: true });
    await size.fill('26');
    const beforePdf = await revision(page);
    const pdfDownload = page.waitForEvent('download');
    await size.press('Control+s');
    const pdf = await pdfDownload;
    expect(pdf.suggestedFilename()).toMatch(/\.pdf$/iu);
    const pdfPath = testInfo.outputPath('shortcut.pdf');
    await pdf.saveAs(pdfPath);
    await waitForSingleCommit(page, beforePdf);
    const matrix = await exportedTextMatrix(readFileSync(pdfPath), 'SAFE A');
    expect(Math.hypot(matrix[0], matrix[1])).toBeCloseTo(26, 2);
    // A browser download cannot confirm that the user accepted Save As.
    await expect(page.locator('.oo-pdf-unsaved')).toHaveCount(1);

    await size.fill('28');
    const beforeSaveAs = await revision(page);
    const saveAsDownload = page.waitForEvent('download');
    await size.press('Control+Shift+s');
    const saveAs = await saveAsDownload;
    expect(saveAs.suggestedFilename()).toMatch(/\.pdf$/iu);
    const saveAsPath = testInfo.outputPath('shortcut-save-as.pdf');
    await saveAs.saveAs(saveAsPath);
    await waitForSingleCommit(page, beforeSaveAs);
    const saveAsMatrix = await exportedTextMatrix(readFileSync(saveAsPath), 'SAFE A');
    expect(Math.hypot(saveAsMatrix[0], saveAsMatrix[1])).toBeCloseTo(28, 2);
    await expect(page.locator('.oo-pdf-unsaved')).toHaveCount(1);
  });

  test('discarding a dirty document removes its journal row and OPFS checkpoints', async ({ page }, testInfo) => {
    const fixture = testInfo.outputPath('editing-safety.pdf');
    await createSafetyFixture(fixture);
    await resetAndOpen(page, fixture);

    const source = textObject(page, 'SAFE A');
    await source.dblclick();
    const beforeEdit = await revision(page);
    await source.locator('textarea').fill('DISCARD JOURNAL');
    await source.locator('textarea').press('Control+Enter');
    await waitForSingleCommit(page, beforeEdit);
    const documentKey = await page.evaluate(() => String((window as any).__fernworkPdfSession?.documentId || ''));
    expect(documentKey).not.toBe('');
    await expect.poll(() => journalEntryExists(page, documentKey), { timeout: 30_000 }).toBe(true);
    const sentinel = await createCheckpointSentinel(page, documentKey);
    expect(await checkpointExists(page, sentinel)).toBe(true);

    await clickInDocumentMenu(page.locator('.oo-pdf-doc-close'));
    const dialog = page.getByRole('dialog', { name: 'Keep your changes?' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: "Don't save", exact: true }).click();
    await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(0);
    await expect.poll(async () => ({
      journal: await journalEntryExists(page, documentKey),
      checkpoint: await checkpointExists(page, sentinel),
    }), { timeout: 30_000 }).toEqual({ journal: false, checkpoint: false });
  });
});
