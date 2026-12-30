import { expect, Page, test } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { clickAndDownload, extractPdfText, fixturePath, openPdfTools, uploadPdf, validatePdfWithExternalReaders, validatePdfWithRequiredQpdf, selectAllObjects, switchTab, clickInDocumentMenu, saveWorkspaceFromSettings } from './util';

type SaveBehavior = 'success' | 'delayed-close' | 'abort' | 'write-failure';

async function installNativeSaveStub(page: Page, behavior: SaveBehavior) {
  await page.addInitScript(({ initialBehavior }) => {
    const state = {
      behavior: initialBehavior,
      events: [] as string[],
      writes: [] as Array<{ size: number; type: string; text: string; bytes: number[] }>,
      releaseClose: null as null | ((fail?: boolean) => void),
    };
    (window as any).__fernworkNativeSaveStub = state;
    Object.defineProperty(window, 'showSaveFilePicker', {
      configurable: true,
      value: async (options: any) => {
        state.events.push(`picker:${options?.suggestedName || ''}`);
        if (state.behavior === 'abort') {
          throw new DOMException('The user aborted a request.', 'AbortError');
        }
        return {
          name: options?.suggestedName || 'saved-file',
          async createWritable() {
            state.events.push('create-writable');
            return {
              async write(blob: Blob) {
                state.events.push('write');
                if (state.behavior === 'write-failure') throw new Error('forced native write failure');
                state.writes.push({
                  size: blob.size,
                  type: blob.type,
                  text: await blob.text(),
                  bytes: Array.from(new Uint8Array(await blob.arrayBuffer())),
                });
              },
              async close() {
                state.events.push('close-start');
                if (state.behavior === 'delayed-close') {
                  await new Promise<void>((resolve, reject) => {
                    state.releaseClose = (fail = false) => {
                      state.releaseClose = null;
                      if (fail) reject(new Error('forced second close failure'));
                      else resolve();
                    };
                  });
                }
                state.events.push('close-end');
              },
              async abort() { state.events.push('abort-writable'); },
            };
          },
        };
      },
    });
    try {
      localStorage.clear(); if (!globalThis.document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); }
      sessionStorage.clear();
      localStorage.setItem('oo-cookie-dismissed-v1', '1');
    } catch {}
  }, { initialBehavior: behavior });
}

async function openAndEdit(page: Page, replacement: string, disableNativeSavePicker = false) {
  await openPdfTools(page, 'document', { disableNativeSavePicker });
  await uploadPdf(page, 'text-basic.pdf');
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status',
    'open',
    { timeout: 30_000 },
  );
  await selectAllObjects(page);
  const text = page.locator('.oo-pdf-textbox[data-source-text*="Hello World"]').first();
  await expect(text).toBeVisible();
  const before = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
  await text.dblclick();
  const editor = text.locator('textarea');
  await editor.fill(replacement);
  await editor.press('Control+Enter');
  await expect.poll(
    () => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)),
    { timeout: 30_000 },
  ).toBe(before + 1);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
  await expect(page.locator('.oo-pdf-doc-tab').getByLabel('Unsaved changes')).toBeAttached();
}

async function openCloseDialog(page: Page) {
  await clickInDocumentMenu(page.getByRole('button', { name: 'Close text-basic.pdf', exact: true }));
  const dialog = page.getByRole('dialog', { name: 'Keep your changes?' });
  await expect(dialog).toBeVisible();
  return dialog;
}

