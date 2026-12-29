import { expect, Page, test } from '@playwright/test';
import { createHash } from 'node:crypto';
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { chooseInspectorOption, clickAndDownload, openDetails, openPdfTools, uploadPdf, selectAllObjects, clickDocTab, openLayers } from './util';

const FIXTURE_BASE64 = resolve('test/fixtures/pdf-edit-embedded-font.pdf.base64');
const NOTO_SANS_REGULAR_HASH = 'fe8c022f48d8dd29f17b744d16f9346f4357e16f7d4f7be58b000ae7c291b614';

test.afterEach(async ({ page }, info) => {
  if (info.status === info.expectedStatus || page.isClosed()) return;
  const evidence = await page.evaluate(() => ({
    session: {
      documentId: (window as any).__fernworkPdfSession?.documentId,
      revision: (window as any).__fernworkPdfSession?.revision,
      status: document.querySelector('.oo-pdf-viewport')?.getAttribute('data-pdf-session-status'),
    },
    liveError: (window as any).__fernworkLastLivePdfError,
    transitionError: (window as any).__fernworkLastLivePdfUiTransitionError,
    recovery: (window as any).__fernworkPdfRecovery,
    workerMessages: ((window as any).__fontWorkerMessages || []).slice(-5),
    editorEvents: ((window as any).__fontEditorEvents || []).slice(-12),
    transaction: (window as any).__fernworkLastLivePdfTransaction,
    toasts: [...document.querySelectorAll('.toast')].map(node => node.textContent),
  }));
  await info.attach('font-lifecycle-failure', {
    contentType: 'application/json',
    body: Buffer.from(JSON.stringify(evidence, (key, value) =>
      /bytes|dataUrl|fontData|thumbnail/i.test(key) ? undefined : value, 2)),
  });
});

async function resetAndOpen(page: Page, fixture: string) {
  await page.goto('/');
  await page.evaluate(async () => {
    localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); }
    sessionStorage.clear();
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
    await Promise.all(['oo-pdf-workbench', 'oo-pdf-engine-journal'].map(name => new Promise<void>(done => {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = () => done();
      request.onerror = () => done();
      request.onblocked = () => done();
    })));
  });
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status',
    'open',
    { timeout: 30_000 },
  );
  await selectAllObjects(page);
}

function sourceText(page: Page, text: string) {
  return page.locator(`.oo-pdf-textbox[data-source-text*="${text}"]`).first();
}

async function revision(page: Page) {
  return page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
}

async function waitForCommit(page: Page, before: number) {
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(before + 1);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
  const health = await page.evaluate(() => ({
    sessionStatus: document.querySelector('.oo-pdf-viewport')?.getAttribute('data-pdf-session-status'),
    liveError: String((window as any).__fernworkLastLivePdfError || ''),
    uiTransitionError: (window as any).__fernworkLastLivePdfUiTransitionError || null,
    recoveryBlocked: (window as any).__fernworkPdfRecovery?.editingBlocked === true,
    pausedBanner: [...document.querySelectorAll('[role="alert"], .oo-pdf-banner')]
      .some(node => /editing is paused/iu.test(node.textContent || '')),
  }));
  expect(health, JSON.stringify(health, null, 2)).toEqual({
    sessionStatus: 'open', liveError: '', uiTransitionError: null,
    recoveryBlocked: false, pausedBanner: false,
  });
}

async function ensureLayersOpen(page: Page) {
  const inspector = page.locator('.oo-pdf-inspector');
  // A selection may still be opening Properties; clicking Layers then would close it.
  if (!await inspector.waitFor({ state: 'visible', timeout: 1_500 }).then(() => true, () => false)) {
    const trigger = page.getByRole('button', { name: 'Properties', exact: true });
    await trigger.click();
    await expect(inspector).toBeVisible();
  }
  return inspector;
}

function inspectorTextControl(details: ReturnType<Page['locator']>) {
  return details.locator('textarea[aria-label="Rich text"], textarea[aria-label="Text"]').first();
}

async function prepareDetails(details: ReturnType<Page['locator']>) {
  for (let pass = 0; pass < 2; pass += 1) {
    for (const trigger of await details.locator('.oo-ui-section-toggle').all()) {
      if (await trigger.isVisible() && await trigger.getAttribute('aria-expanded') !== 'true') await trigger.click();
    }
  }
  return details;
}

async function fontOptionValue(details: ReturnType<Page['locator']>, face: RegExp) {
  const font = details.getByRole('combobox', { name: 'Font', exact: true });
  await font.click();
  const option = details.page().getByRole('listbox', { name: 'Font' })
    .locator('[role="option"][data-value^="uploaded-font:"]').filter({ hasText: face }).first();
  await expect(option).toBeAttached({ timeout: 30_000 });
  const value = await option.getAttribute('data-value');
  await details.page().keyboard.press('Escape');
  return value;
}

async function selectFontValue(details: ReturnType<Page['locator']>, value: string) {
  await details.getByRole('combobox', { name: 'Font', exact: true }).click();
  await details.page().getByRole('listbox', { name: 'Font' })
    .locator(`[role="option"][data-value="${value}"]`).click();
}

async function selectFontLabel(details: ReturnType<Page['locator']>, label: string) {
  const font = details.getByRole('combobox', { name: 'Font', exact: true });
  await font.click();
  const picker = details.page().getByRole('listbox', { name: 'Font' });
  await picker.getByRole('searchbox', { name: 'Search fonts' }).fill(label);
  await picker.getByRole('option', { name: label, exact: true }).click();
}

async function selectAllRichText(details: ReturnType<Page['locator']>) {
  const control = details.getByLabel('Rich text', { exact: true });
  await control.focus();
  await control.evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(0, node.value.length));
  await control.dispatchEvent('select');
}

async function replaceInspectorText(details: ReturnType<Page['locator']>, value: string) {
  const control = inspectorTextControl(details);
  await control.fill(value);
  await control.press('Control+Enter');
}

