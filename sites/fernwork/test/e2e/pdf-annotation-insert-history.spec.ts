import { expect, Page, test } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFString, StandardFonts } from 'pdf-lib';
import { clickAndDownload, openPdfJsNodeDocument, openPdfTools, uploadPdf, selectAllObjects, selectPdfTool, openPropertySection, closeToolsDrawer } from './util';

async function revision(page: Page) {
  return page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
}

async function waitForCommit(page: Page, before: number) {
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(before + 1);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
}

async function exportPdf(page: Page, name: string) {
  return clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    name,
  );
}

async function pdfTextX(bytes: Buffer, text: string) {
  const document = await openPdfJsNodeDocument(bytes);
  const content = await (await document.getPage(1)).getTextContent();
  const item = content.items.find((candidate: any) => candidate.str === text) as any;
  if (!item) throw new Error(`Missing exported PDF text: ${text}`);
  return Number(item.transform[4]);
}

async function pdfAnnotationCount(bytes: Buffer) {
  const document = await PDFDocument.load(bytes, { updateMetadata: false });
  const value = document.getPage(0).node.get(PDFName.of('Annots'));
  const annotations = value ? document.context.lookup(value) : null;
  return annotations instanceof PDFArray ? annotations.size() : 0;
}

async function pdfAnnotationContents(bytes: Buffer) {
  const document = await PDFDocument.load(bytes, { updateMetadata: false });
  const value = document.getPage(0).node.get(PDFName.of('Annots'));
  const annotations = value ? document.context.lookup(value) : null;
  if (!(annotations instanceof PDFArray)) return [];
  return Array.from({ length: annotations.size() }, (_, index) => {
    const annotation = annotations.lookup(index, PDFDict);
    const contents = annotation.get(PDFName.of('Contents'));
    return contents instanceof PDFString || contents instanceof PDFHexString
      ? contents.decodeText()
      : '';
  });
}

async function pinCurrentWorkspaceWrites(page: Page) {
  return page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('oo-pdf-workbench', 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const workspace = await new Promise<any>((resolve, reject) => {
      const transaction = database.transaction('workspaces', 'readonly');
      const request = transaction.objectStore('workspaces').get('default');
      request.onsuccess = () => resolve(structuredClone(request.result));
      request.onerror = () => reject(request.error);
    });
    database.close();
    if (!workspace?.docs?.length) throw new Error('No durable workspace baseline was found.');
    const originalPut = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function(this: IDBObjectStore, value: any, key?: IDBValidKey) {
      const nextValue = this.name === 'workspaces' ? structuredClone(workspace) : value;
      return arguments.length < 2
        ? originalPut.call(this, nextValue)
        : originalPut.call(this, nextValue, key as any);
    };
    return {
      editVersion: Number(workspace.docs[0]?.editVersion || 0),
      kernelUiRevision: Number(workspace.docs[0]?.kernelUiRevision || 0),
      annotationCount: workspace.docs[0]?.annotations?.length || 0,
    };
  });
}

async function resetAndOpen(page: Page, source: string = 'text-basic.pdf') {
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
  await uploadPdf(page, source);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status', 'open', { timeout: 30_000 },
  );
  await selectAllObjects(page);
  await closeToolsDrawer(page);
}

async function createImportedFreeTextFixture(path: string) {
  const document = await PDFDocument.create();
  const pdfPage = document.addPage([612, 792]);
  const font = await document.embedFont(StandardFonts.Helvetica);
  const appearance = document.context.flateStream(
    'q BT /FImported 16 Tf 0 0 0 rg 8 28 Td (BASE TEXT) Tj ET Q',
    {
      Type: 'XObject',
      Subtype: 'Form',
      FormType: 1,
      BBox: [0, 0, 240, 60],
      Resources: { Font: { FImported: font.ref } },
    },
  );
  const appearanceRef = document.context.register(appearance);
  const freeText = document.context.obj({
    Type: 'Annot',
    Subtype: 'FreeText',
    Rect: [72, 600, 312, 660],
    Contents: PDFHexString.fromText('BASE TEXT'),
    DA: PDFString.of('/FImported 16 Tf 0 0 0 rg'),
    AP: { N: appearanceRef },
    F: 4,
  });
  const defaultAppearance = freeText.get(PDFName.of('DA'));
  expect(defaultAppearance).toBeInstanceOf(PDFString);
  expect((defaultAppearance as PDFString).decodeText()).toBe('/FImported 16 Tf 0 0 0 rg');
  pdfPage.node.set(PDFName.of('Annots'), document.context.obj([
    document.context.register(freeText),
  ]));
  writeFileSync(path, await document.save({ useObjectStreams: false }));
}

