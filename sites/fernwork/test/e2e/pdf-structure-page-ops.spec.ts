import { expect, test, type Page } from '@playwright/test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import {
  PDFArray,
  PDFBool,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFString,
  StandardFonts,
} from 'pdf-lib';
import {
  clickAndDownload,
  openPdfJsNodeDocument,
  openPdfTools,
  switchTab,
  uploadPdf,
  validatePdfWithRequiredQpdf, MISSING_PRIVATE_PDF, privatePdf,
} from './util';

/**
 * Undo/Redo sit in the canvas strip, which an open Pages drawer's backdrop
 * covers; with the drawer open a user presses the shortcut instead.
 */
async function historyAction(page: Page, name: 'Undo' | 'Redo') {
  if (await page.locator('.oo-pdf-drawer.is-open').count()) {
    await page.locator('.oo-pdf-drawer').evaluate(node => (document.activeElement as HTMLElement | null)?.blur?.());
    await page.keyboard.press(name === 'Undo' ? 'ControlOrMeta+z' : 'ControlOrMeta+Shift+z');
    return;
  }
  await page.getByRole('button', { name, exact: true }).click();
}

async function createTaggedFormFixture(path: string) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const pages = ['ONE', 'TWO', 'THREE'].map((label, index) => {
    const page = pdf.addPage([420, 300]);
    page.drawText(`STRUCTURED PAGE ${label}`, { x: 36, y: 250, size: 18, font });
    page.node.set(PDFName.of('StructParents'), PDFNumber.of(index));
    return page;
  });

  const form = pdf.getForm();
  for (const [index, name] of ['account.owner', 'account.reference'].entries()) {
    const field = form.createTextField(name);
    field.setText(index ? 'REF-2' : 'Fernwork');
    field.addToPage(pages[index], { x: 40, y: 160, width: 220, height: 34, font });
  }

  const structureRootRef = pdf.context.nextRef();
  const elementRefs = pages.map((page, index) => {
    const elementRef = pdf.context.nextRef();
    const element = PDFDict.withContext(pdf.context);
    element.set(PDFName.of('Type'), PDFName.of('StructElem'));
    element.set(PDFName.of('S'), PDFName.of('P'));
    element.set(PDFName.of('P'), structureRootRef);
    element.set(PDFName.of('Pg'), page.ref);
    element.set(PDFName.of('K'), PDFNumber.of(index));
    pdf.context.assign(elementRef, element);
    return elementRef;
  });
  const parentNums = PDFArray.withContext(pdf.context);
  for (const [index, elementRef] of elementRefs.entries()) {
    parentNums.push(PDFNumber.of(index));
    const owners = PDFArray.withContext(pdf.context);
    owners.push(elementRef);
    parentNums.push(owners);
  }
  const parentTree = PDFDict.withContext(pdf.context);
  parentTree.set(PDFName.of('Nums'), parentNums);
  const rootKids = PDFArray.withContext(pdf.context);
  elementRefs.forEach(ref => rootKids.push(ref));
  const structureRoot = PDFDict.withContext(pdf.context);
  structureRoot.set(PDFName.of('Type'), PDFName.of('StructTreeRoot'));
  structureRoot.set(PDFName.of('K'), rootKids);
  structureRoot.set(PDFName.of('ParentTree'), pdf.context.register(parentTree));
  structureRoot.set(PDFName.of('ParentTreeNextKey'), PDFNumber.of(pages.length));
  pdf.context.assign(structureRootRef, structureRoot);
  const markInfo = PDFDict.withContext(pdf.context);
  markInfo.set(PDFName.of('Marked'), PDFBool.True);
  pdf.catalog.set(PDFName.of('MarkInfo'), markInfo);
  pdf.catalog.set(PDFName.of('StructTreeRoot'), structureRootRef);

  const outlineRootRef = pdf.context.nextRef();
  const outlineItemRef = pdf.context.nextRef();
  const destination = PDFArray.withContext(pdf.context);
  destination.push(pages[2].ref);
  destination.push(PDFName.of('Fit'));
  const outlineItem = PDFDict.withContext(pdf.context);
  outlineItem.set(PDFName.of('Title'), PDFString.of('Surviving page three'));
  outlineItem.set(PDFName.of('Parent'), outlineRootRef);
  outlineItem.set(PDFName.of('Dest'), destination);
  pdf.context.assign(outlineItemRef, outlineItem);
  const outlineRoot = PDFDict.withContext(pdf.context);
  outlineRoot.set(PDFName.of('Type'), PDFName.of('Outlines'));
  outlineRoot.set(PDFName.of('First'), outlineItemRef);
  outlineRoot.set(PDFName.of('Last'), outlineItemRef);
  outlineRoot.set(PDFName.of('Count'), PDFNumber.of(1));
  pdf.context.assign(outlineRootRef, outlineRoot);
  pdf.catalog.set(PDFName.of('Outlines'), outlineRootRef);

  writeFileSync(path, await pdf.save({ useObjectStreams: false }));
}

