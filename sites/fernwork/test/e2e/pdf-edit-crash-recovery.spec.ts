import { expect, Page, test } from '@playwright/test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { PDFArray, PDFDocument, PDFName } from 'pdf-lib';
import { clickAndDownload, extractPdfText, openPdfJsNodeDocument, openPdfTools, parsePdf, switchTab, uploadPdf, openLayers, openPropertySection, selectAllObjects, closeToolsDrawer } from './util';

async function sessionRevision(page: Page) {
  return page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
}

async function waitForRevision(page: Page, before: number) {
  await expect.poll(() => sessionRevision(page), { timeout: 30_000 }).toBe(before + 1);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
}

async function currentText(page: Page, text: string) {
  const locator = page.locator(`.oo-pdf-textbox[data-current-text="${text}"]`).first();
  await expect(locator).toBeVisible({ timeout: 30_000 });
  return locator;
}

async function installAfterBindingFinalizerFault(page: Page) {
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    const controls = {
      armed: false,
      applyRequests: 0,
      mutatedResponses: 0,
      responseHeld: false,
      releaseResponse: null as null | (() => void),
    };
    (window as any).__afterBindingFinalizerFault = controls;

    class AfterBindingFaultWorker {
      private native: Worker;
      private listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
      onmessage: ((this: Worker, event: MessageEvent) => any) | null = null;
      onerror: ((this: AbstractWorker, event: ErrorEvent) => any) | null = null;
      onmessageerror: ((this: Worker, event: MessageEvent) => any) | null = null;

      constructor(url: string | URL, options?: WorkerOptions) {
        this.native = new NativeWorker(url, options);
        for (const type of ['message', 'error', 'messageerror']) {
          this.native.addEventListener(type, event => this.dispatch(type, event));
        }
      }

      private dispatch(type: string, event: Event) {
        const response = (event as MessageEvent).data;
        if (
          type === 'message' &&
          response?.type === 'applyTransaction' &&
          response?.ok === true &&
          controls.armed
        ) {
          controls.armed = false;
          controls.mutatedResponses += 1;
          const data = structuredClone(response);
          const finalEffect = (data.result?.effects || [])
            .filter((effect: any) => effect?.stableId)
            .at(-1);
          if (!finalEffect) throw new Error('The successful worker response has no semantic effect.');
          delete finalEffect.afterBinding;
          finalEffect.afterBindingError = {
            code: 'injected-after-binding-failure',
            message: 'Injected authoritative after-binding failure.',
          };
          controls.responseHeld = true;
          controls.releaseResponse = () => {
            controls.responseHeld = false;
            controls.releaseResponse = null;
            this.deliver(type, new MessageEvent('message', { data }));
          };
          return;
        }
        this.deliver(type, event);
      }

      private deliver(type: string, event: Event) {
        for (const listener of this.listeners.get(type) || []) {
          if (typeof listener === 'function') listener.call(this, event);
          else listener.handleEvent(event);
        }
        const handler = (this as any)[`on${type}`];
        if (typeof handler === 'function') handler.call(this, event);
      }

      postMessage(message: any, transfer?: Transferable[]) {
        if (message?.type === 'applyTransaction') controls.applyRequests += 1;
        this.native.postMessage(message, transfer || []);
      }

      addEventListener(type: string, listener: EventListenerOrEventListenerObject) {
        if (!this.listeners.has(type)) this.listeners.set(type, new Set());
        this.listeners.get(type)!.add(listener);
      }

      removeEventListener(type: string, listener: EventListenerOrEventListenerObject) {
        this.listeners.get(type)?.delete(listener);
      }

      dispatchEvent(event: Event) {
        this.dispatch(event.type, event);
        return !event.defaultPrevented;
      }

      terminate() {
        this.native.terminate();
      }
    }

    Object.defineProperty(window, 'Worker', {
      configurable: true,
      writable: true,
      value: AfterBindingFaultWorker,
    });
  });
}

async function textX(page: Page, text: string) {
  await (await currentText(page, text)).click();
  const inspector = page.locator('.oo-pdf-inspector');
  if (!await inspector.isVisible()) await openLayers(page);
  const item = inspector.locator('.oo-pdf-layer-item.is-active');
  await expect(item).toBeVisible();
  const row = item.locator('.oo-pdf-layer-row');
  if (await row.getAttribute('aria-expanded') !== 'true') await row.click();
  const details = item.locator('.oo-pdf-layer-details');
  const geometry = details.locator('.oo-pdf-geometry-section');
  await openPropertySection(details, 'Position & size');
  const input = geometry.getByLabel('X', { exact: true });
  // At rest the field shows two decimals (PDF-A18): "+24" on that short value moved the text by 24.004 pt. With focus
  // it shows the value to three.
  await input.focus();
  return { input, value: Number(await input.inputValue()) };
}

