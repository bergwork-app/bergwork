import { expect, Locator, Page, test } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { degrees, PDFDocument, rgb } from 'pdf-lib';
import { clickAndDownload, extractPdfText, openPdfTools, parsePdf, scrollClearOfFloatingToolbar, uploadPdf, clickZoom, openLayers, openPropertySection, selectAllObjects, setSelectableType, clickDocTab, selectDrawerTool } from './util';
import { RESIZE_ZOOMS } from './support/contracts';
import { deviceOptions, editorState, gotoEditor, openPdf } from './support/editor';

type CssRect = { x: number; y: number; w: number; h: number };

const DELTAS: Record<number, [number, number]> = {
  0: [60, 36],
  90: [-60, 36],
  180: [-60, -36],
  270: [60, -36],
};

async function resetAndOpen(page: Page, path = 'text-basic.pdf', paths = false) {
  await page.goto('/');
  await page.evaluate(async () => {
    localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); }
    sessionStorage.clear();
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
    await new Promise<void>(resolve => {
      const request = indexedDB.deleteDatabase('oo-pdf-workbench');
      request.onsuccess = () => resolve();
      request.onerror = () => resolve();
      request.onblocked = () => resolve();
    });
  });
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await selectAllObjects(page);
  if (paths) {
    await setSelectableType(page, 'Paths', true);
  }
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status',
    'open',
    { timeout: 30_000 },
  );
  await page.evaluate(() => document.querySelectorAll('.toast, .oo-consent-notice').forEach(node => node.remove()));
}

async function revision(page: Page) {
  return page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
}

async function waitForRevisionAfter(page: Page, before: number) {
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBeGreaterThan(before);
  await expect(page.getByRole('status').filter({ hasText: /Rotating page|Applying .*change/ })).toHaveCount(0, {
    timeout: 30_000,
  });
}

async function rotateRight(page: Page, count: number) {
  for (let index = 0; index < count; index += 1) {
    const before = await revision(page);
    await page.getByRole('button', { name: /^Rotate page right$/ }).click();
    await waitForRevisionAfter(page, before);
  }
}

async function openDocumentFunctions(page: Page) {
  const drawer = page.locator('.oo-pdf-drawer');
  if (!(await drawer.getAttribute('class'))?.includes('is-open')) {
    await page.locator('.oo-pdf-topbar, .oo-pdf-toolbar').getByRole('button', { name: 'Pages', exact: true }).click();
  }
  await expect(drawer).toHaveClass(/is-open/);
  await selectDrawerTool(page, 'Pages');
}

async function zoomAndPan(page: Page) {
  for (let index = 0; index < 6; index += 1) await clickZoom(page, 'in');
  const level = page.locator('.oo-pdf-topbar, .oo-pdf-toolbar').getByRole('button', { name: /^\d+%$/ });
  if (await level.getAttribute('aria-expanded') === 'true') await level.click();
  // Pan relative to the current (page-centred) scroll position; the page area
  // has a viewport of margin around the pages, so absolute offsets mean nothing.
  const pan = await page.locator('.oo-pdf-viewport').evaluate((viewport: HTMLElement) => {
    const before = { left: viewport.scrollLeft, top: viewport.scrollTop };
    viewport.scrollLeft += 180;
    viewport.scrollTop += 140;
    viewport.dispatchEvent(new Event('scroll', { bubbles: true }));
    return { left: viewport.scrollLeft - before.left, top: viewport.scrollTop - before.top };
  });
  expect(pan.left).toBeGreaterThan(0);
  expect(pan.top).toBeGreaterThan(0);
}

async function cssRect(locator: Locator): Promise<CssRect> {
  return locator.evaluate((node: HTMLElement) => ({
    x: Number.parseFloat(node.style.left || '0'),
    y: Number.parseFloat(node.style.top || '0'),
    w: Number.parseFloat(node.style.width || '0'),
    h: Number.parseFloat(node.style.height || '0'),
  }));
}

async function canonicalCssRect(page: Page, locator: Locator): Promise<CssRect> {
  const [rect, zoomLabel] = await Promise.all([
    cssRect(locator),
    page.getByRole('button', { name: /^\d+%$/ }).textContent(),
  ]);
  const zoom = Math.max(0.01, Number.parseFloat(zoomLabel || '100') / 100);
  return {
    x: rect.x / zoom,
    y: rect.y / zoom,
    w: rect.w / zoom,
    h: rect.h / zoom,
  };
}

async function dragBy(page: Page, locator: Locator, dx: number, dy: number) {
  await locator.scrollIntoViewIfNeeded();
  await scrollClearOfFloatingToolbar(page, locator);
  const pathHit = locator.locator('.oo-pdf-native-path-hit path');
  const usesStrokeHit = await pathHit.count() > 0;
  const box = await (usesStrokeHit ? pathHit : locator).boundingBox();
  expect(box).toBeTruthy();
  // Native paths intentionally accept input on their painted stroke, not on
  // the center of the axis-aligned object box. The fixture path is a closed
  // rectangle, so its left edge is a deterministic painted hit target.
  const start = usesStrokeHit
    ? { x: box!.x + Math.min(3, box!.width / 4), y: box!.y + box!.height / 2 }
    : { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + dx, start.y + dy, { steps: 8 });
  await page.mouse.up();
}

async function resizeSouthEast(page: Page, locator: Locator, dx: number, dy: number) {
  await scrollClearOfFloatingToolbar(page, locator);
  await locator.click();
  const handle = locator.locator('.oo-pdf-resize.se');
  await expect(handle).toBeVisible();
  await handle.scrollIntoViewIfNeeded();
  await scrollClearOfFloatingToolbar(page, handle);
  const box = await handle.boundingBox();
  expect(box).toBeTruthy();
  const start = { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + dx, start.y + dy, { steps: 8 });
  await page.mouse.up();
}

async function pdfTextTransform(bytes: Buffer | Uint8Array, needle: string) {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const document = await pdfjs.getDocument({
    data: new Uint8Array(bytes),
    useWorker: false,
    isEvalSupported: false,
    standardFontDataUrl: join(process.cwd(), 'tools/vendor/pdf-runtime/standard_fonts') + '/',
  }).promise;
  try {
    const pdfPage = await document.getPage(1);
    const content = await pdfPage.getTextContent();
    return content.items.find((item: any) => String(item.str || '').includes(needle))?.transform || null;
  } finally {
    await document.destroy();
  }
}

