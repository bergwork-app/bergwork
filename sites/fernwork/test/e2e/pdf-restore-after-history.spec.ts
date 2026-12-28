import { expect, Page, BrowserContext, test } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { clickAndDownload, extractPdfText, openPdfTools, selectAllObjects, uploadPdf } from './util';

// Reopening after the tab died right after Undo/Redo (fixrestore, 20.11.): the native journal holds the step, the
// saved editor state is one revision behind. Recovery must rebuild the step instead of refusing the whole unsaved
// session; a remaining difference falls back to the state after the step with a warning, and the PDF still exports.
// The workspace record is pinned at its state before the step (every later write is replaced by it), which is
// exactly what a crash in that window leaves behind (pattern: pdf-edit-crash-recovery.spec.ts).

const FIRST = 'Erste Zeile Hallo';
const EDITED = `${FIRST} NEU`;

async function testPdf(path: string) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([800, 600]);
  const helvetica = await pdf.embedFont(StandardFonts.Helvetica);
  page.drawText(FIRST, { x: 60, y: 520, size: 24, font: helvetica, color: rgb(0, 0, 0) });
  page.drawText('Zweite Zeile Welt', { x: 60, y: 470, size: 24, font: helvetica, color: rgb(0, 0, 0) });
  page.drawRectangle({ x: 400, y: 380, width: 160, height: 80, color: rgb(0.2, 0.4, 0.8) });
  writeFileSync(path, await pdf.save({ useObjectStreams: false }));
}

const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
const sessionStatus = (page: Page) => page.locator('.oo-pdf-viewport').first().getAttribute('data-pdf-session-status');

async function settle(page: Page) {
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
}

async function openFresh(page: Page, path: string) {
  await page.goto('/');
  await page.evaluate(async () => {
    localStorage.clear();
    localStorage.setItem('oo-pdf-snap', 'off');
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
    sessionStorage.clear();
    await Promise.all(['oo-pdf-workbench', 'oo-pdf-engine-journal'].map(name => new Promise<void>(done => {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = () => done();
      request.onerror = () => done();
      request.onblocked = () => done();
    })));
  });
  await page.reload();
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
  await selectAllObjects(page);
}

async function editFirstLine(page: Page) {
  const line = page.locator(`.oo-pdf-textbox[data-source-text^="${FIRST}"]`).first();
  const before = await revision(page);
  await line.dblclick();
  const editor = page.locator('.oo-pdf-textbox textarea');
  await expect(editor).toBeFocused({ timeout: 30_000 });
  await editor.press('End');
  await editor.pressSequentially(' NEU', { delay: 20 });
  await editor.press('Control+Enter');
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(before + 1);
  await settle(page);
  await expect(page.locator(`.oo-pdf-textbox[data-current-text="${EDITED}"]`)).toBeVisible({ timeout: 30_000 });
}

async function history(page: Page, name: 'Undo' | 'Redo') {
  await page.keyboard.press('Escape');
  const before = await revision(page);
  await page.getByRole('button', { name, exact: true }).first().click();
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(before + 1);
  await settle(page);
}

// The saved editor state reaches the session revision: what a crash before the next step leaves.
async function waitForAlignedRecord(page: Page) {
  const target = await revision(page);
  await expect.poll(() => page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('oo-pdf-workbench', 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const record = await new Promise<any>(resolve => {
      const request = database.transaction('workspaces', 'readonly').objectStore('workspaces').get('default');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    });
    database.close();
    return Number(record?.docs?.[0]?.kernelUiRevision ?? -1);
  }), { timeout: 30_000 }).toBe(target);
}

// From here on every workspace write stores the record as it is now; `patch` changes that pinned copy first.
async function pinWorkspaceRecord(page: Page, patch: 'none' | 'stray-text' = 'none') {
  await page.evaluate(async ({ patch, first }) => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('oo-pdf-workbench', 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const pinned = await new Promise<any>((resolve, reject) => {
      const request = database.transaction('workspaces', 'readonly').objectStore('workspaces').get('default');
      request.onsuccess = () => resolve(structuredClone(request.result));
      request.onerror = () => reject(request.error);
    });
    database.close();
    if (!pinned?.docs?.length) throw new Error('No saved workspace record.');
    if (patch === 'stray-text') {
      // An editor change of the edited line that no journal step recorded: matches neither side of the next step.
      const edit = Object.values(pinned.docs[0].textEdits || {})
        .find((candidate: any) => String(candidate?.originalText || '').startsWith(first)) as any;
      if (!edit) throw new Error('The edited line is not in the saved record.');
      edit.currentText = `${first} STRAY`;
      edit.text = `${first} STRAY`;
    }
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (this: IDBObjectStore, value: any, key?: IDBValidKey) {
      const next = this.name === 'workspaces' ? structuredClone(pinned) : value;
      return arguments.length < 2 ? put.call(this, next) : put.call(this, next, key as any);
    } as any;
  }, { patch, first: FIRST });
}