async function holdWorkspaceAtCurrentRecord(page: Page, omitImportedAnnotations = false) {
  return page.evaluate(async omitAnnotations => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('oo-pdf-workbench', 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const stale = await new Promise<any>((resolve, reject) => {
      const transaction = database.transaction('workspaces', 'readonly');
      const request = transaction.objectStore('workspaces').get('default');
      request.onsuccess = () => resolve(structuredClone(request.result));
      request.onerror = () => reject(request.error);
    });
    database.close();
    if (!stale?.docs?.length) throw new Error('No durable workspace baseline was found.');
    if (omitAnnotations) {
      stale.docs[0].annotations = [];
      stale.docs[0].annotationImportStatus = 'pending';
    }
    const originalPut = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function(this: IDBObjectStore, value: any, key?: IDBValidKey) {
      const nextValue = this.name === 'workspaces' ? structuredClone(stale) : value;
      return arguments.length < 2
        ? originalPut.call(this, nextValue)
        : originalPut.call(this, nextValue, key as any);
    };
    return {
      editVersion: stale.docs[0].editVersion,
      kernelUiRevision: stale.docs[0].kernelUiRevision,
      title: stale.docs[0].metadata?.title || '',
      text: Object.values(stale.docs[0].textEdits || {}).map((edit: any) => edit.text),
    };
  }, omitImportedAnnotations);
}

async function durableWorkspaceTitle(page: Page) {
  return page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('oo-pdf-workbench', 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const record = await new Promise<any>((resolve, reject) => {
      const transaction = database.transaction('workspaces', 'readonly');
      const request = transaction.objectStore('workspaces').get('default');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    database.close();
    return record?.docs?.[0]?.metadata?.title || '';
  });
}

async function durableWorkspaceRevision(page: Page) {
  return page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('oo-pdf-workbench', 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const record = await new Promise<any>((resolve, reject) => {
      const transaction = database.transaction('workspaces', 'readonly');
      const request = transaction.objectStore('workspaces').get('default');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    database.close();
    const document = record?.docs?.find((candidate: any) => candidate.id === record.activeDocId) ||
      record?.docs?.[0];
    return document ? Number(document.kernelUiRevision || 0) : -1;
  });
}

async function durableWorkspaceHasText(page: Page, text: string) {
  return page.evaluate(async expected => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('oo-pdf-workbench', 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const record = await new Promise<any>((resolve, reject) => {
      const transaction = database.transaction('workspaces', 'readonly');
      const request = transaction.objectStore('workspaces').get('default');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    database.close();
    return Object.values(record?.docs?.[0]?.textEdits || {})
      .some((edit: any) => edit?.text === expected);
  }, text);
}

async function markLatestNativeEditDiscarded(page: Page, status: 'pending' | 'rejected') {
  return page.evaluate(async discardedStatus => {
    const openDatabase = (name: string, version: number) => new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(name, version);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const requestResult = <T,>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const transactionDone = (transaction: IDBTransaction) => new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error || new Error('IndexedDB transaction aborted.'));
    });

    const workspaceDb = await openDatabase('oo-pdf-workbench', 1);
    const workspaceRead = workspaceDb.transaction('workspaces', 'readonly');
    const workspace = structuredClone(await requestResult(
      workspaceRead.objectStore('workspaces').get('default'),
    ));
    if (!workspace?.docs?.length) throw new Error('No durable workspace was found.');

    const journalDb = await openDatabase('oo-pdf-engine-journal', 2);
    const journalRead = journalDb.transaction('sessions', 'readonly');
    const records = await requestResult(journalRead.objectStore('sessions').getAll());
    const record = structuredClone(records.find((candidate: any) => candidate?.entries?.length >= 2));
    if (!record) throw new Error('No two-edit native journal was found.');
    const latest = record.entries.at(-1);
    const predecessor = [...record.entries].reverse().find((entry: any) => (
      entry !== latest && entry?.status === 'committed'
    ));
    if (latest?.status !== 'committed' || !predecessor) {
      throw new Error('The native journal does not contain the expected committed edit pair.');
    }
    const doc = workspace.docs.find((candidate: any) => candidate.id === workspace.activeDocId) || workspace.docs[0];
    const latestHistory = doc.historyPast?.at(-1);
    if (
      latestHistory?.__historyTransition?.kernelBacked !== true ||
      !Object.values(doc.textEdits || {}).some((edit: any) => edit?.text === 'DISCARDED NATIVE EDIT')
    ) {
      throw new Error('The durable workspace does not contain the optimistic edit proof.');
    }

    const transition = latest.uiTransition;
    if (!transition?.before || !transition?.after) {
      throw new Error('The discarded native edit has no durable UI transition.');
    }
    const pendingTransition = {
      before: transition.before,
      after: transition.optimisticAfter || transition.after,
      baseUiRevision: transition.baseUiRevision,
    };
    // Seed the exact crash boundary rather than the acknowledged postcommit
    // refinement: React has written the optimistic projection/history, while
    // the native journal row is still pending or has just been rejected.
    for (const [key, value] of Object.entries(pendingTransition.after)) {
      doc[key] = structuredClone(value);
    }
    doc.historyPast[doc.historyPast.length - 1] = {
      ...structuredClone(pendingTransition.before),
      __historyTransition: structuredClone(latestHistory.__historyTransition),
    };
    doc.kernelUiRevision = predecessor.committedRevision;
    const editableCurrent = Object.fromEntries(Object.keys(pendingTransition.after).map(key => [key, doc[key]]));
    const editableHistory = Object.fromEntries(Object.keys(pendingTransition.before).map(key => [key, latestHistory[key]]));
    const canonical = (value: any) => JSON.stringify(value, (_key, item) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
      return Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]]));
    });
    const currentAfterDifferences = Object.keys(pendingTransition.after).filter(key =>
      canonical(editableCurrent[key]) !== canonical(pendingTransition.after[key]));
    const historyBeforeDifferences = Object.keys(pendingTransition.before).filter(key =>
      canonical(editableHistory[key]) !== canonical(pendingTransition.before[key]));
    latest.status = discardedStatus;
    latest.committedRevision = null;
    latest.effectDigest = null;
    latest.rejection = discardedStatus === 'rejected'
      ? { code: 'unsupported-operation', message: 'Injected durable rejection.' }
      : null;
    latest.uiTransition = pendingTransition;

    const originalPut = IDBObjectStore.prototype.put;
    const pinnedWorkspace = structuredClone(workspace);
    IDBObjectStore.prototype.put = function(this: IDBObjectStore, value: any, key?: IDBValidKey) {
      const nextValue = this.name === 'workspaces' ? structuredClone(pinnedWorkspace) : value;
      return arguments.length < 2
        ? originalPut.call(this, nextValue)
        : originalPut.call(this, nextValue, key as any);
    };

    const workspaceWrite = workspaceDb.transaction('workspaces', 'readwrite');
    originalPut.call(workspaceWrite.objectStore('workspaces'), pinnedWorkspace);
    await transactionDone(workspaceWrite);
    const journalWrite = journalDb.transaction('sessions', 'readwrite');
    originalPut.call(journalWrite.objectStore('sessions'), record);
    await transactionDone(journalWrite);
    workspaceDb.close();
    journalDb.close();
    return {
      documentKey: record.documentKey,
      priorRevision: predecessor.committedRevision,
      discardedStatus,
      currentAfterDifferences,
      historyBeforeDifferences,
    };
  }, status);
}

