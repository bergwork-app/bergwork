import { test, expect } from '@playwright/test';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ARTIFACTS, clickAndDownload, fixturePath, openPdfTools, uploadPdf, selectAllObjects } from './util';

const RUN_LLM_AUDIT = process.env.RUN_LLM_PDF_AUDIT === '1';
const LLM_AUDIT_DIR = join(ARTIFACTS, 'llm-pdf-audit');

async function settledDocument(page: import('@playwright/test').Page) {
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  await expect(page.locator('.oo-pdf-shell')).toHaveAttribute('aria-busy', 'false');
  await expect(page.getByText('Opening the PDF safely', { exact: false })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Save PDF', exact: true })).toBeEnabled();
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

test.describe('PDF true edit LLM visual audit artifacts', () => {
  test.skip(!RUN_LLM_AUDIT, 'Set RUN_LLM_PDF_AUDIT=1 to generate screenshots for LLM visual review.');

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      try { localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); } localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {}
      try { sessionStorage.clear(); } catch {}
    });
    mkdirSync(LLM_AUDIT_DIR, { recursive: true });
  });

  test('text edit on colored background produces before/after screenshots and review manifest', async ({ page }) => {
    const fixture = fixturePath('true-edit-colored-background.pdf');
    test.skip(!existsSync(fixture), 'Run npm run fixtures:true-edit to generate true-edit audit fixtures.');

    await openPdfTools(page, 'document');
    await uploadPdf(page, fixture);
    await settledDocument(page);

    const sheet = page.locator('.oo-pdf-sheet').first();
    await expect(sheet).toBeVisible({ timeout: 30_000 });
    const beforePath = join(LLM_AUDIT_DIR, 'colored-background-before.png');
    await sheet.screenshot({ path: beforePath });

    await selectAllObjects(page);
    await expect.poll(
      () => page.locator('.oo-pdf-textbox').count(),
      { timeout: 30_000 },
    ).toBeGreaterThan(0);
    await page.locator('.oo-pdf-textbox').first().dblclick();
    const editor = page.locator('.oo-pdf-textbox textarea').first();
    await editor.fill('AFTER-42');
    await editor.press('Control+Enter');

    const exported = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: /^Save PDF$/ }).click(),
      'llm-colored-background',
    );
    const exportReport = await page.evaluate(() => (window as any).__fernworkLastPdfExportReport);

    await uploadPdf(page, exported.path);
    await settledDocument(page);
    await selectAllObjects(page);
    await expect(page.getByRole('button', { name: 'PDF text: AFTER-42', exact: true })).toBeVisible();
    await expect(page.locator('.oo-pdf-sheet').first()).toBeVisible({ timeout: 30_000 });
    const afterPath = join(LLM_AUDIT_DIR, 'colored-background-after.png');
    await page.locator('.oo-pdf-sheet').first().screenshot({ path: afterPath });

    const reportPath = join(LLM_AUDIT_DIR, 'colored-background-export-report.json');
    writeFileSync(reportPath, JSON.stringify(exportReport, null, 2));

    const manifest = {
      protocol: 'docs/research/pdf-true-edit/llm-visual-test-protocol.md',
      caseId: 'text-on-colored-background',
      inputFixture: fixture,
      exportedPdf: exported.path,
      beforeScreenshot: beforePath,
      afterScreenshot: afterPath,
      exportReport: reportPath,
      llmInstructions: [
        'Compare beforeScreenshot and afterScreenshot.',
        'Pass only if the colored background remains continuous behind AFTER-42.',
        'Fail if a white rectangle, flat cover patch, wrong baseline, wrong font size, wrong sans/bold font appearance, or nearby-content damage is visible.',
        'Check exportReport and mention whether the implementation used true-object-edit, legacy-stream-removal, or appearance-fallback.',
        'If the screenshots are ambiguous, mark the result as needs-manual-pdf-inspection.',
      ],
    };
    writeFileSync(join(LLM_AUDIT_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2));
  });
});
