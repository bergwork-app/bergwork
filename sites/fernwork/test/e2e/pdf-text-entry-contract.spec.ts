import { expect, Page, test } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { writeFileSync } from 'node:fs';
import { clickAndDownload, openPdfJsNodeDocument, openPdfTools, uploadPdf, validatePdfWithExternalReaders, selectAllObjects, selectPdfTool } from './util';

const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));

test.afterEach(async ({ page }, info) => {
  if (info.status === info.expectedStatus || page.isClosed()) return;
  const state = await page.evaluate(() => ({
    session: (window as any).__fernworkPdfSession,
    error: (window as any).__fernworkLastLivePdfError,
    rollback: (window as any).__fernworkLastLivePdfRollback,
    text: [...document.querySelectorAll<HTMLElement>('.oo-pdf-textbox')].map(node => ({ ...node.dataset })),
  }));
  writeFileSync(info.outputPath('text-entry-failure-state.json'), JSON.stringify(state, null, 2));
  await info.attach('text-entry-failure-state', { body: Buffer.from(JSON.stringify(state, null, 2)), contentType: 'application/json' });
});

async function textFixture(path: string, withText = true) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([612, 792]);
  if (withText) page.drawText('CARET CONTRACT TARGET', { x: 80, y: 680, size: 18 });
  writeFileSync(path, await pdf.save({ useObjectStreams: false }));
}

async function openFixture(page: Page, path: string) {
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document'); await uploadPdf(page, path);
  await selectAllObjects(page);
}

test('Enter adds a paragraph, click preserves a caret, and Escape finishes text editing with undoable content', { tag: '@critical' }, async ({ page }, info) => {
  const source = info.outputPath('text-entry.pdf'); await textFixture(source); await openFixture(page, source);
  let target = page.locator('.oo-pdf-textbox[data-source-text="CARET CONTRACT TARGET"]');
  await target.dblclick();
  let editor = target.locator('textarea'); await expect(editor).toBeVisible();
  const box = await editor.boundingBox(); if (!box) throw new Error('Inline editor has no bounds.');
  await page.mouse.click(box.x + Math.min(35, box.width / 3), box.y + box.height / 2);
  const selection = await editor.evaluate((node: HTMLTextAreaElement) => ({ start: node.selectionStart, end: node.selectionEnd, length: node.value.length }));
  expect(selection.end - selection.start).toBeLessThan(selection.length);

  const before = await revision(page); await editor.press('End'); await editor.press('Enter'); await editor.type('SECOND PARAGRAPH');
  await expect(editor).toHaveValue('CARET CONTRACT TARGET\nSECOND PARAGRAPH'); expect(await revision(page)).toBe(before);
  await editor.press('ControlOrMeta+Enter'); await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(before + 1);
  const paragraphExport = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'native-paragraph-lines');
  const paragraphPdf = await openPdfJsNodeDocument(paragraphExport.bytes);
  try {
    const items: any[] = (await (await paragraphPdf.getPage(1)).getTextContent()).items.filter((item: any) => item.str?.trim());
    const baselines = new Set(items.map(item => Math.round(item.transform[5])));
    expect(baselines.size).toBeGreaterThanOrEqual(2);
    for (const item of items) expect(Math.hypot(item.transform[0], item.transform[1])).toBeCloseTo(18, 2);
  } finally { await paragraphPdf.destroy(); }

  target = page.locator('.oo-pdf-textbox[data-current-text*="SECOND PARAGRAPH"]'); await target.dblclick();
  editor = target.locator('textarea'); const beforeEscape = await revision(page);
  await editor.fill('KEEP TEXT ON ESCAPE'); await editor.press('Escape');
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(beforeEscape + 1);
  await expect(page.locator('.oo-pdf-textbox[data-current-text="KEEP TEXT ON ESCAPE"]')).toBeVisible();
  await expect(page.locator('.oo-pdf-textbox textarea')).toHaveCount(0);
  const beforeUndo = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(beforeUndo + 1);
  await expect(page.locator('.oo-pdf-textbox[data-current-text*="SECOND PARAGRAPH"]')).toBeVisible();
});