async function nudgeHelloRight(page: Page) {
  const text = page.locator('.oo-pdf-textbox[data-source-text*="Hello World"]').first();
  await expect(text).toBeVisible();
  await text.focus();
  const before = await revision(page);
  await page.keyboard.press('ArrowRight');
  await waitForCommit(page, before);
}

async function drawRectangle(page: Page) {
  const surface = page.locator('.oo-pdf-page-surface').first();
  const box = await surface.boundingBox();
  expect(box).toBeTruthy();
  const before = await revision(page);
  await selectPdfTool(page, 'Rect');
  await page.mouse.move(box!.x + 180, box!.y + 300);
  await page.mouse.down();
  await page.mouse.move(box!.x + 270, box!.y + 365, { steps: 5 });
  await page.mouse.up();
  return { before };
}

async function beginImmediateComment(page: Page, text: string) {
  const surface = page.locator('.oo-pdf-page-surface').first();
  const box = await surface.boundingBox();
  expect(box).toBeTruthy();
  const before = await revision(page);
  await selectPdfTool(page, 'Comment');
  await page.mouse.click(box!.x + box!.width * 0.72, box!.y + box!.height * 0.32);
  const textarea = page.locator('.oo-pdf-comment-popover textarea').first();
  await expect(textarea).toBeVisible({ timeout: 5_000 });
  // Submit the text immediately. This intentionally overlaps the annotation
  // insert response with the queued annotation update.
  await textarea.fill(text);
  await textarea.blur();
  return before;
}

async function addImmediateComment(page: Page, text: string) {
  const before = await beginImmediateComment(page, text);
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBeGreaterThanOrEqual(before + 2);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
}

async function addPausedComment(page: Page) {
  const surface = page.locator('.oo-pdf-page-surface').first();
  const box = await surface.boundingBox();
  expect(box).toBeTruthy();
  const before = await revision(page);
  await selectPdfTool(page, 'Comment');
  await page.mouse.click(box!.x + box!.width * 0.68, box!.y + box!.height * 0.38);
  const textarea = page.locator('.oo-pdf-comment-popover textarea').first();
  await expect(textarea).toBeVisible({ timeout: 5_000 });
  await textarea.fill('A');
  await page.waitForTimeout(1_000);
  await textarea.pressSequentially('B');
  await textarea.blur();
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBeGreaterThanOrEqual(before + 2);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
}