async function pdfTextBaseline(bytes: Buffer, text: string) {
  const pdf = await openPdfJsNodeDocument(bytes);
  const page = await pdf.getPage(1);
  const content = await page.getTextContent();
  const item = content.items.find((candidate: any) => candidate.str === text) as any;
  if (!item) throw new Error(`PDF text item was not found: ${text}`);
  return Number(item.transform[4]);
}

async function pdfTextMatrices(bytes: Buffer, text: string) {
  const pdf = await openPdfJsNodeDocument(bytes);
  const page = await pdf.getPage(1);
  const content = await page.getTextContent();
  const items = content.items.filter((candidate: any) => String(candidate.str || '') !== '') as any[];
  for (let start = 0; start < items.length; start += 1) {
    let joined = '';
    for (let end = start; end < items.length && joined.length <= text.length; end += 1) {
      joined += String(items[end].str || '');
      if (joined === text) {
        return items.slice(start, end + 1).map(item => item.transform.slice(0, 6).map(Number));
      }
    }
  }
  throw new Error(`Complete PDF text run was not found: ${text}; fragments=${JSON.stringify(
    items.map(item => String(item.str || '')),
  )}`);
}

async function createAnnotatedRecoveryFixture(path: string) {
  const document = await PDFDocument.load(
    readFileSync(`${process.cwd()}/test/fixtures/text-basic.pdf`),
    { updateMetadata: false },
  );
  const page = document.getPage(0);
  const appearance = document.context.flateStream(
    'q 0.08 0.42 0.88 rg 0 0 96 64 re f Q',
    {
      Type: 'XObject',
      Subtype: 'Form',
      BBox: [0, 0, 96, 64],
      Resources: {},
    },
  );
  const appearanceRef = document.context.register(appearance);
  const annotationRef = document.context.register(document.context.obj({
    Type: 'Annot',
    Subtype: 'Square',
    NM: 'late-recovery-square',
    Rect: [390, 570, 486, 634],
    C: [0.08, 0.42, 0.88],
    IC: [0.08, 0.42, 0.88],
    F: 4,
    AP: { N: appearanceRef },
  }));
  page.node.set(PDFName.of('Annots'), document.context.obj([annotationRef]));
  writeFileSync(path, await document.save({ useObjectStreams: false }));
}

async function annotationCount(bytes: Buffer) {
  const document = await PDFDocument.load(bytes, { updateMetadata: false });
  const value = document.getPage(0).node.get(PDFName.of('Annots'));
  const annotations = value ? document.context.lookup(value) : null;
  return annotations instanceof PDFArray ? annotations.size() : 0;
}

async function expectImportedRectangle(page: Page) {
  // The layer search is part of the Layers tab (all objects of the page).
  const inspector = await openLayers(page, 'Layers');
  const search = inspector.getByRole('searchbox', { name: 'Find a layer' });
  await search.fill('Rect');
  await expect(inspector.locator('.oo-pdf-layer-row').filter({ hasText: 'Rect' }).first())
    .toBeVisible({ timeout: 30_000 });
  await search.fill('');
}

