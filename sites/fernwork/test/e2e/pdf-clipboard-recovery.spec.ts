import { expect, Page, test } from '@playwright/test';
import { clickAndDownload, extractPdfText, openPdfTools, uploadPdf, selectAllObjects, clickDocTab } from './util';

async function revision(page: Page) {
  return page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
}

async function ready(page: Page) {
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
}

async function exportedText(page: Page, name: string) {
  const output = await clickAndDownload(
    page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(),
    name,
  );
  return extractPdfText(output.bytes);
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
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const post = Worker.prototype.postMessage;
    const gate = { corruptSecondPaste: false, holdPaste: false, held: 0, release: null as null | (() => void) };
    (window as any).__clipboardTransportGate = gate;
    Worker.prototype.postMessage = function(message: any, transfer: any = []) {
      const commands = message?.type === 'applyTransaction' ? message?.payload?.commands : null;
      const pasteIndexes = Array.isArray(commands)
        ? commands.flatMap((command: any, index: number) => command?.type === 'object.paste' ? [index] : [])
        : [];
      if (gate.corruptSecondPaste && pasteIndexes.length > 1) {
        gate.corruptSecondPaste = false;
        const copy = structuredClone(message);
        const index = pasteIndexes[1];
        copy.payload.commands[index] = {
          ...copy.payload.commands[index],
          payload: { ...copy.payload.commands[index].payload, sourceStableId: 'missing-snapshot-object' },
        };
        post.call(this, copy);
        return;
      }
      if (gate.holdPaste && pasteIndexes.length) {
        gate.holdPaste = false;
        gate.held += 1;
        gate.release = () => {
          gate.release = null;
          post.call(this, message, transfer);
        };
        return;
      }
      post.call(this, message, transfer);
    };
  });
  await resetAndOpen(page);
});

test('a rejected second snapshot object never leaves a half paste and recovery preserves the baseline', async ({ page }) => {
  test.setTimeout(120_000);
  await uploadPdf(page, 'text-basic.pdf');
  await selectAllObjects(page);
  await ready(page);
  await page.locator('.oo-pdf-textbox[data-source-text="Hello World"]').focus();
  await page.keyboard.press('ControlOrMeta+a');
  await expect(page.locator('.oo-pdf-multi-selection')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+c');
  await ready(page);
  const before = await revision(page);

  await page.evaluate(() => { (window as any).__clipboardTransportGate.corruptSecondPaste = true; });
  await page.keyboard.press('ControlOrMeta+v');
  await ready(page);
  expect(await revision(page)).toBe(before);
  let text = await exportedText(page, 'rejected-multi-paste');
  for (const phrase of ['Hello World', 'This is page one', 'magic word FINDME']) {
    expect(text.split(phrase).length - 1).toBe(1);
  }

  await page.reload();
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  text = await exportedText(page, 'rejected-multi-paste-recovered');
  for (const phrase of ['Hello World', 'This is page one', 'magic word FINDME']) {
    expect(text.split(phrase).length - 1).toBe(1);
  }
});

test('a held paste cannot publish its selection into a newly active document', async ({ page }) => {
  test.setTimeout(120_000);
  await uploadPdf(page, 'text-basic.pdf');
  await uploadPdf(page, 'text-basic.pdf');
  const tabs = page.locator('.oo-pdf-doc-tab');
  await expect(tabs).toHaveCount(2);
  await clickDocTab(tabs.first());
  await ready(page);
  await selectAllObjects(page);
  await page.locator('.oo-pdf-textbox[data-source-text="Hello World"]').focus();
  await page.keyboard.press('ControlOrMeta+c');
  await ready(page);
  await page.evaluate(() => { (window as any).__clipboardTransportGate.holdPaste = true; });
  await page.keyboard.press('ControlOrMeta+v');
  await expect.poll(() => page.evaluate(() => (window as any).__clipboardTransportGate.held)).toBe(1);

  await clickDocTab(tabs.nth(1));
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status', 'open', { timeout: 30_000 },
  );
  await page.evaluate(() => {
    const release = (window as any).__clipboardTransportGate.release;
    if (typeof release !== 'function') throw new Error('The clipboard transaction was not held.');
    release();
  });
  await expect.poll(() => page.evaluate(() => (window as any).__clipboardTransportGate.release)).toBeNull();
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
  await expect(page.locator('.oo-pdf-object.is-selected, .oo-pdf-textbox.is-selected, .oo-pdf-imagebox.is-selected, .oo-pdf-native-object.is-selected, .oo-pdf-multi-selection')).toHaveCount(0);
  expect((await exportedText(page, 'active-document-after-held-paste')).match(/Hello World/gu)).toHaveLength(1);
});
