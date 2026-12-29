import { writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { PDFDocument, PDFName, StandardFonts, rgb } from 'pdf-lib';
import { clickAndDownload, openPdfTools, uploadPdf, validatePdfWithExternalReaders, openLayers, openPropertySection, selectAllObjects, rotatePage, openDetails, layerAction } from './util';

async function revision(page: Page) {
  return page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
}

async function committed(page: Page, before: number) {
  await expect.poll(async () => ({
    revision: await revision(page),
    error: await page.evaluate(() => String((window as any).__fernworkLastLivePdfError || '')),
  })).toEqual({ revision: expect.any(Number), error: '' });
  await expect.poll(() => revision(page)).toBeGreaterThan(before);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);
  expect(await page.evaluate(() => (window as any).__fernworkLastLivePdfError || '')).toBe('');
  expect(await page.evaluate(() => JSON.stringify((window as any).__fernworkLastLivePdfUiTransitionError || ''))).toBe('""');
}

async function inspectText(bytes: Uint8Array): Promise<Array<{ text: string; matrix: number[] }>> {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false,
    standardFontDataUrl: `${resolve('tools/vendor/pdf-runtime/standard_fonts')}/` }).promise;
  try {
    const page = await doc.getPage(1);
    const items = (await page.getTextContent()).items.filter((item: any) => item.str?.trim());
    return items.map((item: any) => ({ text: item.str, matrix: item.transform as number[] }));
  } finally { await doc.destroy(); }
}

async function exportPdf(page: Page, name: string) {
  const result = await clickAndDownload(page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), name);
  validatePdfWithExternalReaders(result.path);
  return result.bytes;
}