test('Escape retains newly typed and existing annotation text with one commit, exact Undo and exported content', async ({ page }, info) => {
  test.setTimeout(120_000);
  const source = info.outputPath('escape-keeps-created-text.pdf'); await textFixture(source, false); await openFixture(page, source);
  const initial = await revision(page);
  await selectPdfTool(page, 'Text');
  await page.locator('.oo-pdf-page-surface').first().click({ position: { x: 120, y: 150 } });
  const text = 'TYPED TEXT MUST SURVIVE ESCAPE';
  await page.locator('.oo-pdf-object.type-text textarea').last().fill(text);
  await page.locator('.oo-pdf-object.type-text textarea').last().press('Escape');
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(initial + 1);
  const object = page.locator('.oo-pdf-object.type-text');
  await expect(object).toHaveCount(1); await expect(object).toHaveAttribute('aria-label', `Text: ${text}`);
  await expect(object.locator('textarea')).toHaveCount(0);
  await expect(object).toBeFocused();
  const beforeUndo = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(beforeUndo + 1);
  await expect(object).toHaveCount(0);
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(beforeUndo + 2);
  await expect(object).toHaveCount(1); await expect(object).toHaveAttribute('aria-label', `Text: ${text}`);
  await object.dblclick();
  await object.locator('textarea').fill('EDITED TEXT ALSO SURVIVES ESCAPE');
  const beforeEdit = await revision(page);
  await object.locator('textarea').press('Escape');
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(beforeEdit + 1);
  await expect(object).toHaveAttribute('aria-label', 'Text: EDITED TEXT ALSO SURVIVES ESCAPE');
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(beforeEdit + 2);
  await expect(object).toHaveAttribute('aria-label', `Text: ${text}`);
  const exported = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'escape-keeps-created-text');
  expect(validatePdfWithExternalReaders(exported.path).length).toBeGreaterThan(0);
  const pdf = await openPdfJsNodeDocument(exported.bytes);
  try {
    const contents: any = await (await pdf.getPage(1)).getTextContent();
    const exportedText = contents.items.map((item: any) => `${item.str || ''}${item.hasEOL ? ' ' : ''}`).join('').replace(/\s+/g, ' ').trim();
    expect(exportedText).toContain(text);
    expect(exportedText).not.toContain('EDITED TEXT ALSO');
  } finally { await pdf.destroy(); }
});

test('Escape cancels a new empty text draft without history or native artifacts', async ({ page }, info) => {
  const source = info.outputPath('empty-text-entry.pdf'); await textFixture(source, false); await openFixture(page, source);
  const before = await revision(page); await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
  await selectPdfTool(page, 'Text');
  const surface = page.locator('.oo-pdf-page-surface').first(); const box = await surface.boundingBox();
  if (!box) throw new Error('Page surface has no bounds.');
  await page.mouse.click(box.x + 120, box.y + 150);
  const editor = page.locator('.oo-pdf-object.type-text textarea').last(); await expect(editor).toBeVisible();
  await editor.fill(''); await expect(editor).toHaveValue(''); await editor.press('Escape');
  expect(await revision(page)).toBe(before); await expect(page.locator('.oo-pdf-object.type-text')).toHaveCount(0);
  const undo = page.getByRole('button', { name: 'Undo', exact: true });
  expect(await undo.count() === 0 || await undo.isDisabled()).toBe(true);
  expect(await page.locator('.oo-pdf-native-object, .oo-pdf-textbox').count()).toBe(0);
});