async function setWholeInspectorTextColor(details: ReturnType<Page['locator']>, color: string) {
  const rich = details.getByLabel('Rich text', { exact: true });
  if (await rich.count() && await rich.isVisible()) {
    await selectAllRichText(details);
    await details.getByLabel('Rich text color', { exact: true }).fill(color);
    await rich.press('Control+Enter');
    return;
  }
  await details.getByLabel('Color', { exact: true }).fill(color);
}

async function waitForActivePdfiumSession(page: Page) {
  await expect(page.locator('.oo-pdf-viewport[data-pdf-session-status="open"]'))
    .toBeVisible({ timeout: 30_000 });
}

async function detailsFor(page: Page, text: string) {
  const inspector = await ensureLayersOpen(page);
  const visibleDetails = inspector.locator('.oo-pdf-layer-details:visible');
  for (let index = 0; index < await visibleDetails.count(); index += 1) {
    const details = visibleDetails.nth(index);
    const textControl = inspectorTextControl(details);
    if (await textControl.count() && (await textControl.inputValue()).includes(text)) return prepareDetails(details);
  }
  const source = sourceText(page, text);
  if (await source.isVisible()) {
    // The REUSED GLYPHS line is ~6300 pt wide: its centre lies far past the page edge, where the page stack takes
    // the click (PC, intercepted until the 180 s timeout). Click near its visible start instead.
    const box = await source.boundingBox();
    await source.click(box && box.width > 400 ? { position: { x: 12, y: box.height / 2 } } : undefined);
  } else {
    // Every object is listed in the Layers tab; choosing a row returns to Properties.
    await openLayers(page, 'Layers');
    const matchingRow = inspector.locator('.oo-pdf-layer-row').filter({ hasText: text }).first();
    // After a reopen the list fills in with the page's inspection; a row looked for at once was not there yet.
    await expect(matchingRow).toBeVisible({ timeout: 30_000 });
    await matchingRow.click();
  }
  for (let index = 0; index < await visibleDetails.count(); index += 1) {
    const details = visibleDetails.nth(index);
    const textControl = inspectorTextControl(details);
    if (await textControl.count() && (await textControl.inputValue()).includes(text)) return prepareDetails(details);
  }
  const item = inspector.locator('.oo-pdf-layer-item.is-active');
  const row = item.locator('.oo-pdf-layer-row');
  await expect(row).toBeVisible();
  if (await row.getAttribute('aria-expanded') !== 'true') await row.click();
  const details = item.locator('.oo-pdf-layer-details');
  await expect(details).toBeVisible();
  return prepareDetails(details);
}

async function setNumeric(page: Page, text: string, label: 'X' | 'Size', value: number) {
  const details = await detailsFor(page, text);
  if (label === 'X') {
    const geometry = details.locator('.oo-pdf-geometry-section');
    await openDetails(geometry);
  }
  const input = details.getByLabel(label, { exact: true });
  await input.fill(String(value));
  await input.press('Enter');
}

async function numericValue(page: Page, text: string, label: 'X' | 'Y' | 'Width' | 'Height' | 'Size') {
  const details = await detailsFor(page, text);
  if (label === 'X') {
    const geometry = details.locator('.oo-pdf-geometry-section');
    await openDetails(geometry);
  }
  return Number(await details.getByLabel(label, { exact: true }).inputValue());
}

async function downloadPdf(page: Page, name: string) {
  // clickAndDownload saves to one shared folder by name; with --repeat-each and several workers the repeats of a
  // test overwrote each other's PDFs mid-read ("Missing 'endstream'"), so the name carries the repeat and retry.
  const info = test.info();
  return clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    `${name}-r${info.repeatEachIndex}-t${info.retry}`,
  );
}

function pdfRaster(path: string) {
  const directory = mkdtempSync(join(tmpdir(), 'fernwork-font-raster-'));
  const prefix = join(directory, 'page');
  execFileSync('pdftocairo', ['-f', '1', '-l', '1', '-png', '-singlefile', '-r', '144', path, prefix]);
  return readFileSync(`${prefix}.png`);
}

function embeddedFontHashes(path: string) {
  const directory = mkdtempSync(join(tmpdir(), 'fernwork-font-extract-'));
  execFileSync('mutool', ['extract', path], { cwd: directory, stdio: 'ignore' });
  return readdirSync(directory)
    .filter(name => /\.(?:ttf|otf|cff)$/iu.test(name))
    .map(name => createHash('sha256').update(readFileSync(join(directory, name))).digest('hex'))
    .sort();
}

function fontReport(path: string) {
  return execFileSync('pdffonts', [path], { encoding: 'utf8' });
}

async function exactDetailsFor(page: Page, rowPrefix: string, expectedText: string) {
  // Every object is listed in the Layers tab; choosing a row selects it and shows Properties.
  const inspector = await openLayers(page, 'Layers');
  const row = inspector.locator('.oo-pdf-layer-row').filter({ hasText: rowPrefix }).first();
  await expect(row).toBeVisible();
  await row.click();
  const details = inspector.locator('.oo-pdf-layer-item.is-active .oo-pdf-layer-details');
  await expect(details).toBeVisible();
  await expect(inspectorTextControl(details)).toHaveValue(expectedText);
  return prepareDetails(details);
}

function extractedOccurrenceCount(path: string, text: string) {
  const extracted = execFileSync('pdftotext', [path, '-'], { encoding: 'utf8' });
  return extracted.split(text).length - 1;
}

function targetFontProvenance(path: string, text: string) {
  return JSON.parse(execFileSync(
    process.execPath,
    ['test/helpers/inspect-target-font-provenance.mjs', path, text],
    { encoding: 'utf8' },
  )) as {
    matches: Array<{
      text: string;
      children: Array<{ text: string; fontHash: string; fontSourceHash: string }>;
      fontHashes: string[];
    }>;
  };
}

