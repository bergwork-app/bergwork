import { expect, Page, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { availableCommand, clickAndDownload, extractPdfText, openPdfJsNodeDocument, openPdfTools, uploadPdf, validatePdfWithRequiredQpdf, selectAllObjects, closeToolsDrawer } from './util';

type HistoryDepths = {
  undo: number;
  redo: number;
};

type HistoryState = {
  ui: HistoryDepths & {
    kernelBackedUndo: number;
    kernelBackedRedo: number;
  };
  kernel: HistoryDepths & {
    canUndo: boolean;
    canRedo: boolean;
  };
};

async function installTransientUndoRejector(page: Page) {
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    const controls = {
      armed: false,
      rejectedUndoRequests: 0,
    };
    (window as any).__historyRetryFault = controls;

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
        for (const listener of this.listeners.get(type) || []) {
          if (typeof listener === 'function') listener.call(this, event);
          else listener.handleEvent(event);
        }
        const handler = (this as any)[`on${type}`];
        if (typeof handler === 'function') handler.call(this, event);
      }

      postMessage(message: any, transfer?: Transferable[]) {
        const isUndo = message?.type === 'applyTransaction' &&
          String(message?.transactionId || '').startsWith('undo-');
        if (controls.armed && isUndo) {
          controls.armed = false;
          controls.rejectedUndoRequests += 1;
          const response = {
            protocolVersion: message.protocolVersion,
            requestId: message.requestId,
            type: message.type,
            ok: false,
            sessionId: message.sessionId,
            revision: message.revision,
            transactionId: message.transactionId,
            result: null,
            error: {
              code: 'transaction-rejected',
              message: 'Injected transient Undo rejection before worker mutation.',
            },
          };
          queueMicrotask(() => this.dispatch(
            'message',
            new MessageEvent('message', { data: response }),
          ));
          return;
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
      value: RejectingWorker,
    });
  });
}

async function resetAndOpen(page: Page) {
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
    'data-pdf-session-status',
    'open',
    { timeout: 30_000 },
  );
  await selectAllObjects(page);
  await closeToolsDrawer(page);
}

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

type TextGeometry = {
  text: string;
  transform: number[];
  width: number;
  height: number;
};

type PdfGeometry = {
  width: number;
  height: number;
  rotation: number;
  texts: TextGeometry[];
};

async function pdfGeometry(bytes: Buffer): Promise<PdfGeometry[]> {
  const document = await openPdfJsNodeDocument(bytes);
  try {
    const pages: PdfGeometry[] = [];
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
      const page = await document.getPage(pageNumber);
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      pages.push({
        width: viewport.width,
        height: viewport.height,
        rotation: viewport.rotation,
        texts: content.items
          .filter((item: any) => typeof item?.str === 'string')
          .map((item: any) => ({
            text: item.str,
            transform: [...item.transform],
            width: Number(item.width),
            height: Number(item.height),
          })),
      });
    }
    return pages;
  } finally {
    await document.destroy();
  }
}

function expectSamePdfGeometry(actual: PdfGeometry[], expected: PdfGeometry[], label: string) {
  expect(actual, `${label} page count`).toHaveLength(expected.length);
  for (const [pageIndex, page] of actual.entries()) {
    const baseline = expected[pageIndex];
    expect(page.rotation, `${label} page ${pageIndex + 1} rotation`).toBe(baseline.rotation);
    expect(page.width, `${label} page ${pageIndex + 1} width`).toBeCloseTo(baseline.width, 5);
    expect(page.height, `${label} page ${pageIndex + 1} height`).toBeCloseTo(baseline.height, 5);
    expect(page.texts.map(item => item.text), `${label} page ${pageIndex + 1} text`).toEqual(
      baseline.texts.map(item => item.text),
    );
    expect(page.texts, `${label} page ${pageIndex + 1} text-run count`).toHaveLength(baseline.texts.length);
    for (const [textIndex, text] of page.texts.entries()) {
      const baselineText = baseline.texts[textIndex];
      expect(text.width, `${label} text ${textIndex + 1} width`).toBeCloseTo(baselineText.width, 5);
      expect(text.height, `${label} text ${textIndex + 1} height`).toBeCloseTo(baselineText.height, 5);
      expect(text.transform, `${label} text ${textIndex + 1} transform length`).toHaveLength(6);
      for (let index = 0; index < 6; index += 1) {
        expect(text.transform[index], `${label} text ${textIndex + 1} transform[${index}]`)
          .toBeCloseTo(baselineText.transform[index], 5);
      }
    }
  }
}