test('creation size controls keep decimal drafts until commit and preserve the exported text size', async ({ page }, info) => {
  test.setTimeout(120_000);
  const source = info.outputPath('creation-number-drafts.pdf'); await textFixture(source, false); await openFixture(page, source);
  const tools = page.locator('.oo-pdf-topbar, .oo-pdf-toolbar');

  await selectPdfTool(tools, 'Text');
  const textOptions = page.locator('[aria-label="Text options"]');
  const textSize = textOptions.getByLabel('Size', { exact: true });
  const originalTextSize = await textSize.inputValue();
  const surface = page.locator('.oo-pdf-page-surface').first();
  const invalidTextRevision = await revision(page);
  await textSize.fill('3'); await textSize.press('Enter'); await expect(textSize).toHaveAttribute('aria-invalid', 'true');
  await surface.click({ position: { x: 100, y: 120 } });
  await expect(page.getByText('Finish or cancel the invalid property value before saving.', { exact: true })).toBeVisible();
  await expect(page.locator('.oo-pdf-object.type-text textarea')).toHaveCount(0);
  expect(await revision(page)).toBe(invalidTextRevision);
  await textSize.press('Escape'); await expect(textSize).toHaveValue(originalTextSize);
  await textSize.click(); await textSize.press('ControlOrMeta+A'); await textSize.press('Backspace');
  await expect(textSize).toHaveValue('');
  await textSize.pressSequentially('12.5'); await expect(textSize).toHaveValue('12.5');
  await textSize.press('Escape'); await expect(textSize).toHaveValue(originalTextSize);
  await textSize.click(); await textSize.press('ControlOrMeta+A'); await textSize.pressSequentially('12.5');
  await textSize.press('Enter'); await expect(textSize).toHaveValue('12.5');

  await surface.click({ position: { x: 140, y: 180 } });
  const editor = page.locator('.oo-pdf-object.type-text textarea').last();
  await expect(editor).toBeVisible(); await editor.fill('DECIMAL CREATION SIZE'); await editor.press('ControlOrMeta+Enter');
  await selectAllObjects(tools);
  await expect(page.locator('.oo-pdf-object').and(page.getByRole('button', { name: 'Text: DECIMAL CREATION SIZE', exact: true }))).toBeVisible({ timeout: 30_000 });

  const exported = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'decimal-creation-size');
  expect(validatePdfWithExternalReaders(exported.path).length).toBeGreaterThan(0);
  const pdf = await openPdfJsNodeDocument(exported.bytes);
  try {
    const items: any[] = (await (await pdf.getPage(1)).getTextContent()).items;
    const matching = items.filter(entry => entry.str && 'DECIMAL CREATION SIZE'.includes(entry.str));
    expect(matching.map(entry => entry.str).join('')).toContain('DECIMAL CREATION SIZE');
    for (const item of matching) expect(Math.hypot(item.transform[0], item.transform[1])).toBeCloseTo(12.5, 2);
  } finally {
    await pdf.destroy();
  }

  await selectPdfTool(tools, 'Rect');
  const width = page.locator('[aria-label="Rect options"]').getByLabel('Stroke width', { exact: true });
  const originalWidth = await width.inputValue();
  await width.click(); await width.press('ControlOrMeta+A'); await width.press('Backspace'); await expect(width).toHaveValue('');
  await width.pressSequentially('2.5'); await width.press('Escape'); await expect(width).toHaveValue(originalWidth);
  await width.fill('-1'); await width.press('Enter'); await expect(width).toHaveAttribute('aria-invalid', 'true');
  const invalidShapeRevision = await revision(page);
  const rectangleCount = await page.locator('.oo-pdf-object.type-rect').count();
  const surfaceBox = await surface.boundingBox(); if (!surfaceBox) throw new Error('Page surface has no bounds.');
  await page.mouse.move(surfaceBox.x + 80, surfaceBox.y + 100); await page.mouse.down();
  await page.mouse.move(surfaceBox.x + 160, surfaceBox.y + 160, { steps: 4 }); await page.mouse.up();
  await expect(page.locator('.oo-pdf-object.type-rect')).toHaveCount(rectangleCount);
  expect(await revision(page)).toBe(invalidShapeRevision);
  await width.press('Escape'); await expect(width).toHaveValue(originalWidth);

  await selectPdfTool(tools, 'Visual signature');
  const signatureSize = page.locator('[aria-label="Visual signature options"]').getByLabel('Size', { exact: true });
  const originalSignatureSize = await signatureSize.inputValue();
  await signatureSize.click(); await signatureSize.press('ControlOrMeta+A'); await signatureSize.press('Backspace');
  await expect(signatureSize).toHaveValue('');
  await signatureSize.pressSequentially('12.5'); await signatureSize.press('Escape');
  await expect(signatureSize).toHaveValue(originalSignatureSize);
});

// PDF-F44: the first double click on a text that is not selected yet opened the editor with a caret only; the word under
// the pointer is selected as in every text field (the second double click used to do it).
test('a double click on a text that is not selected yet selects the word under the pointer', async ({ page }, info) => {
  const source = info.outputPath('text-entry-word.pdf'); await textFixture(source); await openFixture(page, source);
  const target = page.locator('.oo-pdf-textbox[data-source-text="CARET CONTRACT TARGET"]');
  await page.keyboard.press('Escape');
  await page.locator('.oo-pdf-sheet').first().click({ position: { x: 30, y: 700 } });
  await expect(target).not.toHaveClass(/is-selected/);
  await target.scrollIntoViewIfNeeded();
  const box = (await target.boundingBox())!;
  // "CARET CONTRACT TARGET": the middle of CONTRACT is at ~45 % of the line.
  await page.mouse.dblclick(box.x + box.width * 0.45, box.y + box.height / 2);
  const editor = target.locator('textarea');
  await expect(editor).toBeVisible();
  await expect.poll(() => editor.evaluate((node: HTMLTextAreaElement) => node.value.slice(node.selectionStart, node.selectionEnd))).toBe('CONTRACT');
});
