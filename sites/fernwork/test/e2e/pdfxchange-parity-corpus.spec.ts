import { test, expect, Page, Locator } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { PDFDocument, rgb } from 'pdf-lib';
import { ARTIFACTS, clickAndDownload, extractPdfText, fixturePath, openPdfTools, uploadPdf, selectAllObjects, selectableTypeState, toggleSelectableType, clickDocTab, openLayers, openToolbarPopover, MISSING_PRIVATE_PDF, privatePdf, privateText } from './util';
import { inkBox } from './support/pixels';

const OUT_DIR = join(ARTIFACTS, 'pdfxchange-parity');

async function createLogicalObjectFilterFixture(path: string) {
  const formSource = await PDFDocument.create();
  const formPage = formSource.addPage([180, 90]);
  formPage.drawRectangle({
    x: 8,
    y: 8,
    width: 164,
    height: 74,
    borderWidth: 2,
    borderColor: rgb(0.15, 0.45, 0.85),
    color: rgb(0.9, 0.96, 1),
  });
  formPage.drawText('FORM CHILD TEXT', { x: 22, y: 38, size: 13 });

  const document = await PDFDocument.create();
  const page = document.addPage([612, 792]);
  page.drawText('TOP LEVEL TEXT', { x: 60, y: 720, size: 18 });
  page.drawRectangle({
    x: 60,
    y: 620,
    width: 130,
    height: 55,
    borderWidth: 3,
    borderColor: rgb(0.8, 0.15, 0.15),
  });
  const png = await document.embedPng(
    readFileSync(join(process.cwd(), 'test', 'fixtures', 'images', 'img-blue.png')),
  );
  page.drawImage(png, { x: 230, y: 610, width: 90, height: 70 });
  const embeddedFormPage = await document.embedPage(formPage);
  page.drawPage(embeddedFormPage, { x: 60, y: 470, width: 270, height: 135 });
  writeFileSync(path, await document.save({ useObjectStreams: false }));
}

async function resetPdfWorkbench(page: Page) {
  await page.goto('/');
  await page.evaluate(async () => {
    try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } } catch {}
    try { sessionStorage.clear(); } catch {}
    try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {}
    await new Promise<void>((resolve) => {
      const req = indexedDB.deleteDatabase('oo-pdf-workbench');
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
      req.onblocked = () => resolve();
    });
  });
}

async function dismissOverlays(page: Page) {
  await page.evaluate(() => {
    document.querySelectorAll('.toast, .oo-consent-notice').forEach(node => node.remove());
  });
}

async function openTargetPdf(page: Page, fileName: string) {
  await resetPdfWorkbench(page);
  await openPdfTools(page, 'document');
  await uploadPdf(page, privatePdf(fileName));
  await selectAllObjects(page);
  await expect.poll(
    () => page.locator('.oo-pdf-textbox').count(),
    { timeout: 30_000 },
  ).toBeGreaterThan(0);
  await dismissOverlays(page);
}

async function sourceIdForText(page: Page, text: string) {
  await expect.poll(async () => page.locator('.oo-pdf-textbox').evaluateAll((nodes, needle) => (
    nodes.find(node => {
      const element = node as HTMLElement;
      return (element.dataset.currentText || element.dataset.sourceText || '').includes(String(needle));
    }) as HTMLElement | undefined
  )?.dataset.sourceId || '', text), { timeout: 30_000 }).not.toBe('');
  return page.locator('.oo-pdf-textbox').evaluateAll((nodes, needle) => (
    nodes.find(node => {
      const element = node as HTMLElement;
      return (element.dataset.currentText || element.dataset.sourceText || '').includes(String(needle));
    }) as HTMLElement | undefined
  )?.dataset.sourceId || '', text);
}

function textBoxBySourceId(page: Page, sourceId: string): Locator {
  return page.locator(`.oo-pdf-textbox[data-source-id="${sourceId.replace(/"/g, '\\"')}"]`).first();
}