// XC-1 (2026-11-14): before, such a commit blocked the session for good ("Export the updated PDF and reopen it"),
// Undo and Redo included. It keeps the optimistic view, re-inspects the page and stays editable.
test('a committed edit with a missing authoritative binding stays editable: queued edit, Undo and Redo go on', async ({ page }) => {
  test.setTimeout(120_000);
  await installAfterBindingFinalizerFault(page);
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
  await editor.fill('FINALIZER NATIVE COMMIT');
  await page.evaluate(() => {
    (window as any).__fernworkLastLivePdfRollback = null;
    (window as any).__afterBindingFinalizerFault.armed = true;
  });
  await editor.press('Control+Enter');
  await currentText(page, 'FINALIZER NATIVE COMMIT');
  await expect.poll(
    () => page.evaluate(() => Boolean((window as any).__afterBindingFinalizerFault.responseHeld)),
    { timeout: 30_000 },
  ).toBe(true);

  const firstProjection = page.locator('.oo-pdf-textbox[data-current-text="FINALIZER NATIVE COMMIT"]');
  await firstProjection.dblclick();
  editor = page.locator('.oo-pdf-textbox textarea');
  await editor.fill('QUEUED EDIT COMMITS');
  await editor.press('Control+Enter');
  await page.evaluate(() => (window as any).__afterBindingFinalizerFault.releaseResponse());

  const revision = () => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
  await expect.poll(() => page.evaluate(() => ({
    blocked: (window as any).__fernworkPdfRecovery?.editingBlocked === true,
    applyRequests: Number((window as any).__afterBindingFinalizerFault.applyRequests || 0),
    mutatedResponses: Number((window as any).__afterBindingFinalizerFault.mutatedResponses || 0),
    revision: Number((window as any).__fernworkPdfSession?.revision || 0),
  })), { timeout: 30_000 }).toEqual({
    blocked: false,
    applyRequests: 2,
    mutatedResponses: 1,
    revision: 2,
  });
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
  await currentText(page, 'QUEUED EDIT COMMITS');
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  await expect(page.locator('.oo-pdf-session-notice').filter({ hasText: 'Export the updated PDF' })).toHaveCount(0);
  const durableMarker = await page.evaluate(async () => {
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
      return (record?.entries || []).map((entry: any) => entry?.uiTransitionFinalizationError?.code || '');
    } finally {
      database.close();
    }
  });
  expect(durableMarker).toEqual(['ui-transition-finalization-failed', '']);

  // Undo and Redo go on over the unconfirmed step.
  const exportedText = async (name: string) => extractPdfText((await clickAndDownload(
    page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), name,
  )).bytes);
  for (const [button, from] of [['Undo', 2], ['Undo', 3], ['Redo', 4]] as const) {
    await expect(page.getByRole('button', { name: button, exact: true })).toBeEnabled({ timeout: 30_000 });
    await page.getByRole('button', { name: button, exact: true }).click();
    await expect.poll(revision, { timeout: 30_000 }).toBe(from + 1);
    await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
  }
  await currentText(page, 'FINALIZER NATIVE COMMIT');
  const redone = await exportedText('finalizer-native-commit-redone');
  expect(redone).toContain('FINALIZER NATIVE COMMIT');
  expect(redone).not.toContain('QUEUED EDIT COMMITS');
  expect(await page.evaluate(() => (window as any).__fernworkPdfRecovery?.editingBlocked === true)).toBe(false);

  page.once('dialog', dialog => dialog.accept());
  await page.reload();
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status', 'open', { timeout: 30_000 },
  );
  expect(await page.evaluate(() => (window as any).__fernworkPdfRecovery?.editingBlocked === true)).toBe(false);
  await expect.poll(() => durableWorkspaceHasText(page, 'FINALIZER NATIVE COMMIT'), { timeout: 30_000 }).toBe(true);
  const recovered = await exportedText('finalizer-native-commit-recovered');
  expect(recovered).toContain('FINALIZER NATIVE COMMIT');
  expect(recovered).not.toContain('QUEUED EDIT COMMITS');
});

