import { privateAlias } from '../support/private-docs.mjs';
import { test, expect, type Page } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { ARTIFACTS, clickAndDownload, extractPdfText, openPdfTools, uploadPdf, validatePdfWithExternalReaders, selectAllObjects, MISSING_PRIVATE_PDF } from './util';

const CORPUS_PDFS = (process.env.TRUE_EDIT_CORPUS_PDFS || '')
  .split(';;')
  .map(part => part.trim())
  .filter(Boolean);

const PrivatdokumentB = CORPUS_PDFS.find(pdfPath =>
  basename(pdfPath) === 'survey-draft') || '';

function replacementFromExistingGlyphs(sourceText: string) {
  const characters = Array.from(sourceText);
  const replacement = [...characters].reverse().join('');
  if (replacement !== sourceText) return replacement;
  const reusableGlyph = characters.find(character => /\S/u.test(character));
  if (!reusableGlyph) throw new Error('Corpus source text has no reusable non-whitespace glyph.');
  return `${sourceText}${reusableGlyph}`;
}

async function settledDocument(page: Page) {
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status', 'open', { timeout: 30_000 },
  );
  await expect(page.locator('.oo-pdf-shell')).toHaveAttribute('aria-busy', 'false');
  await expect(page.getByText('Opening the PDF safely', { exact: true })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Save PDF', exact: true })).toBeEnabled();
  await page.evaluate(() => new Promise<void>(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

test.describe('True edit local corpus', () => {
  test.skip(!CORPUS_PDFS.length, 'Set TRUE_EDIT_CORPUS_PDFS with ;; separated absolute PDF paths.');

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      try {
        localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); }
        localStorage.setItem('oo-cookie-dismissed-v1', '1');
      } catch {}
      try { sessionStorage.clear(); } catch {}
      const originalPostMessage = Worker.prototype.postMessage;
      const observedWorkers = new WeakSet<Worker>();
      const applyRequests = new Map<string, any>();
      Worker.prototype.postMessage = function(message: any, ...args: any[]) {
        if (!observedWorkers.has(this)) {
          observedWorkers.add(this);
          this.addEventListener('message', event => {
            const response = event.data;
            const request = applyRequests.get(response?.requestId);
            if (!request) return;
            applyRequests.delete(response.requestId);
            if (response?.ok === false) {
              const target = window as any;
              target.__trueEditFailedResponses = [...(target.__trueEditFailedResponses || []), {
                request,
                error: response.error,
              }].slice(-4);
            }
          });
        }
        if (message?.type === 'applyTransaction') {
          applyRequests.set(message.requestId, JSON.parse(JSON.stringify(message, (key, value) =>
            /bytes|dataUrl|sourceBytes|thumbnail|fontData/i.test(key) ? undefined : value)));
        }
        return (originalPostMessage as any).call(this, message, ...args);
      };
    });
  });

  for (const [index, pdfPath] of CORPUS_PDFS.entries()) {
    test(`exports a PDFium text object edit for ${privateAlias(basename(pdfPath), index)}`, async ({ page }, testInfo) => {
      test.skip(!existsSync(pdfPath), MISSING_PRIVATE_PDF);

      await openPdfTools(page, 'document');
      await uploadPdf(page, pdfPath);
      await settledDocument(page);

      await selectAllObjects(page);
      await expect
        .poll(
          () => page.locator('.oo-pdf-textbox').count(),
          { timeout: 30_000 },
        )
        .toBeGreaterThan(0);

      const safeName = basename(pdfPath).replace(/[^a-z0-9_.-]+/gi, '-');
      const artifactDir = join(ARTIFACTS, 'true-edit-corpus');
      mkdirSync(artifactDir, { recursive: true });
      const selectedTextbox = page.locator('.oo-pdf-textbox').first();
      await selectedTextbox.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: join(artifactDir, `${safeName}-before.png`),
      });

      const initialTextboxEvidence = await selectedTextbox.evaluate(node => {
        const dataset = { ...(node as HTMLElement).dataset };
        const sourceId = String(dataset.sourceId || '');
        const nativeNode = sourceId
          ? document.querySelector(`.oo-pdf-native-object[data-source-id="${CSS.escape(sourceId)}"]`)
          : null;
        return {
          ariaLabel: node.getAttribute('aria-label'),
          text: node.textContent,
          dataset,
          matchingNativeObject: nativeNode ? {
            ariaLabel: nativeNode.getAttribute('aria-label'),
            dataset: { ...(nativeNode as HTMLElement).dataset },
          } : null,
        };
      });
      const revisionBefore = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
      await selectedTextbox.dblclick();
      const editor = page.locator('.oo-pdf-textbox textarea').first();
      const sourceText = (await editor.inputValue()).replace(/\s+/g, ' ').trim();
      expect(sourceText).not.toBe('');
      const replacementText = replacementFromExistingGlyphs(sourceText);
      expect(replacementText).not.toBe(sourceText);
      await editor.fill(replacementText);
      await editor.press('Control+Enter');
      await expect.poll(() => page.evaluate((baseline) =>
        Number((window as any).__fernworkPdfSession?.revision || 0) > baseline ||
        ((window as any).__trueEditFailedResponses || []).length > 0, revisionBefore),
      { timeout: 30_000 }).toBe(true);
      const commitEvidence = await page.evaluate(() => ({
        session: {
          documentId: (window as any).__fernworkPdfSession?.documentId,
          revision: Number((window as any).__fernworkPdfSession?.revision || 0),
        },
        liveError: (window as any).__fernworkLastLivePdfError || null,
        transitionError: (window as any).__fernworkLastLivePdfUiTransitionError || null,
        failedResponses: (window as any).__trueEditFailedResponses || [],
        transaction: (window as any).__fernworkLastLivePdfTransaction || null,
      }));
      await testInfo.attach('true-edit-native-commit-evidence', {
        body: Buffer.from(JSON.stringify({
          sourceText,
          replacementText,
          revisionBefore,
          selectedTextbox: initialTextboxEvidence,
          ...commitEvidence,
        }, null, 2)),
        contentType: 'application/json',
      });

      const exported = await clickAndDownload(
        page,
        () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
        `true-edit-corpus-${safeName}`,
      );

      const report = await page.evaluate(() => (window as any).__fernworkLastPdfExportReport);
      writeFileSync(join(artifactDir, `${safeName}-report.json`), JSON.stringify(report, null, 2));
      expect(report?.activeEngine).toBe('pdfium-wasm');
      expect(report?.summary?.trueObjectEdits).toBeGreaterThanOrEqual(1);
      expect(report?.summary?.appearanceFallbacks).toBe(0);
      expect(report?.operations?.every((op: any) => op.fidelity === 'true-object-edit')).toBe(true);

      const text = await extractPdfText(exported.bytes);
      expect(text.replace(/\s+/g, ' ')).toContain(replacementText.trim().replace(/\s+/g, ' '));

      await uploadPdf(page, exported.path);
      await settledDocument(page);
      await selectAllObjects(page);
      const coldTarget = page.getByRole('button', {
        name: `PDF text: ${replacementText.trim()}`, exact: true,
      }).first();
      await expect(coldTarget).toBeVisible({ timeout: 30_000 });
      await coldTarget.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: join(artifactDir, `${safeName}-after.png`),
      });
    });
  }

  test('embedded Courier subset rejects a missing X without poisoning the document, then accepts existing glyphs', async ({ page }) => {
    test.setTimeout(180_000);
    test.skip(!PrivatdokumentB || !existsSync(PrivatdokumentB),
      MISSING_PRIVATE_PDF);

    const originalBytes = readFileSync(PrivatdokumentB);
    const originalText = await extractPdfText(originalBytes);
    await openPdfTools(page, 'document');
    await uploadPdf(page, PrivatdokumentB);
    await settledDocument(page);
    await selectAllObjects(page);
    const target = page.locator('.oo-pdf-textbox').first();
    await expect(target).toBeVisible({ timeout: 30_000 });
    await target.dblclick();
    let editor = page.locator('.oo-pdf-textbox textarea').first();
    const sourceText = (await editor.inputValue()).replace(/\s+/g, ' ').trim();
    expect(sourceText).toMatch(/\S/u);
    expect(sourceText).not.toContain('X');
    const missingGlyphReplacement = sourceText.replace(/\S/g, 'X');
    const revisionBefore = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));

    await editor.fill(missingGlyphReplacement);
    await editor.press('Control+Enter');
    const warning = page.getByRole('alert', { name: 'Font choice required' });
    await expect(warning).toBeVisible({ timeout: 30_000 });
    await expect(warning).toContainText(/CourierNew,Bold|Courier New/i);
    await expect(warning).toContainText('earlier edits remain safe');
    await expect(warning.getByRole('button', { name: 'Choose or upload font in Layers' })).toBeVisible();
    expect(await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)))
      .toBe(revisionBefore);
    await expect(page.locator('.oo-pdf-shell')).toHaveAttribute('data-pdf-undo-state', 'ready');
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
    await expect(page.getByText('Editing and export paused', { exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Save PDF', exact: true })).toBeEnabled();
    await expect(page.locator('.oo-pdf-desktop-history-control[aria-label="Undo"]')).toBeDisabled();

    const afterRejected = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'PrivatdokumentB-after-missing-glyph-rejection',
    );
    expect(afterRejected.bytes.subarray(0, 5).toString()).toBe('%PDF-');
    validatePdfWithExternalReaders(afterRejected.path);
    expect((await extractPdfText(afterRejected.bytes)).replace(/\s+/g, ' ').trim())
      .toBe(originalText.replace(/\s+/g, ' ').trim());
    const rejectedReport = await page.evaluate(() => (window as any).__fernworkLastPdfExportReport);
    expect(rejectedReport?.summary?.trueObjectEdits).toBe(0);
    expect(rejectedReport?.revision).toBe(revisionBefore);

    await warning.getByRole('button', { name: 'Dismiss', exact: true }).click();
    await expect(warning).toBeHidden();
    editor = page.locator('.oo-pdf-textbox textarea').first();
    await expect(editor).toHaveValue(missingGlyphReplacement);
    const supportedReplacement = replacementFromExistingGlyphs(sourceText);
    expect(supportedReplacement).not.toBe(sourceText);
    await editor.fill(supportedReplacement);
    await editor.press('Control+Enter');
    await expect.poll(() => page.evaluate(() =>
      Number((window as any).__fernworkPdfSession?.revision || 0)), { timeout: 30_000 })
      .toBeGreaterThan(revisionBefore);
    await expect(page.locator('.oo-pdf-shell')).toHaveAttribute('data-pdf-undo-state', 'ready');
    await expect(page.locator('.oo-pdf-desktop-history-control[aria-label="Undo"]')).toBeEnabled();
    await expect(page.getByText('Editing and export paused', { exact: true })).toHaveCount(0);

    const supportedExport = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'PrivatdokumentB-existing-glyph-edit',
    );
    const supportedReport = await page.evaluate(() => (window as any).__fernworkLastPdfExportReport);
    expect(supportedReport?.summary?.trueObjectEdits).toBeGreaterThanOrEqual(1);
    expect(supportedReport?.summary?.appearanceFallbacks).toBe(0);
    expect((await extractPdfText(supportedExport.bytes)).replace(/\s+/g, ' '))
      .toContain(supportedReplacement.replace(/\s+/g, ' '));
  });
});