async function createObjectFixture(path: string, rotation: number) {
  const source = await PDFDocument.create();
  const sourcePage = source.addPage([160, 100]);
  sourcePage.drawRectangle({ x: 0, y: 0, width: 160, height: 100, color: rgb(0.2, 0.65, 0.3) });

  const document = await PDFDocument.create();
  const pdfPage = document.addPage([612, 792]);
  pdfPage.setRotation(degrees(rotation));
  pdfPage.drawText(`OBJECT ROTATION ${rotation}`, { x: 72, y: 700, size: 20 });
  pdfPage.drawRectangle({
    x: 72,
    y: 500,
    width: 145,
    height: 86,
    color: rgb(0.92, 0.94, 0.98),
    borderColor: rgb(0.1, 0.3, 0.7),
    borderWidth: 3,
  });
  const image = await document.embedPng(
    readFileSync(`${process.cwd()}/test/fixtures/images/img-blue.png`),
  );
  pdfPage.drawImage(image, { x: 300, y: 510, width: 110, height: 82 });
  const embeddedPage = await document.embedPage(sourcePage);
  pdfPage.drawPage(embeddedPage, { x: 260, y: 300, width: 160, height: 100 });
  writeFileSync(path, await document.save({ useObjectStreams: false }));
}

test.describe('canonical PDF transforms and coupled history', () => {
  for (const angle of [0, 90, 180, 270]) {
    test(`moves edited text canonically at ${angle} degrees through zoom, pan, undo, redo and reopen`, angle === 0 ? { tag: '@critical' } : {}, async ({ page }) => {
      test.setTimeout(150_000);
      await resetAndOpen(page);
      await rotateRight(page, angle / 90);
      await zoomAndPan(page);

      const source = page.locator('.oo-pdf-textbox[data-source-text*="Hello World"]').first();
      await expect(source).toBeVisible({ timeout: 30_000 });
      await source.dblclick();
      const replacement = `Canonical R${angle}`;
      const editor = source.locator('textarea');
      const beforeEditRevision = await revision(page);
      await editor.fill(replacement);
      await editor.press('Control+Enter');
      await waitForRevisionAfter(page, beforeEditRevision);
      // Selection projects into Properties two painted frames after the
      // outline. Settle that intentional UI boundary, then close the overlay
      // before calculating a deterministic canvas drag point.
      const properties = await openLayers(page, 'Properties');
      await properties.getByRole('button', { name: 'Close layers' }).click();

      const edited = page.locator(`.oo-pdf-textbox[data-current-text="${replacement}"]`).first();
      await expect(edited).toBeVisible();
      const beforeMove = await cssRect(edited);
      const beforeMoveRevision = await revision(page);
      const [dx, dy] = DELTAS[angle];
      await dragBy(page, edited, dx, dy);
      await waitForRevisionAfter(page, beforeMoveRevision);
      const moved = await cssRect(edited);
      expect(moved.x - beforeMove.x).toBeCloseTo(dx, 0);
      expect(moved.y - beforeMove.y).toBeCloseTo(dy, 0);
      expect(moved.w).toBeCloseTo(beforeMove.w, 1);
      expect(moved.h).toBeCloseTo(beforeMove.h, 1);

      const beforeUndoRevision = await revision(page);
      await page.locator('.oo-pdf-island').getByRole('button', { name: 'Undo', exact: true }).click();
      await waitForRevisionAfter(page, beforeUndoRevision);
      await expect.poll(async () => (await cssRect(edited)).x).toBeCloseTo(beforeMove.x, 0);
      await expect(edited).toHaveAttribute('data-current-text', replacement);
      await expect(edited).toHaveClass(/is-selected/);

      const beforeRedoRevision = await revision(page);
      await page.getByRole('button', { name: 'Redo', exact: true }).click();
      await waitForRevisionAfter(page, beforeRedoRevision);
      await expect.poll(async () => (await cssRect(edited)).x).toBeCloseTo(moved.x, 0);
      await expect(edited).toHaveClass(/is-selected/);
      const movedCanonical = await canonicalCssRect(page, edited);

      const exported = await clickAndDownload(
        page,
        () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
        `canonical-transform-${angle}`,
      );
      expect((await parsePdf(exported.bytes)).getPage(0).getRotation().angle).toBe(angle);
      const transform = await pdfTextTransform(exported.bytes, replacement);
      expect(transform).toBeTruthy();
      const xScale = Math.hypot(transform[0], transform[1]);
      const yScale = Math.hypot(transform[2], transform[3]);
      expect(xScale).toBeGreaterThan(8);
      expect(yScale).toBeGreaterThan(8);
      expect(xScale / yScale).toBeGreaterThan(0.8);
      expect(xScale / yScale).toBeLessThan(1.25);

      await uploadPdf(page, exported.path);
      await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
      await selectAllObjects(page);
      const reopened = page.locator(`.oo-pdf-textbox[data-source-text*="${replacement}"]`).first();
      await expect(reopened).toBeVisible({ timeout: 30_000 });
      const reopenedRect = await canonicalCssRect(page, reopened);
      expect(Math.abs(reopenedRect.x - movedCanonical.x)).toBeLessThan(8);
      expect(Math.abs(reopenedRect.y - movedCanonical.y)).toBeLessThan(8);
      expect(Math.abs(reopenedRect.w - movedCanonical.w)).toBeLessThan(10);
      expect(Math.abs(reopenedRect.h - movedCanonical.h)).toBeLessThan(10);
    });
  }

  test('keeps the text matrix and baseline invariant through 20 edit, undo and redo operations', async ({ page }) => {
    test.setTimeout(240_000);
    await resetAndOpen(page);
    const sourceBytes = readFileSync(`${process.cwd()}/test/fixtures/text-basic.pdf`);
    const sourceMatrix = await pdfTextTransform(sourceBytes, 'Hello World');
    expect(sourceMatrix).toBeTruthy();

    const commitText = async (value: string) => {
      const text = page.locator(
        '.oo-pdf-textbox[data-current-text^="Hello"], .oo-pdf-textbox[data-source-text*="Hello World"]',
      ).first();
      await expect(text).toBeVisible({ timeout: 30_000 });
      await text.dblclick();
      const editor = text.locator('textarea');
      const before = await revision(page);
      await editor.fill(value);
      await editor.press('Control+Enter');
      await waitForRevisionAfter(page, before);
    };

    const assertSourceMatrix = async (label: string, expectedText: string) => {
      const exported = await clickAndDownload(
        page,
        () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
        label,
      );
      const matrix = await pdfTextTransform(exported.bytes, expectedText);
      expect(matrix).toBeTruthy();
      for (let index = 0; index < 6; index += 1) {
        expect(matrix[index], `matrix[${index}] after ${label}`).toBeCloseTo(sourceMatrix[index], 5);
      }
    };
    // Inspect every exported intermediate state, not only the even-numbered
    // endpoints: opposite distortions on alternating strings must not cancel
    // out and leave this regression falsely green.
    for (let index = 0; index < 20; index += 1) {
      const expectedText = index % 2 === 0 ? 'Hello glyphs gjpqy' : 'Hello World';
      await commitText(expectedText);
      await assertSourceMatrix(`text-matrix-edit-${index + 1}`, expectedText);
    }

    for (let index = 0; index < 20; index += 1) {
      const undo = page.locator('.oo-pdf-island').getByRole('button', { name: 'Undo', exact: true });
      await expect(undo).toBeEnabled();
      const before = await revision(page);
      await undo.click();
      await waitForRevisionAfter(page, before);
      await assertSourceMatrix(`text-matrix-undo-${index + 1}`,
        index % 2 === 0 ? 'Hello glyphs gjpqy' : 'Hello World');
    }

    for (let index = 0; index < 20; index += 1) {
      const redo = page.getByRole('button', { name: 'Redo', exact: true });
      await expect(redo).toBeEnabled();
      const before = await revision(page);
      await redo.click();
      await waitForRevisionAfter(page, before);
      await assertSourceMatrix(`text-matrix-redo-${index + 1}`,
        index % 2 === 0 ? 'Hello glyphs gjpqy' : 'Hello World');
    }
  });

  for (const angle of [90, 180, 270]) {
    test(`keeps image, path and Form/XObject moves canonical at ${angle} degrees`, async ({ page }, testInfo) => {
      test.setTimeout(150_000);
      const fixture = testInfo.outputPath(`canonical-objects-${angle}.pdf`);
      await createObjectFixture(fixture, angle);
      await resetAndOpen(page, fixture, true);
      await zoomAndPan(page);

      const objects = [
        page.locator('.oo-pdf-imagebox').first(),
        page.locator('.oo-pdf-native-object[data-object-type="path"]').first(),
        page.locator('.oo-pdf-native-object[data-object-type="form"]').first(),
      ];
      for (const object of objects) await expect(object).toBeVisible({ timeout: 30_000 });

      const finalRects: CssRect[] = [];
      for (const [index, object] of objects.entries()) {
        const before = await cssRect(object);
        const beforeRevision = await revision(page);
        const [baseDx, baseDy] = DELTAS[angle];
        const dx = baseDx * (index === 1 ? 0.75 : index === 2 ? 0.5 : 1);
        const dy = baseDy * (index === 1 ? 0.75 : index === 2 ? 0.5 : 1);
        await dragBy(page, object, dx, dy);
        await waitForRevisionAfter(page, beforeRevision);
        const after = await cssRect(object);
        expect(after.x - before.x).toBeCloseTo(dx, 0);
        expect(after.y - before.y).toBeCloseTo(dy, 0);
        expect(after.w).toBeCloseTo(before.w, 1);
        expect(after.h).toBeCloseTo(before.h, 1);

        const beforeResizeRevision = await revision(page);
        await resizeSouthEast(page, object, 28, 18);
        await waitForRevisionAfter(page, beforeResizeRevision);
        const resized = await cssRect(object);
        expect(resized.w).toBeGreaterThan(after.w + 12);
        expect(resized.h).toBeGreaterThan(after.h + 8);
        // History must preserve the surviving object's canvas selection, not
        // leave only an active Layers row with no usable geometry handles.
        let historyRevision = await revision(page);
        await page.locator('.oo-pdf-island').getByRole('button', { name: 'Undo', exact: true }).click();
        await waitForRevisionAfter(page, historyRevision);
        await expect(object).toHaveClass(/is-selected/);
        await expect(object.locator('.oo-pdf-resize.se')).toBeVisible();
        await expect.poll(async () => (await cssRect(object)).w).toBeCloseTo(after.w, 0);
        historyRevision = await revision(page);
        await page.getByRole('button', { name: 'Redo', exact: true }).click();
        await waitForRevisionAfter(page, historyRevision);
        await expect(object).toHaveClass(/is-selected/);
        await expect.poll(async () => (await cssRect(object)).w).toBeCloseTo(resized.w, 0);
        finalRects.push(await canonicalCssRect(page, object));
      }

      const last = objects[2];
      const resized = await cssRect(last);
      const undoRevision = await revision(page);
      await page.locator('.oo-pdf-island').getByRole('button', { name: 'Undo', exact: true }).click();
      await waitForRevisionAfter(page, undoRevision);
      await expect.poll(async () => (await cssRect(last)).w).toBeLessThan(resized.w - 12);
      const redoRevision = await revision(page);
      await page.getByRole('button', { name: 'Redo', exact: true }).click();
      await waitForRevisionAfter(page, redoRevision);
      await expect.poll(async () => (await cssRect(last)).w).toBeCloseTo(resized.w, 0);

      const exported = await clickAndDownload(
        page,
        () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
        `canonical-objects-${angle}`,
      );
      expect((await parsePdf(exported.bytes)).getPage(0).getRotation().angle).toBe(angle);
      await uploadPdf(page, exported.path);
      await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
      await selectAllObjects(page);
      await setSelectableType(page, 'Paths', true);
      const reopenedObjects = [
        page.locator('.oo-pdf-imagebox').first(),
        page.locator('.oo-pdf-native-object[data-object-type="path"]').first(),
        page.locator('.oo-pdf-native-object[data-object-type="form"]').first(),
      ];
      for (const [index, object] of reopenedObjects.entries()) {
        await expect(object).toBeVisible({ timeout: 30_000 });
        const reopened = await canonicalCssRect(page, object);
        const expected = finalRects[index];
        expect(Math.abs(reopened.x - expected.x)).toBeLessThan(10);
        expect(Math.abs(reopened.y - expected.y)).toBeLessThan(10);
        expect(Math.abs(reopened.w - expected.w)).toBeLessThan(12);
        expect(Math.abs(reopened.h - expected.h)).toBeLessThan(12);
      }
    });
  }

  test('deletes and exactly restores text, image, path and Form/XObject through undo and export', { tag: '@critical' }, async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    const fixture = testInfo.outputPath('delete-undo-objects.pdf');
    await createObjectFixture(fixture, 0);
    await resetAndOpen(page, fixture, true);

    const targets = [
      { name: 'text', locator: () => page.locator('.oo-pdf-textbox[data-source-text*="OBJECT ROTATION 0"]').first() },
      { name: 'image', locator: () => page.locator('.oo-pdf-imagebox').first() },
      { name: 'path', locator: () => page.locator('.oo-pdf-native-object[data-object-type="path"]').first() },
      { name: 'form', locator: () => page.locator('.oo-pdf-native-object[data-object-type="form"]').first() },
    ];

    for (const target of targets) {
      const object = target.locator();
      await expect(object, `${target.name} should be present before delete`).toBeVisible({ timeout: 30_000 });
      const allObjects = page.locator(await object.evaluate(node => {
        const element = node as HTMLElement;
        if (element.classList.contains('oo-pdf-textbox')) return '.oo-pdf-textbox[data-source-text*="OBJECT ROTATION 0"]';
        if (element.classList.contains('oo-pdf-imagebox')) return '.oo-pdf-imagebox';
        return `.oo-pdf-native-object[data-object-type="${element.dataset.objectType}"]`;
      }));
      const beforeCount = await allObjects.count();
      await object.focus();
      await expect(object, `${target.name} should be selected before delete`)
        .toHaveAttribute('aria-pressed', 'true');
      const beforeDelete = await revision(page);
      await page.keyboard.press('Delete');
      try {
        await waitForRevisionAfter(page, beforeDelete);
      } catch (error) {
        const diagnostic = await page.evaluate(() => ({
          revision: Number((window as any).__fernworkPdfSession?.revision || 0),
          liveError: (window as any).__fernworkLastLivePdfError || '',
          selected: [...document.querySelectorAll('.is-selected')].map((node: Element) => ({
            className: (node as HTMLElement).className,
            sourceId: (node as HTMLElement).dataset.sourceId || '',
            objectType: (node as HTMLElement).dataset.objectType || '',
          })),
        }));
        throw new Error(`${target.name} delete did not commit: ${JSON.stringify(diagnostic)}`, { cause: error });
      }
      await expect(allObjects, `${target.name} count should drop after delete`).toHaveCount(beforeCount - 1);
      await expect(page.locator('.oo-pdf-shell')).toHaveAttribute('data-pdf-undo-state', 'ready');

      const beforeUndo = await revision(page);
      await page.locator('.oo-pdf-island').getByRole('button', { name: 'Undo', exact: true }).click();
      await waitForRevisionAfter(page, beforeUndo);
      await expect(allObjects, `${target.name} should be restored by undo`).toHaveCount(beforeCount, { timeout: 30_000 });
      await expect(page.locator('.oo-pdf-shell')).toHaveAttribute('data-pdf-undo-state', 'ready');
    }

    const text = targets[0].locator();
    const image = targets[1].locator();
    const textCount = await page.locator('.oo-pdf-textbox[data-source-text*="OBJECT ROTATION 0"]').count();
    const imageCount = await page.locator('.oo-pdf-imagebox').count();
    await text.click();
    await image.click({ modifiers: ['Shift'] });
    await expect(page.locator('.oo-pdf-textbox.is-selected, .oo-pdf-imagebox.is-selected')).toHaveCount(2);
    const beforeMultiDelete = await revision(page);
    await page.keyboard.press('Delete');
    await waitForRevisionAfter(page, beforeMultiDelete);
    await expect(page.locator('.oo-pdf-textbox[data-source-text*="OBJECT ROTATION 0"]')).toHaveCount(textCount - 1);
    await expect(page.locator('.oo-pdf-imagebox')).toHaveCount(imageCount - 1);
    const beforeMultiUndo = await revision(page);
    await page.locator('.oo-pdf-island').getByRole('button', { name: 'Undo', exact: true }).click();
    await waitForRevisionAfter(page, beforeMultiUndo);
    await expect(page.locator('.oo-pdf-textbox[data-source-text*="OBJECT ROTATION 0"]')).toHaveCount(textCount);
    await expect(page.locator('.oo-pdf-imagebox')).toHaveCount(imageCount);

    const exported = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'delete-undo-objects',
    );
    expect(await extractPdfText(exported.bytes)).toContain('OBJECT ROTATION 0');
    await uploadPdf(page, exported.path);
    await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
    await selectAllObjects(page);
    await setSelectableType(page, 'Paths', true);
    for (const target of targets) {
      await expect(target.locator(), `${target.name} should survive export and reopen`).toBeVisible({ timeout: 30_000 });
    }
  });

  test('moves a native image across pages with target-page coordinates and exact undo/redo', async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    const fixture = testInfo.outputPath('cross-page-image.pdf');
    await createObjectFixture(fixture, 0);
    const fixturePdf = await PDFDocument.load(readFileSync(fixture));
    const targetPage = fixturePdf.addPage([612, 792]);
    targetPage.drawText('CROSS PAGE TARGET', { x: 72, y: 700, size: 20 });
    writeFileSync(fixture, await fixturePdf.save({ useObjectStreams: false }));
    await resetAndOpen(page, fixture);
    for (let index = 0; index < 5; index += 1) {
      await clickZoom(page, 'out');
    }
    const image = page.locator('.oo-pdf-imagebox').first();
    const secondSheet = page.locator('.oo-pdf-sheet').nth(1);
    await expect(image).toBeVisible({ timeout: 30_000 });
    await expect(secondSheet).toBeVisible();
    // A person's click. The locator's own click met the page while the last zoom step settled, and its retry scrolled the view
    // until the image stood in the corner, where Properties opened over it: the drag below then began on the panel.
    const pressAt = (await image.boundingBox())!;
    await page.mouse.click(pressAt.x + pressAt.width / 2, pressAt.y + pressAt.height / 2);
    await expect(image).toHaveClass(/is-selected/);
    const activeLayer = page.locator('.oo-pdf-inspector .oo-pdf-layer-item.is-active');
    await openLayers(page, 'Properties', { expandPropertySections: false });
    await openPropertySection(activeLayer, 'Appearance');
    await expect(activeLayer.getByRole('slider', { name: 'Opacity', exact: true })).toBeVisible();
    // Measured with Properties open: the open panel keeps its width free (4d, PDF-A18), so the sheets moved left when it
    // opened. Five steps out end at 57 %, where page 2 begins below the window: scroll its top edge into view.
    const viewportBox = (await page.locator('.oo-pdf-viewport').boundingBox())!;
    const below = (await secondSheet.boundingBox())!.y + 80 - (viewportBox.y + viewportBox.height);
    if (below > 0) await page.locator('.oo-pdf-viewport').evaluate((node, by) => { node.scrollTop += by; }, below);
    const [imageBox, targetBox] = await Promise.all([image.boundingBox(), secondSheet.boundingBox()]);
    expect(imageBox && targetBox).toBeTruthy();
    const start = { x: imageBox!.x + imageBox!.width / 2, y: imageBox!.y + imageBox!.height / 2 };
    const end = { x: targetBox!.x + targetBox!.width / 2, y: targetBox!.y + Math.min(36, targetBox!.height / 6) };
    expect(start.y, 'the image is below the floating toolbar').toBeGreaterThan(viewportBox.y + 80);
    expect(end.y, 'the drop point is in the window').toBeLessThan(viewportBox.y + viewportBox.height - 20);
    const beforeMove = await revision(page);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(end.x, end.y, { steps: 18 });
    await page.mouse.up();
    await waitForRevisionAfter(page, beforeMove);
    await expect(secondSheet.locator('.oo-pdf-imagebox')).toHaveCount(1);
    await expect(page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-imagebox')).toHaveCount(0);
    const expectSelectedImageOn = async (sheet: Locator) => {
      const selectedImage = sheet.locator('.oo-pdf-imagebox.is-selected');
      await expect(selectedImage).toHaveCount(1);
      await expect(selectedImage.locator('.oo-pdf-resize')).toHaveCount(4);
      await expect(selectedImage.locator('.oo-pdf-resize').first()).toBeVisible();
      return selectedImage;
    };
    await expectSelectedImageOn(secondSheet);
    await expect(activeLayer.getByRole('slider', { name: 'Opacity', exact: true })).toBeVisible();

    const beforeUndo = await revision(page);
    await page.locator('.oo-pdf-island').getByRole('button', { name: 'Undo', exact: true }).click();
    await waitForRevisionAfter(page, beforeUndo);
    await expect(page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-imagebox')).toHaveCount(1);
    await expect(secondSheet.locator('.oo-pdf-imagebox')).toHaveCount(0);
    await expectSelectedImageOn(page.locator('.oo-pdf-sheet').first());
    await openLayers(page);
    await expect(activeLayer).toHaveCount(1);
    await expect(activeLayer.getByRole('slider', { name: 'Opacity', exact: true })).toBeVisible();

    const beforeRedo = await revision(page);
    await page.getByRole('button', { name: 'Redo', exact: true }).click();
    await waitForRevisionAfter(page, beforeRedo);
    await expect(secondSheet.locator('.oo-pdf-imagebox')).toHaveCount(1);
    const redoneImage = await expectSelectedImageOn(secondSheet);
    await expect(activeLayer.getByRole('slider', { name: 'Opacity', exact: true })).toBeVisible();

    // The percentage label is rounded (57% for an actual 56.7% viewport).
    // Derive the exact scale from this fixture's known 612pt sheet instead.
    const nudgeZoom = await secondSheet.evaluate(node => Number.parseFloat((node as HTMLElement).style.width) / 612);
    const beforeNudgeRect = await cssRect(redoneImage);
    const beforeNudge = await revision(page);
    await redoneImage.press('ArrowRight');
    await waitForRevisionAfter(page, beforeNudge);
    const afterNudgeRect = await cssRect(redoneImage);
    expect((afterNudgeRect.x - beforeNudgeRect.x) / nudgeZoom).toBeCloseTo(1, 2);
    expect(afterNudgeRect.y).toBeCloseTo(beforeNudgeRect.y, 2);
    await expect(redoneImage).toHaveClass(/is-selected/);
    const exported = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'cross-page-image',
    );
    await uploadPdf(page, exported.path);
    await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
    await selectAllObjects(page);
    await expect(page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-imagebox')).toHaveCount(0, { timeout: 30_000 });
    await expect(page.locator('.oo-pdf-sheet').nth(1).locator('.oo-pdf-imagebox')).toHaveCount(1, { timeout: 30_000 });
  });

  test('keeps page-topology history separate from chained native page rotations', async ({ page }) => {
    test.setTimeout(150_000);
    await resetAndOpen(page);
    await rotateRight(page, 3);
    expect((await parsePdf((await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'history-rotation-270',
    )).bytes)).getPage(0).getRotation().angle).toBe(270);

    await openDocumentFunctions(page);
    await page.locator('.oo-pdf-drawer').getByRole('button', { name: /^Duplicate$/ }).click();
    await expect(page.locator('.oo-pdf-sheet')).toHaveCount(3);
    await page.locator('.oo-pdf-drawer').getByRole('button', { name: 'Close' }).click();
    await page.locator('.oo-pdf-island').getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(page.locator('.oo-pdf-sheet')).toHaveCount(2);
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', {
      timeout: 30_000,
    });

    const undoRotationRevision = await revision(page);
    await page.locator('.oo-pdf-island').getByRole('button', { name: 'Undo', exact: true }).click();
    await waitForRevisionAfter(page, undoRotationRevision);
    const afterUndo = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'history-rotation-180',
    );
    expect((await parsePdf(afterUndo.bytes)).getPage(0).getRotation().angle).toBe(180);

    const redoRotationRevision = await revision(page);
    await page.getByRole('button', { name: 'Redo', exact: true }).click();
    await waitForRevisionAfter(page, redoRotationRevision);
    const afterRedo = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'history-rotation-redo-270',
    );
    expect((await parsePdf(afterRedo.bytes)).getPage(0).getRotation().angle).toBe(270);
    await page.getByRole('button', { name: 'Redo', exact: true }).click();
    await expect(page.locator('.oo-pdf-sheet')).toHaveCount(3);
  });

  test('duplicates in the same journal epoch, edits native text and path, and reopens', async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    const fixture = testInfo.outputPath('consolidate-native-edit.pdf');
    await createObjectFixture(fixture, 0);
    await resetAndOpen(page, fixture, true);

    const oldSession = await page.evaluate(() => ({
      documentId: (window as any).__fernworkPdfSession?.documentId,
      sessionId: (window as any).__fernworkPdfSession?.sessionId,
    }));
    expect(oldSession.documentId).toBeTruthy();
    expect(oldSession.sessionId).toBeTruthy();

    await openDocumentFunctions(page);
    await page.locator('.oo-pdf-drawer').getByRole('button', { name: /^Duplicate$/ }).click();
    await expect(page.locator('.oo-pdf-sheet')).toHaveCount(2);
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
      'data-pdf-session-status',
      'open',
    );
    await page.locator('.oo-pdf-drawer').getByRole('button', { name: 'Close' }).click();
    await expect(page.getByRole('button', { name: 'Prepare pages & continue editing' })).toHaveCount(0);
    await expect(page.locator('.oo-pdf-island').getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();
    const continuedSession = await page.evaluate(() => (window as any).__fernworkPdfSession);
    expect(continuedSession.documentId).toBe(oldSession.documentId);
    expect(continuedSession.sessionId).toBe(oldSession.sessionId);

    const duplicateSheet = page.locator('.oo-pdf-sheet').nth(1);
    await duplicateSheet.scrollIntoViewIfNeeded();
    const sourceText = duplicateSheet.locator(
      '.oo-pdf-textbox[data-source-text*="OBJECT ROTATION 0"]',
    ).first();
    await expect(sourceText).toBeVisible({ timeout: 30_000 });
    await sourceText.dblclick();
    const replacement = 'NATIVE DUPLICATE TEXT';
    const beforeTextRevision = await revision(page);
    await sourceText.locator('textarea').fill(replacement);
    await sourceText.locator('textarea').press('Control+Enter');
    await waitForRevisionAfter(page, beforeTextRevision);
    await expect(duplicateSheet.locator(`.oo-pdf-textbox[data-current-text="${replacement}"]`)).toBeVisible();

    const path = duplicateSheet.locator(
      '.oo-pdf-native-object[data-object-type="path"]',
    ).first();
    await expect(path).toBeVisible({ timeout: 30_000 });
    const pathBefore = await cssRect(path);
    const beforePathRevision = await revision(page);
    await dragBy(page, path, 44, 30);
    await waitForRevisionAfter(page, beforePathRevision);
    const pathAfter = await cssRect(path);
    const pathAfterCanonical = await canonicalCssRect(page, path);
    expect(pathAfter.x - pathBefore.x).toBeCloseTo(44, 0);
    expect(pathAfter.y - pathBefore.y).toBeCloseTo(30, 0);

    const exported = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'duplicate-native-edit',
    );
    expect((await parsePdf(exported.bytes)).getPageCount()).toBe(2);
    expect(await extractPdfText(exported.bytes)).toContain(replacement);

    await uploadPdf(page, exported.path);
    await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
    await selectAllObjects(page);
    await setSelectableType(page, 'Paths', true);
    const reopenedDuplicate = page.locator('.oo-pdf-sheet').nth(1);
    await reopenedDuplicate.scrollIntoViewIfNeeded();
    await expect(reopenedDuplicate.locator(
      `.oo-pdf-textbox[data-source-text*="${replacement}"]`,
    )).toBeVisible({ timeout: 30_000 });
    const reopenedPath = reopenedDuplicate.locator(
      '.oo-pdf-native-object[data-object-type="path"]',
    ).first();
    await expect(reopenedPath).toBeVisible({ timeout: 30_000 });
    const reopenedPathRect = await canonicalCssRect(page, reopenedPath);
    expect(Math.abs(reopenedPathRect.x - pathAfterCanonical.x)).toBeLessThan(10);
    expect(Math.abs(reopenedPathRect.y - pathAfterCanonical.y)).toBeLessThan(10);
  });

  test('keeps native editing and history live for duplicate, delete and reordered page sets', async ({ page }) => {
    test.setTimeout(150_000);
    await resetAndOpen(page);
    await openDocumentFunctions(page);
    const viewport = page.locator('.oo-pdf-viewport');
    const prepareNotice = page.getByRole('button', { name: 'Prepare pages & continue editing' });

    await page.getByRole('button', { name: 'Move down' }).click();
    await expect(viewport).toHaveAttribute('data-pdf-session-status', 'open');
    await expect(prepareNotice).toHaveCount(0);
    await page.locator('.oo-pdf-drawer').getByRole('button', { name: 'Close' }).click();
    await selectAllObjects(page);
    await page.locator('.oo-pdf-island').getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(viewport).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });

    await openDocumentFunctions(page);
    await page.getByRole('button', { name: 'Delete page' }).click();
    await expect(page.locator('.oo-pdf-sheet')).toHaveCount(1);
    await expect(viewport).toHaveAttribute('data-pdf-session-status', 'open');
    await expect(prepareNotice).toHaveCount(0);
    await page.locator('.oo-pdf-drawer').getByRole('button', { name: 'Close' }).click();
    await page.locator('.oo-pdf-island').getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(page.locator('.oo-pdf-sheet')).toHaveCount(2);
    await expect(viewport).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });

    await openDocumentFunctions(page);
    await page.locator('.oo-pdf-drawer').getByRole('button', { name: /^Duplicate$/ }).click();
    await expect(page.locator('.oo-pdf-sheet')).toHaveCount(3);
    await expect(viewport).toHaveAttribute('data-pdf-session-status', 'open');
    await expect(prepareNotice).toHaveCount(0);
    await page.locator('.oo-pdf-drawer').getByRole('button', { name: 'Close' }).click();
    await selectAllObjects(page);
    await expect(page.locator('.oo-pdf-textbox, .oo-pdf-imagebox, .oo-pdf-native-object').first()).toBeVisible();

    const exported = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'topology-native-duplicate',
    );
    expect((await parsePdf(exported.bytes)).getPageCount()).toBe(3);
    await page.locator('.oo-pdf-island').getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(page.locator('.oo-pdf-sheet')).toHaveCount(2);
    await expect(viewport).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  });
});