test.describe('Native PDF text frames', () => {
  for (const { turns, pointerResize } of [
    ...[0, 1, 2, 3].map(turns => ({ turns, pointerResize: false })),
    { turns: 0, pointerResize: true },
  ]) {
    test(`frame reflow preserves font, characters and history after ${turns * 90}° UI rotation${pointerResize ? ' by corner drag' : ''}`, turns === 1 && !pointerResize ? { tag: '@critical' } : {}, async ({ page }, info) => {
      const fixture = info.outputPath('native-frame.pdf');
      const pdf = await PDFDocument.create();
      const font = await pdf.embedFont(StandardFonts.Helvetica);
      const sheet = pdf.addPage([612, 792]);
      sheet.drawText('FRAME TEXT', { x: 90, y: 650, size: 24, font, color: rgb(0.1, 0.2, 0.3) });
      const source = await pdf.save({ useObjectStreams: false });
      writeFileSync(fixture, source);
      const original = (await inspectText(source))[0];
      const baselineScale = Math.hypot(original.matrix[0], original.matrix[1]);

      await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
      await openPdfTools(page, 'document');
      await uploadPdf(page, fixture);
      for (let turn = 0; turn < turns; turn += 1) {
        const before = await revision(page);
        await rotatePage(page, 'right');
        await committed(page, before);
      }
      await selectAllObjects(page);
      await openLayers(page, 'Layers');
      await page.getByRole('searchbox', { name: 'Find a layer' }).fill('FRAME TEXT');
      await page.locator('.oo-pdf-layer-row').click();
      const details = page.locator('.oo-pdf-layer-details');
      await openPropertySection(details, 'Text');
      await openDetails(details.locator('.oo-pdf-geometry-section'));
      const geometry = details.getByRole('group', { name: 'Position and size' });
      const width = geometry.getByLabel('Width', { exact: true });
      const oldWidth = Number(await width.inputValue());
      const resizeBefore = await revision(page);
      // The pointer case keeps each word wide enough to fit, so it proves
      // ordinary wrapping at a space, not merely emergency long-token breaks.
      const newWidth = pointerResize ? Math.max(90, oldWidth * 0.65) : Math.max(70, oldWidth * 0.55);
      if (pointerResize) {
        const textObject = page.locator('.oo-pdf-textbox[data-source-text="FRAME TEXT"]');
        const handle = textObject.locator('.oo-pdf-resize.se');
        await expect(handle).toBeVisible();
        await handle.scrollIntoViewIfNeeded();
        const objectBox = await textObject.boundingBox();
        const handleBox = await handle.boundingBox();
        if (!objectBox || !handleBox) throw new Error('Text frame corner has no screen bounds.');
        const x = handleBox.x + handleBox.width / 2;
        const y = handleBox.y + handleBox.height / 2;
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + objectBox.width * (newWidth / oldWidth - 1), y, { steps: 12 });
        await page.mouse.up();
      } else {
        await width.fill(String(newWidth));
        await width.press('Enter');
      }
      await committed(page, resizeBefore);
      await expect(details.getByLabel('Wrap text in a box', { exact: true })).toBeChecked();
      await expect(details.getByRole('combobox', { name: 'Overflow', exact: true })).toHaveAttribute('data-value', 'visible');

      // Width alone must wrap the original single-line text. Do not let the
      // later explicitly multiline edit stand in for this user interaction.
      const narrowedBytes = await exportPdf(page, `native-frame-narrow-only-${turns}`);
      const narrowedItems = await inspectText(narrowedBytes);
      expect(narrowedItems.map(item => item.text).join('').replace(/\s/g, ''))
        .toBe('FRAMETEXT');
      // Compare baseline position in the text's own rotated coordinate axes.
      const baselineNormal = (item: typeof original) => {
        const [a, b, , , x, y] = item.matrix;
        return Math.round(((-b * x + a * y) / Math.hypot(a, b)) * 1000);
      };
      expect(new Set(narrowedItems.map(baselineNormal)).size).toBeGreaterThan(1);
      if (pointerResize) {
        const lineTexts = new Map<number, string>();
        for (const item of narrowedItems) {
          const normal = baselineNormal(item);
          lineTexts.set(normal, (lineTexts.get(normal) || '') + item.text);
        }
        expect([...lineTexts.values()].map(line => line.replace(/\s/g, '')))
          .toEqual(['FRAME', 'TEXT']);
        const narrowPdf = info.outputPath('corner-word-wrap.pdf');
        const narrowRaster = info.outputPath('corner-word-wrap');
        writeFileSync(narrowPdf, narrowedBytes);
        execFileSync('pdftoppm', ['-f', '1', '-l', '1', '-singlefile', '-r', '144',
          '-x', '140', '-y', '220', '-W', '360', '-H', '260', '-png', narrowPdf, narrowRaster]);
        await info.attach('corner-word-wrap', { path: `${narrowRaster}.png`, contentType: 'image/png' });
      }
      for (const item of narrowedItems) {
        expect(Math.hypot(item.matrix[0], item.matrix[1])).toBeCloseTo(baselineScale, 3);
        expect(Math.hypot(item.matrix[2], item.matrix[3]))
          .toBeCloseTo(Math.hypot(original.matrix[2], original.matrix[3]), 3);
      }

      const multiline = 'FRAME TEXT\nSECOND LINE\nTOKEN_ABCDEFGHIJKLMN';
      // The layer details node is replaced after the native object becomes a
      // Form. Resolve the newly mounted inspector control from the page.
      const text = page.getByRole('textbox', { name: 'Rich text', exact: true });
      const editBefore = await revision(page);
      await text.fill(multiline);
      await expect(text).toHaveValue(multiline);
      await text.press('Control+Enter');
      await committed(page, editBefore);
      const firstExport = await exportPdf(page, `native-frame-${turns}`);
      const firstItems = await inspectText(firstExport);
      expect(firstItems.map(item => item.text).join('').replace(/\s/g, ''))
        .toBe(multiline.replace(/\s/g, ''));
      expect(new Set(firstItems.map(item => Math.round(item.matrix[5] * 1000))).size).toBeGreaterThan(1);
      for (const item of firstItems) {
        expect(Math.hypot(item.matrix[0], item.matrix[1])).toBeCloseTo(Math.hypot(original.matrix[0], original.matrix[1]), 1);
      }

      const undoBefore = await revision(page);
      await page.getByRole('button', { name: 'Undo', exact: true }).click();
      await committed(page, undoBefore);
      expect((await inspectText(await exportPdf(page, `native-frame-undo-${turns}`)))
        .map(item => item.text).join('').replace(/\s/g, '')).toBe('FRAMETEXT');
      const redoBefore = await revision(page);
      await page.getByRole('button', { name: 'Redo', exact: true }).click();
      await committed(page, redoBefore);

      const reopenedPath = info.outputPath('reopened.pdf');
      writeFileSync(reopenedPath, await exportPdf(page, `native-frame-redo-${turns}`));
      await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(reopenedPath);
      await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(2);
      await selectAllObjects(page);
      await openLayers(page, 'Layers');
      await page.getByRole('searchbox', { name: 'Find a layer' }).fill('SECOND LINE');
      await expect(page.locator('.oo-pdf-layer-row')).toHaveCount(1);
      await info.attach('frame-handle-ownership.json', {
        contentType: 'application/json',
        body: Buffer.from(JSON.stringify(await page.evaluate(() => ({
          index: (window as any).__fernworkLastPdfiumObjectIndex,
          handles: [...document.querySelectorAll('.oo-pdf-textbox')].map((node: any) => ({
            sourceText: node.dataset.sourceText,
            currentText: node.dataset.currentText,
            sourceId: node.dataset.sourceId,
            stableId: node.dataset.stableId,
            style: node.getAttribute('style'),
          })),
        })), null, 2)),
      });
      await expect(page.locator('.oo-pdf-textbox')).toHaveCount(1);
      await page.locator('.oo-pdf-layer-row').click();
      const reopenedDetails = page.locator('.oo-pdf-layer-details');
      await expect(reopenedDetails.getByRole('textbox', { name: 'Rich text', exact: true })).toHaveValue(multiline);
      await openDetails(reopenedDetails.locator('.oo-pdf-geometry-section'));
      const reopenedWidth = reopenedDetails.getByRole('group', { name: 'Position and size' }).getByLabel('Width', { exact: true });
      // The field rounds at rest and shows full precision while focused; compare the full value.
      await reopenedWidth.focus();
      const reopenedWidthValue = Number(await reopenedWidth.inputValue());
      const cancelledBefore = await revision(page);
      await reopenedWidth.fill(String(reopenedWidthValue + 12));
      await reopenedWidth.press('Escape');
      await expect(reopenedWidth).toHaveValue(String(reopenedWidthValue));
      expect(await revision(page)).toBe(cancelledBefore);
      await reopenedWidth.fill(String(reopenedWidthValue));
      await reopenedWidth.press('Enter');
      expect(await revision(page)).toBe(cancelledBefore);
      const secondBefore = await revision(page);
      await reopenedWidth.fill(String(reopenedWidthValue + 24));
      await reopenedWidth.press('Enter');
      await committed(page, secondBefore);
      expect(await revision(page)).toBe(secondBefore + 1);
      const finalItems = await inspectText(await exportPdf(page, `native-frame-reopen-resize-${turns}`));
      expect(finalItems.map(item => item.text).join('').replace(/\s/g, ''))
        .toBe(multiline.replace(/\s/g, ''));
      if (turns === 0) {
        const emptyEditor = page.getByRole('textbox', { name: 'Rich text', exact: true });
        const emptyBefore = await revision(page);
        await emptyEditor.fill('');
        await emptyEditor.press('Control+Enter');
        await committed(page, emptyBefore);
        const emptyUndoBefore = await revision(page);
        await page.getByRole('button', { name: 'Undo', exact: true }).click();
        await committed(page, emptyUndoBefore);
        await expect(page.getByRole('textbox', { name: 'Rich text', exact: true })).toHaveValue(multiline);
        const emptyRedoBefore = await revision(page);
        await page.getByRole('button', { name: 'Redo', exact: true }).click();
        await committed(page, emptyRedoBefore);
        const emptyPath = info.outputPath('empty-frame.pdf');
        writeFileSync(emptyPath, await exportPdf(page, 'native-frame-empty'));
        await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(emptyPath);
        await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(3);
        await selectAllObjects(page);
        await openLayers(page, 'Layers');
        const search = page.getByRole('searchbox', { name: 'Find a layer' });
        await search.fill('');
        await expect(page.locator('.oo-pdf-layer-row')).toHaveCount(1);
        await page.locator('.oo-pdf-layer-row').click();
        const reopenedEmptyEditor = page.getByRole('textbox', { name: 'Rich text', exact: true });
        await expect(reopenedEmptyEditor).toHaveValue('');
        const refillBefore = await revision(page);
        await reopenedEmptyEditor.fill('REFILLED EMPTY FRAME');
        await reopenedEmptyEditor.press('Control+Enter');
        await committed(page, refillBefore);
        const refilled = await inspectText(await exportPdf(page, 'native-frame-refilled'));
        expect(refilled.map(item => item.text).join('').replace(/\s/g, ''))
          .toBe('REFILLEDEMPTYFRAME');
        expect(Math.max(...refilled.map(item => Math.hypot(item.matrix[0], item.matrix[1]))))
          .toBeCloseTo(baselineScale, 2);
      }
    });
  }

  test('identical text-frame twins retain physical identity through delete, Undo and fresh reopen', async ({ page }, info) => {
    const fixture = info.outputPath('native-frame-twins.pdf');
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const sheet = pdf.addPage([612, 792]);
    sheet.drawText('TWIN FRAME', { x: 90, y: 650, size: 20, font });
    sheet.drawText('TWIN FRAME', { x: 90, y: 540, size: 20, font });
    writeFileSync(fixture, await pdf.save({ useObjectStreams: false }));
    await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
    await openPdfTools(page, 'document');
    await uploadPdf(page, fixture);
    await selectAllObjects(page);
    await openLayers(page, 'Layers');

    const twins = page.locator('.oo-pdf-textbox[data-source-text="TWIN FRAME"]');
    const twinLayers = page.locator('.oo-pdf-layer-item[data-layer-key^="text:"]', { hasText: 'TWIN FRAME' });
    await expect(twins).toHaveCount(2);
    await expect(twinLayers).toHaveCount(2);
    const selectTwin = async (position: 'top' | 'bottom') => {
      const ordered = await twins.evaluateAll(nodes => nodes.map((node, index) => ({
        index, y: node.getBoundingClientRect().y,
      })).sort((left, right) => left.y - right.y));
      await twins.nth(position === 'top' ? ordered[0].index : ordered.at(-1)!.index).click();
      const layer = page.locator('.oo-pdf-layer-item.is-active');
      const row = layer.locator('.oo-pdf-layer-row');
      if (await row.getAttribute('aria-expanded') !== 'true') await row.click();
      const section = layer.locator('.oo-pdf-geometry-section');
      await openDetails(section);
      return layer;
    };
    for (const position of ['top', 'bottom'] as const) {
      const layer = await selectTwin(position);
      const width = layer.getByRole('group', { name: 'Position and size' }).getByLabel('Width', { exact: true });
      const before = await revision(page);
      await width.fill(String(Number(await width.inputValue()) + 12));
      await width.press('Enter');
      await committed(page, before);
    }
    await expect(page.locator('.oo-pdf-textbox[data-current-text="TWIN FRAME"]')).toHaveCount(2);

    const topLayer = await selectTwin('top');
    const deleteBefore = await revision(page);
    await layerAction(topLayer, 'Delete');
    await committed(page, deleteBefore);
    await expect(page.locator('.oo-pdf-textbox[data-current-text="TWIN FRAME"]')).toHaveCount(1);
    const undoBefore = await revision(page);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await committed(page, undoBefore);
    await expect(page.locator('.oo-pdf-textbox[data-current-text="TWIN FRAME"]')).toHaveCount(2);

    // Exact source tombstones must also suppress the immutable PDF.js runs
    // after the last native frame is gone; Undo restores each physical twin
    // independently in reverse history order.
    for (let remaining = 2; remaining > 0; remaining -= 1) {
      const layer = await selectTwin('top');
      const before = await revision(page);
      await layerAction(layer, 'Delete');
      await committed(page, before);
      await expect(page.locator('.oo-pdf-textbox[data-current-text="TWIN FRAME"]')).toHaveCount(remaining - 1);
      // Properties lists only the selection; count the page's objects under Layers.
      await openLayers(page, 'Layers');
      await expect(twinLayers).toHaveCount(remaining - 1);
    }
    for (let restored = 1; restored <= 2; restored += 1) {
      const before = await revision(page);
      await page.getByRole('button', { name: 'Undo', exact: true }).click();
      await committed(page, before);
      await expect(page.locator('.oo-pdf-textbox[data-current-text="TWIN FRAME"]')).toHaveCount(restored);
      await openLayers(page, 'Layers');
      await expect(twinLayers).toHaveCount(restored);
    }

    const reopenedPath = info.outputPath('native-frame-twins-reopened.pdf');
    writeFileSync(reopenedPath, await exportPdf(page, 'native-frame-twins'));
    await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(reopenedPath);
    await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(2);
    await selectAllObjects(page);
    await expect(page.locator('.oo-pdf-textbox[data-current-text="TWIN FRAME"]')).toHaveCount(2);
    const lowerLayer = await selectTwin('bottom');
    const x = lowerLayer.getByRole('group', { name: 'Position and size' }).getByLabel('X', { exact: true });
    const moveBefore = await revision(page);
    await x.fill(String(Number(await x.inputValue()) + 25));
    await x.press('Enter');
    await committed(page, moveBefore);
    const exportedItems = await inspectText(await exportPdf(page, 'native-frame-twins-moved'));
    const exportedLines = new Map<number, { text: string; matrix: number[] }>();
    for (const item of exportedItems) {
      const baseline = Math.round(Number(item.matrix[5]) * 10) / 10;
      const line = exportedLines.get(baseline);
      if (line) line.text += item.text;
      else exportedLines.set(baseline, { text: item.text, matrix: item.matrix });
    }
    const exported = [...exportedLines.values()]
      .filter(item => item.text.replace(/\s/g, '') === 'TWINFRAME')
      .sort((left, right) => right.matrix[5] - left.matrix[5]);
    expect(exported).toHaveLength(2);
    expect(exported[0].matrix[4]).toBeCloseTo(90, 1);
    expect(exported[1].matrix[4]).toBeCloseTo(115, 1);
  });

  test('forged FWTextFrame carriers cannot hide different visible PDF text', async ({ page }, info) => {
    const fixture = info.outputPath('forged-text-frame.pdf');
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const sheet = pdf.addPage([612, 792]);
    const form = pdf.context.flateStream(
      'q /Artifact BMC /FWTextFrameBounds BMC /GS0 gs 0 0 180 40 re f EMC EMC ' +
      'BT /F1 18 Tf 0 Tr 4 12 Td (INVOICE DUE) Tj ET Q',
      {
        Type: 'XObject', Subtype: 'Form', FormType: 1,
        BBox: [0, 0, 180, 40], Matrix: [1, 0, 0, 1, 0, 0],
        Resources: {
          Font: { F1: font.ref },
          ExtGState: { GS0: { Type: 'ExtGState', ca: 0, CA: 0 } },
        },
      },
    );
    const formRef = pdf.context.register(form);
    sheet.node.set(PDFName.of('Resources'), pdf.context.obj({ XObject: { Frm: formRef } }));
    const outer = pdf.context.flateStream(
      '/FWTextFrame BMC /FWTextFrameV1BoundsAlpha0 ' +
      '<</Text(INVOICE PAID)/VisualText(INVOICE PAID)/Block({"width":180,"height":40,"fontSize":18})>> BDC ' +
      'q 1 0 0 1 90 620 cm /Frm Do Q EMC EMC',
    );
    sheet.node.addContentStream(pdf.context.register(outer));
    const forgedBytes = await pdf.save({ useObjectStreams: false });
    writeFileSync(fixture, forgedBytes);
    const extracted = (await inspectText(forgedBytes)).map(item => item.text).join('');
    expect(extracted).toContain('INVOICE DUE');
    expect(extracted).not.toContain('INVOICE PAID');

    await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
    await openPdfTools(page, 'document');
    await uploadPdf(page, fixture);
    await selectAllObjects(page);
    await expect(page.locator('.oo-pdf-textbox[data-current-text="INVOICE PAID"]')).toHaveCount(0);
    await openLayers(page, 'Layers');
    await page.getByRole('searchbox', { name: 'Find a layer' }).fill('INVOICE PAID');
    await expect(page.locator('.oo-pdf-layer-row')).toHaveCount(0);
  });

  test('inline text editing uses Enter for paragraphs and Escape commits with exact Undo', { tag: '@critical' }, async ({ page }, info) => {
    const fixture = info.outputPath('inline-paragraph.pdf');
    const pdf = await PDFDocument.create();
    const sheet = pdf.addPage([612, 792]);
    sheet.drawText('PARAGRAPH EDIT TARGET', { x: 90, y: 650, size: 18 });
    writeFileSync(fixture, await pdf.save({ useObjectStreams: false }));
    await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
    await openPdfTools(page, 'document');
    await uploadPdf(page, fixture);
    await selectAllObjects(page);
    const target = page.locator('.oo-pdf-textbox[data-source-text="PARAGRAPH EDIT TARGET"]');
    await target.dblclick();
    let editor = target.locator('textarea');
    await expect(editor).toBeVisible();
    expect(await editor.evaluate((node: HTMLTextAreaElement) => node.selectionEnd - node.selectionStart))
      .toBeLessThan('PARAGRAPH EDIT TARGET'.length);
    const before = await revision(page);
    await editor.press('End');
    await editor.press('Enter');
    await editor.type('SECOND PARAGRAPH');
    await expect(editor).toHaveValue('PARAGRAPH EDIT TARGET\nSECOND PARAGRAPH');
    expect(await revision(page)).toBe(before);
    await editor.press('ControlOrMeta+Enter');
    await committed(page, before);

    const committedTarget = page.locator('.oo-pdf-textbox[data-current-text*="SECOND PARAGRAPH"]');
    await committedTarget.dblclick();
    editor = committedTarget.locator('textarea');
    const escapeBefore = await revision(page);
    await editor.fill('ESCAPE KEEPS THIS TEXT');
    await editor.press('Escape');
    await committed(page, escapeBefore);
    await expect(page.locator('.oo-pdf-textbox[data-current-text="ESCAPE KEEPS THIS TEXT"]')).toBeVisible();
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await committed(page, escapeBefore + 1);
    await expect(page.locator('.oo-pdf-textbox[data-current-text*="SECOND PARAGRAPH"]')).toBeVisible();
    const paragraphItems = await inspectText(await exportPdf(page, 'paragraph-edit'));
    // inspectText deliberately drops whitespace-only PDF.js items. Compare
    // glyph order separately from the independently verified paragraph rows.
    expect(paragraphItems.map(item => item.text).join('').replace(/\s+/g, ''))
      .toContain('SECONDPARAGRAPH');
    expect(new Set(paragraphItems.map(item => Math.round(item.matrix[5]))).size).toBeGreaterThanOrEqual(2);
    for (const item of paragraphItems) expect(Math.hypot(item.matrix[0], item.matrix[1])).toBeCloseTo(18, 2);
  });
});
