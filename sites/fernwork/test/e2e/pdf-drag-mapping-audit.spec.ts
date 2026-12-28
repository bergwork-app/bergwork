import { test, expect } from '@playwright/test';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { openPdfTools, selectAllObjects, uploadPdf, MISSING_PRIVATE_PDF } from './util';

// Manual, read-only release audit. Run with FW_DRAG_MAPPING_AUDIT=1 and one worker.
// Pointer events go through actual PDF.js textboxes; no worker/INSPECT shortcut is used.
test.skip(process.env.FW_DRAG_MAPPING_AUDIT !== '1', 'Set FW_DRAG_MAPPING_AUDIT=1 for the mapping audit.');

const documents = [
  { name: 'alphatrans', file: path.resolve('test/fixtures/mandatory-pdf-corpus/alphatrans.pdf'), pages: 1 },
  { name: 'basicapi', file: path.resolve('test/fixtures/mandatory-pdf-corpus/basicapi.pdf'), pages: 3 },
  { name: 'blendmode', file: path.resolve('test/fixtures/mandatory-pdf-corpus/blendmode.pdf'), pages: 1 },
  { name: 'close-path-bug', file: path.resolve('test/fixtures/mandatory-pdf-corpus/close-path-bug.pdf'), pages: 1 },
  { name: 'word-2016-zahlen-fakten', file: process.env.FERNWORK_WORD_PDF || '', pages: 8 },
  { name: 'chromium-skia-147', file: process.env.FERNWORK_SKIA_PDF || '', pages: 2 },
];

type Candidate = { pageIndex: number; ordinal: number; sourceId: string; invisible: boolean };
const artifactDirectory = path.resolve('test/artifacts/drag-mapping-audit');
type Preview = {
  pageId?: string; sourceId?: string; targetKind?: string; previewKind?: string; reason?: string;
  mapping?: { memberCount?: number; objectIndexes?: number[] } | null;
  timing?: { admissionMs?: number; prepareMs?: number; maxBandMs?: number; rawBytes?: number } | null;
  jobId?: string;
};

function evenlySpacedIndexes(total: number, limit: number): number[] {
  if (total <= limit) return Array.from({ length: total }, (_, index) => index);
  return [...new Set(Array.from({ length: limit }, (_, index) =>
    Math.round(index * (total - 1) / (limit - 1))))];
}

// These reasons return before semantic-to-native target resolution in the worker.
// Other outline reasons are emitted only after the resolver found a contiguous
// top-level group. The per-item mapping field remains the stronger evidence.
const beforeMappingReasons = new Set([
  'hidden-layer-composition-unproven', 'native-isolation-unavailable',
  'outside-prepared-page', 'preview-memory-budget', 'unbounded-page-objects',
  'unproven-annotation-appearance',
]);

