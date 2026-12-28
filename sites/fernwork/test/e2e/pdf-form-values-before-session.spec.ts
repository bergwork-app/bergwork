import { test, expect, type Page } from '@playwright/test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { PDFDocument } from 'pdf-lib';
import { ARTIFACTS, openPdfTools, parsePdf, uploadPdf, validatePdfWithExternalReaders, clickInDocumentMenu } from './util';

// Values typed into form fields while the PDFium editing session was still
// opening were refused (the session restore replaces the editable document
// state) and the fields fell back to their old values: silent data loss.
// The window opens once the worker has opened the document and lasts while
// the session inspects pages and restores saved changes.

// Holds the session in its "opening" phase: the worker's "openSession" reply
// is held until released. (Until PDF-P3, 2026-11-06, the first page
// inspection was held; a fresh PDF no longer waits for it to open.)
async function holdSessionOpen(page: Page) {
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    const gate = { held: 0, release: null as null | (() => void) };
    (window as any).__formQueueGate = gate;
    window.Worker = class HeldOpenWorker extends NativeWorker {
      private heldListeners = new Map<EventListenerOrEventListenerObject, EventListener>();
      addEventListener(type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) {
        if (type !== 'message') return super.addEventListener(type, listener, options);
        const wrapped: EventListener = event => {
          const message = (event as MessageEvent).data;
          const deliver = () => {
            if (typeof listener === 'function') listener.call(this, event);
            else listener.handleEvent(event);
          };
          // Render workers open their own sessions (`render-worker-open-…`, `render-helper-open-…`); only the
          // editing session's reply is held.
          if (message?.type === 'openSession' && message?.ok === true && gate.held === 0 &&
            !String(message?.requestId || '').startsWith('render-')) {
            gate.held = 1;
            gate.release = deliver;
            return;
          }
          deliver();
        };
        this.heldListeners.set(listener, wrapped);
        super.addEventListener(type, wrapped, options);
      }
      removeEventListener(type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions) {
        const wrapped = this.heldListeners.get(listener);
        if (wrapped) {
          this.heldListeners.delete(listener);
          return super.removeEventListener(type, wrapped, options);
        }
        return super.removeEventListener(type, listener, options);
      }
    } as typeof Worker;
  });
}

async function releaseSessionOpen(page: Page) {
  await page.evaluate(() => {
    const gate = (window as any).__formQueueGate;
    if (typeof gate?.release !== 'function') throw new Error('The PDFium open response was not held.');
    const release = gate.release;
    gate.release = null;
    release();
  });
}

async function formFixture() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([420, 400]);
  const form = pdf.getForm();
  form.createTextField('fullName').addToPage(page, { x: 30, y: 340, width: 220, height: 22 });
  form.createCheckBox('agree').addToPage(page, { x: 30, y: 300, width: 16, height: 16 });
  const size = form.createRadioGroup('size');
  size.addOptionToPage('S', page, { x: 30, y: 260, width: 14, height: 14 });
  size.addOptionToPage('L', page, { x: 60, y: 260, width: 14, height: 14 });
  const color = form.createDropdown('color');
  color.addOptions(['Red', 'Green', 'Blue']);
  color.addToPage(page, { x: 30, y: 210, width: 120, height: 22 });
  const path = join(mkdtempSync(join(tmpdir(), 'fernwork-form-queue-')), 'form-queue.pdf');
  writeFileSync(path, await pdf.save());
  return path;
}

// Field values read by MuPDF, independent of the app's pdf-lib and PDF.js.
function externalFieldValues(path: string) {
  const script = join(mkdtempSync(join(tmpdir(), 'fernwork-form-values-')), 'values.js');
  writeFileSync(script, [
    'var doc = new PDFDocument(scriptArgs[0]);',
    'var fields = doc.getTrailer().Root.AcroForm.Fields;',
    'var text = function (o) { return o === null || o === undefined ? null : o.isString() ? o.asString() : o.isName() ? o.asName() : String(o); };',
    'var out = {};',
    'for (var i = 0; i < fields.length; i++) out[text(fields[i].T)] = text(fields[i].V);',
    'print(JSON.stringify(out));',
  ].join('\n'));
  const result = spawnSync('mutool', ['run', script, path], { encoding: 'utf8' });
  expect(result.status, result.stderr).toBe(0);
  return JSON.parse(result.stdout.trim());
}

