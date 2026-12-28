import { expect, Page, test } from '@playwright/test';
import { activateSelectTool, clickAndDownload, extractPdfText, openPdfTools, uploadPdf, selectAllObjects, clickDocTab } from './util';

async function revision(page: Page) {
  return page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
}

test('a native commit survives switching to another document while its worker response is delayed', async ({ page }) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => {
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function(message: any, transfer: any = []) {
      if (message?.type === 'applyTransaction' && (window as any).__delayNextTabSwitchCommit) {
        (window as any).__delayNextTabSwitchCommit = false;
        window.setTimeout(() => post.call(this, message, transfer), 700);
        return;
      }
      post.call(this, message, transfer);
    };
  });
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
  await uploadPdf(page, 'text-basic.pdf');
  await uploadPdf(page, 'text-basic.pdf');
  const tabs = page.locator('.oo-pdf-doc-tab');
  await expect(tabs).toHaveCount(2);
  await clickDocTab(tabs.first());
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status', 'open', { timeout: 30_000 },
  );
  await selectAllObjects(page);
  const editedDocumentId = await page.evaluate(() => String((window as any).__fernworkPdfSession?.documentId || ''));

  const source = page.locator('.oo-pdf-textbox[data-source-text*="Hello World"]').first();
  await expect(source).toBeVisible();
  await source.dblclick();
  const editor = source.locator('textarea');
  await editor.fill('PENDING TAB SWITCH EDIT');
  const before = await revision(page);
  await page.evaluate(() => { (window as any).__delayNextTabSwitchCommit = true; });
  await editor.press('Control+Enter');
  await clickDocTab(tabs.nth(1));

  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status', 'open', { timeout: 30_000 },
  );
  await expect(tabs.first().getByLabel('Unsaved changes')).toBeAttached({ timeout: 30_000 });

  await clickDocTab(tabs.first());
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status', 'open', { timeout: 30_000 },
  );
  await expect.poll(
    () => page.evaluate(() => String((window as any).__fernworkPdfSession?.documentId || '')),
    { timeout: 30_000 },
  ).toBe(editedDocumentId);
  const reopenedSelect = page.getByRole('button', { name: 'Edit PDF', exact: true });
  await expect(reopenedSelect).toBeEnabled({ timeout: 30_000 });
  await activateSelectTool(page);
  await expect(page.locator('.oo-pdf-textbox[data-current-text="PENDING TAB SWITCH EDIT"]'))
    .toBeVisible({ timeout: 30_000 });
  expect(await revision(page)).toBeGreaterThanOrEqual(before + 1);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();

  const edited = await clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    'pending-tab-switch-edited',
  );
  expect(await extractPdfText(edited.bytes)).toContain('PENDING TAB SWITCH EDIT');

  const undoRevision = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(undoRevision + 1);
  const undone = await clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    'pending-tab-switch-undone',
  );
  expect(await extractPdfText(undone.bytes)).toContain('Hello World');
  expect(await extractPdfText(undone.bytes)).not.toContain('PENDING TAB SWITCH EDIT');
});