test('committed journal transition repairs a stale workspace and preserves UI-only history', async ({ page }) => {
  test.setTimeout(120_000);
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

  const original = page.locator('.oo-pdf-textbox[data-source-text*="Hello World"]').first();
  let before = await sessionRevision(page);
  await original.dblclick();
  await original.locator('textarea').fill('CRASH RECOVERY EDIT');
  await original.locator('textarea').press('Control+Enter');
  await waitForRevision(page, before);

  // This ordinary UI-only edit sits between two native transactions. Its
  // history must survive reconciliation and must never consume kernel Undo.
  await switchTab(page, 'metadata');
  await page.getByLabel('Title', { exact: true }).fill('DURABLE UI-ONLY TITLE');
  await expect(page.getByLabel('Title', { exact: true })).toHaveValue('DURABLE UI-ONLY TITLE');
  await expect.poll(() => durableWorkspaceTitle(page), { timeout: 5_000 })
    .toBe('DURABLE UI-ONLY TITLE');
  await switchTab(page, 'document');
  await closeToolsDrawer(page);
  await selectAllObjects(page);

  const initialGeometry = await textX(page, 'CRASH RECOVERY EDIT');
  const movedX = initialGeometry.value + 24;
  const baselineExport = await clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    'crash-baseline-before-gap',
  );
  const baselinePdfX = await pdfTextBaseline(baselineExport.bytes, 'CRASH RECOVERY EDIT');
  expect((await parsePdf(baselineExport.bytes)).getTitle()).toBe('DURABLE UI-ONLY TITLE');

  // Keep every later workspace write pinned to the exact A + UI-only B
  // record. The following native C commit remains durable only in the kernel
  // journal, reproducing a process loss in the commit/workspace gap.
  const stale = await holdWorkspaceAtCurrentRecord(page);
  expect(stale.title).toBe('DURABLE UI-ONLY TITLE');
  expect(stale.text).toContain('CRASH RECOVERY EDIT');
  before = await sessionRevision(page);
  await initialGeometry.input.fill(String(movedX));
  await initialGeometry.input.press('Enter');
  await waitForRevision(page, before);

  await page.reload();
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status', 'open', { timeout: 30_000 },
  );
  await selectAllObjects(page);
  expect((await textX(page, 'CRASH RECOVERY EDIT')).value).toBeCloseTo(movedX, 1);
  await switchTab(page, 'metadata');
  await expect(page.getByLabel('Title', { exact: true })).toHaveValue('DURABLE UI-ONLY TITLE');
  await closeToolsDrawer(page);

  const recovered = await clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    'crash-recovered-native-edit',
  );
  expect(await extractPdfText(recovered.bytes)).toContain('CRASH RECOVERY EDIT');
  expect(await pdfTextBaseline(recovered.bytes, 'CRASH RECOVERY EDIT')).toBeCloseTo(baselinePdfX + 24, 3);
  expect((await parsePdf(recovered.bytes)).getTitle()).toBe('DURABLE UI-ONLY TITLE');

  // Undo C changes the native revision and retains A + B.
  before = await sessionRevision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await waitForRevision(page, before);
  await switchTab(page, 'document');
  await closeToolsDrawer(page);
  await selectAllObjects(page);
  expect((await textX(page, 'CRASH RECOVERY EDIT')).value).toBeCloseTo(initialGeometry.value, 1);
  const afterUndoC = await clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    'crash-after-native-undo',
  );
  expect(await pdfTextBaseline(afterUndoC.bytes, 'CRASH RECOVERY EDIT')).toBeCloseTo(baselinePdfX, 3);
  expect((await parsePdf(afterUndoC.bytes)).getTitle()).toBe('DURABLE UI-ONLY TITLE');

  // Undo B is UI-only: the title changes while the kernel revision does not.
  const beforeUiUndo = await sessionRevision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await switchTab(page, 'metadata');
  await expect(page.getByLabel('Title', { exact: true })).not.toHaveValue('DURABLE UI-ONLY TITLE');
  expect(await sessionRevision(page)).toBe(beforeUiUndo);
  await closeToolsDrawer(page);

  // The remaining native Undo is A and restores the source text.
  before = await sessionRevision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await waitForRevision(page, before);
  await switchTab(page, 'document');
  await closeToolsDrawer(page);
  await selectAllObjects(page);
  await expect(page.locator('.oo-pdf-textbox[data-current-text="Hello World"]')).toBeVisible();
  const finalPdf = await clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    'crash-after-complete-undo',
  );
  const finalText = await extractPdfText(finalPdf.bytes);
  expect(finalText).toContain('Hello World');
  expect(finalText).not.toContain('CRASH RECOVERY EDIT');
});

test('bulk move confirmation bridges a stale workspace into the next edit transition', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const fixture = testInfo.outputPath('bulk-confirmed-recovery-source.pdf');
  const fixtureDocument = await PDFDocument.create();
  const fixturePage = fixtureDocument.addPage([612, 792]);
  fixturePage.drawText('BULK RECOVERY FIRST', { x: 90, y: 690, size: 20 });
  fixturePage.drawText('BULK RECOVERY SECOND', { x: 90, y: 620, size: 20 });
  writeFileSync(fixture, await fixtureDocument.save({ useObjectStreams: false }));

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
    'data-pdf-session-status', 'open', { timeout: 30_000 },
  );
  await selectAllObjects(page);
  const first = page.locator('.oo-pdf-textbox[data-source-text="BULK RECOVERY FIRST"]').first();
  const second = page.locator('.oo-pdf-textbox[data-source-text="BULK RECOVERY SECOND"]').first();
  await expect(first).toBeVisible();
  await expect(second).toBeVisible();
  await first.click();
  await second.click({ modifiers: ['Shift'] });
  await expect(page.locator('.oo-pdf-textbox.is-selected')).toHaveCount(2);

  await expect.poll(() => durableWorkspaceRevision(page), { timeout: 5_000 }).toBe(0);
  const stale = await holdWorkspaceAtCurrentRecord(page);
  expect(Number(stale.kernelUiRevision || 0)).toBe(0);

  let before = await sessionRevision(page);
  await page.keyboard.press('ArrowRight');
  await waitForRevision(page, before);

  const movedFirst = await currentText(page, 'BULK RECOVERY FIRST');
  before = await sessionRevision(page);
  await movedFirst.dblclick();
  await movedFirst.locator('textarea').fill('BULK RECOVERY FOLLOWUP');
  await movedFirst.locator('textarea').press('Control+Enter');
  await waitForRevision(page, before);

  const transitionProof = await page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('oo-pdf-engine-journal', 2);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const records = await new Promise<any[]>((resolve, reject) => {
      const transaction = database.transaction('sessions', 'readonly');
      const request = transaction.objectStore('sessions').getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    database.close();
    const record = records.find(candidate => candidate?.entries?.some((entry: any) => (
      entry.label === 'Move 2 selected objects'
    )));
    const bulk = record?.entries?.find((entry: any) => entry.label === 'Move 2 selected objects');
    const followup = record?.entries?.find((entry: any) => (
      entry !== bulk &&
      Object.values(entry.uiTransition?.after?.textEdits || {}).some((edit: any) => (
        edit?.currentText === 'BULK RECOVERY FOLLOWUP'
      ))
    ));
    const sourceId = Object.keys(bulk?.uiTransition?.after?.textEdits || {}).find(id => (
      followup?.uiTransition?.before?.textEdits?.[id]?.text === 'BULK RECOVERY FIRST'
    ));
    const optimistic = sourceId
      ? bulk?.uiTransition?.optimisticAfter?.textEdits?.[sourceId]
      : null;
    const confirmed = sourceId ? bulk?.uiTransition?.after?.textEdits?.[sourceId] : null;
    const nextBefore = sourceId ? followup?.uiTransition?.before?.textEdits?.[sourceId] : null;
    return {
      bulkRevision: bulk?.committedRevision || 0,
      followupRevision: followup?.committedRevision || 0,
      optimisticHasCommittedState: Boolean(optimistic?.liveCommitted),
      optimisticStableId: optimistic?.liveStableId || '',
      confirmedStableId: confirmed?.liveStableId || '',
      confirmedUiText: confirmed?.liveCommitted?.uiText || '',
      nextBeforeStableId: nextBefore?.liveStableId || '',
      nextBeforeUiText: nextBefore?.liveCommitted?.uiText || '',
    };
  });
  await testInfo.attach('bulk-transition-proof', {
    body: Buffer.from(JSON.stringify(transitionProof, null, 2)), contentType: 'application/json',
  });

  await page.reload();
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status', 'open', { timeout: 30_000 },
  );
  await selectAllObjects(page);
  await currentText(page, 'BULK RECOVERY FOLLOWUP');
  const recovered = await clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    'bulk-confirmed-recovered',
  );
  const recoveredText = await extractPdfText(recovered.bytes);
  expect(recoveredText).toContain('BULK RECOVERY FOLLOWUP');
  expect(recoveredText).toContain('BULK RECOVERY SECOND');

  expect(transitionProof.bulkRevision).toBe(1);
  expect(transitionProof.followupRevision).toBe(2);
  // The optimistic step predicts no committed state. A PDFium line carries its object from the start (U1c,
  // textEditForSelectionMove), so the step may name it before the confirmation, but only as the object the
  // confirmation binds (a PDF.js row named none; the cloud, 20.11., always has the line by then).
  expect(transitionProof.optimisticHasCommittedState).toBe(false);
  expect(transitionProof.confirmedStableId).toBeTruthy();
  expect(['', transitionProof.confirmedStableId]).toContain(transitionProof.optimisticStableId);
  expect(transitionProof.confirmedUiText).toBe('BULK RECOVERY FIRST');
  expect(transitionProof.nextBeforeStableId).toBe(transitionProof.confirmedStableId);
  expect(transitionProof.nextBeforeUiText).toBe(transitionProof.confirmedUiText);
});