async function installNextTransactionRejector(page: Page) {
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    const controls: {
      remaining: number,
      hold: boolean,
      release: null | (() => void),
      holdSuccessful: number,
      releaseSuccessful: null | (() => void),
      heldSuccessfulRequestIds: Set<string>,
    } = {
      remaining: 0,
      hold: false,
      release: null,
      holdSuccessful: 0,
      releaseSuccessful: null,
      heldSuccessfulRequestIds: new Set(),
    };
    (window as any).__annotationInsertFault = controls;
    class RejectingWorker {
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
        if (
          type === 'message' &&
          (event as MessageEvent).data?.ok === true &&
          controls.heldSuccessfulRequestIds.delete(String((event as MessageEvent).data?.requestId || ''))
        ) {
          controls.releaseSuccessful = () => this.deliver(type, event);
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
        if (message?.type === 'applyTransaction' && controls.remaining > 0) {
          controls.remaining -= 1;
          const response = {
            protocolVersion: message.protocolVersion,
            requestId: message.requestId,
            type: message.type,
            ok: false,
            sessionId: message.sessionId,
            revision: message.revision,
            transactionId: message.transactionId,
            result: null,
            error: { code: 'transaction-rejected', message: 'Injected annotation insert rejection.' },
          };
          const reject = () => queueMicrotask(() =>
            this.dispatch('message', new MessageEvent('message', { data: response })));
          if (controls.hold) controls.release = reject;
          else reject();
          return;
        }
        if (message?.type === 'applyTransaction' && controls.holdSuccessful > 0) {
          controls.holdSuccessful -= 1;
          controls.heldSuccessfulRequestIds.add(String(message.requestId || ''));
        }
        this.native.postMessage(message, transfer || []);
      }
      addEventListener(type: string, listener: EventListenerOrEventListenerObject) {
        if (!this.listeners.has(type)) this.listeners.set(type, new Set());
        this.listeners.get(type)!.add(listener);
      }
      removeEventListener(type: string, listener: EventListenerOrEventListenerObject) {
        this.listeners.get(type)?.delete(listener);
      }
      dispatchEvent(event: Event) { this.dispatch(event.type, event); return !event.defaultPrevented; }
      terminate() { this.native.terminate(); }
    }
    Object.defineProperty(window, 'Worker', { configurable: true, writable: true, value: RejectingWorker });
  });
}

test('fresh rectangle insertion is one kernel-backed Undo step', { tag: '@critical' }, async ({ page }) => {
  test.setTimeout(120_000);
  await resetAndOpen(page);
  const original = await exportPdf(page, 'insert-history-original');
  const originalX = await pdfTextX(original.bytes, 'Hello World');
  await nudgeHelloRight(page);
  const { before: beforeInsert } = await drawRectangle(page);
  await waitForCommit(page, beforeInsert);
  const inserted = await exportPdf(page, 'insert-history-inserted');
  expect(await pdfAnnotationCount(inserted.bytes)).toBe(1);
  expect(await pdfTextX(inserted.bytes, 'Hello World')).toBeCloseTo(originalX + 1, 3);

  let before = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await waitForCommit(page, before);
  const afterInsertUndo = await exportPdf(page, 'insert-history-annotation-undone');
  expect(await pdfAnnotationCount(afterInsertUndo.bytes)).toBe(0);
  expect(await pdfTextX(afterInsertUndo.bytes, 'Hello World')).toBeCloseTo(originalX + 1, 3);

  before = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await waitForCommit(page, before);
  const afterMoveUndo = await exportPdf(page, 'insert-history-move-undone');
  expect(await pdfAnnotationCount(afterMoveUndo.bytes)).toBe(0);
  expect(await pdfTextX(afterMoveUndo.bytes, 'Hello World')).toBeCloseTo(originalX, 3);
});

test('immediate comment text survives insert acknowledgement, reload, and native Undo lineage', async ({ page }) => {
  test.setTimeout(120_000);
  await resetAndOpen(page);
  await addImmediateComment(page, 'DURABLE COMMENT TEXT');

  await page.reload();
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status', 'open', { timeout: 30_000 },
  );
  await selectAllObjects(page);
  const comment = page.locator('.oo-pdf-object.type-comment').first();
  await expect(comment).toBeVisible();
  await comment.click();
  await expect(page.locator('.oo-pdf-comment-popover textarea').first())
    .toHaveValue('DURABLE COMMENT TEXT');
  const recovered = await exportPdf(page, 'comment-race-recovered');
  expect(await pdfAnnotationCount(recovered.bytes)).toBe(1);
  expect(await pdfAnnotationContents(recovered.bytes)).toEqual(['DURABLE COMMENT TEXT']);

  let before = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await waitForCommit(page, before);
  const afterTextUndo = await exportPdf(page, 'comment-race-text-undone');
  expect(await pdfAnnotationCount(afterTextUndo.bytes)).toBe(1);
  expect(await pdfAnnotationContents(afterTextUndo.bytes)).toEqual(['']);

  before = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await waitForCommit(page, before);
  const afterInsertUndo = await exportPdf(page, 'comment-race-insert-undone');
  expect(await pdfAnnotationCount(afterInsertUndo.bytes)).toBe(0);
  expect(await pdfAnnotationContents(afterInsertUndo.bytes)).toEqual([]);
});

