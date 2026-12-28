import { test, expect, Page, Locator } from '@playwright/test';
import { existsSync, writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { clickAndDownload, extractPdfText, openPdfTools, uploadPdf, selectAllObjects, privatePdf, MISSING_PRIVATE_PDF, privateText } from './util';

// XC-1 (TODO inbox w13-dirty, 2026-11-13): Bold from the mini toolbar ~1.5 s after the Undo of a text edit failed with
// "The bound PDF text does not match the selected semantic text" (Undo/Redo then grey). The view applied the Undo's UI
// state only after the page's inspection (4-5 s on dense plan A), so a Bold in between was built from the text
// before the Undo. As in PDF-XChange, Bold right after Undo must work, on the restored text, and Undo/Redo go on.

const DENSE_PLAN_A = privatePdf('dense-plan-a');
const LINE = 'Erste Zeile Hallo';

async function simplePdf() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([420, 300]);
  const helvetica = await pdf.embedFont(StandardFonts.Helvetica);
  page.drawText(LINE, { x: 40, y: 240, size: 18, font: helvetica, color: rgb(0, 0, 0) });
  page.drawText('Zweite Zeile Welt', { x: 40, y: 180, size: 18, font: helvetica, color: rgb(0, 0, 0) });
  return pdf.save({ useObjectStreams: false });
}

const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
const pdfiumWorkers = (page: Page) => page.workers().filter(worker => /pdfium-worker/u.test(worker.url()));

/** Every page inspection of the PDFium workers takes `ms` (test hook in the worker), as on a dense plan. */
async function slowInspections(page: Page, ms: number) {
  for (const worker of pdfiumWorkers(page)) {
    await worker.evaluate(value => { (globalThis as any).__fernworkPdfTestInspectionDelayMs = value; }, ms).catch(() => {});
  }
}

async function open(page: Page, path: string) {
  await page.goto('/');
  await page.evaluate(() => {
    localStorage.clear(); localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-cookie-dismissed-v1', '1');
  });
  await page.reload();
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.status || ''), { timeout: 180_000 }).toBe('open');
  await selectAllObjects(page);
}

async function settled(page: Page, from: number) {
  await expect.poll(() => revision(page), { timeout: 60_000 }).toBeGreaterThan(from);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 60_000 });
}

async function historyStep(page: Page, name: 'Undo' | 'Redo') {
  const button = page.getByRole('button', { name, exact: true }).first();
  await expect(button).toBeEnabled({ timeout: 30_000 });
  const from = await revision(page);
  await button.click();
  await settled(page, from);
}

// A bold line comes back from PDF.js letter by letter ("E r s t e"); compare without spaces.
async function exportedText(page: Page, name: string) {
  const saved = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), name);
  return (await extractPdfText(saved.bytes)).replace(/\s+/gu, '');
}

/** The mini toolbar's Bold state of the line (a base-14 line turns bold without a separate Bold font). */
async function boldState(page: Page, line: Locator) {
  await page.keyboard.press('Escape'); await page.keyboard.press('Escape'); await page.mouse.move(2, 2);
  await line.click();
  const bold = page.locator('.oo-pdf-mini-toolbar').first().getByRole('button', { name: 'Bold', exact: true });
  await expect(bold).toBeVisible({ timeout: 15_000 });
  return bold.getAttribute('aria-pressed');
}

/** Appends " Nord" to the line, undoes it, waits `pause` ms and makes the line bold from the mini toolbar. */
async function boldAfterUndo(page: Page, line: Locator, pause: number, beforeUndo: () => Promise<void> = async () => {}) {
  await line.dblclick();
  await expect(page.locator('.oo-pdf-textbox textarea')).toBeFocused({ timeout: 30_000 });
  await page.keyboard.press('End');
  await page.keyboard.type(' Nord', { delay: 30 });
  let from = await revision(page);
  await page.keyboard.press('Control+Enter');
  await settled(page, from);
  await page.waitForTimeout(1_500);
  await beforeUndo();
  from = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).first().click();
  await expect.poll(() => revision(page), { timeout: 60_000 }).toBeGreaterThan(from);
  await page.waitForTimeout(pause);
  await page.keyboard.press('Escape'); await page.keyboard.press('Escape'); await page.mouse.move(2, 2);
  await line.click();
  const bar = page.locator('.oo-pdf-mini-toolbar').first();
  await expect(bar).toBeAttached({ timeout: 15_000 });
  from = await revision(page);
  await bar.getByRole('button', { name: 'Bold', exact: true }).click();
  await settled(page, from);
  await expect(page.locator('.toast-error')).toHaveCount(0);
  expect(await page.evaluate(() => ({
    status: document.querySelector('.oo-pdf-viewport')?.getAttribute('data-pdf-session-status'),
    blocked: (window as any).__fernworkPdfRecovery?.editingBlocked === true,
    liveError: String((window as any).__fernworkLastLivePdfError || ''),
  }))).toEqual({ status: 'open', blocked: false, liveError: '' });
}