// PDF-F55: resizing at every zoom up to 6400 %. The same on-screen gesture on an object of the same on-screen size at
// each level (`RESIZE_ZOOMS`): the dragged handle stays under the pointer while dragging, and the committed object
// (read back from the saved PDF) is the box the handle showed. An 8 pt minimum size meant as 8 px made every object
// under 8 pt jump to 8 pt (512 px at 6400 %) at the first touch of a handle and stopped every shrink there.
const RESIZE_PAGE = { width: 800, height: 600 };
const RESIZE_ORIGIN = { image: { x: 100, y: 80 }, path: { x: 460, y: 80 } };
type ResizeKind = keyof typeof RESIZE_ORIGIN;
type PtBox = { x: number; y: number; w: number; h: number };

async function resizeZoomFixture(path: string, zoom: number) {
  const document = await PDFDocument.create();
  const pdfPage = document.addPage([RESIZE_PAGE.width, RESIZE_PAGE.height]);
  const w = RESIZE_ZOOMS.screenWidth / zoom;
  const h = w * 0.75;
  // 640 × 480 px photo: the same 4:3 as the box, so a proportional resize and a free one agree.
  const image = await document.embedPng(readFileSync(`${process.cwd()}/test/fixtures/smoke/photo.png`));
  const { image: imageAt, path: pathAt } = RESIZE_ORIGIN;
  pdfPage.drawImage(image, { x: imageAt.x, y: RESIZE_PAGE.height - imageAt.y - h, width: w, height: h });
  pdfPage.drawRectangle({ x: pathAt.x, y: RESIZE_PAGE.height - pathAt.y - h, width: w, height: h, color: rgb(0.2, 0.5, 0.8) });
  writeFileSync(path, await document.save({ useObjectStreams: false }));
}