test('paused comment typing remains one native text Undo followed by insertion Undo', async ({ page }) => {
  test.setTimeout(120_000);
  await resetAndOpen(page);
  await addPausedComment(page);

  await page.reload();
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status', 'open', { timeout: 30_000 },
  );
  await selectAllObjects(page);
  const comment = page.locator('.oo-pdf-object.type-comment').first();
  await comment.click();
  const textarea = page.locator('.oo-pdf-comment-popover textarea').first();
  await expect(textarea).toHaveValue('AB');
  const recovered = await exportPdf(page, 'comment-pause-recovered');
  expect(await pdfAnnotationCount(recovered.bytes)).toBe(1);
  expect(await pdfAnnotationContents(recovered.bytes)).toEqual(['AB']);

  let before = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await waitForCommit(page, before);
  await expect(page.locator('.oo-pdf-object.type-comment')).toHaveCount(1);
  await page.locator('.oo-pdf-object.type-comment').first().click();
  await expect(page.locator('.oo-pdf-comment-popover textarea').first()).toHaveValue('');
  const revisionBeforeNoopExport = await revision(page);
  const afterTextUndo = await exportPdf(page, 'comment-pause-text-undone');
  expect(await revision(page)).toBe(revisionBeforeNoopExport);
  expect(await pdfAnnotationCount(afterTextUndo.bytes)).toBe(1);
  expect(await pdfAnnotationContents(afterTextUndo.bytes)).toEqual(['']);

  before = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await waitForCommit(page, before);
  await expect(page.locator('.oo-pdf-object.type-comment')).toHaveCount(0);
  const afterInsertUndo = await exportPdf(page, 'comment-pause-insert-undone');
  expect(await pdfAnnotationCount(afterInsertUndo.bytes)).toBe(0);
  expect(await pdfAnnotationContents(afterInsertUndo.bytes)).toEqual([]);
});

test('paused text recovers when insert and update journals outrun the workspace snapshot', async ({ page }) => {
  test.setTimeout(120_000);
  await installNextTransactionRejector(page);
  await resetAndOpen(page);
  await page.evaluate(() => { (window as any).__annotationInsertFault.holdSuccessful = 1; });

  const surface = page.locator('.oo-pdf-page-surface').first();
  const box = await surface.boundingBox();
  expect(box).toBeTruthy();
  const before = await revision(page);
  await selectPdfTool(page, 'Comment');
  await page.mouse.click(box!.x + box!.width * 0.68, box!.y + box!.height * 0.38);
  const textarea = page.locator('.oo-pdf-comment-popover textarea').first();
  await expect(textarea).toBeVisible();
  await textarea.fill('A');
  await page.waitForTimeout(1_000);
  await textarea.pressSequentially('B');
  await textarea.blur();
  const pinned = await pinCurrentWorkspaceWrites(page);
  expect(pinned.annotationCount).toBe(0);
  await page.evaluate(() => {
    const controls = (window as any).__annotationInsertFault;
    const release = controls.releaseSuccessful;
    controls.releaseSuccessful = null;
    if (typeof release !== 'function') throw new Error('The held annotation insert was not captured.');
    release();
  });
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBeGreaterThanOrEqual(before + 2);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });

  await page.reload();
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status', 'open', { timeout: 30_000 },
  );
  await selectAllObjects(page);
  const recoveredComment = page.locator('.oo-pdf-object.type-comment').first();
  await expect(recoveredComment).toBeVisible();
  await recoveredComment.click();
  await expect(page.locator('.oo-pdf-comment-popover textarea').first()).toHaveValue('AB');
  const recovered = await exportPdf(page, 'comment-pause-crash-recovered');
  expect(await pdfAnnotationContents(recovered.bytes)).toEqual(['AB']);

  let revisionBeforeUndo = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await waitForCommit(page, revisionBeforeUndo);
  const afterTextUndo = await exportPdf(page, 'comment-pause-crash-text-undone');
  expect(await pdfAnnotationContents(afterTextUndo.bytes)).toEqual(['']);

  revisionBeforeUndo = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await waitForCommit(page, revisionBeforeUndo);
  const afterInsertUndo = await exportPdf(page, 'comment-pause-crash-insert-undone');
  expect(await pdfAnnotationContents(afterInsertUndo.bytes)).toEqual([]);
});