test('embedded font family undo restores exact bytes and pixels through recovery', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const fixture = testInfo.outputPath('pdf-edit-embedded-font.pdf');
  writeFileSync(fixture, Buffer.from(readFileSync(FIXTURE_BASE64, 'utf8'), 'base64'));
  await resetAndOpen(page, fixture);

  const originalText = 'EMBEDDED_FONT_ORIGINAL';
  const earlierText = 'EARLIER_EDIT_SURVIVES';
  await expect(sourceText(page, originalText)).toBeVisible({ timeout: 30_000 });
  await expect(sourceText(page, earlierText)).toBeVisible();

  const earlierX = await numericValue(page, earlierText, 'X');
  let before = await revision(page);
  await setNumeric(page, earlierText, 'X', earlierX + 18);
  await waitForCommit(page, before);
  const movedEarlierX = await numericValue(page, earlierText, 'X');
  expect(movedEarlierX).toBeCloseTo(earlierX + 18, 1);

  const baseline = await downloadPdf(page, 'embedded-font-baseline');
  const baselineRaster = pdfRaster(baseline.path);
  const baselineFontHashes = embeddedFontHashes(baseline.path);
  expect(baselineFontHashes.length).toBeGreaterThan(0);
  expect(fontReport(baseline.path)).toMatch(/DejaVuSerif\s+CID TrueType\s+Identity-H\s+yes/iu);

  // A colour-only edit must retain the source font program even before the
  // user imports that font for reuse. It must never silently substitute a
  // standard family merely because no reusable resource has been registered.
  let targetDetails = await detailsFor(page, originalText);
  before = await revision(page);
  await targetDetails.getByLabel('Color', { exact: true }).fill('#7c3aed');
  await waitForCommit(page, before);
  const recolored = await downloadPdf(page, 'embedded-font-recolored');
  expect(fontReport(recolored.path)).toMatch(/DejaVuSerif\s+CID TrueType\s+Identity-H\s+yes/iu);
  expect(embeddedFontHashes(recolored.path)).toEqual(baselineFontHashes);
  expect(pdfRaster(recolored.path).equals(baselineRaster)).toBe(false);
  before = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await waitForCommit(page, before);
  const colorRestored = await downloadPdf(page, 'embedded-font-color-restored');
  expect(embeddedFontHashes(colorRestored.path)).toEqual(baselineFontHashes);
  expect(pdfRaster(colorRestored.path).equals(baselineRaster)).toBe(true);

  before = await revision(page);
  targetDetails = await detailsFor(page, originalText);
  await chooseInspectorOption(targetDetails, 'Font', 'Courier');
  await waitForCommit(page, before);
  const substituted = await downloadPdf(page, 'embedded-font-courier');
  expect(fontReport(substituted.path)).toMatch(/Courier/iu);
  expect(extractedOccurrenceCount(substituted.path, originalText)).toBe(1);
  expect(pdfRaster(substituted.path).equals(baselineRaster)).toBe(false);

  before = await revision(page);
  await setNumeric(page, originalText, 'Size', 31);
  await waitForCommit(page, before);

  // Recover the family-forward transaction and its inverse-only snapshot
  // resource before exercising LIFO undo.
  await page.reload();
  await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(1, { timeout: 30_000 });
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status',
    'open',
    { timeout: 30_000 },
  );
  await selectAllObjects(page);
  await expect(sourceText(page, originalText)).toBeVisible({ timeout: 30_000 });

  before = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await waitForCommit(page, before);
  expect(await numericValue(page, originalText, 'Size')).not.toBeCloseTo(31, 1);

  before = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await waitForCommit(page, before);
  const restored = await downloadPdf(page, 'embedded-font-restored');
  expect(fontReport(restored.path)).toMatch(/DejaVuSerif\s+CID TrueType\s+Identity-H\s+yes/iu);
  expect(fontReport(restored.path)).not.toMatch(/Courier/iu);
  expect(extractedOccurrenceCount(restored.path, originalText)).toBe(1);
  expect(embeddedFontHashes(restored.path)).toEqual(baselineFontHashes);
  expect(pdfRaster(restored.path).equals(baselineRaster)).toBe(true);
  expect(await numericValue(page, earlierText, 'X')).toBeCloseTo(movedEarlierX, 1);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();

  // Redo applies the ordinary family-forward command; undo restores the same
  // exact snapshot again.
  before = await revision(page);
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await waitForCommit(page, before);
  expect(fontReport((await downloadPdf(page, 'embedded-font-redone')).path)).toMatch(/Courier/iu);
  before = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await waitForCommit(page, before);

  await page.reload();
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status',
    'open',
    { timeout: 30_000 },
  );
  const recoveredRestore = await downloadPdf(page, 'embedded-font-restored-after-recovery');
  expect(embeddedFontHashes(recoveredRestore.path)).toEqual(baselineFontHashes);
  expect(pdfRaster(recoveredRestore.path).equals(baselineRaster)).toBe(true);
});