test('a failed post-commit page inspection preserves the native edit, export, and Undo', async ({ page }) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => {
    (window as any).__fernworkPdfDebug = true;
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function(message: any, transfer: any = []) {
      if (message?.type === 'applyTransaction' && (window as any).__failWorkerInspectionAfterCommit) {
        (window as any).__postCommitInspectionArmed = true;
      }
      if (message?.type === 'inspectPage' && (window as any).__postCommitInspectionArmed) {
        (window as any).__postCommitInspectionArmed = false;
        (window as any).__injectedPostCommitInspectionFailures =
          Number((window as any).__injectedPostCommitInspectionFailures || 0) + 1;
        const worker = this;
        queueMicrotask(() => worker.dispatchEvent(new MessageEvent('message', {
          data: {
            protocolVersion: message.protocolVersion,
            requestId: message.requestId,
            type: message.type,
            ok: false,
            sessionId: message.sessionId,
            revision: message.revision,
            transactionId: message.transactionId,
            result: null,
            error: {
              code: 'internal',
              message: 'Injected post-commit inspection failure.',
            },
          },
        })));
        return;
      }
      post.call(this, message, transfer);
    };
  });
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
  await uploadPdf(page, 'text-basic.pdf');
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status', 'open', { timeout: 30_000 },
  );
  await selectAllObjects(page);

  const source = page.locator('.oo-pdf-textbox[data-source-text*="Hello World"]').first();
  await expect(source).toBeVisible();
  await source.dblclick();
  const editor = source.locator('textarea');
  await editor.fill('POST COMMIT INSPECTION EDIT');
  const before = await revision(page);
  await page.evaluate(() => {
    const runtime = (window as any).__fernworkPdfDebugRuntime;
    const inspect = runtime.engine.inspectPage.bind(runtime.engine);
    runtime.engine.inspectPage = (...args: any[]) => {
      if ((window as any).__failInspectionAfterCommit &&
          Number(runtime.engine.revision || 0) > Number((window as any).__failInspectionAfterRevision || 0)) {
        (window as any).__failInspectionAfterCommit = false;
        (window as any).__injectedPostCommitInspectionFailures =
          Number((window as any).__injectedPostCommitInspectionFailures || 0) + 1;
        return Promise.reject(new Error('Injected post-commit inspection failure.'));
      }
      return inspect(...args);
    };
    (window as any).__fernworkLastLivePdfRollback = null;
    (window as any).__fernworkLastLivePdfInspectionWarning = null;
    (window as any).__failInspectionAfterRevision = Number(runtime.engine.revision || 0);
    (window as any).__failInspectionAfterCommit = true;
  });
  await editor.press('Control+Enter');

  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(before + 1);
  await expect(page.locator('.oo-pdf-textbox[data-current-text="POST COMMIT INSPECTION EDIT"]'))
    .toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.oo-pdf-doc-tab').getByLabel('Unsaved changes')).toBeAttached();
  await expect.poll(() => page.evaluate(() => ({
    failures: Number((window as any).__injectedPostCommitInspectionFailures || 0),
    warning: (window as any).__fernworkLastLivePdfInspectionWarning?.code || '',
  })), { timeout: 5_000 }).toEqual({
    failures: 1,
    warning: '',
  });
  const boundary = await page.evaluate(() => ({
    failures: Number((window as any).__injectedPostCommitInspectionFailures || 0),
    rollback: (window as any).__fernworkLastLivePdfRollback,
    warning: (window as any).__fernworkLastLivePdfInspectionWarning,
  }));
  expect(boundary.failures).toBe(1);
  expect(boundary.rollback).toBeNull();
  expect(boundary.warning).toBeNull();
  await expect(page.locator('.toast').filter({ hasText: 'editable objects could not be refreshed' })).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => (
    (window as any).__fernworkLastLivePdfReinspection?.objectCount || 0
  )), { timeout: 10_000 }).toBeGreaterThan(0);

  const edited = await clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    'post-commit-inspection-edited',
  );
  expect(await extractPdfText(edited.bytes)).toContain('POST COMMIT INSPECTION EDIT');
  expect(await extractPdfText(edited.bytes)).not.toContain('Hello World');

  const undoRevision = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(undoRevision + 1);
  const undone = await clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    'post-commit-inspection-undone',
  );
  expect(await extractPdfText(undone.bytes)).toContain('Hello World');
  expect(await extractPdfText(undone.bytes)).not.toContain('POST COMMIT INSPECTION EDIT');
});

test('multiple rapid returns preserve the retiring writer chain before reopening the same document', async ({ page }) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => {
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function(message: any, transfer: any = []) {
      if (message?.type === 'applyTransaction' && (window as any).__delayRapidReturnCommit) {
        (window as any).__delayRapidReturnCommit = false;
        window.setTimeout(() => post.call(this, message, transfer), 3_000);
        return;
      }
      post.call(this, message, transfer);
    };
  });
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
  await uploadPdf(page, 'text-basic.pdf');
  await uploadPdf(page, 'text-basic.pdf');
  const tabs = page.locator('.oo-pdf-doc-tab');
  await clickDocTab(tabs.first());
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status', 'open', { timeout: 30_000 },
  );
  await selectAllObjects(page);

  const source = page.locator('.oo-pdf-textbox[data-source-text*="Hello World"]').first();
  await source.dblclick();
  const editor = source.locator('textarea');
  await editor.fill('RAPID RETURN EDIT');
  const before = await revision(page);
  await page.evaluate(() => { (window as any).__delayRapidReturnCommit = true; });
  await editor.press('Control+Enter');
  // Bounce away and back twice while A0 still owns its delayed native
  // commit. A1 is disposed while it waits for A0, so A2 proves the retirement
  // registry retains the full predecessor chain instead of a quick A1 close.
  for (const tabIndex of [1, 0, 1, 0]) {
    await clickDocTab(tabs.nth(tabIndex));
    await expect(tabs.nth(tabIndex)).toHaveClass(/is-active/);
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
  }

  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status', 'open', { timeout: 30_000 },
  );
  await expect(tabs.first().getByLabel('Unsaved changes')).toBeAttached();
  await selectAllObjects(page);
  await expect(page.locator('.oo-pdf-textbox[data-current-text="RAPID RETURN EDIT"]'))
    .toBeVisible({ timeout: 30_000 });
  expect(await revision(page)).toBe(before + 1);

  const edited = await clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    'rapid-return-edited',
  );
  expect(await extractPdfText(edited.bytes)).toContain('RAPID RETURN EDIT');
  const undoRevision = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(undoRevision + 1);
  const undone = await clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    'rapid-return-undone',
  );
  expect(await extractPdfText(undone.bytes)).toContain('Hello World');
  expect(await extractPdfText(undone.bytes)).not.toContain('RAPID RETURN EDIT');
});

