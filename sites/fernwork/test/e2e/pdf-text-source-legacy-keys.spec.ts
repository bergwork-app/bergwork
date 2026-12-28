// U1d4 (Umbau "eine Identität, ein Zustand", Rückmeldung 20.11.): text keys are the PDFium line's
// (`<page>:txt:native:<stableId>`); old PDF.js index keys (`<page>:txt:<index>`) are neither read nor converted. A
// workspace written before carries no version on its document entry (persistence/workspace-version.js): it is refused
// when the editor opens, with a notice that says what happened and what to do, and leaves storage with its journal.
// Nothing of it is restored, nothing silently.
import { expect, Page, test } from '@playwright/test';
import { openPdfTools, selectAllObjects, uploadPdf } from './util';

test.use({ trace: 'off', video: 'off' });

async function sessionRevision(page: Page) {
  return page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
}

async function workspaceDocs(page: Page): Promise<any[]> {
  return page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('oo-pdf-workbench', 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const record = await new Promise<any>((resolve, reject) => {
      const request = database.transaction('workspaces', 'readonly').objectStore('workspaces').get('default');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    database.close();
    return (record?.docs || []).map((doc: any) => ({
      id: doc.id, name: doc.name, workspaceVersion: doc.workspaceVersion, textEdits: doc.textEdits || {},
    }));
  });
}

async function journalKeys(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('oo-pdf-engine-journal');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    if (!database.objectStoreNames.contains('sessions')) { database.close(); return []; }
    const keys = await new Promise<IDBValidKey[]>((resolve, reject) => {
      const request = database.transaction('sessions', 'readonly').objectStore('sessions').getAllKeys();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    database.close();
    return keys.map(String);
  });
}

test('a workspace stored before the Umbau (no version, old text keys) is refused with a notice', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/');
  await page.evaluate(async () => {
    localStorage.clear();
    localStorage.setItem('oo-pdf-snap', 'off');
    localStorage.setItem('oo-pdf-mini-toolbar', 'off');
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
  await uploadPdf(page, 'text-basic.pdf');
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await selectAllObjects(page);

  // An unsaved edit: the entry and its journal are in storage, with this version.
  const line = page.locator('.oo-pdf-textbox[data-source-text*="Hello World"]').first();
  await expect(line).toBeVisible({ timeout: 30_000 });
  const before = await sessionRevision(page);
  await line.dblclick();
  await line.locator('textarea').press('Control+A');
  await line.locator('textarea').fill('OLD WORKSPACE EDIT');
  await line.locator('textarea').press('Control+Enter');
  await expect.poll(() => sessionRevision(page), { timeout: 30_000 }).toBeGreaterThan(before);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
  await expect.poll(async () => {
    const [doc] = await workspaceDocs(page);
    return doc && Object.values(doc.textEdits).some((edit: any) => (edit?.currentText ?? edit?.text) === 'OLD WORKSPACE EDIT')
      ? doc.workspaceVersion : null;
  }, { timeout: 15_000 }).toBe(1);
  const [stored] = await workspaceDocs(page);
  await expect.poll(() => journalKeys(page), { timeout: 15_000 }).toContain(stored.id);

  // The same entry as an older version wrote it: no version field, the edit under its PDF.js index key. Every later
  // write of this page is pinned to it (pattern: pdf-edit-crash-recovery.spec.ts), so only the reload reads it.
  await page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('oo-pdf-workbench', 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const record = await new Promise<any>((resolve, reject) => {
      const request = database.transaction('workspaces', 'readonly').objectStore('workspaces').get('default');
      request.onsuccess = () => resolve(structuredClone(request.result));
      request.onerror = () => reject(request.error);
    });
    const doc = record.docs[0];
    delete doc.workspaceVersion;
    const pageId = String(doc.pages?.[0]?.id || 'p1');
    doc.textEdits = Object.fromEntries(Object.entries(doc.textEdits || {}).map(([key, edit]: [string, any]) => [
      key.includes(':txt:native:') ? `${pageId}:txt:0` : key, edit,
    ]));
    const originalPut = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (this: IDBObjectStore, value: any, key?: IDBValidKey) {
      const nextValue = this.name === 'workspaces' ? structuredClone(record) : value;
      return arguments.length < 2 ? originalPut.call(this, nextValue) : originalPut.call(this, nextValue, key as any);
    };
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction('workspaces', 'readwrite');
      transaction.objectStore('workspaces').put(record);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
    database.close();
  });
  expect((await workspaceDocs(page))[0].workspaceVersion).toBeUndefined();

  await page.reload();
  // What happened and what to do, until dismissed.
  const notice = page.locator('.toast, .oo-toast').filter({ hasText: 'was not reopened' });
  await expect(notice).toBeVisible({ timeout: 30_000 });
  await expect(notice).toContainText('“text-basic');
  await expect(notice).toContainText('unsaved changes come from an older version of the PDF editor and cannot be taken over');
  await expect(notice).toContainText('Open the PDF again to keep working on it.');
  // Nothing of it is open, and nothing of it stays in storage.
  await expect(page.locator('.oo-pdf-textbox')).toHaveCount(0);
  await expect(page.locator('.oo-pdf-empty')).toBeVisible();
  await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(0);
  await expect.poll(async () => (await workspaceDocs(page)).length, { timeout: 15_000 }).toBe(0);
  await expect.poll(() => journalKeys(page), { timeout: 15_000 }).not.toContain(stored.id);
  await page.waitForTimeout(3_000);
  await expect(notice).toBeVisible();

  // Refused once: the next start is clean.
  await page.reload();
  await expect(page.locator('.oo-pdf-textbox')).toHaveCount(0);
  await page.waitForTimeout(2_000);
  await expect(page.locator('.toast, .oo-toast').filter({ hasText: 'was not reopened' })).toHaveCount(0);

  // The PDF opens again as a new document.
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'text-basic.pdf');
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await selectAllObjects(page);
  await expect(page.locator('.oo-pdf-textbox[data-source-text*="Hello World"]').first()).toBeVisible({ timeout: 30_000 });
});