async function reopenedPage(page: Page, context: BrowserContext, how: 'reload' | 'close-tab') {
  if (how === 'reload') {
    await page.reload();
    await openPdfTools(page, 'document');
    return page;
  }
  await page.close();
  const next = await context.newPage();
  await next.goto('/');
  await openPdfTools(next, 'document');
  return next;
}

async function expectOpen(page: Page) {
  await expect.poll(() => sessionStatus(page), { timeout: 60_000 }).toMatch(/^(open|failed)$/);
  const detail = await page.locator('.oo-pdf-session-notice-detail').first().textContent({ timeout: 500 }).catch(() => '');
  expect(await sessionStatus(page), `recovery refused: ${detail}`).toBe('open');
  await selectAllObjects(page);
}

async function exportText(page: Page, label: string) {
  const exported = await clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    label,
  );
  return extractPdfText(exported.bytes);
}

test.describe('restore after Undo/Redo', () => {
  test.describe.configure({ timeout: 150_000 });

  for (const how of ['reload', 'close-tab'] as const) {
    test(`a ${how === 'reload' ? 'crash' : 'closed tab'} right after Undo reopens the session at the undone state`, async ({ page, context }, testInfo) => {
      const fixture = testInfo.outputPath('restore.pdf');
      await testPdf(fixture);
      await openFresh(page, fixture);
      await editFirstLine(page);
      await waitForAlignedRecord(page);
      await pinWorkspaceRecord(page);
      await history(page, 'Undo');
      await expect(page.locator(`.oo-pdf-textbox[data-current-text="${EDITED}"]`)).toHaveCount(0);

      const reopened = await reopenedPage(page, context, how);
      await expectOpen(reopened);
      await expect(reopened.locator(`.oo-pdf-textbox[data-current-text="${FIRST}"]`)).toBeVisible({ timeout: 30_000 });
      await expect(reopened.locator(`.oo-pdf-textbox[data-current-text="${EDITED}"]`)).toHaveCount(0);
      await expect(reopened.getByRole('alert', { name: 'Restored with differences' })).toHaveCount(0);
      const undone = await exportText(reopened, `restore-undo-${how}`);
      expect(undone).toContain(FIRST);
      expect(undone).not.toContain('NEU');

      // Redo is still one step and brings the edit back.
      await history(reopened, 'Redo');
      await expect(reopened.locator(`.oo-pdf-textbox[data-current-text="${EDITED}"]`)).toBeVisible({ timeout: 30_000 });
      expect(await exportText(reopened, `restore-undo-redo-${how}`)).toContain(EDITED);
    });
  }

  test('a crash right after Redo reopens the session at the redone state', async ({ page, context }, testInfo) => {
    const fixture = testInfo.outputPath('restore.pdf');
    await testPdf(fixture);
    await openFresh(page, fixture);
    await editFirstLine(page);
    await history(page, 'Undo');
    await waitForAlignedRecord(page);
    await pinWorkspaceRecord(page);
    await history(page, 'Redo');
    await expect(page.locator(`.oo-pdf-textbox[data-current-text="${EDITED}"]`)).toBeVisible();

    const reopened = await reopenedPage(page, context, 'reload');
    await expectOpen(reopened);
    await expect(reopened.locator(`.oo-pdf-textbox[data-current-text="${EDITED}"]`)).toBeVisible({ timeout: 30_000 });
    expect(await exportText(reopened, 'restore-redo')).toContain(EDITED);

    // Undo still steps back once.
    await history(reopened, 'Undo');
    await expect(reopened.locator(`.oo-pdf-textbox[data-current-text="${FIRST}"]`)).toBeVisible({ timeout: 30_000 });
  });

  test('a remaining difference falls back to the state after the step, warns what it replaced and still exports', async ({ page, context }, testInfo) => {
    const fixture = testInfo.outputPath('restore.pdf');
    await testPdf(fixture);
    await openFresh(page, fixture);
    await editFirstLine(page);
    await waitForAlignedRecord(page);
    await pinWorkspaceRecord(page, 'stray-text');
    await history(page, 'Undo');

    const reopened = await reopenedPage(page, context, 'reload');
    await expectOpen(reopened);
    const warning = reopened.getByRole('alert', { name: 'Restored with differences' });
    await expect(warning).toBeVisible({ timeout: 30_000 });
    await expect(warning).toContainText('did not match the restored PDF');
    await expect(warning).toContainText(`text “${FIRST} STRAY” on page 1 (Undo)`);
    await reopened.screenshot({ path: testInfo.outputPath('fallback-warning.png') });
    expect(await reopened.evaluate(() => (window as any).__fernworkPdfSession?.recoveryUiFallbacks)).toBe(1);
    // The state after the Undo wins: the original line, as in the native document.
    await expect(reopened.locator(`.oo-pdf-textbox[data-current-text="${FIRST}"]`)).toBeVisible({ timeout: 30_000 });
    const text = await exportText(reopened, 'restore-fallback');
    expect(text).toContain(FIRST);
    expect(text).not.toContain('NEU');
    expect(text).not.toContain('STRAY');
    expect(text).toContain('Zweite Zeile Welt');

    await warning.getByRole('button', { name: 'Dismiss', exact: true }).click();
    await expect(warning).toHaveCount(0);
  });
});