async function editTextBox(page: Page, sourceId: string, replacement: string) {
  const box = textBoxBySourceId(page, sourceId);
  await box.scrollIntoViewIfNeeded();
  await box.dblclick();
  const editor = page.locator('.oo-pdf-textbox textarea').first();
  await editor.fill(replacement);
  await expect(editor).toHaveValue(replacement);
  return editor;
}

async function commitTextEdit(page: Page) {
  const editor = page.locator('.oo-pdf-textbox textarea').first();
  if (await editor.count()) {
    await page.evaluate(() => { (window as any).__fernworkLastPdfApplyReport = null; });
    await editor.press('Control+Enter');
  }
}

async function waitForAutoApply(page: Page, expectedEdits = 1) {
  await expect.poll(
    () => page.evaluate(() => (window as any).__fernworkLastPdfApplyReport?.summary?.trueObjectEdits || 0),
    { timeout: 30_000 },
  ).toBeGreaterThanOrEqual(expectedEdits);
  const report = await page.evaluate(() => (window as any).__fernworkLastPdfApplyReport);
  expect(report?.activeEngine).toBe('pdfium-wasm');
  expect(report?.summary?.appearanceFallbacks).toBe(0);
  expect(report?.summary?.regionRasterFallbacks).toBe(0);
  expect(report?.summary?.unsupported).toBe(0);
  expect(report?.operations?.every((op: any) => op.fidelity === 'true-object-edit')).toBe(true);
  return report;
}

/** Height of the line's letters as painted, without frame, grips and caret. The writing field is transparent: PDFium's own picture shows
 *  the text, so the field's line height says nothing about a cut line. */
async function paintedLetterHeight(page: Page, line: Locator) {
  const off = await page.addStyleTag({ content: `.oo-pdf-textbox::before { content: none !important; }
    .oo-pdf-textbox { transition: none !important; border-color: transparent !important; outline: none !important; box-shadow: none !important; }
    .oo-pdf-resize, .oo-pdf-rotate-handle, .oo-pdf-mini-toolbar, [data-text-edit-renderer="pdfium-caret"] { visibility: hidden !important; }` });
  try {
    const box = (await line.boundingBox())!;
    const ink = await inkBox(page, await page.screenshot(), { x: box.x - 4, y: box.y - 10, width: box.width + 8, height: box.height + 20 });
    return ink?.height ?? 0;
  } finally {
    await off.evaluate(node => (node as Element).remove());
  }
}

