import { expect, Page, test } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { degrees, PDFArray, PDFDocument, PDFName, PDFNumber, PDFRawStream, rgb } from 'pdf-lib';
import { chooseInspectorOption, clickAndDownload, openPdfTools, uploadPdf, validatePdfWithExternalReaders, openLayers, openToolbarPopover, selectAllObjects, openDetails } from './util';

async function openFixture(page: Page, file: string, options: { realRotateHandle?: boolean } = {}) {
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document', options);
  await uploadPdf(page, file);
  await selectAllObjects(page);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  const drawer = page.locator('.oo-pdf-drawer');
  if ((await drawer.getAttribute('class'))?.includes('is-open')) {
    await page.locator('.oo-pdf-drawer').getByRole('button', { name: 'Close', exact: true }).click();
  }
  await openLayers(page);
}

async function revision(page: Page) {
  return page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
}

async function committed(page: Page, before: number) {
  await expect.poll(() => revision(page)).toBeGreaterThan(before);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);
  expect(await page.evaluate(() => (window as any).__fernworkLastLivePdfError || '')).toBe('');
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  expect(await page.evaluate(() => (window as any).__fernworkLastLivePdfUiTransitionError || null)).toBeNull();
  expect(await page.evaluate(() => Boolean((window as any).__fernworkPdfRecovery?.editingBlocked))).toBe(false);
  await expect(page.locator('text=/editing (?:is )?paused/i')).toHaveCount(0);
}

async function pdfText(bytes: Uint8Array) {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false,
    standardFontDataUrl: `${resolve('tools/vendor/pdf-runtime/standard_fonts')}/` }).promise;
  try {
    const page = await pdf.getPage(1);
    // Native frame conversion preserves exact per-character origins. PDF.js
    // may expose that one line as individual glyph items instead of one run.
    // Reassemble only a common baseline and still require the exact text once,
    // with unchanged linear glyph geometry for every fragment of that line.
    const lines = new Map<number, { text: string; fragments: any[] }>();
    for (const item of (await page.getTextContent()).items as any[]) {
      if (!item.str || !Array.isArray(item.transform)) continue;
      const linearLength = Math.hypot(item.transform[0], item.transform[1]) || 1;
      const baseline = Math.round((
        -item.transform[1] * item.transform[4] + item.transform[0] * item.transform[5]
      ) / linearLength * 1000) / 1000;
      const line = lines.get(baseline) || { text: '', fragments: [] };
      line.text += item.str;
      line.fragments.push(item);
      lines.set(baseline, line);
    }
    const matching = [...lines.values()].filter(line => line.text === 'PRECISION TEXT');
    expect(matching).toHaveLength(1);
    const matrix = matching[0].fragments[0].transform as number[];
    const inlineWidth = matching[0].fragments.reduce((sum, fragment) => sum + Number(fragment.width || 0), 0);
    for (const fragment of matching[0].fragments) {
      for (let index = 0; index < 4; index += 1) expect(fragment.transform[index]).toBeCloseTo(matrix[index], 5);
    }
    const viewport = page.getViewport({ scale: 1 });
    return { matrix, display: pdfjs.Util.transform(viewport.transform, matrix) as number[], pageWidth: viewport.width as number, inlineWidth };
  } finally { await pdf.destroy(); }
}

async function exportPdf(page: Page, name: string) {
  const result = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), name);
  validatePdfWithExternalReaders(result.path);
  return result;
}

async function exportedTextFrameDimensions(bytes: Uint8Array) {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  const forms = pdf.context.enumerateIndirectObjects()
    .map(([, object]) => object)
    .filter((object): object is PDFRawStream => object instanceof PDFRawStream &&
      object.dict.get(PDFName.of('Subtype'))?.toString() === '/Form');
  if (!forms.length) return null;
  expect(forms).toHaveLength(1);
  const bbox = forms[0].dict.lookup(PDFName.of('BBox'), PDFArray);
  const values = [0, 1, 2, 3].map(index => bbox.lookup(index, PDFNumber).asNumber());
  return { width: values[2] - values[0], height: values[3] - values[1] };
}

async function assertNativeAnchorInsideTextHandle(page: Page, native: { display: number[]; pageWidth: number }, stage: string) {
  const { display } = native;
  const geometry = await page.locator('.oo-pdf-textbox[data-current-text="PRECISION TEXT"]').evaluate((element, pageWidth) => {
    const paper = element.closest('.oo-pdf-page-surface') as HTMLElement;
    const rect = element.getBoundingClientRect();
    const paperRect = paper.getBoundingClientRect();
    const scale = paperRect.width / pageWidth;
    const outline = element.querySelector('.oo-pdf-oriented-hit-surface')?.getBoundingClientRect();
    return { x: (rect.left - paperRect.left) / scale, y: (rect.top - paperRect.top) / scale,
      w: rect.width / scale, h: rect.height / scale,
      ...(outline ? { outline: { x: (outline.left - paperRect.left) / scale,
        y: (outline.top - paperRect.top) / scale, w: outline.width / scale, h: outline.height / scale } } : {}) };
  }, native.pageWidth);
  // An ink-bounds selection can exclude the baseline by a small descender or
  // side-bearing. It must still surround the native glyph anchor, not sit in
  // another part of the page. Test actual DOM geometry, not only edit metadata.
  const tolerance = Math.hypot(display[0], display[1]) * 0.3 + 1;
  expect.soft(display[4], `${stage}: native anchor left of handle`).toBeGreaterThanOrEqual(geometry.x - tolerance);
  expect.soft(display[4], `${stage}: native anchor right of handle`).toBeLessThanOrEqual(geometry.x + geometry.w + tolerance);
  expect.soft(display[5], `${stage}: native anchor above handle`).toBeGreaterThanOrEqual(geometry.y - tolerance);
  expect.soft(display[5], `${stage}: native anchor below handle`).toBeLessThanOrEqual(geometry.y + geometry.h + tolerance);
  if (stage === 'resized' && geometry.outline) {
    for (const axis of ['x', 'y', 'w', 'h'] as const) {
      expect.soft(Math.abs(geometry.outline[axis] - geometry[axis]),
        `${stage}: visible rotated outline ${axis} must match the resize-handle rectangle`).toBeLessThan(1);
    }
  }
}