test('resize and rotation baselines replay across later moves from a stale workspace', async ({ page }) => {
  test.setTimeout(150_000);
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
  let before = await sessionRevision(page);
  await source.dblclick();
  await source.locator('textarea').fill('TRANSFORM RECOVERY EDIT');
  await source.locator('textarea').press('Control+Enter');
  await waitForRevision(page, before);
  await expect.poll(() => durableWorkspaceHasText(page, 'TRANSFORM RECOVERY EDIT'), { timeout: 5_000 })
    .toBe(true);

  await textX(page, 'TRANSFORM RECOVERY EDIT');
  let activeLayer = page.locator('.oo-pdf-layer-item.is-active');
  let geometry = activeLayer.locator('.oo-pdf-geometry-section');
  const y = geometry.getByLabel('Y', { exact: true });
  before = await sessionRevision(page);
  await y.fill('220');
  await y.press('Enter');
  await waitForRevision(page, before);

  await textX(page, 'TRANSFORM RECOVERY EDIT');
  activeLayer = page.locator('.oo-pdf-layer-item.is-active');
  geometry = activeLayer.locator('.oo-pdf-geometry-section');
  const width = geometry.getByLabel('Width', { exact: true });
  const initialWidth = Number(await width.inputValue());
  expect(initialWidth).toBeGreaterThan(0);

  // Freeze revision A. Every later workspace write is replaced with this
  // record, so resize B, move C, rotation D and move E exist only in the
  // committed kernel journal when the page is reloaded.
  const stale = await holdWorkspaceAtCurrentRecord(page);
  expect(stale.kernelUiRevision).toBeGreaterThan(0);

  const requestedWidth = Number((initialWidth * 1.25).toFixed(3));
  before = await sessionRevision(page);
  await width.fill(String(requestedWidth));
  await width.press('Enter');
  await waitForRevision(page, before);

  let position = await textX(page, 'TRANSFORM RECOVERY EDIT');
  before = await sessionRevision(page);
  await position.input.fill(String(position.value + 11));
  await position.input.press('Enter');
  await waitForRevision(page, before);

  await textX(page, 'TRANSFORM RECOVERY EDIT');
  activeLayer = page.locator('.oo-pdf-layer-item.is-active');
  geometry = activeLayer.locator('.oo-pdf-geometry-section');
  before = await sessionRevision(page);
  await geometry.getByLabel('Angle (°)', { exact: true }).fill('30');
  await geometry.getByLabel('Angle (°)', { exact: true }).press('Enter');
  await waitForRevision(page, before);
  await expect(geometry.getByLabel('Selection angle')).toHaveText('Angle: 30°');

  position = await textX(page, 'TRANSFORM RECOVERY EDIT');
  const finalX = position.value + 7;
  before = await sessionRevision(page);
  await position.input.fill(String(finalX));
  await position.input.press('Enter');
  await waitForRevision(page, before);

  await textX(page, 'TRANSFORM RECOVERY EDIT');
  activeLayer = page.locator('.oo-pdf-layer-item.is-active');
  geometry = activeLayer.locator('.oo-pdf-geometry-section');
  const liveWidth = Number(await geometry.getByLabel('Width', { exact: true }).inputValue());
  const beforeRecovery = await clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    'transform-chain-before-recovery',
  );
  const liveMatrices = await pdfTextMatrices(beforeRecovery.bytes, 'TRANSFORM RECOVERY EDIT');

  await page.reload();
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status', 'open', { timeout: 30_000 },
  );
  await selectAllObjects(page);
  expect((await textX(page, 'TRANSFORM RECOVERY EDIT')).value).toBeCloseTo(finalX, 1);
  activeLayer = page.locator('.oo-pdf-layer-item.is-active');
  geometry = activeLayer.locator('.oo-pdf-geometry-section');
  await expect(geometry.getByLabel('Selection angle')).toHaveText('Angle: 30°');
  expect(Number(await geometry.getByLabel('Width', { exact: true }).inputValue()))
    .toBeCloseTo(liveWidth, 1);

  const recovered = await clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    'transform-chain-after-recovery',
  );
  const recoveredMatrices = await pdfTextMatrices(recovered.bytes, 'TRANSFORM RECOVERY EDIT');
  expect(recoveredMatrices).toHaveLength(liveMatrices.length);
  for (let fragment = 0; fragment < liveMatrices.length; fragment += 1) {
    for (let component = 0; component < 6; component += 1) {
      expect(recoveredMatrices[fragment][component]).toBeCloseTo(liveMatrices[fragment][component], 5);
    }
  }
  expect(await page.evaluate(() => (window as any).__fernworkLastLivePdfError || '')).toBe('');
});