/** While a line is written it is PDFium's picture, as wide as its field and with letters as high as on the page (nothing cut off). */
async function expectWrittenLineWhole(page: Page, editor: Locator, heightOnPage: number) {
  await expect(editor).toHaveAttribute('data-text-edit-renderer', 'pdfium');
  await expect.poll(() => editor.evaluate((node: HTMLTextAreaElement) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(6);
  await expect.poll(async () => Math.abs(await paintedLetterHeight(page, editor) - heightOnPage), { message: `letters ${heightOnPage} px high on the page` })
    .toBeLessThanOrEqual(1);
}

async function expectNoSourceCover(page: Page, sourceId: string) {
  const cover = page.locator(`.oo-pdf-text-cover[data-source-id="${sourceId.replace(/"/g, '\\"')}"]`).first();
  await expect(cover).toHaveCount(0);
}

/** Zoom in and out sit in the zoom level's popover (the button named by the percentage): open it, step, close it. */
async function zoomIn(page: Page, times: number) {
  const level = page.getByRole('button', { name: /^\d+%$/ }).filter({ visible: true }).first();
  await level.click();
  const button = page.getByRole('group', { name: 'Zoom', exact: true }).getByRole('button', { name: 'Zoom in', exact: true });
  for (let i = 0; i < times; i += 1) {
    await button.click();
  }
  await level.click();
  await expect(page.getByRole('group', { name: 'Zoom', exact: true })).toHaveCount(0);
}

async function dragTextBox(page: Page, sourceId: string, dx: number, dy: number) {
  const box = textBoxBySourceId(page, sourceId);
  await box.scrollIntoViewIfNeeded();
  const rect = await box.boundingBox();
  expect(rect).toBeTruthy();
  await page.evaluate(() => {
    (window as any).__fernworkLastPdfApplyReport = null;
    (window as any).__fernworkPdfAutoApplyDelayMs = 20;
  });
  await page.mouse.move(rect!.x + rect!.width / 2, rect!.y + rect!.height / 2);
  await page.mouse.down();
  await page.mouse.move(rect!.x + rect!.width / 2 + dx, rect!.y + rect!.height / 2 + dy, { steps: 8 });
  await page.mouse.up();
}

async function dragNativeObject(page: Page, object: Locator, dx: number, dy: number, startXRatio = 0.82, startYRatio = 0.34) {
  await object.scrollIntoViewIfNeeded();
  const pathHit = object.locator('.oo-pdf-native-path-hit path').first();
  const strokePoint = await pathHit.count()
    ? await pathHit.evaluate((node: SVGPathElement) => {
        const point = node.getPointAtLength(node.getTotalLength() * 0.32);
        const matrix = node.getScreenCTM();
        if (!matrix) return null;
        const screen = new DOMPoint(point.x, point.y).matrixTransform(matrix);
        return { x: screen.x, y: screen.y };
      })
    : null;
  const rect = await object.boundingBox();
  expect(strokePoint || rect).toBeTruthy();
  await page.evaluate(() => {
    (window as any).__fernworkLastPdfApplyReport = null;
    (window as any).__fernworkPdfAutoApplyDelayMs = 20;
  });
  const startX = strokePoint?.x ?? rect!.x + rect!.width * startXRatio;
  const startY = strokePoint?.y ?? rect!.y + rect!.height * startYRatio;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + dx, startY + dy, { steps: 8 });
  await page.mouse.up();
}

async function screenshotSheet(page: Page, name: string) {
  await dismissOverlays(page);
  const path = join(OUT_DIR, name);
  await page.locator('.oo-pdf-sheet').first().screenshot({ path });
  return path;
}

function renderExportedFirstPage(pdfPath: string, prefix: string) {
  const bundledWindowsPdftoppm = join(
    homedir(),
    '.cache',
    'codex-runtimes',
    'codex-primary-runtime',
    'dependencies',
    'native',
    'poppler',
    'Library',
    'bin',
    'pdftoppm.exe',
  );
  const pdftoppm = process.env.PDFTOPPM_BIN ||
    (existsSync(bundledWindowsPdftoppm) ? bundledWindowsPdftoppm : 'pdftoppm');
  execFileSync(pdftoppm, [
    '-png',
    '-f',
    '1',
    '-singlefile',
    '-r',
    '120',
    pdfPath,
    join(OUT_DIR, `${prefix}-exported-render`),
  ]);
}

async function exportAndAssertPdfium(page: Page, prefix: string, expectedText: string | string[], expectedEdits: number) {
  const exported = await clickAndDownload(
    page,
    () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
    prefix,
  );
  const report = await page.evaluate(() => (window as any).__fernworkLastPdfExportReport);
  writeFileSync(join(OUT_DIR, `${prefix}-report.json`), JSON.stringify(report, null, 2));

  expect(report?.summary?.originalByteFastPath || report?.activeEngine === 'pdfium-wasm').toBeTruthy();
  if (!report?.summary?.originalByteFastPath) {
    expect(report?.summary?.trueObjectEdits).toBeGreaterThanOrEqual(expectedEdits);
  }
  expect(report?.summary?.appearanceFallbacks).toBe(0);
  expect(report?.summary?.regionRasterFallbacks).toBe(0);
  expect(report?.summary?.unsupported).toBe(0);
  expect(report?.operations?.every((op: any) => op.fidelity === 'true-object-edit')).toBe(true);

  const text = (await extractPdfText(exported.bytes)).replace(/\s+/g, ' ');
  for (const expected of Array.isArray(expectedText) ? expectedText : [expectedText]) {
    expect(text).toContain(expected);
  }
  renderExportedFirstPage(exported.path, prefix);

  await uploadPdf(page, exported.path);
  await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
  await expect(page.locator('.oo-pdf-sheet').first()).toBeVisible({ timeout: 30_000 });
  await dismissOverlays(page);
  await screenshotSheet(page, `${prefix}-exported.png`);
  return { exported, report };
}

test.describe.serial('PDF-XChange parity native object edits', () => {
  test.beforeAll(() => {
    mkdirSync(OUT_DIR, { recursive: true });
  });

  test('moves a vector path live and exports with native PDFium object mutation', async ({ page }) => {
    const prefix = 'native-vector-path-move';

    await resetPdfWorkbench(page);
    await openPdfTools(page, 'document');
    await uploadPdf(page, fixturePath('true-edit-vector-logo.pdf'));
    await selectAllObjects(page);
    await expect(await selectableTypeState(page, 'Paths')).toBe(true);
    await expect.poll(
      () => page.locator('.oo-pdf-native-object[data-object-type="path"]').count(),
      { timeout: 30_000 },
    ).toBeGreaterThan(0);
    await dismissOverlays(page);
    await screenshotSheet(page, `${prefix}-before.png`);

    const sourceId = await page.locator('.oo-pdf-native-object[data-object-type="path"]').evaluateAll((nodes) => {
      const candidates = nodes.map(node => {
        const rect = (node as HTMLElement).getBoundingClientRect();
        return {
          sourceId: (node as HTMLElement).dataset.sourceId || '',
          area: rect.width * rect.height,
        };
      }).filter(candidate => candidate.sourceId && candidate.area > 0);
      candidates.sort((a, b) => b.area - a.area);
      return candidates[0]?.sourceId || '';
    });
    expect(sourceId).not.toBe('');
    const object = page.locator(`.oo-pdf-native-object[data-source-id="${sourceId.replace(/"/g, '\\"')}"]`).first();
    await expect(object).toBeVisible();
    await expect(object.locator('.oo-pdf-native-path-hit path')).toHaveCount(1);
    await dragNativeObject(page, object, 48, 18);
    const applyReport = await waitForAutoApply(page, 1);
    await expect(page.getByRole('button', { name: /^Apply$/ })).toHaveCount(0);
    await screenshotSheet(page, `${prefix}-auto-applied.png`);
    expect(applyReport?.operations?.some((op: any) => (
      op.type === 'object' &&
      op.engine === 'pdfium-wasm' &&
      op.fidelity === 'true-object-edit' &&
      op.mutationMode === 'pdfium-transform-page-object'
    ))).toBe(true);

    const exported = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      prefix,
    );
    const report = await page.evaluate(() => (window as any).__fernworkLastPdfExportReport);
    writeFileSync(join(OUT_DIR, `${prefix}-report.json`), JSON.stringify(report, null, 2));
    expect(report?.summary?.originalByteFastPath || report?.activeEngine === 'pdfium-wasm').toBeTruthy();
    expect(report?.summary?.appearanceFallbacks).toBe(0);
    expect(report?.summary?.regionRasterFallbacks).toBe(0);
    expect(report?.summary?.unsupported).toBe(0);
    renderExportedFirstPage(exported.path, prefix);

    await uploadPdf(page, exported.path);
    await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
    await expect(page.locator('.oo-pdf-sheet').first()).toBeVisible({ timeout: 30_000 });
    await screenshotSheet(page, `${prefix}-exported.png`);
  });

  test('select filters and original layers expose native PDF object groups with small-object priority', async ({ page }) => {
    await resetPdfWorkbench(page);
    await openPdfTools(page, 'document');
    await uploadPdf(page, fixturePath('true-edit-vector-logo.pdf'));
    await selectAllObjects(page);
    await expect(await selectableTypeState(page, 'Paths')).toBe(true);
    await expect.poll(
      () => page.locator('.oo-pdf-native-object[data-object-type="path"]').count(),
      { timeout: 30_000 },
    ).toBeGreaterThanOrEqual(2);

    const pathZOrder = await page.locator('.oo-pdf-native-object[data-object-type="path"]').evaluateAll((nodes) => (
      nodes.map(node => {
        const rect = (node as HTMLElement).getBoundingClientRect();
        return {
          area: rect.width * rect.height,
          zIndex: parseInt(getComputedStyle(node).zIndex || '0', 10),
        };
      }).filter(item => item.area > 0).sort((a, b) => a.area - b.area)
    ));
    expect(pathZOrder.length).toBeGreaterThanOrEqual(2);
    expect(pathZOrder[0].zIndex).toBeGreaterThan(pathZOrder[pathZOrder.length - 1].zIndex);

    await toggleSelectableType(page, 'Paths');
    await expect(page.locator('.oo-pdf-native-object[data-object-type="path"]')).toHaveCount(0);
    await expect(page.locator('.oo-pdf-textbox')).not.toHaveCount(0);
    await toggleSelectableType(page, 'Paths');
    await expect.poll(
      () => page.locator('.oo-pdf-native-object[data-object-type="path"]').count(),
      { timeout: 10_000 },
    ).toBeGreaterThan(0);

    // Original PDF objects are listed on the Layers tab.
    await openLayers(page, 'Layers');
    await expect(page.getByText(/^(?:Shape|Line)$/).first()).toBeVisible();
    await expect(page.getByText(/^Text:/).first()).toBeVisible();
  });

  test('maps each logical PDF object to exactly one selectable filter group', async ({ page }, testInfo) => {
    const fixture = testInfo.outputPath('logical-object-filter-groups.pdf');
    await createLogicalObjectFilterFixture(fixture);
    await resetPdfWorkbench(page);
    await openPdfTools(page, 'document');
    await uploadPdf(page, fixture);
    await selectAllObjects(page);

    // The type filters live in the Select popover of the canvas toolbar.
    await openToolbarPopover(page, 'Select');
    const filterBar = page.locator('.oo-pdf-object-filter-bar');
    await expect(filterBar).toBeVisible({ timeout: 20_000 });
    const filterLabelMetrics = await filterBar
      .locator('button > span:not(.oo-pdf-icon):not(.oo-pdf-chrome-check)')
      .evaluateAll(nodes => nodes.map(node => {
        const labelRect = node.getBoundingClientRect();
        const buttonRect = node.parentElement!.getBoundingClientRect();
        return {
          topGap: labelRect.top - buttonRect.top,
          bottomGap: buttonRect.bottom - labelRect.bottom,
        };
      }));
    expect(filterLabelMetrics).toHaveLength(5);
    for (const metric of filterLabelMetrics) {
      expect(metric.topGap).toBeGreaterThanOrEqual(10);
      expect(metric.bottomGap).toBeGreaterThanOrEqual(10);
      expect(Math.abs(metric.topGap - metric.bottomGap)).toBeLessThanOrEqual(1);
    }
    await expect(await selectableTypeState(page, 'Paths')).toBe(true);
    await expect.poll(() => page.locator('.oo-pdf-textbox').count(), { timeout: 30_000 })
      .toBeGreaterThanOrEqual(2);
    await expect(page.locator('.oo-pdf-imagebox')).toHaveCount(1);
    await expect.poll(
      () => page.locator('.oo-pdf-native-object[data-object-type="path"]').count(),
      { timeout: 30_000 },
    ).toBeGreaterThan(0);
    await expect.poll(
      () => page.locator('.oo-pdf-native-object[data-object-type="form"]').count(),
      { timeout: 30_000 },
    ).toBeGreaterThan(0);

    // Text and images use their specialized logical edit representation only.
    await expect(page.locator('.oo-pdf-native-object[data-object-type="text"]')).toHaveCount(0);
    await expect(page.locator('.oo-pdf-native-object[data-object-type="image"]')).toHaveCount(0);

    await toggleSelectableType(page, 'Text');
    await expect(page.locator('.oo-pdf-textbox')).toHaveCount(0);
    await expect(page.locator('.oo-pdf-imagebox')).toHaveCount(1);
    await toggleSelectableType(page, 'Text');

    await toggleSelectableType(page, 'Images');
    await expect(page.locator('.oo-pdf-imagebox')).toHaveCount(0);
    await expect(page.locator('.oo-pdf-native-object[data-object-type="path"]').first()).toBeVisible();
    await toggleSelectableType(page, 'Images');

    await toggleSelectableType(page, 'Paths');
    await expect(page.locator('.oo-pdf-native-object[data-object-type="path"]')).toHaveCount(0);
    await expect(page.locator('.oo-pdf-native-object[data-object-type="form"]').first()).toBeVisible();
    await toggleSelectableType(page, 'Paths');

    await toggleSelectableType(page, 'Forms');
    await expect(page.locator('.oo-pdf-native-object[data-object-type="form"]')).toHaveCount(0);
    await expect(page.locator('.oo-pdf-native-object[data-object-type="path"]').first()).toBeVisible();
    await toggleSelectableType(page, 'Forms');

    // Original PDF objects are listed on the Layers tab.
    await openLayers(page, 'Layers');
    await expect(page.locator('.oo-pdf-layer-row').filter({ hasText: /Image/ })).toHaveCount(1);
    await expect(page.getByText(/^Text:/).first()).toBeVisible();
    await expect(page.getByText(/^(?:Shape|Line)$/).first()).toBeVisible();
    // A Form XObject is named "Group" in the list since the design review of wave 3b (PDF-A16, 2026-11-05).
    await expect(page.locator('.oo-pdf-layer-row').filter({
      has: page.locator('.oo-pdf-layer-name-text', { hasText: /^Group$/ }),
    }).first()).toBeVisible();
  });
});