test('Keep working cancels the close but lets the one file write finish', async ({ page }) => {
  await installNativeSaveStub(page, 'delayed-close');
  await openAndEdit(page, 'Keep this tab');
  const dialog = await openCloseDialog(page);
  await dialog.getByRole('button', { name: 'Save PDF & close', exact: true }).click();
  const events = () => page.evaluate(() => (window as any).__fernworkNativeSaveStub.events as string[]);
  await expect.poll(events).toContain('close-start');
  await expect(dialog.getByRole('button', { name: 'Saving…' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Keep working' }).click();
  await expect(dialog).toHaveCount(0);
  await page.evaluate(() => (window as any).__fernworkNativeSaveStub.releaseClose());
  await expect.poll(events).toContain('close-end');
  await expect(page.locator('.oo-pdf-doc-tab').getByLabel('Unsaved changes')).toHaveCount(0);
  await expect(page.locator('.oo-pdf-textbox[data-current-text="Keep this tab"]')).toBeVisible();
  expect((await events()).filter(event => event === 'write')).toHaveLength(1);
});

test('confirmed native PDF save waits for writable close before closing the draft', { tag: '@critical' }, async ({ page }, testInfo) => {
  await installNativeSaveStub(page, 'delayed-close');
  await openAndEdit(page, 'NATIVE SAVE CONFIRMED');
  const dialog = await openCloseDialog(page);
  await dialog.getByRole('button', { name: 'Save PDF & close', exact: true }).click();

  await expect.poll(() => page.evaluate(() => (
    (window as any).__fernworkNativeSaveStub.events as string[]
  ).includes('close-start'))).toBe(true);
  await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(1);
  await page.evaluate(() => (window as any).__fernworkNativeSaveStub.releaseClose());
  await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__fernworkNativeSaveStub.events)).toEqual([
    'picker:text-basic.pdf',
    'create-writable',
    'write',
    'close-start',
    'close-end',
  ]);
  const bytes = Buffer.from(await page.evaluate(() => (
    (window as any).__fernworkNativeSaveStub.writes[0].bytes as number[]
  )));
  const savedPath = testInfo.outputPath('confirmed-save.pdf');
  writeFileSync(savedPath, bytes);
  validatePdfWithRequiredQpdf(savedPath);
  expect(validatePdfWithExternalReaders(savedPath).length).toBeGreaterThan(0);
  const text = await extractPdfText(bytes);
  expect(text).toContain('NATIVE SAVE CONFIRMED');
  expect(text).not.toContain('Hello World');
});

test('native picker cancellation keeps the dirty draft and recovery state', async ({ page }) => {
  await installNativeSaveStub(page, 'abort');
  await openAndEdit(page, 'PICKER ABORT SURVIVES');
  const dialog = await openCloseDialog(page);
  await dialog.getByRole('button', { name: 'Save PDF & close', exact: true }).click();

  await expect(dialog).toBeVisible();
  await expect(page.locator('.oo-pdf-doc-tab').getByLabel('Unsaved changes')).toBeAttached();
  await expect(page.getByRole('dialog', { name: 'Was the file saved?' })).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__fernworkNativeSaveStub.events)).toEqual([
    'picker:text-basic.pdf',
  ]);

  await page.reload();
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status',
    'open',
    { timeout: 30_000 },
  );
  await selectAllObjects(page);
  await expect(page.locator('.oo-pdf-textbox[data-current-text="PICKER ABORT SURVIVES"]')).toBeVisible();
  await expect(page.locator('.oo-pdf-doc-tab').getByLabel('Unsaved changes')).toBeAttached();
});

test('native write failure never marks or closes the dirty draft', async ({ page }) => {
  await installNativeSaveStub(page, 'write-failure');
  await openAndEdit(page, 'WRITE FAILURE SURVIVES');
  const dialog = await openCloseDialog(page);
  await dialog.getByRole('button', { name: 'Save PDF & close', exact: true }).click();

  await expect(page.getByText('forced native write failure', { exact: true })).toBeVisible();
  await expect(dialog).toBeVisible();
  await expect(page.locator('.oo-pdf-doc-tab').getByLabel('Unsaved changes')).toBeAttached();
  await expect(page.getByRole('dialog', { name: 'Was the file saved?' })).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__fernworkNativeSaveStub.events)).toContain('abort-writable');
});

test('repeated save and close requests cannot overwrite or discard newer edits', async ({ page }) => {
  await saveAndCloseWithNewerEdit(page, 'success');
});

test('if the second save fails, the newer edit stays in the open tab with its unsaved mark', async ({ page }) => {
  await saveAndCloseWithNewerEdit(page, 'write');
});

test('if the second close fails, the newer edit is still unsaved and can be saved again', async ({ page }) => {
  await saveAndCloseWithNewerEdit(page, 'close');
});