// Types and toggles every field kind before the session is ready. The text
// field is typed twice: the last value must win.
async function fillWhileOpening(page: Page) {
  const layer = page.locator('.oo-pdf-form-layer');
  const name = layer.locator('input[data-field-name="fullName"]');
  await expect(name).toBeVisible({ timeout: 15_000 });
  await name.fill('First try');
  await name.press('Tab');
  await name.fill('Grace Hopper');
  await name.press('Tab');
  await layer.locator('[role="checkbox"][data-field-name="agree"]').click();
  await layer.locator('[role="radio"][data-field-name="size"]').nth(1).click();
  await layer.locator('select[data-field-name="color"]').selectOption('Blue');
  // Well past the text field's commit delay: the values must still be there.
  await page.waitForTimeout(1_500);
  await expect(page.locator('.oo-pdf-viewport')).not.toHaveAttribute('data-pdf-session-status', 'open');
  await expect(name).toHaveValue('Grace Hopper');
  await expect(layer.locator('[role="checkbox"][data-field-name="agree"]')).toHaveAttribute('aria-checked', 'true');
  await expect(layer.locator('[role="radio"][data-field-name="size"]').nth(1)).toHaveAttribute('aria-checked', 'true');
  await expect(layer.locator('select[data-field-name="color"]')).toHaveValue('Blue');
}

async function expectExportedValues(path: string, bytes: Buffer) {
  const values = externalFieldValues(path);
  expect(values.fullName).toBe('Grace Hopper');
  expect(values.color).toBe('Blue');
  expect(values.agree).not.toBeNull();
  expect(values.agree).not.toBe('Off');
  expect(values.size).not.toBeNull();
  expect(values.size).not.toBe('Off');
  const form = (await parsePdf(bytes)).getForm();
  expect(form.getCheckBox('agree').isChecked()).toBe(true);
  expect(form.getRadioGroup('size').getSelected()).toBe('L');
  expect(validatePdfWithExternalReaders(path).length).toBeGreaterThan(0);
}

async function saveDownload(page: Page, trigger: () => Promise<void>, name: string) {
  const pending = page.waitForEvent('download', { timeout: 60_000 });
  await trigger();
  const download = await pending;
  const path = join(ARTIFACTS, `${name}-${download.suggestedFilename()}`);
  await download.saveAs(path);
  return { path, bytes: (await import('node:fs')).readFileSync(path) };
}

test.describe('Form values entered while the PDF is still opening', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      try {
        localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); }
        sessionStorage.clear();
        localStorage.setItem('oo-cookie-dismissed-v1', '1');
      } catch {}
    });
    await holdSessionOpen(page);
  });

  test('are queued, shown and exported once the session opens', async ({ page }) => {
    test.setTimeout(120_000);
    await openPdfTools(page, 'document');
    await uploadPdf(page, await formFixture());
    await expect.poll(() => page.evaluate(() => (window as any).__formQueueGate.held)).toBe(1);
    await fillWhileOpening(page);
    // Unsaved-changes marker: the queued entries are pending document changes.
    await expect(page.locator('.oo-pdf-doc-tab .oo-pdf-unsaved')).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Save PDF', exact: true })).toBeDisabled();

    await releaseSessionOpen(page);
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
    await expect(page.locator('.oo-pdf-form-layer input[data-field-name="fullName"]')).toHaveValue('Grace Hopper');
    const { path, bytes } = await saveDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'form-queue');
    await expectExportedValues(path, bytes);
  });

  test('closing before the session opens keeps the entries until they are exported', async ({ page }) => {
    test.setTimeout(120_000);
    await openPdfTools(page, 'document');
    await uploadPdf(page, await formFixture());
    await expect.poll(() => page.evaluate(() => (window as any).__formQueueGate.held)).toBe(1);
    await fillWhileOpening(page);

    // Close asks first; exporting waits for the session instead of writing a
    // PDF without the queued entries.
    await clickInDocumentMenu(page.getByRole('button', { name: 'Close form-queue.pdf' }));
    const dialog = page.getByRole('dialog', { name: 'Keep your changes?' });
    await expect(dialog).toBeVisible();
    const exportAndClose = dialog.getByRole('button', { name: 'Save PDF & close' });
    await expect(exportAndClose).toBeDisabled();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(1);
    await expect(page.locator('.oo-pdf-form-layer input[data-field-name="fullName"]')).toHaveValue('Grace Hopper');

    await clickInDocumentMenu(page.getByRole('button', { name: 'Close form-queue.pdf' }));
    await expect(dialog).toBeVisible();
    await releaseSessionOpen(page);
    await expect(exportAndClose).toBeEnabled({ timeout: 30_000 });
    const { path, bytes } = await saveDownload(page, () => exportAndClose.click(), 'form-queue-close');
    await expectExportedValues(path, bytes);
  });
});