async function setZoomPercent(page: Page, zoom: number, tap: boolean) {
  const level = page.locator('.oo-pdf-zoom-level').filter({ visible: true }).first();
  if (await level.getAttribute('aria-expanded') !== 'true') await (tap ? level.tap() : level.click());
  const field = page.getByLabel('Zoom percent', { exact: true }).filter({ visible: true }).first();
  await field.fill(String(Math.round(zoom * 100)));
  await field.press('Enter');
  await expect.poll(async () => Math.abs((await editorState(page)).zoom - zoom), { timeout: 10_000 }).toBeLessThan(0.005);
  if (await level.getAttribute('aria-expanded') === 'true') await (tap ? level.tap() : level.click());
}

/** Scrolls the page point (PDF points from the top left) to the viewport's centre; returns it on screen. */
async function centrePagePoint(page: Page, point: { x: number; y: number }) {
  return page.evaluate(({ point, pageWidth }) => {
    const viewport = document.querySelector('.oo-pdf-viewport') as HTMLElement;
    const sheet = document.querySelector('.oo-pdf-sheet[data-page-index="0"]') as HTMLElement;
    const v = viewport.getBoundingClientRect();
    let s = sheet.getBoundingClientRect();
    const scale = s.width / pageWidth;
    viewport.scrollLeft += Math.round(s.left + point.x * scale - (v.left + v.width / 2));
    viewport.scrollTop += Math.round(s.top + point.y * scale - (v.top + v.height * 0.4));
    s = sheet.getBoundingClientRect();
    return { x: s.left + point.x * scale, y: s.top + point.y * scale };
  }, { point, pageWidth: RESIZE_PAGE.width });
}