async function saveAndCloseWithNewerEdit(page: Page, outcome: 'success' | 'write' | 'close') {
  test.setTimeout(120_000);
  await installNativeSaveStub(page, 'delayed-close');
  await openAndEdit(page, 'FIRST FILE VERSION');
  await page.getByRole('button', { name: 'Save PDF', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (
    (window as any).__fernworkNativeSaveStub.events as string[]
  ).filter(event => event === 'close-start').length)).toBe(1);

  // Repeat the PDF save while the first one is still closing.
  await page.keyboard.press('Control+s');
  await page.keyboard.press('Control+s');
  const edited = page.locator('.oo-pdf-textbox[data-current-text="FIRST FILE VERSION"]');
  await edited.dblclick();
  // The draft updates data-current-text while typing; keep the editor locator
  // independent of the text value being replaced.
  const editor = page.locator('.oo-pdf-textbox textarea');
  await expect(editor).toHaveCount(1);
  await editor.fill('NEWER UNSAVED VERSION');
  await editor.press('Control+Enter');
  await expect(page.locator('.oo-pdf-textbox[data-current-text="NEWER UNSAVED VERSION"]')).toBeVisible();
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });

  const tab = page.locator('.oo-pdf-doc-tab');
  // Record the point at which the tab disappears, including between Playwright assertions.
  await tab.evaluate(element => {
    const stub = (window as any).__fernworkNativeSaveStub;
    const observer = new MutationObserver(() => {
      if (element.isConnected) return;
      observer.disconnect();
      stub.events.push('tab-closed');
    });
    observer.observe(document.body, { childList: true, subtree: true });
  });
  const dialog = await openCloseDialog(page);
  await dialog.getByRole('button', { name: 'Save PDF & close', exact: true }).click();
  const events = await page.evaluate(() => (
    (window as any).__fernworkNativeSaveStub.events as string[]
  ));
  expect(events.filter(event => event.startsWith('picker:'))).toHaveLength(1);
  expect(events.filter(event => event === 'write')).toHaveLength(1);
  const newer = page.locator('.oo-pdf-textbox[data-current-text="NEWER UNSAVED VERSION"]');
  const calls = () => page.evaluate(() => (window as any).__fernworkNativeSaveStub.events as string[]);
  const expectUnsaved = async () => {
    await expect(tab).toHaveCount(1);
    await expect(tab.getByLabel('Unsaved changes')).toBeAttached();
    await expect(newer).toBeVisible();
    await expect(dialog).toBeVisible();
  };
  await expectUnsaved();
  await page.evaluate(failWrite => {
    const stub = (window as any).__fernworkNativeSaveStub;
    if (failWrite) stub.behavior = 'write-failure';
    stub.releaseClose();
  }, outcome === 'write');
  if (outcome === 'write') {
    await expect(page.getByText('forced native write failure', { exact: true })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Save PDF & close', exact: true })).toBeEnabled();
    await expectUnsaved();
    const failed = await calls();
    expect(failed.filter(event => event === 'write')).toHaveLength(2);
    expect(failed.filter(event => event === 'close-end')).toHaveLength(1);
    expect(failed).not.toContain('tab-closed');
    expect(failed.at(-1)).toBe('abort-writable');
    return;
  }
  // The pending Save & close request writes the newer revision as soon as the first save
  // finishes. Hold the second close too: even after write(), the file is not confirmed yet.
  await expect.poll(async () => (await calls()).filter(event => event === 'close-start').length).toBe(2);
  await expectUnsaved();
  await expect(dialog.getByRole('button', { name: 'Saving…', exact: true })).toBeDisabled();
  expect((await calls()).filter(event => event === 'close-end')).toHaveLength(1);
  const writes = await page.evaluate(() => (
    (window as any).__fernworkNativeSaveStub.writes as Array<{ bytes: number[] }>
  ));
  expect(writes).toHaveLength(2);
  const firstText = await extractPdfText(Buffer.from(writes[0].bytes));
  expect(firstText).toContain('FIRST FILE VERSION');
  expect(firstText).not.toContain('NEWER UNSAVED VERSION');
  const finalText = await extractPdfText(Buffer.from(writes[1].bytes));
  expect(finalText).toContain('NEWER UNSAVED VERSION');
  expect(finalText).not.toContain('FIRST FILE VERSION');
  await expect(tab).toHaveCount(1);
  const failSecondClose = outcome === 'close';
  await page.evaluate(fail => (window as any).__fernworkNativeSaveStub.releaseClose(fail), failSecondClose);
  if (failSecondClose) {
    await expect(page.getByText('forced second close failure', { exact: true })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Save PDF & close', exact: true })).toBeEnabled();
    await expectUnsaved();
    expect((await calls()).at(-1)).toBe('abort-writable');
  } else {
    await expect(tab).toHaveCount(0);
  }
  const finished = await calls();
  expect(finished.filter(event => event === 'close-end' || event === 'tab-closed')).toEqual(
    failSecondClose ? ['close-end'] : ['close-end', 'close-end', 'tab-closed'],
  );
  expect(finished.filter(event => event === 'write')).toHaveLength(2);
  expect(finished.filter(event => event === 'close-start')).toHaveLength(2);
}

test('native project save is confirmed only after the project bytes close', async ({ page, browser }) => {
  test.setTimeout(120_000);
  await installNativeSaveStub(page, 'success');
  await openAndEdit(page, 'PROJECT NATIVE SAVE');
  await saveWorkspaceFromSettings(page);

  await expect.poll(() => page.evaluate(() => (
    (window as any).__fernworkNativeSaveStub.events as string[]
  ).includes('close-end'))).toBe(true);
  const write = await page.evaluate(() => (window as any).__fernworkNativeSaveStub.writes[0]);
  expect(write.size).toBeGreaterThan(500);
  expect(JSON.parse(write.text).version).toBeTruthy();
  await expect(page.locator('.oo-pdf-doc-tab').getByLabel('Unsaved changes')).toHaveCount(0);
  await clickInDocumentMenu(page.getByRole('button', { name: 'Close text-basic.pdf', exact: true }));
  await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(0);

  // A new context has no source workspace, journal or OPFS blobs. The file
  // alone must restore both the actual native PDF and its editable history.
  const context = await browser.newContext({
    baseURL: new URL(page.url()).origin,
    acceptDownloads: true,
  });
  try {
    const reopened = await context.newPage();
    await openPdfTools(reopened, 'document');
    await reopened.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles({
      name: 'confirmed-project.fwdoc',
      mimeType: write.type,
      buffer: Buffer.from(write.bytes),
    });
    await expect(reopened.locator('.oo-pdf-viewport')).toHaveAttribute(
      'data-pdf-session-status', 'open', { timeout: 30_000 },
    );
    await selectAllObjects(reopened);
    await expect(reopened.locator('.oo-pdf-textbox[data-current-text="PROJECT NATIVE SAVE"]')).toBeVisible();
    await expect(reopened.locator('.oo-pdf-doc-tab').getByLabel('Unsaved changes')).toHaveCount(0);
    const savedPdf = await clickAndDownload(
      reopened,
      () => reopened.getByRole('button', { name: 'Save PDF', exact: true }).click(),
      'native-project-portable',
    );
    validatePdfWithRequiredQpdf(savedPdf.path);
    const savedText = await extractPdfText(savedPdf.bytes);
    expect(savedText).toContain('PROJECT NATIVE SAVE');
    expect(savedText).not.toContain('Hello World');

    await reopened.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(reopened.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);
    await expect(reopened.locator('.oo-pdf-doc-tab').getByLabel('Unsaved changes')).toBeAttached();
    const undonePdf = await clickAndDownload(
      reopened,
      () => reopened.getByRole('button', { name: 'Save PDF', exact: true }).click(),
      'native-project-portable-undo',
    );
    const undoneText = await extractPdfText(undonePdf.bytes);
    expect(undoneText).toContain('Hello World');
    expect(undoneText).not.toContain('PROJECT NATIVE SAVE');
  } finally {
    await context.close();
  }
});

// The native picker in headless Chromium aborts. A cancelled save must leave
// the draft open, so a download wait in that mode cannot measure this switch.
for (const mode of ['download', 'native'] as const) {
  test(`save the edited tab while a dense map is active via ${mode} (PDF-F50)`, async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    if (mode === 'native') await installNativeSaveStub(page, 'success');
    else await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
    const replacement = 'CLOSE EDITED PDF';
    await openAndEdit(page, replacement, mode === 'download');
    await uploadPdf(page, 'dense-plan.pdf');
    await page.locator('.oo-pdf-sheet[data-page-index="1"]').scrollIntoViewIfNeeded();
    await expect.poll(() => page.evaluate(() =>
      (window as any).__fernworkPdfInspectionSummary?.pages?.[1]?.objectCount ?? 0), { timeout: 60_000 }).toBeGreaterThan(40_000);
    await page.locator('.oo-pdf-doc-menu-button').click();
    const started = Date.now();
    await page.getByRole('button', { name: 'Close text-basic.pdf', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Keep your changes?' });
    const button = dialog.getByRole('button', { name: 'Save PDF & close', exact: true });
    await expect(button).toBeEnabled({ timeout: 10_000 });
    const ready = Date.now();
    const path = testInfo.outputPath('closed.pdf');
    if (mode === 'download') {
      const [download] = await Promise.all([page.waitForEvent('download', { timeout: 10_000 }), button.click()]);
      console.log('F50 download ms', { ready: ready - started, download: Date.now() - ready });
      await download.saveAs(path);
      await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(2);
      await page.getByRole('button', { name: 'File saved — close', exact: true }).click();
    } else {
      await button.click();
      await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(1, { timeout: 10_000 });
      console.log('F50 native ms', { ready: ready - started, closed: Date.now() - ready });
      const state = await page.evaluate(() => (window as any).__fernworkNativeSaveStub);
      expect(state.events.at(-1)).toBe('close-end');
      expect(state.writes).toHaveLength(1);
      writeFileSync(path, Buffer.from(state.writes[0].bytes));
    }
    await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(1);
    await expect(page.locator('.oo-pdf-doc-tab')).toContainText('dense-plan.pdf');
    validatePdfWithRequiredQpdf(path);
    expect(await extractPdfText(readFileSync(path))).toContain(replacement);
  });
}


test('Password choices precede any native save picker or write', async ({ page }) => {
  await installNativeSaveStub(page, 'success');
  await openPdfTools(page, 'document', { disableNativeSavePicker: false });
  await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(fixturePath('encrypted.pdf'));
  const prompt = page.getByRole('dialog', { name: 'Password required' });
  await prompt.getByLabel('Password').fill('test123');
  await prompt.getByRole('button', { name: 'Open PDF' }).click();
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  const events = () => page.evaluate(() => (window as any).__fernworkNativeSaveStub.events as string[]);
  await page.keyboard.press('Control+s');
  const dialog = page.getByRole('dialog', { name: 'Save protected PDF' });
  await expect(dialog).toBeVisible();
  expect(await events()).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  expect(await events()).toEqual([]);
  await page.keyboard.press('Control+s');
  await dialog.getByRole('button', { name: 'Save without password' }).click();
  await expect.poll(events).toContain('close-end');
  await page.keyboard.press('Control+s');
  await expect.poll(async () => (await events()).filter(x => x === 'close-end')).toHaveLength(2);
  expect((await events()).filter(x => x.startsWith('picker:'))).toHaveLength(1);
});

test('Ctrl+S explains a slow recovery write and saves the completed edit once', async ({ page }) => {
  await installNativeSaveStub(page, 'success');
  await openPdfTools(page, 'document', { disableNativeSavePicker: false });
  await uploadPdf(page, 'text-basic.pdf');
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  await selectAllObjects(page);
  const text = page.locator('.oo-pdf-textbox[data-source-text*="Hello World"]').first();
  await text.dblclick();
  const field = text.locator('textarea');
  await field.fill('Agenda updated');
  // Delay only the answers, never the writes. Real IndexedDB still decides whether the transaction succeeded.
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    const steps: string[] = (window as any).__slowJournal = [];
    IDBObjectStore.prototype.put = function (value, ...keys) {
      const tx = this.transaction, complete = tx.oncomplete;
      const status = value?.entries?.at(-1)?.status;
      if (tx.db.name === 'oo-pdf-engine-journal' && this.name === 'sessions' && complete &&
          (status === 'pending' || status === 'committed') && !steps.includes(status)) {
        steps.push(status);
        tx.oncomplete = event => setTimeout(() => complete.call(tx, event), 5000);
      }
      return put.call(this, value, ...keys);
    };
  });
  await field.press('Control+s');
  const notice = page.getByText(/Waiting for.*recovery/i);
  await expect(notice).toBeVisible({ timeout: 4000 });
  const writes = () => page.evaluate(() => (window as any).__fernworkNativeSaveStub.writes as { bytes: number[] }[]);
  expect(await writes()).toHaveLength(0);
  await expect.poll(writes, { timeout: 30_000 }).toHaveLength(1);
  await expect(notice).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__slowJournal)).toEqual(['pending', 'committed']);
  expect(await extractPdfText(Buffer.from((await writes())[0].bytes))).toContain('Agenda updated');
});