test.describe.serial('PDF-XChange parity corpus text edits', () => {
  test.beforeAll(() => {
    mkdirSync(OUT_DIR, { recursive: true });
  });

  test('survey-draft moves text with PDFium and no fallback', async ({ page }) => {
    const fileName = 'survey-draft';
    test.skip(!existsSync(privatePdf(fileName)), MISSING_PRIVATE_PDF);
    const prefix = '26025-PrivatdokumentB';

    await openTargetPdf(page, fileName);
    await screenshotSheet(page, `${prefix}-before.png`);
    const titleId = await sourceIdForText(page, privateText('survey-draft', 'title'));
    await dragTextBox(page, titleId, 86, 24);
    await waitForAutoApply(page, 1);
    await screenshotSheet(page, `${prefix}-auto-applied.png`);

    await exportAndAssertPdfium(page, prefix, privateText('survey-draft', 'title'), 1);
  });

  test('coloured-form edits and moves white-on-blue and blue-on-white text with PDFium and no fallback', async ({ page }) => {
    const fileName = 'coloured-form';
    test.skip(!existsSync(privatePdf(fileName)), MISSING_PRIVATE_PDF);
    const prefix = 'coloured-form';

    await openTargetPdf(page, fileName);
    await screenshotSheet(page, `${prefix}-before.png`);

    const whiteHeaderId = await sourceIdForText(page, 'Datenblatt');
    await editTextBox(page, whiteHeaderId, 'Datenplan');
    await screenshotSheet(page, `${prefix}-during-white-on-blue-edit.png`);
    await commitTextEdit(page);
    await waitForAutoApply(page, 1);
    const appliedWhiteHeaderId = await sourceIdForText(page, 'Datenplan');
    await dragTextBox(page, appliedWhiteHeaderId, 92, 0);
    await waitForAutoApply(page, 1);

    await zoomIn(page, 5);
    const blueHeadingId = await sourceIdForText(page, 'Angaben Bauherr/in');
    await dragTextBox(page, blueHeadingId, 88, 14);
    await waitForAutoApply(page, 1);
    await screenshotSheet(page, `${prefix}-during-blue-on-white-auto-applied.png`);
    const movedBlueHeadingId = await sourceIdForText(page, 'Angaben Bauherr/in');
    const headingHeight = await paintedLetterHeight(page, textBoxBySourceId(page, movedBlueHeadingId));
    expect(headingHeight).toBeGreaterThan(20);
    const movedEditor = await editTextBox(page, movedBlueHeadingId, 'Angaben Bauherr/i');
    await expectWrittenLineWhole(page, movedEditor, headingHeight);
    await screenshotSheet(page, `${prefix}-during-blue-on-white-delete-live-edit.png`);
    await movedEditor.fill('Bauherrdaten');
    await expect(movedEditor).toHaveValue('Bauherrdaten');
    const writtenHeight = await paintedLetterHeight(page, movedEditor);
    await screenshotSheet(page, `${prefix}-during-blue-on-white-edit.png`);
    await commitTextEdit(page);
    await waitForAutoApply(page, 1);
    const writtenHeadingId = await sourceIdForText(page, 'Bauherrdaten');
    await expect.poll(async () => Math.abs(await paintedLetterHeight(page, textBoxBySourceId(page, writtenHeadingId)) - writtenHeight),
      { message: `letters ${writtenHeight} px high while written` }).toBeLessThanOrEqual(1);

    await screenshotSheet(page, `${prefix}-auto-applied.png`);
    await exportAndAssertPdfium(page, prefix, ['Datenplan', 'Bauherrdaten'], 2);
  });

  test('standard-form edits and moves text with PDFium and no fallback', async ({ page }) => {
    const fileName = 'standard-form';
    test.skip(!existsSync(privatePdf(fileName)), MISSING_PRIVATE_PDF);
    const prefix = `${fileName}`;

    await openTargetPdf(page, fileName);
    await screenshotSheet(page, `${prefix}-before.png`);
    const titleId = await sourceIdForText(page, privateText('standard-form', 'title'));
    await editTextBox(page, titleId, privateText('standard-form', 'titleRetyped'));
    await screenshotSheet(page, `${prefix}-during-edit.png`);
    await commitTextEdit(page);
    await waitForAutoApply(page, 1);
    const appliedTitleId = await sourceIdForText(page, privateText('standard-form', 'titleRetyped'));
    await dragTextBox(page, appliedTitleId, 92, -42);
    await waitForAutoApply(page, 1);
    await screenshotSheet(page, `${prefix}-auto-applied.png`);

    await exportAndAssertPdfium(page, prefix, privateText('standard-form', 'titleRetyped'), 1);
  });

  test('transparent-plan moves table-cell text without blanking nearby rules', async ({ page }) => {
    const fileName = 'transparent-plan';
    test.skip(!existsSync(privatePdf(fileName)), MISSING_PRIVATE_PDF);
    const prefix = 'transparent-plan';

    await openTargetPdf(page, fileName);
    await screenshotSheet(page, `${prefix}-before.png`);
    const drawnById = await sourceIdForText(page, 'gezeichnet:');
    await dragTextBox(page, drawnById, 96, -74);
    await waitForAutoApply(page, 1);
    await expectNoSourceCover(page, drawnById);
    await screenshotSheet(page, `${prefix}-auto-applied.png`);

    await exportAndAssertPdfium(page, prefix, 'gezeichnet:', 1);
  });
});