test('imports an embedded PDF font and reuses it with new glyphs on another native run', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    (window as any).__fontWorkerMessages = [];
    window.Worker = class DiagnosticWorker extends NativeWorker {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        this.addEventListener('error', event => {
          (window as any).__fontWorkerMessages.push({
            workerError: event.message,
            filename: event.filename,
            lineno: event.lineno,
            colno: event.colno,
          });
        });
        this.addEventListener('messageerror', () => {
          (window as any).__fontWorkerMessages.push({ workerMessageError: true });
        });
        this.addEventListener('message', event => {
          const data = event.data;
          if (data?.error || data?.result?.effects?.some?.((effect: any) => effect.afterBindingError)) {
            (window as any).__fontWorkerMessages.push(data);
          }
        });
      }
    } as typeof Worker;
  });
  const fixture = testInfo.outputPath('pdf-imported-font-reuse.pdf');
  writeFileSync(fixture, Buffer.from(readFileSync(FIXTURE_BASE64, 'utf8'), 'base64'));
  await resetAndOpen(page, fixture);
  const source = 'EMBEDDED_FONT_ORIGINAL';
  const target = 'EARLIER_EDIT_SURVIVES';
  const sourceDetails = await detailsFor(page, source);
  await expect(sourceDetails.getByRole('checkbox', { name: 'Bold', exact: true })).toBeDisabled();
  await expect(sourceDetails.getByRole('checkbox', { name: 'Italic', exact: true })).toBeDisabled();
  await sourceDetails.getByRole('button', { name: 'Import embedded PDF font for reuse', exact: true }).click();
  await expect.poll(async () => ({
    errors: await page.locator('.toast-error').allTextContents(),
    importedValue: await fontOptionValue(sourceDetails, /DejaVuSerif/i),
  }), { timeout: 30_000 }).toMatchObject({ errors: [], importedValue: expect.stringMatching(/^uploaded-font:/u) });
  const importedValue = await fontOptionValue(sourceDetails, /DejaVuSerif/i);
  expect(importedValue).toMatch(/^uploaded-font:/);
  const targetDetails = await detailsFor(page, target);
  const reusedText = `REUSED GLYPHS ${'A'.repeat(700)} Ω Ж 编 नमस्ते`;
  const targetFontBefore = await targetDetails.getByRole('combobox', { name: 'Font', exact: true }).getAttribute('data-value');
  expect(targetFontBefore).not.toBe(importedValue);
  let before = await revision(page);
  await targetDetails.getByRole('textbox', { name: 'Text', exact: true }).fill(source);
  await targetDetails.getByRole('textbox', { name: 'Text', exact: true }).press('Control+Enter');
  await waitForCommit(page, before);
  const supportedTargetDetails = page.locator('.oo-pdf-inspector .oo-pdf-layer-item.is-active .oo-pdf-layer-details');
  before = await revision(page);
  await selectFontValue(supportedTargetDetails, importedValue!);
  await waitForCommit(page, before);
  const importedHash = importedValue!.slice('uploaded-font:'.length);
  expect(importedHash).toMatch(/^[a-f0-9]{64}$/u);
  const supportedExport = await downloadPdf(page, 'imported-font-supported-target-provenance');
  const supportedTarget = targetFontProvenance(supportedExport.path, source);
  expect(supportedTarget.matches).toHaveLength(1);
  expect(supportedTarget.matches[0].fontHashes).toEqual([importedHash]);
  expect(supportedTarget.matches[0].children
    .filter(child => child.text.trim().length > 0)
    .every(child => child.fontHash === importedHash)).toBe(true);
  const fontSelectionState = await page.evaluate(() => ({
    sessionStatus: document.querySelector('.oo-pdf-viewport')?.getAttribute('data-pdf-session-status'),
    recovery: (window as any).__fernworkPdfRecovery,
    uiTransitionError: (window as any).__fernworkLastLivePdfUiTransitionError,
    liveError: (window as any).__fernworkLastLivePdfError,
    transaction: (window as any).__fernworkLastLivePdfTransaction,
    workerMessages: (window as any).__fontWorkerMessages,
  }));
  expect(fontSelectionState.sessionStatus, JSON.stringify(fontSelectionState, null, 2)).toBe('open');
  const refreshedTargetDetails = page.locator('.oo-pdf-inspector .oo-pdf-layer-item.is-active .oo-pdf-layer-details');
  await expect(refreshedTargetDetails).toBeVisible();
  await page.evaluate(() => {
    const events: any[] = [];
    (window as any).__fontEditorEvents = events;
    const record = (event: Event) => {
      const target = event.target as HTMLTextAreaElement | null;
      if (!['Text', 'Rich text'].includes(target?.getAttribute?.('aria-label') || '')) return;
      events.push({
        type: event.type,
        valueLength: String(target?.value || '').length,
        connected: target?.isConnected === true,
        time: Math.round(performance.now()),
      });
      if (events.length > 40) events.shift();
    };
    for (const type of ['focus', 'blur', 'input', 'change', 'keydown']) {
      document.addEventListener(type, record, true);
    }
  });
  before = await revision(page);
  const targetTextControl = inspectorTextControl(refreshedTargetDetails);
  await expect(targetTextControl).toBeVisible();
  await replaceInspectorText(refreshedTargetDetails, reusedText);
  await expect(targetTextControl).toHaveValue(reusedText);
  try {
    await waitForCommit(page, before);
  } catch (error) {
    const diagnostic = await page.evaluate(() => ({
      events: (window as any).__fontEditorEvents,
      workerMessages: (window as any).__fontWorkerMessages,
      liveError: (window as any).__fernworkLastLivePdfError,
      uiTransitionError: (window as any).__fernworkLastLivePdfUiTransitionError,
      recovery: (window as any).__fernworkPdfRecovery,
      session: (window as any).__fernworkPdfSession,
      toasts: [...document.querySelectorAll('.toast')].map(node => node.textContent || ''),
    }));
    throw new Error(`Text editor commit diagnostic: ${JSON.stringify(diagnostic)}`, { cause: error });
  }
  const fallbackEffect = await page.evaluate(() => {
    const transactions = (window as any).__fernworkPdfSession?.transactionLog || [];
    return transactions.at(-1)?.effects?.find((effect: any) => effect.fontFallbacks?.length) || null;
  });
  // The target is a verified rich frame here (Properties shows "Rich text"), so the commit goes through the styled
  // shaper: fallbacks are named by the font program's own family (name ID 1, "Noto Sans SC"), not by the plain
  // path's resource label "Noto Sans SC Regular". Every glyph must still be drawn: no missing-glyph marker.
  expect(fallbackEffect?.fontFallbacks).toEqual(expect.arrayContaining(['Noto Sans SC']));
  expect(fallbackEffect?.fontWarning || '').not.toMatch(/unavailable|missing-glyph/iu);
  await expect(page.locator('.toast-warning').filter({ hasText: 'Noto Sans SC' }).last())
    .toContainText(/Fallback font embedded .*Noto Sans SC/i);
  const complexBaseline = await downloadPdf(page, 'imported-font-complex-baseline');
  const complexBaselineRaster = pdfRaster(complexBaseline.path);
  const complexBaselineHashes = embeddedFontHashes(complexBaseline.path);
  const complexDetails = await detailsFor(page, 'REUSED GLYPHS');
  const frameBeforeColor = await Promise.all(
    (['X', 'Y', 'Width', 'Height'] as const).map(label => numericValue(page, 'REUSED GLYPHS', label)),
  );
  before = await revision(page);
  await setWholeInspectorTextColor(complexDetails, '#2563eb');
  await waitForCommit(page, before);
  const frameAfterColor = await Promise.all(
    (['X', 'Y', 'Width', 'Height'] as const).map(label => numericValue(page, 'REUSED GLYPHS', label)),
  );
  frameAfterColor.forEach((value, index) => expect(value).toBeCloseTo(frameBeforeColor[index], 1));
  const complexColored = await downloadPdf(page, 'imported-font-complex-colored');
  expect(embeddedFontHashes(complexColored.path)).toEqual(complexBaselineHashes);
  expect(pdfRaster(complexColored.path).equals(complexBaselineRaster)).toBe(false);
  before = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await waitForCommit(page, before);
  const frameAfterUndo = await Promise.all(
    (['X', 'Y', 'Width', 'Height'] as const).map(label => numericValue(page, 'REUSED GLYPHS', label)),
  );
  frameAfterUndo.forEach((value, index) => expect(value).toBeCloseTo(frameBeforeColor[index], 1));
  const complexColorRestored = await downloadPdf(page, 'imported-font-complex-color-restored');
  expect(embeddedFontHashes(complexColorRestored.path)).toEqual(complexBaselineHashes);
  expect(pdfRaster(complexColorRestored.path).equals(complexBaselineRaster)).toBe(true);
  const exported = await downloadPdf(page, 'imported-font-reused');
  expect(fontReport(exported.path)).toMatch(/DejaVuSerif/iu);
  expect(fontReport(exported.path)).toMatch(/NotoSansSC/iu);
  // The styled shaper takes the first fallback that covers a grapheme. The bundled Noto Sans carries Devanagari
  // with its deva/dev2 shaping tables, so "नमस्ते" is drawn with Noto Sans, not Noto Sans Devanagari.
  // (The 700-A line runs past the page edge, so pdftotext, which reads inside the crop box, cannot see these
  // glyphs; the text after reopen is checked below.)
  expect(fontReport(exported.path)).toMatch(/\+NotoSans\b/u);
  await uploadPdf(page, exported.path);
  await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
  await waitForActivePdfiumSession(page);
  await selectAllObjects(page);
  const reopenedDetails = await detailsFor(page, 'REUSED GLYPHS');
  before = await revision(page);
  await replaceInspectorText(reopenedDetails, 'EDITED AFTER REOPEN Ω Ж 编 नमस्ते');
  await waitForCommit(page, before);
  const reexported = await downloadPdf(page, 'imported-font-reused-after-reopen');
  expect(fontReport(reexported.path)).toMatch(/DejaVuSerif/iu);
  expect(execFileSync('pdftotext', [reexported.path, '-'], { encoding: 'utf8' }).replace(/\s+/gu, ''))
    .toContain('EDITEDAFTERREOPENΩЖ编नमस्ते');
});