function firstPageRaster(path: string) {
  const directory = mkdtempSync(join(tmpdir(), 'fernwork-history-retry-'));
  const prefix = join(directory, 'page');
  execFileSync('pdftocairo', ['-f', '1', '-l', '1', '-png', '-singlefile', '-r', '144', path, prefix]);
  return readFileSync(`${prefix}.png`);
}

function expectValidWithQpdfWhenAvailable(path: string) {
  if (availableCommand('qpdf', ['--version'])) {
    expect(validatePdfWithRequiredQpdf(path)).toBe('qpdf');
  }
}

function stablePdfContainer(bytes: Buffer) {
  return Buffer.from(bytes.toString('latin1').replace(
    /(\/ID\s*\[\s*<[0-9a-f]+>\s*)<[0-9a-f]+>(\s*\])/giu,
    '$1<volatile-instance-id>$2',
  ), 'latin1');
}

async function historyState(page: Page): Promise<HistoryState> {
  return page.evaluate(() => {
    const host = document.querySelector('#pdf-workbench-root') as any;
    const containerKey = host && Object.keys(host).find(key => key.startsWith('__reactContainer$'));
    const root = containerKey ? host[containerKey] : null;
    const documentId = String((window as any).__fernworkPdfSession?.documentId || '');
    const pending = root ? [root] : [];
    let activeDocument: any = null;
    let activeRuntime: any = null;

    while (pending.length) {
      const fiber: any = pending.pop();
      if (fiber.child) pending.push(fiber.child);
      if (fiber.sibling) pending.push(fiber.sibling);
      for (let hook = fiber.memoizedState; hook && typeof hook === 'object'; hook = hook.next) {
        const value = hook.memoizedState;
        if (!activeDocument && Array.isArray(value)) {
          activeDocument = value.find(candidate => (
            candidate?.id === documentId && Array.isArray(candidate.historyPast)
          )) || null;
        }
        const runtimeCandidate = value?.documentId === documentId && value?.kernel
          ? value
          : value?.current?.documentId === documentId && value.current?.kernel
            ? value.current
            : null;
        if (!activeRuntime && runtimeCandidate) {
          activeRuntime = runtimeCandidate;
        }
      }
    }

    if (!activeDocument) throw new Error('Could not locate the active UI history.');
    if (!activeRuntime?.kernel) throw new Error('Could not locate the active kernel history.');

    const kernelDepths = { undo: 0, redo: 0 };
    for (const entry of activeRuntime.kernel.entries || []) {
      if (entry?.status !== 'committed') continue;
      const mode = entry.historyMode || 'edit';
      if (mode === 'edit') {
        kernelDepths.undo += 1;
        kernelDepths.redo = 0;
      } else if (mode === 'undo') {
        kernelDepths.undo -= 1;
        kernelDepths.redo += 1;
      } else if (mode === 'redo') {
        kernelDepths.redo -= 1;
        kernelDepths.undo += 1;
      }
    }

    const historyPast = activeDocument.historyPast || [];
    const historyFuture = activeDocument.historyFuture || [];
    return {
      ui: {
        undo: historyPast.length,
        redo: historyFuture.length,
        kernelBackedUndo: historyPast.filter((snapshot: any) => (
          snapshot?.__historyTransition?.kernelBacked === true
        )).length,
        kernelBackedRedo: historyFuture.filter((snapshot: any) => (
          snapshot?.__historyTransition?.kernelBacked === true
        )).length,
      },
      kernel: {
        ...kernelDepths,
        canUndo: Boolean(activeRuntime.kernel.canUndo),
        canRedo: Boolean(activeRuntime.kernel.canRedo),
      },
    };
  });
}