for (const discardedStatus of ['pending', 'rejected'] as const) {
  test(`${discardedStatus} native transition unwinds its durable optimistic UI projection`, async ({ page }) => {
    test.setTimeout(120_000);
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

    const originalPdf = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
      `${discardedStatus}-ui-before`,
    );
    const originalBaseline = await pdfTextBaseline(originalPdf.bytes, 'Hello World');
    const originalGeometry = await textX(page, 'Hello World');
    const movedX = originalGeometry.value + 10;
    let before = await sessionRevision(page);
    await originalGeometry.input.fill(String(movedX));
    await originalGeometry.input.press('Enter');
    await waitForRevision(page, before);

    const moved = await currentText(page, 'Hello World');
    before = await sessionRevision(page);
    await moved.dblclick();
    const editor = page.locator('.oo-pdf-textbox textarea').first();
    await expect(editor).toBeVisible();
    await editor.fill('DISCARDED NATIVE EDIT');
    await editor.press('Control+Enter');
    await waitForRevision(page, before);
    await expect.poll(() => durableWorkspaceHasText(page, 'DISCARDED NATIVE EDIT'), { timeout: 5_000 })
      .toBe(true);

    const injected = await markLatestNativeEditDiscarded(page, discardedStatus);
    expect(injected.priorRevision).toBe(1);
    expect(injected.currentAfterDifferences).toEqual([]);
    expect(injected.historyBeforeDifferences).toEqual([]);
    await page.reload();
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
      'data-pdf-session-status', 'open', { timeout: 30_000 },
    );
    await selectAllObjects(page);
    expect((await textX(page, 'Hello World')).value).toBeCloseTo(movedX, 1);
    await expect(page.locator('.oo-pdf-textbox[data-current-text="DISCARDED NATIVE EDIT"]'))
      .toHaveCount(0);

    const recovered = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
      `${discardedStatus}-ui-recovered`,
    );
    const recoveredText = await extractPdfText(recovered.bytes);
    expect(recoveredText).toContain('Hello World');
    expect(recoveredText).not.toContain('DISCARDED NATIVE EDIT');
    expect(await pdfTextBaseline(recovered.bytes, 'Hello World')).toBeCloseTo(originalBaseline + 10, 3);

    before = await sessionRevision(page);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await waitForRevision(page, before);
    const undone = await clickAndDownload(
      page,
      () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
      `${discardedStatus}-ui-undone`,
    );
    expect(await pdfTextBaseline(undone.bytes, 'Hello World')).toBeCloseTo(originalBaseline, 3);
  });
}

