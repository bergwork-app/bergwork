import { expect, test } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, rgb } from 'pdf-lib';
import { openPdfTools, resetAppState, selectAllObjects, uploadPdf } from './util';

test('the stack list outlines the object of the row under the pointer while preserving the active selection', async ({ page }, testInfo) => {
  const fixture = testInfo.outputPath('overlap-candidate-outlines.pdf');
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([612, 792]);
  sheet.drawText('OVERLAP FRONT', { x: 90, y: 690, size: 22, color: rgb(0.05, 0.2, 0.7) });
  sheet.drawText('OVERLAP BACK', { x: 90, y: 690, size: 22, color: rgb(0.75, 0.1, 0.1) });
  writeFileSync(fixture, await pdf.save({ useObjectStreams: false }));

  await resetAppState(page);
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);
  await selectAllObjects(page);
  const overlaps = page.locator('.oo-pdf-textbox[data-source-text^="OVERLAP"]');
  await expect(overlaps).toHaveCount(2);
  const hit = await overlaps.evaluateAll(nodes => {
    const boxes = nodes.map(node => (node as HTMLElement).getBoundingClientRect());
    return {
      x: (Math.max(...boxes.map(box => box.left)) + Math.min(...boxes.map(box => box.right))) / 2,
      y: (Math.max(...boxes.map(box => box.top)) + Math.min(...boxes.map(box => box.bottom))) / 2,
    };
  });

  await page.mouse.click(hit.x, hit.y);
  // Stacked objects (PDF-A17): no hint at the pointer; the stack chip next to the selection lists both, and its row
  // under the pointer outlines (dotted) the object it stands for while the selection stays.
  await expect(page.locator('.oo-pdf-hit-cycle-hint')).toHaveCount(0);
  await expect(page.locator('.oo-pdf-stack-chip .oo-ui-stack-count')).toHaveText('1 / 2');
  await expect(page.locator('.oo-pdf-textbox[data-source-text^="OVERLAP"].is-selected')).toHaveCount(1);
  await page.locator('.oo-pdf-stack-chip .oo-ui-stack-name').click();
  await page.locator('.oo-ui-stack-list [role="menuitemradio"][aria-checked="false"]').hover();
  const preview = page.locator('.oo-pdf-textbox[data-source-text^="OVERLAP"].is-stack-preview:not(.is-selected)');
  await expect(preview).toHaveCount(1);
  const outline = await preview.evaluate(node => {
    const surface = node.querySelector(':scope > .oo-pdf-oriented-hit-surface') as HTMLElement | null;
    const style = getComputedStyle(surface || node);
    return surface ? { style: style.borderTopStyle } : { style: style.outlineStyle };
  });
  // Dotted: the preview does not read like a locked or turned frame (dashed).
  expect(outline).toEqual({ style: 'dotted' });
  await expect(page.locator('.oo-pdf-textbox[data-source-text^="OVERLAP"].is-selected')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(page.locator('.is-stack-preview')).toHaveCount(0);
});