async function installExportHost(page: Page) {
  await page.addInitScript(() => {
    const w = window as any;
    w.__exports = [];
    w.__saveHost = { capabilities: { shell: { version: 1, download: async (blob: Blob, name: string) => {
      w.__exports.push({ name, text: await blob.text() });
      if (name.endsWith('-range.pdf')) return true;
      if (w.__exports.length === 2) throw new Error('Workspace write failed');
      return w.__exports.length > 2;
    } } } };
  });
  await page.route('**/tools/js/pdf-tools-shell.js*', async route => {
    const response = await route.fetch();
    const source = await response.text();
    const mount = 'controller = bundle.mount(host, {';
    expect(source).toContain(mount);
    await route.fulfill({ response, body: source.replace(mount, `${mount} host: window.__saveHost,`) });
  });
}

test('workspace export asks the host and never reports a cancelled or failed write as a download', async ({ page }) => {
  await installExportHost(page);
  await openAndEdit(page, 'Before', true);
  await page.locator('.oo-pdf-textbox[data-current-text="Before"]').dblclick();
  await page.locator('.oo-pdf-textbox textarea').fill('Still writing');
  const save = () => page.evaluate(() => { window.dispatchEvent(new Event('oo-save-pdf-workspace')); });
  const copies = () => page.evaluate(() => (window as any).__exports);
  const mark = page.locator('.oo-pdf-doc-tab').getByLabel('Unsaved changes');
  await save();
  await expect.poll(copies).toHaveLength(1);
  expect((await copies())[0].text).toContain('Still writing');
  await expect(mark).toBeAttached();
  await expect(page.getByText('Workspace download started.')).toHaveCount(0);
  await save();
  await expect(page.getByText('Workspace write failed', { exact: true })).toBeVisible();
  await expect(mark).toBeAttached();
  await expect(page.getByText('Workspace download started.')).toHaveCount(0);
  await save();
  await expect.poll(copies).toHaveLength(3);
  await expect(page.getByText('Workspace saved.', { exact: true })).toBeVisible();
  await expect(page.getByText('Workspace download started.')).toHaveCount(0);
  await expect(mark).toBeAttached();
});