test('an empty imported-font frame survives export and can be refilled after fresh reopen', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    (window as any).__emptyFontWorkerMessages = [];
    (window as any).__emptyFontWorkerRequests = [];
    (window as any).__emptyFontAfterBindingErrors = [];
    window.Worker = class DiagnosticWorker extends NativeWorker {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        const isPdfium = String(url).includes('pdfium-worker.js');
        const post = this.postMessage.bind(this);
        this.postMessage = ((message: any, transfer?: any) => {
          if (isPdfium && message?.protocolVersion === 1 && message.type !== 'render') {
            (window as any).__emptyFontWorkerRequests.push(message);
          }
          return transfer === undefined ? post(message) : post(message, transfer);
        }) as typeof this.postMessage;
        this.addEventListener('message', event => {
          if (isPdfium && event.data?.protocolVersion === 1) {
            if (event.data.type === 'openSession' && event.data.ok) {
              (window as any).__emptyFontWorker = this;
              (window as any).__emptyFontSession = {
                sessionId: event.data.sessionId,
                revision: event.data.revision,
              };
            }
            const effectErrors = Array.isArray(event.data?.result?.effects)
              ? event.data.result.effects
                  .filter((effect: any) => effect?.afterBindingError)
                  .map((effect: any) => ({
                    stableId: effect?.stableId,
                    error: effect.afterBindingError,
                  }))
              : [];
            if (effectErrors.length > 0) {
              (window as any).__emptyFontAfterBindingErrors.push(...effectErrors);
            }
            if (event.data.type !== 'render') (window as any).__emptyFontWorkerMessages.push(event.data);
          }
        });
      }
    } as typeof Worker;
  });
  const fixture = testInfo.outputPath('pdf-imported-font-empty-frame.pdf');
  writeFileSync(fixture, Buffer.from(readFileSync(FIXTURE_BASE64, 'utf8'), 'base64'));
  await resetAndOpen(page, fixture);
  const sourceDetails = await detailsFor(page, 'EMBEDDED_FONT_ORIGINAL');
  const originalSubsetDisclosure = await sourceDetails.getByRole('button', {
    name: 'Import embedded PDF font for reuse', exact: true,
  }).getAttribute('title');
  await sourceDetails.getByRole('button', {
    name: 'Import embedded PDF font for reuse', exact: true,
  }).click();
  const importedValue = await fontOptionValue(sourceDetails, /DejaVuSerif/i);
  expect(importedValue).toMatch(/^uploaded-font:/);

  let details = await detailsFor(page, 'EARLIER_EDIT_SURVIVES');
  let before = await revision(page);
  await selectFontValue(details, importedValue!);
  await waitForCommit(page, before);
  details = page.locator('.oo-pdf-inspector .oo-pdf-layer-item.is-active .oo-pdf-layer-details');
  await page.evaluate(() => {
    const host = window as any;
    const ids = new WeakMap<EventTarget, number>();
    let nextId = 1;
    const idFor = (target: EventTarget | null) => {
      if (!target) return null;
      if (!ids.has(target)) ids.set(target, nextId++);
      return ids.get(target);
    };
    host.__emptyFontTextFieldEvents = [];
    host.__fernworkTextCommitLifecycle = [];
    const record = (event: Event) => {
      const target = event.target as HTMLTextAreaElement | null;
      if (!target?.matches?.('.oo-pdf-layer-details textarea[aria-label="Text"]')) return;
      const keyboard = event as KeyboardEvent;
      host.__emptyFontTextFieldEvents.push({
        type: event.type,
        nodeId: idFor(target),
        connected: target.isConnected,
        valueLength: target.value.length,
        key: keyboard.key || '',
        ctrlKey: keyboard.ctrlKey === true,
        activeNodeId: idFor(document.activeElement),
        layerKey: target.closest('.oo-pdf-layer-item')?.getAttribute('data-layer-key') || '',
        time: Math.round(performance.now() * 10) / 10,
      });
    };
    for (const type of ['focusin', 'focus', 'input', 'change', 'keydown', 'blur', 'focusout']) {
      document.addEventListener(type, record, true);
    }
    host.__emptyFontTextFieldObserver = new MutationObserver(records => {
      for (const record of records) {
        for (const removed of record.removedNodes) {
          if (!(removed instanceof Element)) continue;
          const textareas = removed.matches?.('textarea[aria-label="Text"]')
            ? [removed]
            : [...removed.querySelectorAll?.('textarea[aria-label="Text"]') || []];
          for (const textarea of textareas) {
            host.__emptyFontTextFieldEvents.push({
              type: 'removed',
              nodeId: idFor(textarea),
              connected: textarea.isConnected,
              valueLength: (textarea as HTMLTextAreaElement).value.length,
              layerKey: textarea.closest('.oo-pdf-layer-item')?.getAttribute('data-layer-key') || '',
              time: Math.round(performance.now() * 10) / 10,
            });
          }
        }
      }
    });
    host.__emptyFontTextFieldObserver.observe(document.body, { childList: true, subtree: true });
  });
  before = await revision(page);
  await replaceInspectorText(details, '');
  try {
    await waitForCommit(page, before);
  } catch (error) {
    const diagnostic = await page.evaluate(async () => {
      const worker = (window as any).__emptyFontWorker as Worker;
      const requests = (window as any).__emptyFontWorkerRequests as any[];
      const messages = (window as any).__emptyFontWorkerMessages as any[];
      const afterBindingErrors = (window as any).__emptyFontAfterBindingErrors as any[];
      const opened = (window as any).__emptyFontSession;
      const latest = [...messages].reverse().find(message =>
        message?.sessionId === opened?.sessionId && Number.isInteger(message?.revision));
      const requestId = `empty-inspect-${Date.now()}`;
      const response = await new Promise<any>((resolve, reject) => {
        const timeout = window.setTimeout(() => reject(new Error('empty inspect timeout')), 10_000);
        const listener = (event: MessageEvent) => {
          if (event.data?.requestId !== requestId) return;
          window.clearTimeout(timeout);
          worker.removeEventListener('message', listener);
          resolve(event.data);
        };
        worker.addEventListener('message', listener);
        worker.postMessage({
          protocolVersion: 1,
          requestId,
          type: 'inspectPage',
          sessionId: opened?.sessionId,
          revision: latest?.revision ?? opened?.revision,
          transactionId: null,
          payload: { pageIndex: 0 },
        });
      });
      const inspectedObjects = Array.isArray(response?.result?.objects)
        ? response.result.objects.map((object: any) => ({
            objectId: object?.objectId,
            stableId: object?.stableId,
            typeName: object?.typeName,
            nativeTypeName: object?.nativeTypeName,
            textFrame: object?.textFrame === true,
            complexText: object?.complexText === true,
            complexTextCandidate: object?.complexTextCandidate != null,
            fontFamilies: Array.isArray(object?.fontFamilies) ? object.fontFamilies : [],
            fontResourceHashes: Array.isArray(object?.fontResourceHashes)
              ? object.fontResourceHashes
              : [],
            frameResourceId: object?.frameResourceId || '',
            textFrameValidation: object?.textFrameValidation,
            bounds: object?.bounds,
            matrix: object?.matrix,
          }))
        : [];
      return {
        textFieldEvents: (window as any).__emptyFontTextFieldEvents || [],
        textCommitLifecycle: (window as any).__fernworkTextCommitLifecycle || [],
        inspection: {
          ok: response?.ok,
          error: response?.error,
          sessionId: response?.sessionId,
          revision: response?.revision,
          pageEpoch: response?.result?.pageEpoch,
          objectCount: response?.result?.objectCount,
          objects: inspectedObjects,
        },
        afterBindingErrors,
        recentMessages: messages.slice(-8).map(message => ({
          type: message?.type,
          ok: message?.ok,
          error: message?.error,
          sessionId: message?.sessionId,
          revision: message?.revision,
          requestId: message?.requestId,
          committedRevision: message?.result?.committedRevision,
          effects: Array.isArray(message?.result?.effects)
            ? message.result.effects.map((effect: any) => ({
                stableId: effect?.stableId,
                action: effect?.action,
                typeName: effect?.typeName,
                afterBindingError: effect?.afterBindingError,
              }))
            : [],
        })),
        recentRequests: requests.slice(-8).map(request => ({
          type: request?.type,
          sessionId: request?.sessionId,
          revision: request?.revision,
          requestId: request?.requestId,
        })),
        inspector: {
          text: (document.querySelector(
            '.oo-pdf-inspector .oo-pdf-layer-item.is-active textarea',
          ) as HTMLTextAreaElement | null)?.value,
          fontValue: (document.querySelector('.oo-pdf-inspector .oo-pdf-layer-item.is-active select[aria-label="Font"]') as HTMLSelectElement | null)?.value,
          fontOptions: Array.from(document.querySelectorAll(
            '.oo-pdf-inspector .oo-pdf-layer-item.is-active select[aria-label="Font"] option',
          )).map(option => ({
            value: (option as HTMLOptionElement).value,
            text: option.textContent,
          })),
        },
      };
    });
    console.error('empty-font-worker-diagnostic', JSON.stringify(diagnostic, null, 2));
    throw error;
  }
  const empty = await downloadPdf(page, 'imported-font-empty-frame');

  await uploadPdf(page, empty.path);
  await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
  await waitForActivePdfiumSession(page);
  await selectAllObjects(page);
  await ensureLayersOpen(page);
  await page.getByRole('button', { name: 'PDF text: empty text', exact: true }).click();
  const reopened = page.locator('.oo-pdf-inspector .oo-pdf-layer-item.is-active .oo-pdf-layer-details');
  await expect(inspectorTextControl(reopened)).toHaveValue('');
  before = await revision(page);
  await replaceInspectorText(reopened, 'REFILLED CUSTOM FONT Ω');
  try {
    await waitForCommit(page, before);
  } catch (error) {
    const diagnostic = await page.evaluate(async () => {
      const worker = (window as any).__emptyFontWorker as Worker;
      const opened = (window as any).__emptyFontSession;
      const messages = (window as any).__emptyFontWorkerMessages || [];
      const latest = [...messages].reverse().find((message: any) =>
        message?.sessionId === opened?.sessionId && Number.isInteger(message?.revision));
      const requestId = `empty-refill-inspect-${Date.now()}`;
      const inspection = await new Promise<any>(resolve => {
        const timeout = window.setTimeout(() => resolve({ timeout: true }), 10_000);
        const listener = (event: MessageEvent) => {
          if (event.data?.requestId !== requestId) return;
          window.clearTimeout(timeout);
          worker.removeEventListener('message', listener);
          resolve(event.data);
        };
        worker.addEventListener('message', listener);
        worker.postMessage({
          protocolVersion: 1,
          requestId,
          type: 'inspectPage',
          sessionId: opened?.sessionId,
          revision: latest?.revision ?? opened?.revision,
          transactionId: null,
          payload: { pageIndex: 0 },
        });
      });
      return {
      selected: [...document.querySelectorAll('.oo-pdf-layer-item.is-active')].map(node => ({
        text: (node.querySelector('[aria-label="Text"]') as HTMLTextAreaElement | null)?.value,
        font: (node.querySelector('[aria-label="Font"]') as HTMLSelectElement | null)?.value,
        options: [...node.querySelectorAll('[aria-label="Font"] option')].map(option => ({
          value: (option as HTMLOptionElement).value,
          text: option.textContent,
        })),
      })),
      afterBindingErrors: (window as any).__emptyFontAfterBindingErrors,
      inspection: {
        ok: inspection?.ok,
        error: inspection?.error,
        revision: inspection?.revision,
        objects: (inspection?.result?.objects || []).map((object: any) => ({
          stableId: object?.stableId,
          typeName: object?.typeName,
          nativeTypeName: object?.nativeTypeName,
          textFrame: object?.textFrame === true,
          complexText: object?.complexText === true,
          complexTextCandidate: object?.complexTextCandidate != null,
          fontFamilies: object?.fontFamilies || [],
          fontResourceHashes: object?.fontResourceHashes || [],
          frameResourceId: object?.frameResourceId || '',
          textFrameValidation: object?.textFrameValidation,
        })),
      },
      messages: messages.slice(-12).map((message: any) => ({
        type: message?.type, ok: message?.ok, error: message?.error,
        revision: message?.revision, requestId: message?.requestId,
        committedRevision: message?.result?.committedRevision,
        effects: Array.isArray(message?.result?.effects)
          ? message.result.effects.map((effect: any) => ({
              stableId: effect?.stableId,
              action: effect?.action,
              typeName: effect?.typeName,
              afterBindingError: effect?.afterBindingError,
            }))
          : [],
      })),
      requests: ((window as any).__emptyFontWorkerRequests || []).slice(-12).map((request: any) => ({
        type: request?.type, revision: request?.revision, requestId: request?.requestId,
        commands: (request?.payload?.commands || []).map((command: any) => ({
          type: command?.type,
          targetId: command?.targetId,
          textFrame: command?.payload?.textFrame === true,
          complexText: command?.payload?.complexText === true,
          semanticText: command?.payload?.semanticText === true,
          fontFamilies: command?.payload?.fontFamilies || [],
          fontResourceHashes: command?.payload?.fontResourceHashes || [],
          frameResourceId: command?.payload?.frameResourceId || '',
        })),
      })),
      liveError: (window as any).__fernworkLastLivePdfError,
      uiTransitionError: (window as any).__fernworkLastLivePdfUiTransitionError,
      recovery: (window as any).__fernworkPdfRecovery,
      toasts: [...document.querySelectorAll('.toast')].map(node => node.textContent || ''),
      };
    });
    throw new Error(`Empty-frame refill diagnostic: ${JSON.stringify(diagnostic)}`, { cause: error });
  }
  const refilled = await downloadPdf(page, 'imported-font-empty-frame-refilled');
  expect(fontReport(refilled.path)).toMatch(/DejaVuSerif/iu);
  const refilledProvenance = targetFontProvenance(refilled.path, 'REFILLED CUSTOM FONT Ω');
  expect(refilledProvenance.matches).toHaveLength(1);
  const importedHash = importedValue!.slice('uploaded-font:'.length);
  const mappedSubsetScalars = new Set('EMBDFONT RIGALSU V'.replace(/\s/gu, ''));
  const visibleChildren = refilledProvenance.matches[0].children
    .filter(child => child.text.trim().length > 0);
  // The bundled Noto Sans fallback is embedded as a subset of that exact program.
  expect(new Set(visibleChildren.map(child => child.fontSourceHash)))
    .toEqual(new Set([importedHash, NOTO_SANS_REGULAR_HASH]));
  expect(visibleChildren.every(child => [...child.text.trim()].every(scalar =>
    child.fontSourceHash === (mappedSubsetScalars.has(scalar) ? importedHash : NOTO_SANS_REGULAR_HASH),
  ))).toBe(true);
  expect(execFileSync('pdftotext', [refilled.path, '-'], { encoding: 'utf8' }).replace(/\s+/gu, ''))
    .toContain('REFILLEDCUSTOMFONTΩ');
  before = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await waitForCommit(page, before);
  const undone = await downloadPdf(page, 'imported-font-empty-frame-refill-undone');
  expect(execFileSync('pdftotext', [undone.path, '-'], { encoding: 'utf8' }))
    .not.toContain('REFILLED CUSTOM FONT Ω');
  before = await revision(page);
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await waitForCommit(page, before);
  const redone = await downloadPdf(page, 'imported-font-empty-frame-refill-redone');
  expect(execFileSync('pdftotext', [redone.path, '-'], { encoding: 'utf8' }).replace(/\s+/gu, ''))
    .toContain('REFILLEDCUSTOMFONTΩ');
  await uploadPdf(page, redone.path);
  await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
  await waitForActivePdfiumSession(page);
  await ensureLayersOpen(page);
  const freshRedoneDetails = await exactDetailsFor(
    page, 'REFILLED CUSTOM FONT', 'REFILLED CUSTOM FONT Ω',
  );
  const actualRenderedFontNotice = await freshRedoneDetails.locator('.oo-pdf-mini-stat').filter({
    hasText: /Actual rendered font:/iu,
  }).textContent();
  await freshRedoneDetails.getByRole('button', {
    name: 'Import embedded frame font for reuse', exact: true,
  }).click();
  const freshRichFont = freshRedoneDetails.getByRole('combobox', { name: 'Font', exact: true });
  const freshRichText = freshRedoneDetails.getByLabel('Rich text', { exact: true });
  await freshRichText.focus();
  await freshRichText.press('Control+Home');
  await freshRichText.press('Shift+Control+End');
  await expect.poll(() => freshRichText.evaluate((node: HTMLTextAreaElement) =>
    [node.selectionStart, node.selectionEnd])).toEqual([0, 'REFILLED CUSTOM FONT Ω'.length]);
  before = await revision(page);
  await selectFontLabel(freshRedoneDetails, 'DejaVu Serif');
  await expect(freshRichFont).toHaveAttribute('data-value', 'DejaVu Serif');
  await expect.poll(() => freshRichText.evaluate((node: HTMLTextAreaElement) =>
    [node.selectionStart, node.selectionEnd])).toEqual([0, 'REFILLED CUSTOM FONT Ω'.length]);
  await freshRichText.press('Control+Enter');
  await waitForCommit(page, before);
  const reused = await downloadPdf(page, 'imported-font-empty-frame-fresh-reused');
  const reusedProvenance = targetFontProvenance(reused.path, 'REFILLED CUSTOM FONT Ω');
  expect(reusedProvenance.matches).toHaveLength(1);
  const reusedChildren = reusedProvenance.matches[0].children.filter(child => child.text.trim().length > 0);
  expect(new Set(reusedChildren.map(child => child.fontSourceHash)))
    .toEqual(new Set([importedHash, NOTO_SANS_REGULAR_HASH]));
  expect(reusedChildren.every(child => [...child.text.trim()].every(scalar =>
    child.fontSourceHash === (mappedSubsetScalars.has(scalar) ? importedHash : NOTO_SANS_REGULAR_HASH),
  ))).toBe(true);
  expect(originalSubsetDisclosure).toMatch(/cannot be reused for arbitrary new characters/iu);
  expect(actualRenderedFontNotice).toMatch(
    /Actual rendered font:\s*DejaVu Serif 400 normal,\s*Noto Sans 400 normal\./iu,
  );
});