test('unblurred comment draft is never persisted as an acknowledged insert', async ({ page }) => {
  test.setTimeout(120_000);
  await installNextTransactionRejector(page);
  await resetAndOpen(page);
  await page.evaluate(() => { (window as any).__annotationInsertFault.holdSuccessful = 1; });

  const surface = page.locator('.oo-pdf-page-surface').first();
  const box = await surface.boundingBox();
  expect(box).toBeTruthy();
  const before = await revision(page);
  await selectPdfTool(page, 'Comment');
  await page.mouse.click(box!.x + box!.width * 0.64, box!.y + box!.height * 0.42);
  const textarea = page.locator('.oo-pdf-comment-popover textarea').first();
  await expect(textarea).toBeVisible();
  await textarea.fill('UNCOMMITTED DRAFT');
  await expect.poll(() => page.evaluate(() =>
    typeof (window as any).__annotationInsertFault.releaseSuccessful === 'function'
  )).toBe(true);
  await page.evaluate(() => {
    const controls = (window as any).__annotationInsertFault;
    const release = controls.releaseSuccessful;
    controls.releaseSuccessful = null;
    if (typeof release !== 'function') throw new Error('The held successful insert was not captured.');
    release();
  });
  await waitForCommit(page, before);

  await page.reload();
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status', 'open', { timeout: 30_000 },
  );
  await selectAllObjects(page);
  const recoveredComment = page.locator('.oo-pdf-object.type-comment').first();
  await expect(recoveredComment).toBeVisible();
  await recoveredComment.click();
  await expect(page.locator('.oo-pdf-comment-popover textarea').first()).toHaveValue('');
  expect(await pdfAnnotationCount((await exportPdf(page, 'comment-unblurred-recovered')).bytes)).toBe(1);

  const beforeUndo = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await waitForCommit(page, beforeUndo);
  await expect(page.locator('.oo-pdf-object.type-comment')).toHaveCount(0);
  expect(await pdfAnnotationCount((await exportPdf(page, 'comment-unblurred-undone')).bytes)).toBe(0);
});

test('rejected rectangle insertion rolls back and preserves an earlier native edit on export', async ({ page }) => {
  test.setTimeout(120_000);
  await installNextTransactionRejector(page);
  await resetAndOpen(page);
  const original = await exportPdf(page, 'insert-rejection-original');
  const originalX = await pdfTextX(original.bytes, 'Hello World');
  await nudgeHelloRight(page);
  await page.evaluate(() => { (window as any).__annotationInsertFault.remaining = 1; });
  const { before } = await drawRectangle(page);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
  expect(await revision(page)).toBe(before);
  await expect(page.locator('.oo-pdf-object.type-rect')).toHaveCount(0);

  const exported = await exportPdf(page, 'insert-rejection-preserved-edit');
  expect(await pdfAnnotationCount(exported.bytes)).toBe(0);
  expect(await pdfTextX(exported.bytes, 'Hello World')).toBeCloseTo(originalX + 1, 3);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();
});