test('a rejected native Undo preserves both histories and Retry completes exact Undo/Redo', async ({ page }, testInfo) => {
  test.setTimeout(150_000);
  await installTransientUndoRejector(page);
  await resetAndOpen(page);

  const text = page.locator('.oo-pdf-textbox[data-source-text*="Hello World"]').first();
  await expect(text).toBeVisible({ timeout: 30_000 });
  const original = await exportPdf(page, 'history-retry-original');
  const originalText = await extractPdfText(original.bytes);
  const originalGeometry = await pdfGeometry(original.bytes);
  const originalRaster = firstPageRaster(original.path);
  expect(originalText).toContain('Hello World');

  const beforeDelete = await revision(page);
  await text.click();
  await page.keyboard.press('Delete');
  await waitForCommit(page, beforeDelete);
  await expect(text).toHaveCount(0);
  const edited = await exportPdf(page, 'history-retry-edited');
  const editedText = await extractPdfText(edited.bytes);
  const editedGeometry = await pdfGeometry(edited.bytes);
  const editedRaster = firstPageRaster(edited.path);
  expect(editedText).not.toContain('Hello World');
  expect(edited.bytes.equals(original.bytes)).toBe(false);
  expect(editedRaster.equals(originalRaster)).toBe(false);

  const historyAfterEdit = await historyState(page);
  expect(historyAfterEdit).toEqual({
    ui: { undo: 1, redo: 0, kernelBackedUndo: 1, kernelBackedRedo: 0 },
    kernel: { undo: 1, redo: 0, canUndo: true, canRedo: false },
  });

  await page.evaluate(() => { (window as any).__historyRetryFault.armed = true; });
  await page.getByRole('button', { name: 'Undo', exact: true }).click();

  const blocked = page.locator('.oo-pdf-history-blocked');
  await expect(blocked).toBeVisible({ timeout: 30_000 });
  await expect(blocked).toHaveAttribute('role', 'alert');
  await expect(blocked).toContainText('Injected transient Undo rejection before worker mutation.');
  await expect(blocked.getByRole('button', { name: 'Retry Undo', exact: true })).toBeVisible();
  await expect(blocked.getByRole('button', { name: 'Dismiss', exact: true })).toBeVisible();
  await expect(page.locator('.oo-pdf-shell')).toHaveAttribute('data-pdf-undo-state', 'blocked');
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
  await expect(blocked.getByRole('button', { name: 'Retry Undo', exact: true })).toBeEnabled();
  expect(await revision(page)).toBe(beforeDelete + 1);
  expect(await page.evaluate(() => (window as any).__historyRetryFault.rejectedUndoRequests)).toBe(1);

  const desktopViewport = page.viewportSize();
  await page.screenshot({
    path: testInfo.outputPath('history-retry-blocked-desktop.png'),
    fullPage: false,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(blocked).toBeVisible();
  await expect(blocked.getByRole('button', { name: 'Retry Undo', exact: true })).toBeVisible();
  await expect(blocked.getByRole('button', { name: 'Dismiss', exact: true })).toBeVisible();
  const mobileLayout = await page.evaluate(() => {
    const alert = document.querySelector('.oo-pdf-history-blocked')?.getBoundingClientRect();
    // The floating canvas toolbar replaced the old object filter bar at the bottom.
    const toolbar = document.querySelector('.oo-pdf-toolbar')?.getBoundingClientRect();
    if (!alert || !toolbar) throw new Error('The mobile history alert or canvas toolbar is missing.');
    const rect = (value: DOMRect) => ({
      left: value.left,
      top: value.top,
      right: value.right,
      bottom: value.bottom,
    });
    return {
      alert: rect(alert),
      toolbar: rect(toolbar),
      viewport: { width: window.innerWidth, height: window.innerHeight },
      buttonLabelsFit: [...document.querySelectorAll('.oo-pdf-history-blocked button')].every(button => button.scrollWidth <= button.clientWidth + 1),
    };
  });
  expect(mobileLayout.buttonLabelsFit, 'Retry and Dismiss labels must remain fully visible').toBe(true);
  expect(mobileLayout.alert.left).toBeGreaterThanOrEqual(0);
  expect(mobileLayout.alert.top).toBeGreaterThanOrEqual(0);
  expect(mobileLayout.alert.right).toBeLessThanOrEqual(mobileLayout.viewport.width);
  expect(mobileLayout.alert.bottom).toBeLessThanOrEqual(mobileLayout.viewport.height);
  expect(mobileLayout.alert.bottom, 'mobile alert must stay above the canvas toolbar')
    .toBeLessThanOrEqual(mobileLayout.toolbar.top);
  await page.screenshot({
    path: testInfo.outputPath('history-retry-blocked-mobile-390.png'),
    fullPage: false,
  });
  if (desktopViewport) await page.setViewportSize(desktopViewport);

  // The rejected request never reached the native worker: the document and
  // both the UI and semantic-kernel stack positions remain exactly as edited.
  expect(await historyState(page)).toEqual(historyAfterEdit);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Redo', exact: true })).toBeDisabled();
  const afterRejectedUndo = await exportPdf(page, 'history-retry-after-rejection');
  expect(stablePdfContainer(afterRejectedUndo.bytes).equals(stablePdfContainer(edited.bytes))).toBe(true);
  expect(await extractPdfText(afterRejectedUndo.bytes)).toBe(editedText);
  expectSamePdfGeometry(await pdfGeometry(afterRejectedUndo.bytes), editedGeometry, 'rejected Undo');
  expect(firstPageRaster(afterRejectedUndo.path).equals(editedRaster)).toBe(true);

  const beforeRetry = await revision(page);
  await blocked.getByRole('button', { name: 'Retry Undo', exact: true }).click();
  await waitForCommit(page, beforeRetry);
  await expect(blocked).toHaveCount(0);
  await expect(page.locator('.oo-pdf-shell')).toHaveAttribute('data-pdf-undo-state', 'ready');
  await expect(text).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Redo', exact: true })).toBeEnabled();
  expect(await historyState(page)).toEqual({
    ui: { undo: 0, redo: 1, kernelBackedUndo: 0, kernelBackedRedo: 1 },
    kernel: { undo: 0, redo: 1, canUndo: false, canRedo: true },
  });
  const restored = await exportPdf(page, 'history-retry-restored');
  expect(await extractPdfText(restored.bytes)).toBe(originalText);
  expectSamePdfGeometry(await pdfGeometry(restored.bytes), originalGeometry, 'retried Undo');
  expect(firstPageRaster(restored.path).equals(originalRaster)).toBe(true);
  expectValidWithQpdfWhenAvailable(restored.path);

  const beforeRedo = await revision(page);
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await waitForCommit(page, beforeRedo);
  await expect(text).toHaveCount(0);
  expect(await historyState(page)).toEqual({
    ui: { undo: 1, redo: 0, kernelBackedUndo: 1, kernelBackedRedo: 0 },
    kernel: { undo: 1, redo: 0, canUndo: true, canRedo: false },
  });
  const redone = await exportPdf(page, 'history-retry-redone');
  expect(await extractPdfText(redone.bytes)).toBe(editedText);
  expectSamePdfGeometry(await pdfGeometry(redone.bytes), editedGeometry, 'Redo');
  expect(firstPageRaster(redone.path).equals(editedRaster)).toBe(true);
  expectValidWithQpdfWhenAvailable(redone.path);
  expect(await page.evaluate(() => (window as any).__historyRetryFault.rejectedUndoRequests)).toBe(1);
});

test('edit, nudge and delete retain exact native text states through the full Undo and Redo chain', async ({ page }) => {
  test.setTimeout(180_000);
  await resetAndOpen(page);

  const original = await exportPdf(page, 'history-chain-original');
  const originalText = await extractPdfText(original.bytes);
  const originalGeometry = await pdfGeometry(original.bytes);
  expect(originalText).toContain('Hello World');

  const replacement = 'Fable history chain';
  const source = page.locator('.oo-pdf-textbox[data-source-text*="Hello World"]').first();
  await expect(source).toBeVisible({ timeout: 30_000 });
  await source.dblclick();
  const beforeEdit = await revision(page);
  await source.locator('textarea').fill(replacement);
  await source.locator('textarea').press('Control+Enter');
  await waitForCommit(page, beforeEdit);

  const editedObject = page.locator(`.oo-pdf-textbox[data-current-text="${replacement}"]`).first();
  await expect(editedObject).toBeVisible();
  const edited = await exportPdf(page, 'history-chain-edited');
  const editedText = await extractPdfText(edited.bytes);
  const editedGeometry = await pdfGeometry(edited.bytes);
  expect(editedText).toContain(replacement);
  expect(editedText).not.toContain('Hello World');

  const beforeNudge = await revision(page);
  await editedObject.press('ArrowRight');
  await waitForCommit(page, beforeNudge);
  const nudged = await exportPdf(page, 'history-chain-nudged');
  const nudgedGeometry = await pdfGeometry(nudged.bytes);
  const editedRun = editedGeometry[0].texts.find(item => item.text.includes(replacement));
  const nudgedRun = nudgedGeometry[0].texts.find(item => item.text.includes(replacement));
  expect(editedRun).toBeTruthy();
  expect(nudgedRun).toBeTruthy();
  for (let index = 0; index < 4; index += 1) {
    expect(nudgedRun!.transform[index], `nudge must preserve matrix component ${index}`)
      .toBeCloseTo(editedRun!.transform[index], 5);
  }
  expect(nudgedRun!.transform[4], 'ArrowRight must change the exported baseline x').not
    .toBeCloseTo(editedRun!.transform[4], 5);
  expect(nudgedRun!.transform[5], 'ArrowRight must preserve the exported baseline y')
    .toBeCloseTo(editedRun!.transform[5], 5);

  const beforeDelete = await revision(page);
  await editedObject.press('Delete');
  await waitForCommit(page, beforeDelete);
  await expect(editedObject).toHaveCount(0);
  const deleted = await exportPdf(page, 'history-chain-deleted');
  const deletedText = await extractPdfText(deleted.bytes);
  const deletedGeometry = await pdfGeometry(deleted.bytes);
  expect(deletedText).not.toContain(replacement);
  expect(await historyState(page)).toEqual({
    ui: { undo: 3, redo: 0, kernelBackedUndo: 3, kernelBackedRedo: 0 },
    kernel: { undo: 3, redo: 0, canUndo: true, canRedo: false },
  });

  const historyStep = async (direction: 'Undo' | 'Redo') => {
    const before = await revision(page);
    await page.getByRole('button', { name: direction, exact: true }).click();
    await waitForCommit(page, before);
    await expect(page.locator('.oo-pdf-shell')).toHaveAttribute('data-pdf-undo-state', 'ready');
  };

  await historyStep('Undo');
  await expect(editedObject).toBeVisible({ timeout: 30_000 });
  const undoDelete = await exportPdf(page, 'history-chain-undo-delete');
  expectSamePdfGeometry(await pdfGeometry(undoDelete.bytes), nudgedGeometry, 'Undo delete');
  expect(await historyState(page)).toEqual({
    ui: { undo: 2, redo: 1, kernelBackedUndo: 2, kernelBackedRedo: 1 },
    kernel: { undo: 2, redo: 1, canUndo: true, canRedo: true },
  });

  await historyStep('Undo');
  const undoNudge = await exportPdf(page, 'history-chain-undo-nudge');
  expectSamePdfGeometry(await pdfGeometry(undoNudge.bytes), editedGeometry, 'Undo nudge');
  expect(await historyState(page)).toEqual({
    ui: { undo: 1, redo: 2, kernelBackedUndo: 1, kernelBackedRedo: 2 },
    kernel: { undo: 1, redo: 2, canUndo: true, canRedo: true },
  });

  await historyStep('Undo');
  await expect(page.locator('.oo-pdf-textbox[data-source-text*="Hello World"]')).toBeVisible();
  const undoEdit = await exportPdf(page, 'history-chain-undo-edit');
  expect(await extractPdfText(undoEdit.bytes)).toBe(originalText);
  expectSamePdfGeometry(await pdfGeometry(undoEdit.bytes), originalGeometry, 'Undo edit');
  expect(await historyState(page)).toEqual({
    ui: { undo: 0, redo: 3, kernelBackedUndo: 0, kernelBackedRedo: 3 },
    kernel: { undo: 0, redo: 3, canUndo: false, canRedo: true },
  });

  await historyStep('Redo');
  const redoEdit = await exportPdf(page, 'history-chain-redo-edit');
  expectSamePdfGeometry(await pdfGeometry(redoEdit.bytes), editedGeometry, 'Redo edit');

  await historyStep('Redo');
  const redoNudge = await exportPdf(page, 'history-chain-redo-nudge');
  expectSamePdfGeometry(await pdfGeometry(redoNudge.bytes), nudgedGeometry, 'Redo nudge');

  await historyStep('Redo');
  await expect(editedObject).toHaveCount(0);
  const redoDelete = await exportPdf(page, 'history-chain-redo-delete');
  expect(await extractPdfText(redoDelete.bytes)).toBe(deletedText);
  expectSamePdfGeometry(await pdfGeometry(redoDelete.bytes), deletedGeometry, 'Redo delete');
  expect(await historyState(page)).toEqual({
    ui: { undo: 3, redo: 0, kernelBackedUndo: 3, kernelBackedRedo: 0 },
    kernel: { undo: 3, redo: 0, canUndo: true, canRedo: false },
  });
  expectValidWithQpdfWhenAvailable(redoDelete.path);
});
