import { expect, Page, test } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { extractPdfText, openPdfTools, uploadPdf, selectAllObjects } from './util';

// When a PDF change fails after native state changed, the session pauses
// editing and export. The banner must name the real cause, offer content-free
// diagnostics and reopen the document at its last successfully saved change.

async function fixture(path: string) {
  const document = await PDFDocument.create();
  const sheet = document.addPage([612, 792]);
  const font = await document.embedFont(StandardFonts.Helvetica);
  sheet.drawText('KEEP A', { x: 72, y: 690, size: 22, font, color: rgb(0.08, 0.1, 0.18) });
  sheet.drawText('KEEP B', { x: 280, y: 690, size: 22, font, color: rgb(0.08, 0.1, 0.18) });
  writeFileSync(path, await document.save({ useObjectStreams: false }));
}

// Answers the next applyTransaction the way the worker answers a mutation
// that failed after it had started: session-tainted, with the original cause.
async function installTaintInjector(page: Page) {
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    const controls = { taintNext: false };
    (window as any).__pdfTaintFault = controls;
    (window as any).__copiedDiagnostics = null;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text: string) => { (window as any).__copiedDiagnostics = text; } },
    });
    class TaintingWorker {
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
        if (message?.type === 'applyTransaction' && controls.taintNext) {
          controls.taintNext = false;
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
              code: 'session-tainted',
              message: 'A PDF mutation failed after native state changed. Reopen the PDF before editing or exporting.',
              details: {
                originalCode: 'pdfium-failure',
                originalMessage: 'The original PDF font resource could not be retained.',
              },
            },
          };
          queueMicrotask(() => this.dispatch('message', new MessageEvent('message', { data: response })));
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
    Object.defineProperty(window, 'Worker', { configurable: true, writable: true, value: TaintingWorker });
  });
}

const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));

async function editText(page: Page, from: string, to: string) {
  const box = page.locator(`.oo-pdf-textbox[data-source-text="${from}"]`).first();
  await expect(box).toBeVisible({ timeout: 30_000 });
  await box.dblclick();
  await box.locator('textarea').fill(to);
  await box.locator('textarea').press('Control+Enter');
}

test('a paused session names its cause, copies content-free diagnostics and reopens the last saved change', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const path = testInfo.outputPath('paused-session.pdf');
  await fixture(path);
  await installTaintInjector(page);
  await openPdfTools(page, 'document');
  await page.evaluate(async () => {
    await Promise.all(['oo-pdf-workbench', 'oo-pdf-engine-journal'].map(name => new Promise<void>(resolve => {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = request.onerror = request.onblocked = () => resolve();
    })));
  });
  await uploadPdf(page, path);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await selectAllObjects(page);
  await page.evaluate(() => document.querySelectorAll('.toast, .oo-consent-notice').forEach(node => node.remove()));

  // One committed change that the reopened document must keep.
  const before = await revision(page);
  await editText(page, 'KEEP A', 'SAVED EDIT');
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(before + 1);

  // The next change fails after native state changed.
  await page.evaluate(() => { (window as any).__pdfTaintFault.taintNext = true; });
  await editText(page, 'KEEP B', 'LOST EDIT');
  const notice = page.locator('[data-pdf-paused-session="true"]');
  await expect(notice).toBeVisible({ timeout: 30_000 });
  await expect(notice).toContainText('Editing and export paused');
  await expect(notice).toContainText('pdfium-failure');
  await expect(notice).toContainText('The original PDF font resource could not be retained.');

  await notice.getByRole('button', { name: 'Copy diagnostics' }).click();
  await expect(notice.getByRole('button', { name: 'Diagnostics copied' })).toBeVisible();
  const copied = await page.evaluate(() => (window as any).__copiedDiagnostics as string);
  const diagnostics = JSON.parse(copied);
  expect(diagnostics).toMatchObject({
    kind: 'fernwork-pdf-paused-session',
    code: 'session-tainted',
    originalCode: 'pdfium-failure',
    originalMessage: 'The original PDF font resource could not be retained.',
    failedTransaction: { commandTypes: ['text.replace'], code: 'session-tainted' },
    lastCommittedTransaction: { committedRevision: before + 1 },
  });
  expect(diagnostics.browser).toContain('Chrome');
  expect(typeof diagnostics.bundleVersion).toBe('string');
  expect(diagnostics.bundleVersion).not.toBe('');
  // No document content: neither the committed nor the failed text.
  expect(copied).not.toMatch(/SAVED EDIT|LOST EDIT|KEEP|paused-session\.pdf/u);

  await notice.getByRole('button', { name: 'Reopen PDF' }).click();
  await expect(notice).toHaveCount(0, { timeout: 30_000 });
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(1);
  await expect(page.getByText(/reopened at your last change that was saved safely/i)).toBeVisible();
  await selectAllObjects(page);
  await expect(page.locator('.oo-pdf-textbox[data-source-text="SAVED EDIT"]')).toHaveCount(1, { timeout: 30_000 });
  await expect(page.locator('.oo-pdf-textbox[data-source-text="KEEP B"]')).toHaveCount(1);

  // The text that failed is still there to be tried again; here it is not wanted.
  const kept = page.getByRole('alert', { name: 'Text not applied' });
  await expect(kept).toContainText('“LOST EDIT” is kept');
  await kept.getByRole('button', { name: 'Discard' }).click();
  await expect(kept).toHaveCount(0);

  // The reopened session is editable and exportable again.
  const reopenedRevision = await revision(page);
  await editText(page, 'KEEP B', 'AFTER REOPEN');
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(reopenedRevision + 1);
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save PDF', exact: true }).click();
  const exported = testInfo.outputPath('after-reopen.pdf');
  await (await downloadPromise).saveAs(exported);
  const text = await extractPdfText(readFileSync(exported));
  expect(text).toContain('SAVED EDIT');
  expect(text).toContain('AFTER REOPEN');
  expect(text).not.toContain('LOST EDIT');
});