/** The object's box on the page in PDF points (top-left origin), from the editor's element. */
async function pagePointBox(object: Locator): Promise<PtBox> {
  return object.evaluate((node, pageWidth) => {
    const sheet = node.closest('.oo-pdf-sheet') as HTMLElement;
    const s = sheet.getBoundingClientRect();
    const r = node.getBoundingClientRect();
    const scale = s.width / pageWidth;
    return { x: (r.left - s.left) / scale, y: (r.top - s.top) / scale, w: r.width / scale, h: r.height / scale };
  }, RESIZE_PAGE.width);
}

/** Boxes of the first page's images and filled paths in the saved PDF, in PDF points from the top left. */
async function savedObjectBoxes(bytes: Buffer | Uint8Array) {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const document = await pdfjs.getDocument({ data: new Uint8Array(bytes), useWorker: false, isEvalSupported: false }).promise;
  try {
    const operations = await (await document.getPage(1)).getOperatorList();
    const boxes: { image: PtBox[]; path: PtBox[] } = { image: [], path: [] };
    const stack: number[][] = [];
    let matrix = [1, 0, 0, 1, 0, 0];
    const box = (corners: number[][]): PtBox => {
      const points = corners.map(([x, y]) => pdfjs.Util.applyTransform([x, y], matrix));
      const xs = points.map((p: number[]) => p[0]);
      const ys = points.map((p: number[]) => p[1]);
      const top = RESIZE_PAGE.height - Math.max(...ys);
      return { x: Math.min(...xs), y: top, w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
    };
    for (let index = 0; index < operations.fnArray.length; index += 1) {
      const operation = operations.fnArray[index];
      const args = operations.argsArray[index] || [];
      if (operation === pdfjs.OPS.save) stack.push([...matrix]);
      else if (operation === pdfjs.OPS.restore) matrix = stack.pop() || [1, 0, 0, 1, 0, 0];
      else if (operation === pdfjs.OPS.transform) matrix = pdfjs.Util.transform(matrix, args);
      else if ([pdfjs.OPS.paintImageXObject, pdfjs.OPS.paintJpegXObject, pdfjs.OPS.paintInlineImageXObject].includes(operation)) {
        boxes.image.push(box([[0, 0], [1, 0], [1, 1], [0, 1]]));
      } else if (operation === pdfjs.OPS.constructPath && Array.isArray(args[2]) && args[2].length === 4) {
        const [minX, minY, maxX, maxY] = args[2];
        boxes.path.push(box([[minX, minY], [maxX, minY], [maxX, maxY], [minX, maxY]]));
      }
    }
    return boxes;
  } finally {
    await document.destroy();
  }
}

function expectBox(actual: PtBox, expected: PtBox, zoom: number, label: string) {
  const tolerance = Math.min(RESIZE_ZOOMS.tolerancePt, RESIZE_ZOOMS.tolerancePx / zoom);
  const text = `${label}: ${JSON.stringify(actual)} against ${JSON.stringify(expected)} (±${tolerance.toFixed(3)} pt)`;
  for (const key of ['x', 'y', 'w', 'h'] as const) expect(Math.abs(actual[key] - expected[key]), text).toBeLessThanOrEqual(tolerance);
}

async function touchDragTo(page: Page, from: { x: number; y: number }, dx: number, dy: number, whileHeld: () => Promise<void>) {
  const session = await page.context().newCDPSession(page);
  const point = (x: number, y: number) => ({ x, y, radiusX: 1, radiusY: 1, force: 1, id: 1 });
  await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point(from.x, from.y)] });
  for (let step = 1; step <= 10; step += 1) {
    await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point(from.x + dx * step / 10, from.y + dy * step / 10)] });
  }
  await whileHeld();
  await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await session.detach();
}

