import { expect, test } from '@playwright/test';
import { openPdfTools, selectAllObjects, uploadPdf } from './util';

test('an unbindable first edit is kept until the user discards it and resumes editing', async ({ page }) => {
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'text-basic.pdf');
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');

  await selectAllObjects(page);
  const text = page.locator('.oo-pdf-textbox[data-source-text*="Hello World"]').first();
  await text.dblclick();
  await text.locator('textarea').fill('STALE RECOVERY EDIT');
  await text.locator('textarea').press('ControlOrMeta+Enter');
  await expect.poll(() => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0)))
    .toBe(1);

  await page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('oo-pdf-engine-journal', 2);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const transaction = database.transaction('sessions', 'readwrite');
    const store = transaction.objectStore('sessions');
    const records = await new Promise<any[]>((resolve, reject) => {
      const request = store.getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const record = structuredClone(records.find(candidate => candidate?.entries?.length));
    if (!record) throw new Error('No committed recovery journal was found.');
    for (const command of record.entries[0].commands || []) {
      command.targetId = 'missing-stable-binding';
      command.payload = {
        ...command.payload,
        semanticSourceId: 'missing-semantic-source',
        pageId: 'missing-page',
        objectIndex: 999_999,
        sourceObjectIndex: 999_999,
      };
    }
    store.put(record);
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
    database.close();
  });

  await page.reload();
  const choice = page.getByRole('alert', { name: 'Some changes could not be restored' });
  await expect(choice).toContainText('Edited text “Hello World”', { timeout: 30_000 });
  await expect(choice.getByRole('button', { name: 'Save a copy' })).toBeEnabled();
  await expect(choice.getByRole('button', { name: 'Retry recovery' })).toBeEnabled();
  await choice.getByRole('button', { name: 'Discard 1 change and continue', exact: true }).click();
  await expect(choice).toHaveCount(0);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute(
    'data-pdf-session-status',
    'open',
    { timeout: 30_000 },
  );
  await expect(page.getByRole('button', { name: 'Reload PDF editor' })).toHaveCount(0);
  await expect(page.getByText('STALE RECOVERY EDIT', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Edit PDF', exact: true })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Save PDF', exact: true })).toBeEnabled();
});

test('a failed recovery can discard saved changes and close the stuck draft', async ({ page }) => {
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'text-basic.pdf');
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');

  await selectAllObjects(page);
  const text = page.locator('.oo-pdf-textbox[data-source-text*="Hello World"]').first();
  await text.dblclick();
  await text.locator('textarea').fill('RECOVERY THAT WILL BE DISCARDED');
  await text.locator('textarea').press('ControlOrMeta+Enter');
  await expect.poll(() => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0))).toBe(1);

  await page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('oo-pdf-engine-journal', 2);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const transaction = database.transaction('sessions', 'readwrite');
    const store = transaction.objectStore('sessions');
    const records = await new Promise<any[]>((resolve, reject) => {
      const request = store.getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const record = structuredClone(records.find(candidate => candidate?.entries?.length));
    if (!record) throw new Error('No committed recovery journal was found.');
    record.checkpointRing = [{
      revision: 1,
      bindings: [],
      bytes: new Uint8Array([37, 80, 68, 70]),
      byteLength: 4,
      createdAt: Date.now(),
    }];
    store.put(record);
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
    database.close();
  });

  await page.reload();
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'failed', { timeout: 30_000 });
  const discard = page.getByRole('button', { name: 'Discard saved changes' });
  await expect(discard).toBeVisible();
  await discard.click();
  await expect(page.locator('.oo-pdf-empty')).toBeVisible();
  await expect.poll(() => page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('oo-pdf-engine-journal', 2);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const transaction = database.transaction('sessions', 'readonly');
    const count = await new Promise<number>((resolve, reject) => {
      const request = transaction.objectStore('sessions').count();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    database.close();
    return count;
  })).toBe(0);
});