test('a queued optimistic edit cannot be persisted ahead of its native journal entry', async ({ page }) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => {
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function(message: any, transfer: any = []) {
      if (message?.type === 'applyTransaction' && (window as any).__delayFirstQueuedCommit) {
        (window as any).__delayFirstQueuedCommit = false;
        window.setTimeout(() => post.call(this, message, transfer), 3_000);
        return;
      }
      post.call(this, message, transfer);
    };
    const transaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function(storeNames: any, mode?: any, options?: any) {
      const result = transaction.call(this, storeNames, mode, options);
      if (
        (window as any).__holdNextWorkspaceWrite &&
        mode === 'readwrite' &&
        (storeNames === 'workspaces' || (Array.isArray(storeNames) && storeNames.includes('workspaces')))
      ) {
        (window as any).__holdNextWorkspaceWrite = false;
        result.addEventListener('complete', () => {
          (window as any).__workspaceWriteHeld = true;
        });
        // Let IndexedDB durably commit the exact revision-1 baseline, but hold
        // the awaiting application promise at that boundary. Work for edit 2
        // therefore cannot create even a pending journal row before reload.
        Object.defineProperty(result, 'oncomplete', {
          configurable: true,
          get: () => null,
          set: () => {},
        });
      }
      return result;
    };
  });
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
  await uploadPdf(page, 'text-basic.pdf');
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status', 'open', { timeout: 30_000 },
  );
  await selectAllObjects(page);
  const source = page.locator('.oo-pdf-textbox[data-source-text*="Hello World"]').first();

  await source.dblclick();
  let editor = source.locator('textarea');
  await editor.fill('FIRST DURABLE QUEUED EDIT');
  await page.evaluate(() => { (window as any).__delayFirstQueuedCommit = true; });
  await editor.press('Control+Enter');
  await expect(page.locator('.oo-pdf-textbox[data-current-text="FIRST DURABLE QUEUED EDIT"]'))
    .toBeVisible();

  const firstProjection = page.locator('.oo-pdf-textbox[data-current-text="FIRST DURABLE QUEUED EDIT"]');
  await firstProjection.dblclick();
  editor = page.locator('.oo-pdf-textbox textarea');
  await editor.fill('SECOND SPECULATIVE QUEUED EDIT');
  await page.evaluate(() => { (window as any).__holdNextWorkspaceWrite = true; });
  await editor.press('Control+Enter');

  await expect.poll(
    () => page.evaluate(() => Boolean((window as any).__workspaceWriteHeld)),
    { timeout: 30_000 },
  ).toBe(true);
  const durableBoundary = await page.evaluate(async () => {
    const documentId = String((window as any).__fernworkPdfSession?.documentId || '');
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('oo-pdf-engine-journal', 2);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      const record = await new Promise<any>((resolve, reject) => {
        const request = database.transaction('sessions').objectStore('sessions').get(documentId);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const workspaceDatabase = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('oo-pdf-workbench', 1);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const workspace = await new Promise<any>((resolve, reject) => {
        const request = workspaceDatabase.transaction('workspaces')
          .objectStore('workspaces').get('default');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      workspaceDatabase.close();
      const durableDoc = workspace?.docs?.find((doc: any) => doc.id === documentId);
      return {
        documentId,
        entries: (record?.entries || []).map((entry: any) => ({
          status: entry.status,
          revision: entry.committedRevision ?? null,
        })),
        kernelUiRevision: Number(durableDoc?.kernelUiRevision || 0),
        texts: Object.values(durableDoc?.textEdits || {}).map((edit: any) => edit?.text),
      };
    } finally {
      database.close();
    }
  });
  expect(durableBoundary.documentId).not.toBe('');
  expect(durableBoundary.entries).toEqual([{ status: 'committed', revision: 1 }]);
  expect(durableBoundary.kernelUiRevision).toBe(1);
  expect(durableBoundary.texts).toEqual(['FIRST DURABLE QUEUED EDIT']);

  // Reload after edit 2's revision-1 baseline write but before it can create a
  // pending journal entry. The stored projection and native journal both end
  // at commit 1, so edit 2 must never appear after recovery.
  page.once('dialog', dialog => dialog.accept());
  await page.reload();
  await openPdfTools(page, 'document');
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status', 'open', { timeout: 30_000 },
  );
  await selectAllObjects(page);
  await expect(page.locator('.oo-pdf-textbox[data-current-text="FIRST DURABLE QUEUED EDIT"]'))
    .toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.oo-pdf-textbox[data-current-text="SECOND SPECULATIVE QUEUED EDIT"]'))
    .toHaveCount(0);
  expect(await revision(page)).toBe(1);

  const recovered = await clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    'queued-first-recovered',
  );
  expect(await extractPdfText(recovered.bytes)).toContain('FIRST DURABLE QUEUED EDIT');
  expect(await extractPdfText(recovered.bytes)).not.toContain('SECOND SPECULATIVE QUEUED EDIT');
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(2);
  const undone = await clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    'queued-first-undone',
  );
  expect(await extractPdfText(undone.bytes)).toContain('Hello World');
  expect(await extractPdfText(undone.bytes)).not.toContain('FIRST DURABLE QUEUED EDIT');
});