/** Drags one handle of the selected object by (dx, dy) CSS pixels; while held, the handle must stay at the pointer. */
async function resizeAtHandle(page: Page, object: Locator, handleName: 'se' | 'nw', dx: number, dy: number, touch: boolean, label: string,
  whileHeld?: () => Promise<void>) {
  const handle = object.locator(`.oo-pdf-resize.${handleName}`);
  await expect(handle, `${label}: handle shown`).toBeVisible();
  const start = await handle.boundingBox();
  const from = { x: start!.x + start!.width / 2, y: start!.y + start!.height / 2 };
  const before = await revision(page);
  const atPointer = whileHeld || (async () => {
    await expect.poll(async () => {
      const held = await handle.boundingBox();
      return held ? Math.hypot(held.x + held.width / 2 - (from.x + dx), held.y + held.height / 2 - (from.y + dy)) : Infinity;
    }, { message: `${label}: the dragged handle stays under the pointer`, timeout: 3_000 }).toBeLessThanOrEqual(3);
  });
  if (touch) {
    await touchDragTo(page, from, dx, dy, atPointer);
  } else {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + dx, from.y + dy, { steps: 10 });
    await atPointer();
    await page.mouse.up();
  }
  await waitForRevisionAfter(page, before);
}

async function resizeAtEveryZoom(page: Page, kind: ResizeKind, zoom: number, touch: boolean, testInfo: any) {
  test.setTimeout(120_000);
  const file = testInfo.outputPath(`resize-zoom-${zoom}.pdf`);
  await resizeZoomFixture(file, zoom);
  // Save PDF downloads (as with openPdfTools) instead of asking for a file.
  await page.addInitScript(() => Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined }));
  await gotoEditor(page);
  await openPdf(page, file);
  await selectAllObjects(page);
  if (kind === 'path') await setSelectableType(page, 'Paths', true);
  await page.evaluate(() => document.querySelectorAll('.toast, .oo-consent-notice').forEach(node => node.remove()));
  await setZoomPercent(page, zoom, touch);

  const object = page.locator(kind === 'image'
    ? '.oo-pdf-sheet[data-page-index="0"] .oo-pdf-imagebox'
    : '.oo-pdf-sheet[data-page-index="0"] .oo-pdf-native-object').first();
  const unit = RESIZE_ZOOMS.screenWidth / zoom;
  const origin = RESIZE_ORIGIN[kind];
  const original = { x: origin.x, y: origin.y, w: unit, h: unit * 0.75 };
  // Objects far outside the view are not mounted: bring this one into view first.
  await centrePagePoint(page, { x: original.x + original.w / 2, y: original.y + original.h / 2 });
  await expect(object).toBeAttached();
  expectBox(await pagePointBox(object), original, zoom, `${kind} as opened`);

  // Select by a press just inside the bottom-right corner, then bring that corner to the middle (a phone scrolls
  // the selection into view).
  const corner = (box: PtBox, handleName: 'se' | 'nw') => handleName === 'se'
    ? { x: box.x + box.w, y: box.y + box.h } : { x: box.x, y: box.y };
  const inside = await centrePagePoint(page, { x: original.x + original.w - 24 / zoom, y: original.y + original.h - 24 / zoom });
  if (touch) await page.touchscreen.tap(inside.x, inside.y); else await page.mouse.click(inside.x, inside.y);
  await expect(object).toHaveClass(/is-selected/);

  const { shrinkSouthEast: shrink, growNorthWest: grow } = RESIZE_ZOOMS;
  const shrunk = { x: original.x, y: original.y, w: original.w + shrink.dx / zoom, h: original.h + shrink.dy / zoom };
  await centrePagePoint(page, corner(original, 'se'));
  await resizeAtHandle(page, object, 'se', shrink.dx, shrink.dy, touch, `${kind} at ${zoom * 100} %, shrink at the bottom right`);
  expectBox(await pagePointBox(object), shrunk, zoom, `${kind} shrunk on screen`);

  const grown = { x: shrunk.x + grow.dx / zoom, y: shrunk.y + grow.dy / zoom, w: shrunk.w - grow.dx / zoom, h: shrunk.h - grow.dy / zoom };
  await centrePagePoint(page, corner(shrunk, 'nw'));
  await resizeAtHandle(page, object, 'nw', grow.dx, grow.dy, touch, `${kind} at ${zoom * 100} %, grow at the top left`);
  expectBox(await pagePointBox(object), grown, zoom, `${kind} grown on screen`);

  const saved = await clickAndDownload(page, async () => {
    const direct = page.getByRole('button', { name: 'Save PDF', exact: true });
    if (await direct.isVisible()) await direct.click();
    else {
      await page.getByRole('button', { name: 'More document actions', exact: true }).click();
      await page.getByRole('group', { name: 'More document actions' }).getByRole('button', { name: 'Save PDF', exact: true }).click();
    }
  }, `resize-zoom-${kind}-${zoom}`);
  const boxes = (await savedObjectBoxes(saved.bytes))[kind];
  expect(boxes, `${kind}: one object in the saved PDF`).toHaveLength(1);
  expectBox(boxes[0], grown, zoom, `${kind} in the saved PDF`);

  // Dragged past the opposite corner, the handle stops 8 px before it and that corner stays put, while held and after
  // the commit (the image keeps its 4:3; the editor draws no element under 8 px). Paths under 1 × 1 pt get no
  // element at all (`nativeObjectHasExtent`, inbox 2026-11-11), so for them only while 8 px are at least 1 pt.
  const floor = 8 / zoom;
  if (kind === 'path' && floor < 1) return;
  const floorH = kind === 'image' ? floor * 0.75 : floor;
  const collapsed = { x: grown.x + grown.w - floor, y: grown.y + grown.h - floorH, w: floor, h: Math.max(floorH, 8 / zoom) };
  const label = `${kind} at ${zoom * 100} %, top left past the bottom right`;
  await centrePagePoint(page, { x: grown.x + grown.w / 2, y: grown.y + grown.h / 2 });
  await resizeAtHandle(page, object, 'nw', Math.round(grown.w * zoom) + 40, Math.round(grown.h * zoom) + 40, touch, label,
    () => expect(async () => expectBox(await pagePointBox(object), collapsed, zoom, `${label}, while held`)).toPass({ timeout: 3_000 }));
  expectBox(await pagePointBox(object), collapsed, zoom, `${label}, committed`);
}

