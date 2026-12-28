import { test, expect, Page, TestInfo } from '@playwright/test';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDocument, PDFName } from 'pdf-lib';
import { openPdfTools, uploadPdf, selectAllObjects, privatePdf, MISSING_PRIVATE_PDF } from './util';
import { deviceOptions, shippedDefaults, gotoEditor, openPdf, planFixture, waitIdle, recordToasts, editorState } from './support/editor';
import { selectBuilding } from './support/ui-surfaces';

// "Editing is paused because the recovery state could not be updated" after one ordinary edit (Inbox 2026-11-11 t8,
// 2026-11-12 w11-style): an edit whose native object is rewritten by the commit lost its Stable ID, the UI transition
// could not be finalized and the kernel blocked every further edit. Two causes, one property: after an edit that
// rewrites its object the editor keeps editing on, Undo and Redo work, and a reload brings the session back.
//  - Bold/Italic on a CAD label (a source run that becomes a text frame): the line's semantic text ends in a space; the
//    frame writer kept a glyph for it while the verifier lays the text out and drops it, so the frame was rejected.
//  - The stroke width (or stroke on/off) of a path as the first edit of a document: PDFium kept the path's old bounds,
//    while the reparsed page (a rectangle re-emitted as `re`) had new bounds and another content hash.
// Found on the way, same flows: a second style on the framed label was rejected (its rich document lacked the line's
// trailing space, "Rich-text command text must equal its canonical plain-text projection"), and after a reload the
// session did not open (recovery from the checkpoint before the second style did not send the first style's face).

const CAD_PLAN = privatePdf('cad-plan');

/**
 * Two CAD labels as CAD plan writes them (its content, verbatim): turned, horizontally scaled (66.632 Tz), one Tj
 * per character, each label after a space, in Arial without its font program. Only the Tm is scaled ×2.5 (the Td
 * follow it) so the labels are easy to hit.
 */
async function cadLabelPdf() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([420, 300]);
  // Arial, not embedded (as in the plan): the editor draws it with a substitute and styles it as a shaped text frame.
  const widths = Array.from({ length: 26 }, (_, index) => [0, 14, 15].includes(index) ? 278 : 556); // 32..57: space . /
  const font = pdf.context.register(pdf.context.obj({ Type: 'Font', Subtype: 'TrueType', BaseFont: 'Arial',
    Encoding: 'WinAnsiEncoding', FirstChar: 32, LastChar: 57, Widths: widths }));
  page.node.set(PDFName.of('Resources'), pdf.context.obj({ Font: { F0: font } }));
  const k = 2.5;
  page.node.addContentStream(pdf.context.register(pdf.context.flateStream([
    `BT .443 g 0 Tc 0 Tw 66.632 Tz 0 Tr /F0 8.1576 Tf ${.495459 * k} ${-.868631 * k} ${.868631 * k} ${.495459 * k} 300 200 Tm`,
    '( )Tj 1.3988 .0303 Td (7)Tj 3.0071 -0.0557 Td (8)Tj 3.1251 .1504 Td (8)Tj 3.0068 -0.0576 Td (.)Tj',
    '1.6078 -0.0879 Td (7)Tj 3.0063 -0.0566 Td (0)Tj',
    '-65.3005 -51.9971 Td ( )Tj 1.399 .0312 Td (7)Tj 3.0065 -0.0581 Td (8)Tj 3.1255 .1514 Td (8)Tj',
    '3.0067 -0.0562 Td (.)Tj 1.6075 -0.0889 Td (6)Tj 3.0066 -0.0566 Td (4)Tj ET',
  ].join('\n'))));
  return pdf.save({ useObjectStreams: false });
}

async function openWithMiniToolbar(page: Page, path: string) {
  await page.goto('/');
  await page.evaluate(() => {
    try { localStorage.clear(); localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-cookie-dismissed-v1', '1'); sessionStorage.clear(); } catch {}
  });
  await page.reload();
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.status || ''), { timeout: 180_000 }).toBe('open');
  await selectAllObjects(page);
}

const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
const recovery = (page: Page) => page.evaluate(() => {
  const state = (window as any).__fernworkPdfRecovery;
  return { editingBlocked: !!state?.editingBlocked, error: state?.error ? String(state.error.message || state.error) : null };
});