async function resetAndOpen(page: Parameters<typeof openPdfTools>[0], fixture: string) {
  await page.goto('/');
  await page.evaluate(async () => {
    localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); }
    sessionStorage.clear();
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
    await Promise.all(['oo-pdf-workbench', 'oo-pdf-engine-journal'].map(name => new Promise<void>(resolve => {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = request.onerror = request.onblocked = () => resolve();
    })));
  });
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status', 'open', { timeout: 60_000 },
  );
}

test('native page operations preserve tags, fields, bookmarks, session, and Undo', { tag: '@critical' }, async ({ page }, testInfo) => {
  test.setTimeout(210_000);
  const fixture = testInfo.outputPath('tagged-form-page-ops.pdf');
  await createTaggedFormFixture(fixture);
  await resetAndOpen(page, fixture);
  const sessionId = await page.evaluate(() => (window as any).__fernworkPdfSession?.sessionId);

  await switchTab(page, 'document');
  await page.locator('.oo-pdf-thumb').nth(1).click();
  await page.getByRole('button', { name: 'Delete page', exact: true }).click();
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(2, { timeout: 60_000 });
  await historyAction(page, 'Undo');
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(3, { timeout: 60_000 });

  await page.locator('.oo-pdf-thumb').first().click();
  await page.getByRole('button', { name: 'Duplicate', exact: true }).click();
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(4, { timeout: 60_000 });
  const beforeMove = await page.locator('.oo-pdf-sheet').evaluateAll(nodes =>
    nodes.map(node => node.getAttribute('data-page-id')));
  await page.locator('.oo-pdf-thumb').first().click();
  await page.getByRole('button', { name: 'Move down', exact: true }).click();
  await expect.poll(() => page.locator('.oo-pdf-sheet').evaluateAll(nodes =>
    nodes.map(node => node.getAttribute('data-page-id')))).toEqual([
      beforeMove[1], beforeMove[0], beforeMove[2], beforeMove[3],
    ]);
  await historyAction(page, 'Undo');
  await expect.poll(() => page.locator('.oo-pdf-sheet').evaluateAll(nodes =>
    nodes.map(node => node.getAttribute('data-page-id')))).toEqual(beforeMove);

  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  expect(await page.evaluate(() => (window as any).__fernworkPdfSession?.sessionId)).toBe(sessionId);
  await expect(page.getByRole('status', { name: 'Page order needs a choice' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Prepare pages & continue editing' })).toHaveCount(0);
  await expect(page.getByText(/fresh editing session/i)).toHaveCount(0);

  await page.locator('.oo-pdf-drawer').getByRole('button', { name: 'Close', exact: true }).click();
  const download = await clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    'structure-page-ops',
  );
  const output = testInfo.outputPath('structure-page-ops.pdf');
  await download.download.saveAs(output);
  expect(validatePdfWithRequiredQpdf(output)).toBe('qpdf');
  const pdfinfo = spawnSync('pdfinfo', [output], { encoding: 'utf8' });
  expect(pdfinfo.status, pdfinfo.stderr).toBe(0);
  expect(pdfinfo.stdout).toMatch(/^Tagged:\s+yes$/mu);
  expect(pdfinfo.stdout).toMatch(/^Pages:\s+4$/mu);

  const parsed = await PDFDocument.load(readFileSync(output));
  const fields = parsed.getForm().getFields();
  expect(fields).toHaveLength(3);
  expect(new Set(fields.map(field => field.getName())).size).toBe(3);
  expect(fields.every(field => field.constructor.name === 'PDFTextField')).toBe(true);
  expect(fields.map(field => (field as any).getText()).filter(Boolean)).toHaveLength(3);
  fields.forEach((field, index) => (field as any).setText(`fillable-${index + 1}`));
  const refilled = await PDFDocument.load(await parsed.save({ updateFieldAppearances: false }));
  expect(refilled.getForm().getFields().map(field => (field as any).getText()))
    .toEqual(['fillable-1', 'fillable-2', 'fillable-3']);

  const pdfjs = await openPdfJsNodeDocument(new Uint8Array(readFileSync(output)));
  try {
    const outline = await pdfjs.getOutline();
    expect(outline?.map(item => item.title)).toContain('Surviving page three');
    const bookmark = outline?.find(item => item.title === 'Surviving page three');
    const destination = typeof bookmark?.dest === 'string'
      ? await pdfjs.getDestination(bookmark.dest)
      : bookmark?.dest;
    expect(Array.isArray(destination)).toBe(true);
    expect(await pdfjs.getPageIndex(destination![0])).toBe(3);
  } finally {
    await pdfjs.destroy();
  }
});

test('private tagged fixture deletes a page without leaving the live session', async ({ page }) => {
  test.setTimeout(150_000);
  const fixture = privatePdf('tagged-report');
  test.skip(!existsSync(fixture), MISSING_PRIVATE_PDF);
  await resetAndOpen(page, fixture);
  await switchTab(page, 'document');
  await page.locator('.oo-pdf-thumb').nth(1).click();
  await page.getByRole('button', { name: 'Delete page', exact: true }).click();
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(7, { timeout: 60_000 });
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  await expect(page.getByRole('status', { name: 'Page order needs a choice' })).toHaveCount(0);
});
