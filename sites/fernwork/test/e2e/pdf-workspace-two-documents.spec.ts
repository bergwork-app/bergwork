// The workspace with two open PDFs is saved although the first, edited one is not the tab in front: its state is made
// durable when its tab is left. Before, it said "Project could not be saved." (interne Notiz workspace-save-fails-after-reopen).
import { expect, test } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { recordToasts, shippedDefaults, waitIdle } from './support/editor';
import { clickAndDownload, clickDocTab, openPdfTools, saveWorkspaceFromSettings, selectPdfTool, uploadPdf } from './util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)) });

test('an edited PDF, saved and opened again as a second tab: the workspace is saved with both', async ({ page }, info) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined }));
  await recordToasts(page);
  const doc = await PDFDocument.create();
  doc.addPage([612, 420]).drawText('First line', { x: 80, y: 360, size: 14, font: await doc.embedFont(StandardFonts.Helvetica) });
  const file = info.outputPath('first.pdf');
  writeFileSync(file, await doc.save({ useObjectStreams: false }));
  const opened = () => expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await openPdfTools(page, 'document');
  await uploadPdf(page, file);
  await opened();
  await selectPdfTool(page, 'Select');
  await page.locator('.oo-pdf-textbox').first().click();
  await page.waitForTimeout(400);
  await page.keyboard.press('ArrowRight');
  await waitIdle(page, 30_000);
  const { path } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'edited');
  await uploadPdf(page, path);
  await clickDocTab(page.locator('.oo-pdf-doc-tab').last());
  await opened();
  await waitIdle(page, 30_000);
  const { bytes } = await clickAndDownload(page, () => saveWorkspaceFromSettings(page), 'workspace');
  const project = JSON.parse(bytes.toString('utf8'));
  expect(project.docs).toHaveLength(2);

  // Back in the first tab its change is there and can be undone.
  await clickDocTab(page.locator('.oo-pdf-doc-tab').first());
  await opened();
  await waitIdle(page, 30_000);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();
});