/** A screenshot as an attachment; PDF_SYSTEM_SHOTS=<dir> also keeps it there, to look at it after a green run. */
async function shot(page: Page, testInfo: TestInfo, name: string) {
  const body = await page.screenshot();
  await testInfo.attach(`${name}.png`, { body, contentType: 'image/png' });
  const dir = process.env.PDF_SYSTEM_SHOTS;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${testInfo.title.replace(/[^a-z0-9]+/gi, '-').slice(0, 60)}-${name}.png`), body);
}

/** The editor is not paused: no recovery block, no "Editing is paused" notice. */
async function expectEditingOn(page: Page, when: string) {
  await page.waitForTimeout(1_500); // the finalization runs right after the worker's acknowledgement
  expect(await recovery(page), `${when}: editing stays on`).toEqual({ editingBlocked: false, error: null });
  await expect(page.getByText('Editing is paused', { exact: false }), `${when}: no "Editing is paused" notice`).toHaveCount(0);
}

async function styleLabel(page: Page, testInfo: TestInfo, label: string, style: 'Bold' | 'Italic', { select = true } = {}) {
  if (select) {
    const line = page.locator(`.oo-pdf-textbox[data-source-text^="${label}"]`).first();
    await line.scrollIntoViewIfNeeded();
    await line.click();
  }
  const bar = page.locator('.oo-pdf-mini-toolbar').first();
  await expect(bar).toBeVisible({ timeout: 30_000 });
  const from = await revision(page);
  await bar.getByRole('button', { name: style, exact: true }).click();
  await expect.poll(() => revision(page), { timeout: 120_000 }).toBeGreaterThan(from);
  await expectEditingOn(page, `${style} on "${label}"`);
  await shot(page, testInfo, style.toLowerCase());
}

/** Undo, Redo, then a reload: each keeps editing on, and the reloaded session opens. */
async function undoRedoReload(page: Page, testInfo: TestInfo, from: number) {
  await waitIdle(page, 60_000);
  await page.getByRole('button', { name: 'Undo', exact: true }).first().click();
  await expect.poll(() => revision(page), { timeout: 60_000 }).toBeGreaterThan(from);
  await expectEditingOn(page, 'Undo');
  await shot(page, testInfo, 'undo');
  await waitIdle(page, 60_000);
  const afterUndo = await revision(page);
  await page.getByRole('button', { name: 'Redo', exact: true }).first().click();
  await expect.poll(() => revision(page), { timeout: 60_000 }).toBeGreaterThan(afterUndo);
  await expectEditingOn(page, 'Redo');
  await shot(page, testInfo, 'redo');
  await waitIdle(page, 60_000);
  await page.waitForTimeout(2_000); // the workspace writes its record, as a user who reloads a moment later
  await page.reload();
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 120_000 });
  await waitIdle(page, 60_000);
  await expectEditingOn(page, 'after the reload');
  await shot(page, testInfo, 'reload');
}

test.describe('an edit that rewrites its object keeps editing on', () => {
  for (const style of ['Bold', 'Italic'] as const) {
    test(`${style} on a turned, horizontally scaled CAD label, then Undo, Redo, reload`, { tag: '@critical' }, async ({ page }, testInfo) => {
      test.setTimeout(240_000);
      const recorder = await recordToasts(page);
      const fixture = testInfo.outputPath('cad-label.pdf');
      writeFileSync(fixture, await cadLabelPdf());
      await openWithMiniToolbar(page, fixture);
      const from = await revision(page);
      await styleLabel(page, testInfo, '788.70', style);
      // A second style on the same, now framed, label (still selected) is still an ordinary edit.
      await waitIdle(page, 60_000);
      await styleLabel(page, testInfo, '788.70', style === 'Bold' ? 'Italic' : 'Bold', { select: false });
      await undoRedoReload(page, testInfo, from + 2);
      expect(recorder.toasts.filter(toast => toast.type === 'error').map(toast => toast.text)).toEqual([]);
    });
  }

  test('Bold on the label 788.70 of CAD plan keeps editing on', async ({ page }, testInfo) => {
    test.skip(!existsSync(CAD_PLAN), MISSING_PRIVATE_PDF);
    test.setTimeout(600_000);
    await openWithMiniToolbar(page, CAD_PLAN);
    const from = await revision(page);
    await styleLabel(page, testInfo, '788.70', 'Bold');
    await undoRedoReload(page, testInfo, from + 1);
  });

  test('the stroke width as the first edit of a document, then Undo, Redo, reload', { tag: '@critical' }, async ({ browser, baseURL }, testInfo) => {
    test.setTimeout(240_000);
    const context = await browser.newContext({ ...deviceOptions('desktop'), baseURL, storageState: shippedDefaults(baseURL!) });
    const page = await context.newPage();
    try {
      await gotoEditor(page);
      await openPdf(page, await planFixture(), { timeout: 180_000 });
      await selectBuilding(page);
      await page.locator('[data-pdf-layers-trigger="true"]').filter({ visible: true }).first().click();
      const field = page.locator('.oo-pdf-inspector input[data-ui-number][aria-label="Stroke width"]');
      await expect(field).toBeVisible();
      const from = await revision(page);
      await field.fill('7');
      await field.press('Enter');
      await expect.poll(() => revision(page), { timeout: 60_000 }).toBeGreaterThan(from);
      await expectEditingOn(page, 'stroke width 2 → 7');
      await expect(field, 'the stroke width field is still enabled').toBeEnabled();
      await expect(field).toHaveValue(/^7(\.0+)?$/);
      await shot(page, testInfo, 'stroke-width');
      // A second width on the same path.
      await field.fill('12.5');
      await field.press('Enter');
      await expect.poll(() => revision(page), { timeout: 60_000 }).toBeGreaterThan(from + 1);
      await expectEditingOn(page, 'stroke width 7 → 12.5');
      expect((await editorState(page)).history?.past, 'two steps in the history').toBe(2);
      await undoRedoReload(page, testInfo, from + 2);
    } finally {
      await context.close();
    }
  });
});
