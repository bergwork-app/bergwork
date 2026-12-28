// Guard (diagnosis "legacy", 2026-11-17): with the PDFium text source (the default) a text edit that is in the workspace
// is there after a reload: the line shows the edited text once, under the same `<page>:txt:native:<stableId>` key, and
// edits on. The spec waits for the edit's text in the stored workspace (oo-pdf-workbench) before it reloads; a reload
// before that may lose the last edit (that is the save's latency, not this guard's business). On failure it attaches
// the workspace's text edits, the engine journal and every text box.
import { expect, Page, TestInfo, test } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { openPdfTools, selectAllObjects, uploadPdf } from './util';

test.use({ trace: 'off', video: 'off' });

async function sessionRevision(page: Page) {
  return page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
}

async function waitForRevision(page: Page, before: number) {
  await expect.poll(() => sessionRevision(page), { timeout: 30_000 }).toBeGreaterThan(before);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
}

async function durableTextEdits(page: Page): Promise<Record<string, any>> {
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
    return record?.docs?.[0]?.textEdits || {};
  });
}

async function sessionOpen(page: Page) {
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
}

// What the page holds when an expectation fails: the workspace's text edits, every text box, the session and the
// inspected line list of the first page (under __fernworkPdfDebug).
async function attachState(page: Page, testInfo: TestInfo, name: string, extra: Record<string, unknown> = {}) {
  const state = await page.evaluate(async () => {
    const boxes = [...document.querySelectorAll('.oo-pdf-textbox')].map(box => ({
      sourceId: box.getAttribute('data-source-id'),
      sourceText: box.getAttribute('data-source-text'),
      currentText: box.getAttribute('data-current-text'),
      liveStableId: box.getAttribute('data-live-stable-id'),
      className: box.className,
    }));
    const runtime = (window as any).__fernworkPdfDebugRuntime;
    const inspections = runtime?.pageInspections ? [...runtime.pageInspections.entries()].map(([pageId, inspection]: any) => ({
      pageId,
      revision: inspection?.revision ?? inspection?.committedRevision ?? null,
      hitInspection: Boolean(inspection?.hitInspection),
      textLines: Array.isArray(inspection?.textLines) ? inspection.textLines.map((line: any) => ({
        text: line.text, stableId: line.stableId, bindingStatus: line.bindingStatus, kind: line.kind,
        members: (line.members || []).map((member: any) => member?.stableId || null),
      })) : null,
    })) : null;
    return {
      boxes,
      session: (window as any).__fernworkPdfSession && { ...(window as any).__fernworkPdfSession, transactionLog: ((window as any).__fernworkPdfSession.transactionLog || []).map((entry: any) => ({ transactionId: entry.transactionId, revision: entry.revision, effects: (entry.effects || []).map((effect: any) => ({ kind: effect?.kind, stableId: effect?.stableId, text: effect?.text })) })) },
      recovery: (window as any).__fernworkPdfRecovery || null,
      inspections,
      engineRevision: runtime?.engine?.revision ?? null,
    };
  }).catch(error => ({ evaluateError: String(error) }));
  const edits = await durableTextEdits(page).catch(error => ({ readError: String(error) }));
  const journal = await page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('oo-pdf-engine-journal');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    if (!database.objectStoreNames.contains('sessions')) { database.close(); return { noStore: true }; }
    const records = await new Promise<any[]>((resolve, reject) => {
      const request = database.transaction('sessions', 'readonly').objectStore('sessions').getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    database.close();
    return records.map(record => ({
      documentKey: record.documentKey, updatedAt: record.updatedAt, checkpointRevision: record.checkpointRevision,
      entries: (record.entries || []).map((entry: any) => ({
        transactionId: entry.transactionId, status: entry.status, label: entry.label,
        committedRevision: entry.committedRevision,
        commands: (entry.commands || []).map((command: any) => ({ op: command?.op || command?.type, targetId: command?.targetId,
          text: typeof command?.text === 'string' ? command.text : undefined })),
      })),
    }));
  }).catch(error => ({ journalError: String(error) }));
  const body = JSON.stringify({ ...extra, state, edits, journal }, null, 2);
  writeFileSync(testInfo.outputPath(name), body);
  await testInfo.attach(name, { body, contentType: 'application/json' });
}

test('an edit saved with the PDFium text source is there after a reload: same key, same text, still editable', async ({ page }, testInfo) => {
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
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'text-basic.pdf');
  await sessionOpen(page);
  await selectAllObjects(page);

  const original = page.locator('.oo-pdf-textbox[data-source-text*="Hello World"]').first();
  await expect(original).toBeVisible({ timeout: 30_000 });
  const key = String(await original.getAttribute('data-source-id'));
  expect(key).toMatch(/:txt:native:/u);
  const before = await sessionRevision(page);
  await original.dblclick();
  // A key first, as a user's: before PDFium's first picture of the editor, fill's select-all and insert are two steps,
  // and that picture selects the double-clicked word between them unless a key came first (PDF-F44, userActed).
  await original.locator('textarea').press('Control+A');
  await original.locator('textarea').fill('RELOAD KEY EDIT');
  await original.locator('textarea').press('Control+Enter');
  await waitForRevision(page, before);
  let beforeReload: any = null;
  try {
    await expect.poll(async () => {
      const edit = (await durableTextEdits(page))[key];
      beforeReload = edit || null;
      return edit?.liveStableId && (edit.currentText ?? edit.text) === 'RELOAD KEY EDIT' ? 'ok' : '';
    }, { timeout: 15_000 }).toBe('ok');
  } catch (error) {
    await attachState(page, testInfo, 'state-before-reload.json', { key, beforeReload });
    await page.screenshot({ path: testInfo.outputPath('before-reload.png') });
    throw error;
  }

  await page.reload();
  await sessionOpen(page);
  await selectAllObjects(page);
  await expect.poll(() => page.locator('.oo-pdf-textbox[data-source-id*=":txt:native:"]').count(), { timeout: 30_000 })
    .toBeGreaterThan(0);
  const edited = page.locator('.oo-pdf-textbox[data-current-text="RELOAD KEY EDIT"]');
  try {
    await expect(edited).toHaveCount(1, { timeout: 30_000 });
    await expect(edited).toHaveAttribute('data-source-id', key);
    await expect(page.locator('.oo-pdf-textbox[data-current-text*="Hello World"]')).toHaveCount(0);
    const keysWithText = Object.entries(await durableTextEdits(page))
      .filter(([, edit]) => (edit?.currentText ?? edit?.text) === 'RELOAD KEY EDIT').map(([id]) => id);
    expect(keysWithText).toEqual([key]);
  } catch (error) {
    await attachState(page, testInfo, 'state-after-reload.json', { key, beforeReload });
    await page.screenshot({ path: testInfo.outputPath('after-reload.png') });
    throw error;
  }

  // Edits on under the same key.
  const revision = await sessionRevision(page);
  await edited.dblclick();
  await edited.locator('textarea').press('Control+A');
  await edited.locator('textarea').fill('RELOAD KEY AGAIN');
  await edited.locator('textarea').press('Control+Enter');
  await waitForRevision(page, revision);
  const again = page.locator('.oo-pdf-textbox[data-current-text="RELOAD KEY AGAIN"]');
  await expect(again).toHaveCount(1);
  await expect(again).toHaveAttribute('data-source-id', key);
  await expect.poll(async () => {
    const edit = (await durableTextEdits(page))[key];
    return edit?.currentText ?? edit?.text;
  }, { timeout: 15_000 }).toBe('RELOAD KEY AGAIN');
});