test('a retiring document commit preserves another document pending edit baseline', async ({ page }) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => {
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function(message: any, transfer: any = []) {
      if (message?.type === 'applyTransaction' && (window as any).__crossDocumentCommitsArmed) {
        const index = Number((window as any).__crossDocumentCommitIndex || 0);
        (window as any).__crossDocumentCommitIndex = index + 1;
        if (index === 0) {
          const worker = this;
          (window as any).__releaseRetiringDocumentCommit = () => post.call(worker, message, transfer);
          return;
        }
        if (index === 1) {
          window.setTimeout(() => post.call(this, message, transfer), 6_000);
          return;
        }
      }
      post.call(this, message, transfer);
    };
  });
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
  await uploadPdf(page, 'text-basic.pdf');
  await uploadPdf(page, 'text-basic.pdf');
  const tabs = page.locator('.oo-pdf-doc-tab');
  await clickDocTab(tabs.first());
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status', 'open', { timeout: 30_000 },
  );
  await selectAllObjects(page);
  const firstDocumentId = await page.evaluate(() => String((window as any).__fernworkPdfSession?.documentId || ''));
  await page.evaluate(() => { (window as any).__crossDocumentCommitsArmed = true; });
  let source = page.locator('.oo-pdf-textbox[data-source-text*="Hello World"]').first();
  await source.dblclick();
  let editor = source.locator('textarea');
  await editor.fill('RETIRING DOCUMENT EDIT');
  await editor.press('Control+Enter');

  await clickDocTab(tabs.nth(1));
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status', 'open', { timeout: 30_000 },
  );
  await selectAllObjects(page);
  const secondDocumentId = await page.evaluate(() => String((window as any).__fernworkPdfSession?.documentId || ''));
  expect(secondDocumentId).not.toBe(firstDocumentId);
  source = page.locator('.oo-pdf-textbox[data-source-text*="Hello World"]').first();
  await source.dblclick();
  editor = source.locator('textarea');
  await editor.fill('ACTIVE DOCUMENT PENDING EDIT');
  await editor.press('Control+Enter');
  await expect.poll(
    () => page.evaluate(() => typeof (window as any).__releaseRetiringDocumentCommit),
  ).toBe('function');
  await page.evaluate(() => (window as any).__releaseRetiringDocumentCommit());

  await expect(tabs.first().getByLabel('Unsaved changes')).toBeAttached({ timeout: 30_000 });
  await expect.poll(async () => page.evaluate(async ({ firstDocumentId, secondDocumentId }) => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('oo-pdf-workbench', 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      const workspace = await new Promise<any>((resolve, reject) => {
        const request = database.transaction('workspaces').objectStore('workspaces').get('default');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const texts = (documentId: string) => Object.values(
        workspace?.docs?.find((doc: any) => doc.id === documentId)?.textEdits || {},
      ).map((edit: any) => edit?.text);
      return {
        first: texts(firstDocumentId),
        second: texts(secondDocumentId),
      };
    } finally {
      database.close();
    }
  }, { firstDocumentId, secondDocumentId }), { timeout: 30_000 }).toEqual({
    first: ['RETIRING DOCUMENT EDIT'],
    second: [],
  });

  await expect(tabs.nth(1).getByLabel('Unsaved changes')).toBeAttached({ timeout: 30_000 });
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(1);
  const secondExport = await clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    'cross-document-active-edited',
  );
  expect(await extractPdfText(secondExport.bytes)).toContain('ACTIVE DOCUMENT PENDING EDIT');
  await clickDocTab(tabs.first());
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status', 'open', { timeout: 30_000 },
  );
  const firstExport = await clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    'cross-document-retired-edited',
  );
  expect(await extractPdfText(firstExport.bytes)).toContain('RETIRING DOCUMENT EDIT');
});