for (const document of documents) {
  test(`${document.name}: ordinary PDF.js text mapping and composition admission`, async ({ page }) => {
    test.setTimeout(360_000);
    test.skip(!document.file || !existsSync(document.file), MISSING_PRIVATE_PDF);
    await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
    await openPdfTools(page, 'document');
    await uploadPdf(page, document.file);
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
    await selectAllObjects(page);

    const pageField = page.locator('.oo-pdf-topbar, .oo-pdf-toolbar')
      .getByRole('textbox', { name: 'Page number' });
    const visit = async (pageIndex: number) => {
      await pageField.fill(String(pageIndex + 1));
      await pageField.press('Enter');
      const sheet = page.locator(`.oo-pdf-sheet[data-page-index="${pageIndex}"]:not(.oo-pdf-sheet-placeholder)`);
      await expect(sheet.locator('.oo-pdf-page-surface')).toBeAttached({ timeout: 30_000 });
      return sheet;
    };

    const candidates: Candidate[] = [];
    const pageCounts: number[] = [];
    for (let pageIndex = 0; pageIndex < document.pages; pageIndex += 1) {
      const sheet = await visit(pageIndex);
      // Source text indexing can complete after native page paint.
      await page.waitForTimeout(300);
      const items = await sheet.locator('.oo-pdf-textbox[data-source-id]').evaluateAll(nodes =>
        nodes.map((node, ordinal) => ({ ordinal,
          sourceId: (node as HTMLElement).dataset.sourceId || '',
          text: (node as HTMLElement).dataset.sourceText || '',
          invisible: node.classList.contains('is-invisible-text'),
        })).filter(item => item.sourceId && item.text.trim()));
      pageCounts.push(items.length);
      for (const item of items) candidates.push({ pageIndex, ordinal: item.ordinal,
        sourceId: item.sourceId, invisible: item.invisible });
    }

    const selected = evenlySpacedIndexes(candidates.length, 24).map(index => ({ ...candidates[index], globalIndex: index }));
    const results: Array<{
      page: number; ordinal: number; globalIndex: number; sourceId: string; invisible: boolean;
      targetKind: string; previewKind: string; reason: string; memberCount: number | null;
      objectIndexes: number[] | null; timing: Preview['timing'];
    }> = [];
    let pointerId = 1000;
    for (const item of selected) {
      const sheet = await visit(item.pageIndex);
      const box = sheet.locator('.oo-pdf-textbox[data-source-id]').nth(item.ordinal);
      const sourceId = await box.getAttribute('data-source-id');
      if (sourceId !== item.sourceId) {
        results.push({ page: item.pageIndex + 1, ordinal: item.ordinal, globalIndex: item.globalIndex,
          sourceId: item.sourceId,
          invisible: item.invisible, targetKind: '', previewKind: 'not-assessed',
          reason: 'ui-candidate-changed', memberCount: null, objectIndexes: null, timing: null });
        continue;
      }
      await box.scrollIntoViewIfNeeded();
      const rect = await box.boundingBox();
      if (!rect) {
        results.push({ page: item.pageIndex + 1, ordinal: item.ordinal, globalIndex: item.globalIndex,
          sourceId: item.sourceId,
          invisible: item.invisible, targetKind: '', previewKind: 'not-assessed',
          reason: 'ui-box-not-laid-out', memberCount: null, objectIndexes: null, timing: null });
        continue;
      }
      const previousJobId = await page.evaluate(() => (window as any).__fernworkPdfDragPreview?.jobId || '');
      const event = { pointerId: pointerId++, pointerType: 'mouse', isPrimary: true,
        button: 0, buttons: 1, clientX: rect.x + rect.width / 2, clientY: rect.y + rect.height / 2 };
      await box.dispatchEvent('pointerdown', event);
      let preview: Preview | null = null;
      try {
        preview = await page.waitForFunction(({ expectedSourceId, oldJobId }) => {
          const value = (window as any).__fernworkPdfDragPreview as Preview | undefined;
          return value?.sourceId === expectedSourceId && value.jobId && value.jobId !== oldJobId ? value : false;
        }, { expectedSourceId: item.sourceId, oldJobId: previousJobId }, { timeout: 20_000 })
          .then(handle => handle.jsonValue() as Promise<Preview>);
      } catch { /* A missing response is recorded below. */ }
      await box.dispatchEvent('pointerup', { ...event, buttons: 0 });
      results.push({ page: item.pageIndex + 1, ordinal: item.ordinal, globalIndex: item.globalIndex,
        sourceId: item.sourceId,
        invisible: item.invisible, targetKind: preview?.targetKind || '',
        previewKind: preview?.previewKind || 'not-assessed',
        reason: preview?.reason || (preview ? '' : 'ui-preview-no-response'),
        memberCount: preview?.mapping?.memberCount ?? null,
        objectIndexes: preview?.mapping?.objectIndexes || null,
        timing: preview?.timing || null });
    }

    const reasons = Object.fromEntries([...new Set(results.map(result => result.reason).filter(Boolean))]
      .map(reason => [reason, results.filter(result => result.reason === reason).length]));
    const ordinary = results.filter(result => result.targetKind === 'text');
    const mapped = ordinary.filter(result => result.memberCount != null ||
      (result.previewKind === 'outline' && result.reason &&
        result.reason !== 'native-target-unmapped' && !beforeMappingReasons.has(result.reason)));
    const report = {
      document: document.name, pages: document.pages, pageCandidateCounts: pageCounts,
      candidateCount: candidates.length, invisibleCandidateCount: candidates.filter(item => item.invisible).length,
      sampling: 'up to 24 evenly spaced global UI textbox indices, including first and last',
      sampledCount: selected.length,
      ordinaryTextSampleCount: ordinary.length,
      mappedCount: mapped.length,
      mappedRasterCount: mapped.filter(result => result.previewKind === 'raster').length,
      unmappedCount: ordinary.filter(result => result.reason === 'native-target-unmapped').length,
      outlineAfterMappingCount: mapped.filter(result => result.previewKind === 'outline').length,
      outlineBeforeMappingCount: ordinary.filter(result => beforeMappingReasons.has(result.reason)).length,
      notAssessedCount: results.filter(result => result.previewKind === 'not-assessed').length,
      reasons, results,
    };
    mkdirSync(artifactDirectory, { recursive: true });
    writeFileSync(path.join(artifactDirectory, `${document.name}.json`), `${JSON.stringify(report, null, 2)}\n`);
    console.log(`DRAG_MAPPING_AUDIT_JSON=${JSON.stringify(report)}`);
  });
}