test('a range confirmed by the phone is saved and leaves the original marked as changed', async ({ page }) => {
  await installExportHost(page);
  await openAndEdit(page, 'New text', true);
  await page.setViewportSize({ width: 390, height: 844 });
  await switchTab(page, 'organize');
  await page.getByLabel('Range', { exact: true }).fill('1');
  await page.getByRole('button', { name: 'Export range' }).click();
  await expect(page.getByText('PDF saved.', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => (window as any).__exports[0].name)).toMatch(/-range.pdf$/);
  await expect(page.getByText('Download started.', { exact: true })).toHaveCount(0);
  await expect(page.locator('.oo-pdf-doc-tab').getByLabel('Unsaved changes')).toBeAttached();
});

test('typing after Save reaches recovery while the line stays open and the file keeps the saved text', async ({ page }) => {
  await page.addInitScript(() => { (window as any).__fernworkPdfDebug = true; });
  await installNativeSaveStub(page, 'success');
  await openPdfTools(page, 'document', { disableNativeSavePicker: false });
  await uploadPdf(page, 'text-basic.pdf');
  const viewport = page.locator('.oo-pdf-viewport');
  await expect(viewport).toHaveAttribute('data-pdf-session-status', 'open');
  await selectAllObjects(page);
  await page.locator('.oo-pdf-textbox[data-source-text="Hello World"]').dblclick();
  const field = page.locator('.oo-pdf-textbox textarea');
  await field.fill('Saved');
  await field.press('Control+s');
  const writes = () => page.evaluate(() => (window as any).__fernworkNativeSaveStub.writes);
  await expect.poll(writes).toHaveLength(1);
  await expect(field).toBeFocused();
  await page.keyboard.type(' and continued');
  await expect.poll(() => page.evaluate(async () => {
    const record = await (window as any).__fernworkPdfDebugRuntime?.kernel.loadRecoveryRecord();
    return record?.entries?.filter((row: any) => row.status === 'committed').length;
  }), { timeout: 30_000 }).toBe(2);
  await expect(field).toBeFocused();
  const saved = await writes();
  expect(saved).toHaveLength(1);
  expect(await extractPdfText(Buffer.from(saved[0].bytes))).not.toContain('continued');
  await page.reload();
  await expect(viewport).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await selectAllObjects(page);
  await expect(page.locator('.oo-pdf-textbox[data-current-text="Saved and continued"]')).toBeVisible();
  await expect(page.locator('.oo-pdf-doc-tab').getByLabel('Unsaved changes')).toBeAttached();
  await expect(page.getByRole('alert', { name: 'Restored with differences' })).toHaveCount(0);
});