test('an imported complex frame keeps its exact face and anchor through color and undo', async ({ page }, testInfo) => {
  test.setTimeout(150_000);
  const fixture = testInfo.outputPath('pdf-imported-font-complex-color.pdf');
  writeFileSync(fixture, Buffer.from(readFileSync(FIXTURE_BASE64, 'utf8'), 'base64'));
  await resetAndOpen(page, fixture);
  const source = 'EMBEDDED_FONT_ORIGINAL';
  const sourceDetails = await detailsFor(page, source);
  await sourceDetails.getByRole('button', {
    name: 'Import embedded PDF font for reuse', exact: true,
  }).click();
  const importedValue = await fontOptionValue(sourceDetails, /DejaVuSerif/i);
  expect(importedValue).toMatch(/^uploaded-font:/);
  const importedHash = importedValue!.slice('uploaded-font:'.length);

  let details = await detailsFor(page, 'EARLIER_EDIT_SURVIVES');
  let before = await revision(page);
  await details.getByRole('textbox', { name: 'Text', exact: true }).fill(source);
  await details.getByRole('textbox', { name: 'Text', exact: true }).press('Control+Enter');
  await waitForCommit(page, before);
  details = await detailsFor(page, source);
  before = await revision(page);
  await selectFontValue(details, importedValue!);
  await waitForCommit(page, before);

  const frameBefore = await Promise.all(
    (['X', 'Y', 'Width', 'Height'] as const).map(label => numericValue(page, source, label)),
  );
  const baseline = await downloadPdf(page, 'imported-complex-color-baseline');
  const baselineRaster = pdfRaster(baseline.path);
  const baselineTarget = targetFontProvenance(baseline.path, source);
  expect(baselineTarget.matches).toHaveLength(1);
  expect(baselineTarget.matches[0].fontHashes).toEqual([importedHash]);

  details = await detailsFor(page, source);
  before = await revision(page);
  await setWholeInspectorTextColor(details, '#2563eb');
  await waitForCommit(page, before);
  const frameColored = await Promise.all(
    (['X', 'Y', 'Width', 'Height'] as const).map(label => numericValue(page, source, label)),
  );
  frameColored.forEach((value, index) => expect(value).toBeCloseTo(frameBefore[index], 1));
  const colored = await downloadPdf(page, 'imported-complex-colored');
  expect(targetFontProvenance(colored.path, source).matches[0].fontHashes).toEqual([importedHash]);
  expect(pdfRaster(colored.path).equals(baselineRaster)).toBe(false);

  before = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await waitForCommit(page, before);
  const frameRestored = await Promise.all(
    (['X', 'Y', 'Width', 'Height'] as const).map(label => numericValue(page, source, label)),
  );
  frameRestored.forEach((value, index) => expect(value).toBeCloseTo(frameBefore[index], 1));
  const restored = await downloadPdf(page, 'imported-complex-color-restored');
  expect(targetFontProvenance(restored.path, source).matches[0].fontHashes).toEqual([importedHash]);
  expect(pdfRaster(restored.path).equals(baselineRaster)).toBe(true);
});