test.describe('resize at every zoom (PDF-F55)', () => {
  for (const kind of ['image', 'path'] as const) {
    for (const zoom of RESIZE_ZOOMS.levels) {
      test(`resizes a native ${kind} at ${zoom * 100} % to the box its handles show`, kind === 'image' && zoom === 64 ? { tag: '@critical' } : {}, async ({ page }, testInfo) => {
        await resizeAtEveryZoom(page, kind, zoom, false, testInfo);
      });
    }
  }
});

test.describe('resize at every zoom on a phone (PDF-F55)', () => {
  test.use({ ...deviceOptions('phone') });
  for (const zoom of [1, 64]) {
    test(`resizes a native image by touch at ${zoom * 100} % to the box its handles show`, async ({ page }, testInfo) => {
      await resizeAtEveryZoom(page, 'image', zoom, true, testInfo);
    });
  }
});

for (const input of ['drops', 'nudges'] as const) {
  test(`PDF-A1: two rapid path ${input} keep their own history boundaries`, async ({ page }, info) => {
    const file = info.outputPath('steps.pdf');
    const pdf = await PDFDocument.create();
    pdf.addPage([480, 480]).drawRectangle({ x: 120, y: 200, width: 90, height: 65,
      borderWidth: 6, borderColor: rgb(0, 0.3, 0.6), color: rgb(0.7, 0.8, 1) });
    writeFileSync(file, await pdf.save());
    await resetAndOpen(page, file, true);
    const path = page.locator('.oo-pdf-native-object[data-object-type="path"]').first();
    await expect(path).toBeVisible();
    const box = (await path.locator('.oo-pdf-native-path-hit path').first().boundingBox())!;
    const x = box.x + 2, y = box.y + box.height / 2;
    await page.mouse.click(x, y);
    await expect(path).toHaveClass(/is-selected/u);
    const start = await cssRect(path);
    const past = Number((await editorState(page)).history?.past);
    const initial = await revision(page);
    if (input === 'drops') {
      await page.evaluate(() => {
        const times: number[] = (window as any).dropTimes = [];
        window.addEventListener('pointerup', event => times.push(event.timeStamp), true);
      });
      // One gesture ends where the next starts. No wait for the first commit.
      for (const delta of [24, 56]) {
        await page.mouse.down();
        await page.mouse.move(x + delta, y + 20);
        await page.mouse.up();
      }
      console.log('[drops]', await page.evaluate(() => (window as any).dropTimes));
    } else {
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('ArrowRight');
    }
    const steps = input === 'drops' ? 2 : 1;
    await expect.poll(() => revision(page)).toBe(initial + steps);
    await expect.poll(async () => (await editorState(page)).history?.past).toBe(past + steps);
    const end = await cssRect(path);
    const at = async (x: number, y: number) => {
      await expect.poll(async () => {
        const current = await cssRect(path);
        return Math.hypot(current.x - x, current.y - y);
      }).toBeLessThan(0.5);
    };
    if (input === 'drops') await at(start.x + 56, start.y + 20);
    else expect(end.x).toBeGreaterThan(start.x);
    const traverse = async (key: string, x: number, y: number, depth: number) => {
      const before = await revision(page);
      await page.keyboard.press(key);
      await waitForRevisionAfter(page, before);
      await expect.poll(async () => (await editorState(page)).history?.past).toBe(past + depth);
      await at(x, y);
    };
    if (input === 'drops') await traverse('Control+z', start.x + 24, start.y + 20, 1);
    await traverse('Control+z', start.x, start.y, 0);
    if (input === 'drops') await traverse('Control+Shift+z', start.x + 24, start.y + 20, 1);
    await traverse('Control+Shift+z', end.x, end.y, steps);
  });
}