test('Bold right after the Undo of a text edit styles the restored text; Undo and Redo go on', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1280, height: 860 });
  const fixture = testInfo.outputPath('undo-then-style.pdf');
  writeFileSync(fixture, await simplePdf());
  await open(page, fixture);
  const id = await page.locator(`.oo-pdf-textbox[data-source-text="${LINE}"]`).first().getAttribute('data-source-id');
  const line = page.locator(`.oo-pdf-textbox[data-source-id="${id}"]`);
  // The Undo's page inspection takes 4 s; Bold comes 0.3 s after the Undo has committed.
  await boldAfterUndo(page, line, 300, () => slowInspections(page, 4_000));
  await slowInspections(page, 0);

  const bold = await exportedText(page, 'bold-after-undo');
  expect(bold).toContain(LINE.replace(/\s+/gu, ''));
  expect(bold).not.toContain('Nord');
  expect(await boldState(page, line)).toBe('true');
  await historyStep(page, 'Undo');
  const undone = await exportedText(page, 'bold-undone');
  expect(undone).toContain(LINE.replace(/\s+/gu, ''));
  expect(undone).not.toContain('Nord');
  expect(await boldState(page, line)).toBe('false');
  await historyStep(page, 'Redo');
  expect(await boldState(page, line)).toBe('true');
});

// XC-1 rest: the Properties panel's style controls wait for the page's new inspection like the mini toolbar. Before,
// they stayed active and a Bold pressed there right after the Undo committed without effect (the line stayed regular).
// Since Umbau U2c0 they stay enabled while they wait: a press is kept in the text's row (model/text-action-queue.js)
// and done once the page is inspected (a disabled control dropped a user's click silently).
test('Bold from the Properties panel right after the Undo of a text edit waits for the page and styles the restored text', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1280, height: 860 });
  const fixture = testInfo.outputPath('undo-then-panel-style.pdf');
  writeFileSync(fixture, await simplePdf());
  await open(page, fixture);
  const id = await page.locator(`.oo-pdf-textbox[data-source-text="${LINE}"]`).first().getAttribute('data-source-id');
  const line = page.locator(`.oo-pdf-textbox[data-source-id="${id}"]`);
  await line.click();
  const inspector = page.locator('.oo-pdf-inspector');
  if (!await inspector.waitFor({ state: 'visible', timeout: 1_500 }).then(() => true, () => false)) {
    await page.getByRole('button', { name: 'Properties', exact: true }).first().click();
  }
  // The rich text editor's Bold is a button, the line's own (base-14) one a checkbox: the one in Character style.
  const panelBold = inspector.getByRole('group', { name: 'Character style' }).getByLabel('Bold', { exact: true }).first();
  await expect(panelBold).toBeEnabled({ timeout: 15_000 });
  // The style trace (Umbau U2c0) shows whether the press waited in the text's row.
  await page.evaluate(() => { (window as any).__fernworkPdfDebug = true; (window as any).__fernworkStyleTrace = []; });
  await line.dblclick();
  await expect(page.locator('.oo-pdf-textbox textarea')).toBeFocused({ timeout: 30_000 });
  await page.keyboard.press('End');
  await page.keyboard.type(' Nord', { delay: 30 });
  let from = await revision(page);
  await page.keyboard.press('Control+Enter');
  await settled(page, from);
  await page.waitForTimeout(1_500);
  // The Undo's page inspection takes 4 s; the panel's Bold is pressed 0.3 s after the Undo has committed.
  await slowInspections(page, 4_000);
  from = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).first().click();
  await expect.poll(() => revision(page), { timeout: 60_000 }).toBeGreaterThan(from);
  await page.waitForTimeout(300);
  await expect(panelBold).toBeAttached({ timeout: 5_000 });
  const disabledWhileWaiting = await panelBold.isDisabled();
  from = await revision(page);
  // A user's press, also on a waiting (disabled) control: no actionability wait.
  await panelBold.click({ force: true });
  await settled(page, from);
  await slowInspections(page, 0);
  await expect(page.locator('.toast-error')).toHaveCount(0);
  expect(await page.evaluate(() => ({
    status: document.querySelector('.oo-pdf-viewport')?.getAttribute('data-pdf-session-status'),
    blocked: (window as any).__fernworkPdfRecovery?.editingBlocked === true,
    liveError: String((window as any).__fernworkLastLivePdfError || ''),
  }))).toEqual({ status: 'open', blocked: false, liveError: '' });
  const bold = await exportedText(page, 'panel-bold-after-undo');
  expect(bold).toContain(LINE.replace(/\s+/gu, ''));
  expect(bold).not.toContain('Nord');
  expect(await boldState(page, line)).toBe('true');
  expect(disabledWhileWaiting, 'the panel Bold takes the press while the page is inspected again (queued, U2c0)').toBe(false);
  // The press came while the Undo's page was inspected again and waited in the row (review U2c0 F3).
  const trace = await page.evaluate(() => ((window as any).__fernworkStyleTrace || []) as { step: string; kind?: string; busy?: boolean }[]);
  expect(trace.filter(t => t.step === 'queued-action' && t.kind === 'fontStyle' && t.busy === true).length,
    `the Bold press was queued while the page was inspected again\n${JSON.stringify(trace).slice(0, 600)}`).toBe(1);
  await historyStep(page, 'Undo');
  expect(await boldState(page, line)).toBe('false');
});

test('dense plan A page 1: Bold 1.5 s after the Undo of a text edit', { tag: '@private-slow' }, async ({ page }) => {
  test.skip(!existsSync(DENSE_PLAN_A), MISSING_PRIVATE_PDF);
  test.setTimeout(400_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, DENSE_PLAN_A);
  await page.waitForTimeout(3_000);
  const id = await page.locator(`.oo-pdf-textbox[data-source-text="${privateText('dense-plan-a', 'title')}"]`).first().getAttribute('data-source-id');
  const line = page.locator(`.oo-pdf-textbox[data-source-id="${id}"]`);
  await boldAfterUndo(page, line, 1_500);
  await historyStep(page, 'Undo');
  await historyStep(page, 'Redo');
});