test.describe('Precise PDF properties', () => {
  const frameExtents = (inlineSize: number, blockSize: number, angle: number) => {
    const cos = Math.cos(angle); const sin = Math.sin(angle);
    const corners = [[0, 0], [cos * inlineSize, sin * inlineSize],
      [cos * inlineSize - sin * blockSize, sin * inlineSize + cos * blockSize],
      [-sin * blockSize, cos * blockSize]];
    return {
      minX: Math.min(...corners.map(point => point[0])),
      minY: Math.min(...corners.map(point => point[1])),
    };
  };
  for (const { rotation, cropped } of [
    ...[0, 90, 180, 270].map(rotation => ({ rotation, cropped: false })),
    { rotation: 90, cropped: true },
  ]) {
    test(`numeric native text transforms preserve semantics at page rotation ${rotation}${cropped ? ' with CropBox origin' : ''}`, async ({ page }, info) => {
      const file = info.outputPath('precision.pdf');
      const pdf = await PDFDocument.create();
      const sheet = pdf.addPage([612, 792]);
      sheet.setRotation(degrees(rotation));
      if (cropped) sheet.setCropBox(30, 50, 550, 700);
      sheet.drawText('PRECISION TEXT', { x: 160, y: 620, size: 20, color: rgb(0.1, 0.2, 0.3) });
      sheet.drawText('UNTOUCHED CONTENT', { x: 80, y: 400, size: 14 });
      const originalBytes = await pdf.save({ useObjectStreams: false });
      writeFileSync(file, originalBytes);
      const original = await pdfText(originalBytes);
      await openFixture(page, file);
      await page.getByRole('searchbox', { name: 'Find a layer' }).fill('PRECISION TEXT');
      await page.locator('.oo-pdf-layer-row').click();
      await expect(page.locator('.oo-pdf-textbox[data-source-text="PRECISION TEXT"]')).toHaveClass(/is-selected/);
      await assertNativeAnchorInsideTextHandle(page, original, 'original');
      await openDetails(page.locator('.oo-pdf-geometry-section'));
      const geometry = page.getByRole('group', { name: 'Position and size' });
      const input = geometry.getByLabel('X', { exact: true });
      const originalX = Number(await input.inputValue());
      const before = await revision(page);
      await input.fill(String(originalX + 36));
      await input.press('Enter');
      await committed(page, before);
      const movedBytes = (await exportPdf(page, `precision-move-${rotation}`)).bytes;
      const moved = await pdfText(movedBytes);
      await assertNativeAnchorInsideTextHandle(page, moved, 'moved');
      for (let index = 0; index < 4; index++) expect(moved.matrix[index]).toBeCloseTo(original.matrix[index], 4);
      expect(moved.display[4] - original.display[4]).toBeCloseTo(36, 2);
      expect(moved.display[5]).toBeCloseTo(original.display[5], 2);

      const undoBefore = await revision(page);
      await page.getByRole('button', { name: 'Undo', exact: true }).click();
      await committed(page, undoBefore);
      const undone = await pdfText((await exportPdf(page, `precision-undo-${rotation}`)).bytes);
      expect(undone.matrix).toEqual(original.matrix);
      const redoBefore = await revision(page);
      await page.getByRole('button', { name: 'Redo', exact: true }).click();
      await committed(page, redoBefore);
      const redone = await pdfText((await exportPdf(page, `precision-redo-${rotation}`)).bytes);
      await assertNativeAnchorInsideTextHandle(page, redone, 'redone');
      expect(redone.matrix).toEqual(moved.matrix);

      const width = geometry.getByLabel('Width', { exact: true });
      const previousWidth = Number(await width.inputValue());
      const resizeAnchor = { x: Number(await input.inputValue()),
        y: Number(await geometry.getByLabel('Y', { exact: true }).inputValue()) };
      const previousHeight = Number(await geometry.getByLabel('Height', { exact: true }).inputValue());
      const displayedAngle = Number((await geometry.getByLabel('Selection angle').textContent())?.match(/[-\d.]+/)?.[0] || 0) * Math.PI / 180;
      const oldExtents = frameExtents(previousWidth, previousHeight, displayedAngle);
      const newExtents = frameExtents(previousWidth * 1.5, previousHeight, displayedAngle);
      const resizeBefore = await revision(page);
      await width.fill(String(previousWidth * 1.5));
      await width.press('Enter');
      await committed(page, resizeBefore);
      expect.soft(Number(await input.inputValue())).toBeCloseTo(resizeAnchor.x - oldExtents.minX + newExtents.minX, 2);
      expect.soft(Number(await geometry.getByLabel('Y', { exact: true }).inputValue())).toBeCloseTo(resizeAnchor.y - oldExtents.minY + newExtents.minY, 2);
      // Keep both ownership checks release-blocking, but collect the independent
      // exported-text geometry proof even when either UI count regresses.
      await expect.soft(page.locator('.oo-pdf-textbox[data-current-text="PRECISION TEXT"]')).toHaveCount(1);
      await expect.soft(page.locator('.oo-pdf-layer-row').filter({ hasText: 'PRECISION TEXT' })).toHaveCount(1);
      await expect.soft(page.locator('.oo-pdf-textbox[data-current-text="PRECISION TEXT"]')).toHaveClass(/is-selected/);
      await expect.soft(page.locator('.oo-pdf-layer-row').filter({ hasText: 'PRECISION TEXT' })).toHaveAttribute('aria-pressed', 'true');
      await page.screenshot({ path: info.outputPath(`precision-after-resize-${rotation}.png`) });
      const resizedBytes = (await exportPdf(page, `precision-resize-${rotation}`)).bytes;
      const resized = await pdfText(resizedBytes);
      await assertNativeAnchorInsideTextHandle(page, resized, 'resized');
      // Resizing the text frame reflows content; it must not scale or condense
      // the glyph matrix. AutoFit is a separate, explicit Properties choice.
      // This wider frame still fits on one line: neither the glyph scale nor
      // its baseline/anchor should move merely because the frame got wider.
      for (let index = 0; index < 6; index++) expect(resized.matrix[index]).toBeCloseTo(moved.matrix[index], 2);
      // Reopen the actual download. Text remains selectable/searchable.
      const reopened = info.outputPath('resized.pdf');
      writeFileSync(reopened, resizedBytes);
      await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(reopened);
      await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(2);
      await selectAllObjects(page);
      await expect(page.locator('.oo-pdf-textbox[data-source-text="PRECISION TEXT"]')).toBeVisible();
      await expect(page.locator('.oo-pdf-textbox[data-current-text="PRECISION TEXT"]')).toHaveCount(1);
      await expect(page.locator('.oo-pdf-textbox[data-source-text="UNTOUCHED CONTENT"]')).toBeVisible();
    });
  }

  for (const { objectRotation, pageRotation } of [
    { objectRotation: 30, pageRotation: 0 },
    { objectRotation: 45, pageRotation: 90 },
    { objectRotation: 135, pageRotation: 270 },
  ]) {
    test(`numeric text frame dimensions use local axes at ${objectRotation}° on page rotation ${pageRotation}°`, async ({ page }, info) => {
      const file = info.outputPath(`local-frame-${objectRotation}-${pageRotation}.pdf`);
      const pdf = await PDFDocument.create();
      const sheet = pdf.addPage([612, 792]);
      sheet.setRotation(degrees(pageRotation));
      sheet.drawText('PRECISION TEXT', { x: 180, y: 610, size: 20, color: rgb(0.1, 0.2, 0.3) });
      writeFileSync(file, await pdf.save({ useObjectStreams: false }));
      await openFixture(page, file);
      await page.getByRole('searchbox', { name: 'Find a layer' }).fill('PRECISION TEXT');
      await page.locator('.oo-pdf-layer-row').click();
      await openDetails(page.locator('.oo-pdf-geometry-section'));
      const geometry = page.getByRole('group', { name: 'Position and size' });
      const rotationInput = geometry.getByLabel('Angle (°)', { exact: true });
      const rotateBefore = await revision(page);
      await rotationInput.fill(String(objectRotation));
      await rotationInput.press('Enter');
      await committed(page, rotateBefore);
      const rotated = await pdfText((await exportPdf(page, `local-frame-rotated-${objectRotation}`)).bytes);

      const x = Number(await geometry.getByLabel('X', { exact: true }).inputValue());
      const y = Number(await geometry.getByLabel('Y', { exact: true }).inputValue());
      const width = geometry.getByLabel('Width', { exact: true });
      const height = geometry.getByLabel('Height', { exact: true });
      const initialWidth = Number(await width.inputValue());
      const initialHeight = Number(await height.inputValue());
      const handleAabb = await page.locator('.oo-pdf-textbox[data-current-text="PRECISION TEXT"]').evaluate(element => ({
        w: Number.parseFloat((element as HTMLElement).style.width),
        h: Number.parseFloat((element as HTMLElement).style.height),
        localW: Number.parseFloat((element.querySelector('.oo-pdf-oriented-hit-surface') as HTMLElement)?.style.width),
        localH: Number.parseFloat((element.querySelector('.oo-pdf-oriented-hit-surface') as HTMLElement)?.style.height),
      }));
      expect(initialWidth).toBeCloseTo(handleAabb.localW, 2);
      expect(initialHeight).toBeCloseTo(handleAabb.localH, 2);
      expect(Math.abs(initialWidth - handleAabb.w)).toBeGreaterThan(1);
      expect(Math.abs(initialHeight - handleAabb.h)).toBeGreaterThan(1);
      const displayedAngle = Number((await geometry.getByLabel('Selection angle').textContent())?.match(/[-\d.]+/)?.[0] || 0) * Math.PI / 180;
      const wantedWidth = initialWidth + 31;
      const wantedHeight = initialHeight + 17;
      const oldExtents = frameExtents(initialWidth, initialHeight, displayedAngle);
      const widthExtents = frameExtents(wantedWidth, initialHeight, displayedAngle);
      const newExtents = frameExtents(wantedWidth, wantedHeight, displayedAngle);
      let before = await revision(page);
      await width.fill(String(wantedWidth));
      await width.press('Enter');
      await committed(page, before);
      expect(Number(await width.inputValue())).toBeCloseTo(wantedWidth, 2);
      expect(Number(await geometry.getByLabel('X', { exact: true }).inputValue())).toBeCloseTo(x - oldExtents.minX + widthExtents.minX, 2);
      expect(Number(await geometry.getByLabel('Y', { exact: true }).inputValue())).toBeCloseTo(y - oldExtents.minY + widthExtents.minY, 2);
      before = await revision(page);
      await height.fill(String(wantedHeight));
      await height.press('Enter');
      await committed(page, before);

      expect(Number(await width.inputValue())).toBeCloseTo(wantedWidth, 2);
      expect(Number(await height.inputValue())).toBeCloseTo(wantedHeight, 2);
      expect(Number(await geometry.getByLabel('X', { exact: true }).inputValue())).toBeCloseTo(x - oldExtents.minX + newExtents.minX, 2);
      expect(Number(await geometry.getByLabel('Y', { exact: true }).inputValue())).toBeCloseTo(y - oldExtents.minY + newExtents.minY, 2);
      await expect(geometry.getByRole('checkbox', { name: 'Keep proportions' })).not.toBeChecked();
      const resized = await pdfText((await exportPdf(page, `local-frame-resized-${objectRotation}`)).bytes);
      for (let index = 0; index < 6; index += 1) {
        expect(resized.matrix[index]).toBeCloseTo(rotated.matrix[index], 2);
      }
      await assertNativeAnchorInsideTextHandle(page, resized, 'resized');
      await expect(page.locator('.oo-pdf-textbox[data-current-text="PRECISION TEXT"]')).toHaveCount(1);
      await expect(page.locator('.oo-pdf-layer-row').filter({ hasText: 'PRECISION TEXT' })).toHaveCount(1);
    });
  }

  for (const { objectRotation, pageRotation } of [
    { objectRotation: 30, pageRotation: 0 },
    { objectRotation: 45, pageRotation: 90 },
  ]) {
    test(`corner drag resizes rotated text in local axes at ${objectRotation}° on page rotation ${pageRotation}°`, async ({ page }, info) => {
      const file = info.outputPath(`pointer-frame-${objectRotation}-${pageRotation}.pdf`);
      const pdf = await PDFDocument.create();
      const sheet = pdf.addPage([612, 792]);
      sheet.setRotation(degrees(pageRotation));
      sheet.drawText('PRECISION TEXT', { x: 180, y: 610, size: 20, color: rgb(0.1, 0.2, 0.3) });
      writeFileSync(file, await pdf.save({ useObjectStreams: false }));
      // As shipped for a mouse: the round rotate handle is hidden and the zones just outside the corners rotate, so the
      // corner handles have to win over those zones (PDF-F42).
      await openFixture(page, file, { realRotateHandle: true });
      await page.getByRole('searchbox', { name: 'Find a layer' }).fill('PRECISION TEXT');
      await page.locator('.oo-pdf-layer-row').click();
      await openDetails(page.locator('.oo-pdf-geometry-section'));
      const geometry = page.getByRole('group', { name: 'Position and size' });
      const rotateBefore = await revision(page);
      // The field holds the angle on the page; a turned page starts it at the page's turn.
      const startAngle = Number(await geometry.getByLabel('Angle (°)', { exact: true }).inputValue());
      await geometry.getByLabel('Angle (°)', { exact: true }).fill(String(startAngle + objectRotation));
      await geometry.getByLabel('Angle (°)', { exact: true }).press('Enter');
      await committed(page, rotateBefore);
      const selectedFrame = page.locator('.oo-pdf-textbox[data-current-text="PRECISION TEXT"]');
      const selectedAfterRotation = await selectedFrame.evaluate(element => element.classList.contains('is-selected'));
      const rotated = await pdfText((await exportPdf(page, `pointer-rotated-${objectRotation}`)).bytes);
      const selectedAfterExport = await selectedFrame.evaluate(element => element.classList.contains('is-selected'));
      await test.info().attach(`pointer-selection-${objectRotation}.json`, {
        body: Buffer.from(JSON.stringify({ selectedAfterRotation, selectedAfterExport })),
        contentType: 'application/json',
      });
      expect(selectedAfterRotation).toBe(true);
      expect(selectedAfterExport).toBe(true);
      const box = page.locator('.oo-pdf-textbox[data-current-text="PRECISION TEXT"]');
      const layerRow = page.locator('.oo-pdf-layer-row').filter({ hasText: 'PRECISION TEXT' });
      const geometryDetails = page.locator('.oo-pdf-geometry-section');
      const nw = box.locator('.oo-pdf-resize.nw');
      const se = box.locator('.oo-pdf-resize.se');
      const expectPointerReady = async () => {
        await expect(layerRow).toHaveAttribute('aria-pressed', 'true', { timeout: 5_000 });
        await expect(geometryDetails.getByRole('button', { name: 'Position & size', exact: true }))
          .toHaveAttribute('aria-expanded', 'true', { timeout: 5_000 });
        await expect(box).toHaveClass(/is-selected/, { timeout: 5_000 });
        await expect(box.locator('textarea')).toHaveCount(0, { timeout: 5_000 });
        await expect(nw).toBeVisible({ timeout: 5_000 });
        await expect(se).toBeVisible({ timeout: 5_000 });
      };
      await expectPointerReady();
      const widthBefore = Number(await geometry.getByLabel('Width', { exact: true }).inputValue());
      const heightBefore = Number(await geometry.getByLabel('Height', { exact: true }).inputValue());
      const angle = Number((await geometry.getByLabel('Selection angle').textContent())?.match(/[-\d.]+/)?.[0] || 0) * Math.PI / 180;
      const inlineDelta = 24;
      const blockDelta = 12;
      const dx = Math.cos(angle) * inlineDelta - Math.sin(angle) * blockDelta;
      const dy = Math.sin(angle) * inlineDelta + Math.cos(angle) * blockDelta;
      const center = async locator => {
        const bounds = await locator.boundingBox();
        expect(bounds).not.toBeNull();
        return { x: bounds!.x + bounds!.width / 2, y: bounds!.y + bounds!.height / 2 };
      };
      // The anchored corner is the frame's local origin (nw), read from the
      // oriented frame surface itself. The nw handle is not a stable proxy:
      // on a flat frame (under 26 CSS px tall) the handles sit a few pixels
      // outside the corners so they do not cover the first/last glyphs, and
      // growing the frame past that height moves them back onto the corners.
      // `x`/`y` are on screen (for the handle checks), `pageX`/`pageY` on the page: choosing the row in Layers again
      // may pan the plan (see below), which moves the frame on screen but not on the page.
      const frameOrigin = () => box.evaluate(element => {
        const surface = element.querySelector('.oo-pdf-oriented-hit-surface') as HTMLElement | null;
        if (!surface) throw new Error('Rotated text frame has no oriented surface.');
        const pageSurface = element.closest('.oo-pdf-sheet')?.querySelector('.oo-pdf-page-surface');
        if (!pageSurface) throw new Error('Rotated text frame is not on a page surface.');
        const probe = document.createElement('span');
        probe.style.cssText = `position:absolute;left:${-surface.clientLeft}px;top:${-surface.clientTop}px;width:0;height:0;`;
        surface.appendChild(probe);
        const rect = probe.getBoundingClientRect();
        probe.remove();
        const sheet = pageSurface.getBoundingClientRect();
        return { x: rect.left, y: rect.top, pageX: rect.left - sheet.left, pageY: rect.top - sheet.top };
      });
      const fixed = await frameOrigin();
      const nwHandle = await center(nw);
      // Same corner as the nw handle (at most its flat-frame outward offset).
      expect(Math.hypot(fixed.x - nwHandle.x, fixed.y - nwHandle.y)).toBeLessThan(10);
      const moving = await center(se);
      const cancelRevision = await revision(page);
      await page.mouse.move(moving.x, moving.y);
      await page.mouse.down();
      await page.mouse.move(moving.x + dx, moving.y + dy, { steps: 4 });
      await page.keyboard.press('Escape');
      await page.mouse.up();
      expect(await revision(page)).toBe(cancelRevision);
      // Escape cancels the active interaction and clears selection globally.
      // Re-select the exact object before checking its restored handles.
      await openLayers(page, 'Layers');
      await layerRow.click();
      // Properties is rebuilt for the new selection; reopen its geometry section.
      await expect(layerRow).toHaveAttribute('aria-pressed', 'true', { timeout: 5_000 });
      await openDetails(geometryDetails);
      await expectPointerReady();
      // The plan stays in place when Properties opens, so on a turned page part of this frame may lie under the
      // panel (PDF-F51); choosing its row in Layers then pans it into the free area (selectInspectorLayer). The frame
      // is restored on the page and lies inside the view afterwards.
      const restored = await frameOrigin();
      expect(restored.pageX).toBeCloseTo(fixed.pageX, 1);
      expect(restored.pageY).toBeCloseTo(fixed.pageY, 1);
      const inView = await box.evaluate(element => {
        const frame = element.getBoundingClientRect();
        const view = element.closest('.oo-pdf-viewport')!.getBoundingClientRect();
        return frame.left >= view.left && frame.right <= view.right && frame.top >= view.top && frame.bottom <= view.bottom;
      });
      expect(inView).toBe(true);

      const commitRevision = await revision(page);
      const movingAgain = await center(se);
      await page.mouse.move(movingAgain.x, movingAgain.y);
      await page.mouse.down();
      await page.mouse.move(movingAgain.x + dx, movingAgain.y + dy, { steps: 4 });
      await page.mouse.up();
      await committed(page, commitRevision);
      expect(Number(await geometry.getByLabel('Width', { exact: true }).inputValue())).toBeCloseTo(widthBefore + inlineDelta, 1);
      expect(Number(await geometry.getByLabel('Height', { exact: true }).inputValue())).toBeCloseTo(heightBefore + blockDelta, 1);
      const anchored = await frameOrigin();
      const anchoredHandle = await center(nw);
      expect(Math.hypot(anchored.x - anchoredHandle.x, anchored.y - anchoredHandle.y)).toBeLessThan(10);
      expect(anchored.pageX).toBeCloseTo(fixed.pageX, 1);
      expect(anchored.pageY).toBeCloseTo(fixed.pageY, 1);
      const resized = await pdfText((await exportPdf(page, `pointer-resized-${objectRotation}`)).bytes);
      for (let index = 0; index < 6; index += 1) expect(resized.matrix[index]).toBeCloseTo(rotated.matrix[index], 2);
    });
  }

  test('text keep-proportions is per-object and shared by numeric fields and handles', async ({ page }, info) => {
    const file = info.outputPath('text-keep-proportions.pdf');
    const pdf = await PDFDocument.create();
    pdf.addPage([612, 792]).drawText('PRECISION TEXT', { x: 180, y: 610, size: 20 });
    const originalBytes = await pdf.save({ useObjectStreams: false });
    writeFileSync(file, originalBytes);
    const originalNativeText = await pdfText(originalBytes);
    await openFixture(page, file);
    await page.getByRole('searchbox', { name: 'Find a layer' }).fill('PRECISION TEXT');
    await page.locator('.oo-pdf-layer-row').click();
    await openDetails(page.locator('.oo-pdf-geometry-section'));
    const layerRow = page.locator('.oo-pdf-layer-row').filter({ hasText: 'PRECISION TEXT' });
    const geometry = page.getByRole('group', { name: 'Position and size' });
    const restorePropertySelection = async () => {
      if (await layerRow.getAttribute('aria-pressed') !== 'true') await layerRow.click();
      await expect(layerRow).toHaveAttribute('aria-pressed', 'true', { timeout: 5_000 });
      if (await layerRow.getAttribute('aria-expanded') !== 'true') await layerRow.click();
      await expect(layerRow).toHaveAttribute('aria-expanded', 'true', { timeout: 5_000 });
      const details = page.locator('.oo-pdf-geometry-section');
      await openDetails(details);
      await expect(geometry).toBeVisible({ timeout: 5_000 });
    };
    const keep = geometry.getByRole('checkbox', { name: 'Keep proportions' });
    await expect(keep).not.toBeChecked();
    const width = geometry.getByLabel('Width', { exact: true });
    const height = geometry.getByLabel('Height', { exact: true });
    const box = page.locator('.oo-pdf-textbox[data-current-text="PRECISION TEXT"]');
    const identity = async () => ({
      sourceId: await box.getAttribute('data-source-id'),
      selectionKey: await box.getAttribute('data-selection-key'),
      layerKey: await layerRow.locator('..').getAttribute('data-layer-key'),
      keepRatio: await keep.isChecked(),
      width: Number(await width.inputValue()),
      height: Number(await height.inputValue()),
    });
    // A resting field shows two decimals at most (PDF-A18, displayRestingNumber), so it may differ from the exact
    // value by half a hundredth: 166.42 × 1.25 = 208.025 shows as 208.03. toBeCloseTo(…, 2) demands a difference
    // below 0.005 and failed exactly on that half step; the rounding of the display allows 0.005 itself.
    const expectShownValue = (shown: number, exact: number) =>
      expect(Math.abs(shown - exact), `field shows ${shown}, exact ${exact}`).toBeLessThanOrEqual(0.005 + 1e-9);
    const initialIdentity = await identity();
    const widthBefore = Number(await width.inputValue());
    const heightBefore = Number(await height.inputValue());
    const beforeToggleRevision = await revision(page);
    await keep.check();
    await expect(keep).toBeChecked();
    expect(await revision(page)).toBe(beforeToggleRevision);
    await width.fill(String(widthBefore * 1.25));
    const before = await revision(page);
    await width.press('Enter');
    await committed(page, before);
    expect(await revision(page)).toBe(before + 1);
    expectShownValue(Number(await width.inputValue()), widthBefore * 1.25);
    expectShownValue(Number(await height.inputValue()), heightBefore * 1.25);
    const resizedIdentity = await identity();
    await test.info().attach('ratio-identities-after-resize.json', {
      body: Buffer.from(JSON.stringify({ initialIdentity, resizedIdentity })),
      contentType: 'application/json',
    });
    const resizedExport = await exportPdf(page, 'text-keep-proportions-resized-before-undo');
    const resizedFrame = await exportedTextFrameDimensions(resizedExport.bytes);
    expect(resizedFrame).not.toBeNull();
    await expect(keep).toBeChecked();
    const undoBefore = await revision(page);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await committed(page, undoBefore);
    expect(await revision(page)).toBe(undoBefore + 1);
    await restorePropertySelection();
    const undoIdentity = await identity();
    const undoExport = await exportPdf(page, 'text-keep-proportions-undo');
    const undoNativeText = await pdfText(undoExport.bytes);
    const undoFrame = await exportedTextFrameDimensions(undoExport.bytes);
    expect(undoFrame).toBeNull();
    expect(undoNativeText.inlineWidth).toBeCloseTo(originalNativeText.inlineWidth, 5);
    for (let index = 0; index < 6; index += 1) {
      expect(undoNativeText.matrix[index]).toBeCloseTo(originalNativeText.matrix[index], 5);
    }
    await test.info().attach('ratio-identity-after-undo.json', {
      body: Buffer.from(JSON.stringify({ resizedIdentity, undoIdentity })),
      contentType: 'application/json',
    });
    expect(Number(await width.inputValue())).toBeCloseTo(widthBefore, 2);
    expect(Number(await height.inputValue())).toBeCloseTo(heightBefore, 2);
    await expect(keep).toBeChecked();

    // The preceding preference toggle is a distinct UI-only history item. It
    // must be consumed without touching the PDFium history or its revision.
    const preferenceUndoRevision = await revision(page);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(keep).not.toBeChecked();
    await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);
    expect(await revision(page)).toBe(preferenceUndoRevision);
    const preferenceRedoRevision = await revision(page);
    await page.getByRole('button', { name: 'Redo', exact: true }).click();
    await expect(keep).toBeChecked();
    await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);
    expect(await revision(page)).toBe(preferenceRedoRevision);

    const redoBefore = await revision(page);
    await page.getByRole('button', { name: 'Redo', exact: true }).click();
    await committed(page, redoBefore);
    expect(await revision(page)).toBe(redoBefore + 1);
    await restorePropertySelection();
    expectShownValue(Number(await width.inputValue()), widthBefore * 1.25);
    expectShownValue(Number(await height.inputValue()), heightBefore * 1.25);
    await expect(keep).toBeChecked();
    const numeric = await pdfText((await exportPdf(page, 'text-keep-proportions-numeric')).bytes);

    await restorePropertySelection();
    await expect(box).toHaveClass(/is-selected/);
    const se = box.locator('.oo-pdf-resize.se');
    const bounds = await se.boundingBox();
    expect(bounds).not.toBeNull();
    const handleBefore = { width: Number(await width.inputValue()), height: Number(await height.inputValue()) };
    const pointerRevision = await revision(page);
    await page.mouse.move(bounds!.x + bounds!.width / 2, bounds!.y + bounds!.height / 2);
    await page.mouse.down();
    await page.mouse.move(bounds!.x + bounds!.width / 2 + 30, bounds!.y + bounds!.height / 2 + 2, { steps: 4 });
    await page.mouse.up();
    await committed(page, pointerRevision);
    const handleAfter = { width: Number(await width.inputValue()), height: Number(await height.inputValue()) };
    expect(handleAfter.width / handleAfter.height).toBeCloseTo(handleBefore.width / handleBefore.height, 2);
    const resized = await pdfText((await exportPdf(page, 'text-keep-proportions-handle')).bytes);
    for (let index = 0; index < 6; index += 1) expect(resized.matrix[index]).toBeCloseTo(numeric.matrix[index], 2);
  });

  test('invalid and cancelled values never edit the PDF, and physical units move exactly', async ({ page }) => {
    await openFixture(page, 'text-basic.pdf');
    await page.getByRole('searchbox', { name: 'Find a layer' }).fill('Hello World');
    await page.locator('.oo-pdf-layer-row').click();
    await openDetails(page.locator('.oo-pdf-geometry-section'));
    const geometry = page.getByRole('group', { name: 'Position and size' });
    const input = geometry.getByLabel('Width', { exact: true });
    // At rest the field shows two decimals at most; with focus it shows the full value (PDF-A18 review).
    await input.focus();
    const original = await input.inputValue();
    await input.blur();
    const before = await revision(page);
    await input.fill('-9');
    await input.press('Enter');
    await expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(await revision(page)).toBe(before);
    await input.press('Escape');
    await expect(input).toHaveValue(original);
    await input.fill('');
    await input.press('Enter');
    await expect(input).toHaveAttribute('aria-invalid', 'true');
    await input.press('Escape');
    await chooseInspectorOption(geometry, 'Position units', 'mm');
    const x = geometry.getByLabel('X', { exact: true });
    await x.fill('25.4');
    await x.press('Enter');
    await committed(page, before);
    await chooseInspectorOption(geometry, 'Position units', 'pt');
    await expect.poll(async () => Number(await geometry.getByLabel('X', { exact: true }).inputValue())).toBeCloseTo(72, 2);
    await openLayers(page, 'Layers');
    await page.getByRole('searchbox', { name: 'Find a layer' }).fill('magic word');
    await page.locator('.oo-pdf-layer-row').click();
    await expect(page.locator('.oo-pdf-textbox.is-selected')).toHaveAttribute('data-source-text', /magic word/);
  });

  test('an existing sub-point text frame can grow below one point without changing its font', async ({ page }, info) => {
    const fixture = info.outputPath('sub-point-frame.pdf');
    const pdf = await PDFDocument.create();
    pdf.addPage([612, 792]).drawText('PRECISION TEXT', { x: 90, y: 650, size: 0.5 });
    const source = await pdf.save({ useObjectStreams: false });
    writeFileSync(fixture, source);
    const original = await pdfText(source);
    expect(original.matrix[0]).toBe(0.5);
    await openFixture(page, fixture);
    await page.getByRole('searchbox', { name: 'Find a layer' }).fill('PRECISION TEXT');
    await page.locator('.oo-pdf-layer-row').click();
    await openDetails(page.locator('.oo-pdf-geometry-section'));
    const geometry = page.getByRole('group', { name: 'Position and size' });
    const height = geometry.getByLabel('Height', { exact: true });
    expect(Number(await height.inputValue())).toBeLessThan(0.75);
    const before = await revision(page);
    await height.fill('0.75');
    await height.press('Enter');
    await committed(page, before);
    await expect.poll(async () => Number(await height.inputValue())).toBeCloseTo(0.75, 3);
    const resized = await exportPdf(page, 'sub-point-frame-resized');
    const actual = await pdfText(resized.bytes);
    for (let index = 0; index < 6; index += 1) expect(actual.matrix[index]).toBeCloseTo(original.matrix[index], 3);
    await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(resized.path);
    await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(2);
    await openLayers(page, 'Layers');
    await page.getByRole('searchbox', { name: 'Find a layer' }).fill('PRECISION TEXT');
    await page.locator('.oo-pdf-layer-row').click();
    const details = page.locator('.oo-pdf-geometry-section');
    await openDetails(details);
    await expect.poll(async () => Number(await geometry.getByLabel('Height', { exact: true }).inputValue())).toBeCloseTo(0.75, 3);
    const reopened = await pdfText((await exportPdf(page, 'sub-point-frame-fresh-export')).bytes);
    for (let index = 0; index < 6; index += 1) expect(reopened.matrix[index]).toBeCloseTo(original.matrix[index], 3);
  });

  test('changing only the height of an existing line keeps the line whole', async ({ page }, info) => {
    // The first frame of an untouched line is as wide as the line's box, which is its ink and so a little narrower
    // than its advance: the line must not wrap its last word (20 pt: frame 166.42, advance 166.70).
    const fixture = info.outputPath('height-only-line.pdf');
    const pdf = await PDFDocument.create();
    pdf.addPage([612, 792]).drawText('PRECISION TEXT', { x: 90, y: 650, size: 20 });
    const source = await pdf.save({ useObjectStreams: false });
    writeFileSync(fixture, source);
    const original = await pdfText(source);
    await openFixture(page, fixture);
    await page.getByRole('searchbox', { name: 'Find a layer' }).fill('PRECISION TEXT');
    await page.locator('.oo-pdf-layer-row').click();
    await openDetails(page.locator('.oo-pdf-geometry-section'));
    const height = page.getByRole('group', { name: 'Position and size' }).getByLabel('Height', { exact: true });
    const before = await revision(page);
    await height.fill('30');
    await height.press('Enter');
    await committed(page, before);
    await expect.poll(async () => Number(await height.inputValue())).toBeCloseTo(30, 2);
    // pdfText requires exactly one line reading "PRECISION TEXT".
    const resized = await pdfText((await exportPdf(page, 'height-only-line')).bytes);
    for (let index = 0; index < 6; index += 1) expect(resized.matrix[index]).toBeCloseTo(original.matrix[index], 3);
  });

  test('unrepresentable text dimensions reject atomically and the next normal edit remains usable', async ({ page }, info) => {
    const fixture = info.outputPath('numeric-range.pdf');
    const pdf = await PDFDocument.create();
    pdf.addPage([612, 792]).drawText('PRECISION TEXT', { x: 90, y: 650, size: 20 });
    const source = await pdf.save({ useObjectStreams: false });
    writeFileSync(fixture, source);
    const original = await pdfText(source);
    await openFixture(page, fixture);
    await page.getByRole('searchbox', { name: 'Find a layer' }).fill('PRECISION TEXT');
    await page.locator('.oo-pdf-layer-row').click();
    await openDetails(page.locator('.oo-pdf-geometry-section'));
    const width = page.getByRole('group', { name: 'Position and size' }).getByLabel('Width', { exact: true });
    const originalWidth = Number(await width.inputValue());
    const before = await revision(page);
    await width.fill('1e100');
    await width.press('Enter');
    // The field keeps the typed value and marks it; Escape takes the committed one back.
    await expect(width).toHaveAttribute('aria-invalid', 'true');
    await width.press('Escape');
    await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
    expect(await revision(page)).toBe(before);
    await expect.poll(async () => Number(await width.inputValue())).toBeCloseTo(originalWidth, 3);
    const unchanged = await exportPdf(page, 'numeric-out-of-range-rejected');
    expect((await pdfText(unchanged.bytes)).matrix).toEqual(original.matrix);
    await width.fill(String(originalWidth + 30));
    await width.press('Enter');
    await expect.poll(() => revision(page)).toBe(before + 1);
    await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);
    const repaired = await pdfText((await exportPdf(page, 'numeric-after-rejection')).bytes);
    for (let index = 0; index < 6; index += 1) expect(repaired.matrix[index]).toBeCloseTo(original.matrix[index], 3);
  });

  test('all editing tools fit and remain named at medium desktop widths', async ({ page }) => {
    await openPdfTools(page, 'document');
    await uploadPdf(page, 'text-basic.pdf');
    for (const width of [1024, 1280, 1440, 1600]) {
      await page.setViewportSize({ width, height: 900 });
      const toolbar = page.locator('.oo-pdf-island.is-start');
      const strip = toolbar;
      const metrics = await strip.evaluate(el => ({ width: el.clientWidth, scroll: el.scrollWidth }));
      expect(metrics.scroll).toBeLessThanOrEqual(metrics.width + 1);
      const bar = await toolbar.boundingBox();
      expect(bar).not.toBeNull();
      expect(bar!.x).toBeGreaterThanOrEqual(0);
      expect(bar!.x + bar!.width).toBeLessThanOrEqual(width);
      for (const name of ['Pan', 'Edit PDF', 'Insert', 'Markup']) {
        await expect(strip.getByRole('button', { name, exact: true })).toBeVisible();
      }
      // Tools that add objects or mark text are named items of the Add and Markup popovers.
      for (const [group, names] of [
        ['Add', ['Text', 'Image', 'Rect', 'Ellipse', 'Arrow', 'Draw', 'Comment', 'Visual signature']],
        ['Markup', ['Highlight', 'Underline', 'Strikethrough', 'Redact']],
      ] as const) {
        const panel = await openToolbarPopover(page, group);
        for (const name of names) {
          const item = panel.getByRole('button', { name, exact: true });
          await expect(item).toBeVisible();
          const box = await item.boundingBox();
          expect(box!.x).toBeGreaterThanOrEqual(0);
          expect(box!.x + box!.width).toBeLessThanOrEqual(width);
          expect(box!.y).toBeGreaterThanOrEqual(0);
        }
        await page.locator(`.oo-pdf-tool-group-${group.toLowerCase()} > .oo-pdf-chrome-button`).click();
        await expect(panel).toBeHidden();
      }
    }
  });
});