// `slow`: the marks of the file are read only after the changes are back, as on a busy computer. The Undo then went to a state without them.
for (const slow of [false, true]) test(`late native annotation import survives a nonzero recovered UI transition${slow ? ', also when it comes last' : ''}`, async ({ page }, testInfo) => {
  test.setTimeout(150_000);
  if (slow) await page.addInitScript(() => {
    const post = Worker.prototype.postMessage as (...args: any[]) => void;
    Worker.prototype.postMessage = function (this: Worker, ...args: any[]) {
      if (args[0]?.type !== 'extractAnnotations' || !sessionStorage.getItem('slow-marks')) return post.apply(this, args);
      const session = () => document.querySelector('.oo-pdf-viewport')?.getAttribute('data-pdf-session-status');
      const wait = () => { if (session() === 'open') setTimeout(() => post.apply(this, args), 500); else setTimeout(wait, 50); };
      wait();
    } as any;
  });
  const fixture = testInfo.outputPath('late-annotation-recovery-source.pdf');
  await createAnnotatedRecoveryFixture(fixture);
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
    'data-pdf-session-status', 'open', { timeout: 30_000 },
  );
  await selectAllObjects(page);
  await expectImportedRectangle(page);
  await closeToolsDrawer(page);

  const source = page.locator('.oo-pdf-textbox[data-source-text*="Hello World"]').first();
  let before = await sessionRevision(page);
  await source.dblclick();
  await source.locator('textarea').fill('LATE ANNOTATION EDIT');
  await source.locator('textarea').press('Control+Enter');
  await waitForRevision(page, before);
  await expect.poll(() => durableWorkspaceHasText(page, 'LATE ANNOTATION EDIT'), { timeout: 5_000 })
    .toBe(true);

  const geometry = await textX(page, 'LATE ANNOTATION EDIT');
  const baselineX = geometry.value;
  await holdWorkspaceAtCurrentRecord(page, true);
  for (let index = 1; index <= 4; index += 1) {
    before = await sessionRevision(page);
    await geometry.input.fill(String(baselineX + index * 3));
    await geometry.input.press('Enter');
    await waitForRevision(page, before);
  }

  if (slow) await page.evaluate(() => sessionStorage.setItem('slow-marks', '1'));
  await page.reload();
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status', 'open', { timeout: 30_000 },
  );
  await selectAllObjects(page);
  expect((await textX(page, 'LATE ANNOTATION EDIT')).value).toBeCloseTo(baselineX + 12, 1);
  await expectImportedRectangle(page);
  await closeToolsDrawer(page);
  const recovered = await clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    'late-annotation-recovered',
  );
  expect(await annotationCount(recovered.bytes)).toBe(1);
  expect(await extractPdfText(recovered.bytes)).toContain('LATE ANNOTATION EDIT');

  before = await sessionRevision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await waitForRevision(page, before);
  expect((await textX(page, 'LATE ANNOTATION EDIT')).value).toBeCloseTo(baselineX + 9, 1);
  await expectImportedRectangle(page);
});

// journal-saves-hold-every-commit (2026-11-28): the kernel's checkpoint at revision 20 keeps its binding records (one
// per native object, 43 518 on the dense plan's map) in a file beside it, no longer inline in every journal save. A
// reload after it recovers from that checkpoint with those records and replays the edit after it.
test('a reload after the 20th commit recovers from the checkpoint with its binding records (dense plan)', async ({ page }) => {
  test.skip(!existsSync(`${process.cwd()}/test/fixtures/dense-plan.pdf`), 'missing dense-plan.pdf: npm run fixtures');
  test.setTimeout(300_000);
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
  await uploadPdf(page, 'dense-plan.pdf');
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status', 'open', { timeout: 180_000 },
  );
  await selectAllObjects(page);
  const sourceId = await page.locator('.oo-pdf-textbox[data-source-text="Planung Lagerhalle Feldweg"]').first()
    .getAttribute('data-source-id');
  const line = page.locator(`.oo-pdf-textbox[data-source-id="${sourceId}"]`).first();
  const edit = async (text: string) => {
    const before = await sessionRevision(page);
    await line.dblclick();
    await line.locator('textarea').fill(text);
    await line.locator('textarea').press('Control+Enter');
    await waitForRevision(page, before);
  };
  for (let index = 1; index <= 20; index += 1) await edit(`Planung Halle ${index}`);
  // The kernel takes the checkpoint after the 20th commit is published (periodic-checkpoint-holds-its-commit).
  const readRing = () => page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('oo-pdf-engine-journal', 2);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const records = await new Promise<any[]>((resolve, reject) => {
      const request = database.transaction('sessions', 'readonly').objectStore('sessions').getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    database.close();
    const record = records.find(candidate => candidate?.entries?.length >= 20);
    return {
      checkpointRevision: record?.checkpointRevision,
      inline: record?.checkpointBindings?.length ?? -1,
      entries: (record?.checkpointRing || []).map((entry: any) => ({
        revision: entry.revision, inline: entry.bindings?.length ?? -1, count: entry.bindingsCount,
        file: Boolean(entry.bindingsFileName),
      })),
    };
  });
  await expect.poll(async () => (await readRing()).checkpointRevision, { timeout: 30_000 }).toBe(20);
  const ring = await readRing();
  expect(ring.checkpointRevision).toBe(20);
  expect(ring.inline).toBe(0);
  expect(ring.entries).toEqual([{ revision: 20, inline: 0, count: expect.any(Number), file: true }]);
  expect(ring.entries[0].count).toBeGreaterThan(40_000);

  await edit('Planung Halle nach dem Sicherungspunkt');
  await page.reload();
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status', 'open', { timeout: 180_000 },
  );
  const session = await page.evaluate(() => {
    const value = (window as any).__fernworkPdfSession || {};
    return { recoveredFromCheckpoint: value.recoveredFromCheckpoint, recoveredTransactions: value.recoveredTransactions,
      revision: value.revision };
  });
  expect(session).toEqual({ recoveredFromCheckpoint: true, recoveredTransactions: 1, revision: 21 });
  await selectAllObjects(page);
  await expect(page.locator('.oo-pdf-textbox[data-current-text="Planung Halle nach dem Sicherungspunkt"]'))
    .toBeVisible({ timeout: 60_000 });

  // Undo across the reload: the edit after the checkpoint (replayed), then one before it (checkpointed history).
  for (const expected of ['Planung Halle 20', 'Planung Halle 19']) {
    const before = await sessionRevision(page);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await waitForRevision(page, before);
    await expect(page.locator(`.oo-pdf-textbox[data-current-text="${expected}"]`)).toBeVisible({ timeout: 60_000 });
  }
  const saved = await clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    'dense-checkpoint-recovered',
  );
  expect(await extractPdfText(saved.bytes)).toContain('Planung Halle 19');
});