test('rejected comment insert with queued typing leaves no phantom UI or native history', async ({ page }) => {
  test.setTimeout(120_000);
  await installNextTransactionRejector(page);
  await resetAndOpen(page);
  const original = await exportPdf(page, 'comment-insert-rejection-original');
  const originalX = await pdfTextX(original.bytes, 'Hello World');
  await nudgeHelloRight(page);

  await page.evaluate(() => {
    (window as any).__annotationInsertFault.remaining = 1;
    (window as any).__annotationInsertFault.hold = true;
  });
  const beforeReject = await beginImmediateComment(page, 'PHANTOM COMMENT');
  await page.evaluate(() => {
    const controls = (window as any).__annotationInsertFault;
    controls.hold = false;
    const release = controls.release;
    controls.release = null;
    if (typeof release !== 'function') throw new Error('The held annotation rejection was not captured.');
    release();
  });
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
  expect(await revision(page)).toBe(beforeReject);
  await expect(page.locator('.oo-pdf-object.type-comment')).toHaveCount(0);
  // Its words are kept until the user decides; discarded, nothing of the comment is left.
  const kept = page.getByRole('alert', { name: 'Text not applied' });
  await expect(kept).toContainText('“PHANTOM COMMENT” is kept');
  await kept.getByRole('button', { name: 'Discard' }).click();
  await expect(kept).toHaveCount(0);
  const rejected = await exportPdf(page, 'comment-insert-rejection');
  expect(await pdfAnnotationCount(rejected.bytes)).toBe(0);
  expect(await pdfTextX(rejected.bytes, 'Hello World')).toBeCloseTo(originalX + 1, 3);

  await page.reload();
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status', 'open', { timeout: 30_000 },
  );
  await expect(page.locator('.oo-pdf-object.type-comment')).toHaveCount(0);
  const reopened = await exportPdf(page, 'comment-insert-rejection-reopened');
  expect(await pdfAnnotationCount(reopened.bytes)).toBe(0);
  expect(await pdfTextX(reopened.bytes, 'Hello World')).toBeCloseTo(originalX + 1, 3);

  const beforeUndo = await revision(page);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await waitForCommit(page, beforeUndo);
  const undone = await exportPdf(page, 'comment-insert-rejection-prior-edit-undone');
  expect(await pdfAnnotationCount(undone.bytes)).toBe(0);
  expect(await pdfTextX(undone.bytes, 'Hello World')).toBeCloseTo(originalX, 3);
});

test('Layers Comment and Title drafts cancel on Escape without committing on focus alone', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const fixture = testInfo.outputPath('layers-annotation-text-escape.pdf');
  await createImportedFreeTextFixture(fixture);
  await resetAndOpen(page, fixture);
  await addImmediateComment(page, 'BASE COMMENT');

  const drawer = page.locator('.oo-pdf-drawer');
  if ((await drawer.getAttribute('class'))?.includes('is-open')) {
    await page.locator('.oo-pdf-drawer').getByRole('button', { name: 'Close', exact: true }).click();
  }
  const layersButton = page.getByRole('button', { name: 'Properties', exact: true });
  const inspector = page.locator('.oo-pdf-inspector');
  if (await layersButton.getAttribute('aria-pressed') !== 'true') await layersButton.click();
  await expect(inspector).toBeVisible();
  await openPropertySection(inspector.locator('.oo-pdf-layer-item.is-active'), 'Content');
  const comment = inspector.getByRole('textbox', { name: 'Comment', exact: true });
  const title = inspector.getByRole('textbox', { name: 'Title', exact: true });
  await expect(comment).toBeVisible();
  const originalTitle = await title.inputValue();
  const beforeFocusOnly = await revision(page);
  await comment.focus();
  await comment.press('Tab');
  await page.waitForTimeout(300);
  expect(await revision(page)).toBe(beforeFocusOnly);

  await comment.fill('CANCELLED COMMENT');
  await comment.press('Escape');
  await comment.press('Escape');
  await expect(comment).toHaveValue('BASE COMMENT');
  expect(await revision(page)).toBe(beforeFocusOnly);
  const afterCommentEscape = await pdfAnnotationContents((await exportPdf(page, 'layers-comment-escape')).bytes);
  expect(afterCommentEscape).toEqual(expect.arrayContaining(['BASE TEXT', 'BASE COMMENT']));
  expect(afterCommentEscape).not.toContain('CANCELLED COMMENT');

  await title.fill('CANCELLED TITLE');
  await title.press('Escape');
  await title.press('Escape');
  await expect(title).toHaveValue(originalTitle);
  expect(await revision(page)).toBe(beforeFocusOnly);

  await title.fill('NEXT TITLE');
  await title.press('Tab');
  await waitForCommit(page, beforeFocusOnly);
  expect(await pdfAnnotationContents((await exportPdf(page, 'layers-comment-title-next-edit')).bytes))
    .toEqual(expect.arrayContaining(['BASE TEXT', 'BASE COMMENT']));
});
