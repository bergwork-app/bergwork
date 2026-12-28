import { expect, test, type Page } from '@playwright/test';
import { shippedDefaults } from './support/editor';
import { dragObject, emptySpot, mouseClick, mouseDblclick, nativeObjects, openEveryday, pointOn, settle } from './support/everyday';
import { clickAndDownload, extractPdfText } from './util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)) });

async function replaceLine(page: Page, part: string, text: string, revision: number) {
  const line = (await nativeObjects(page)).find(item => item.text.includes(part));
  expect(line).toBeTruthy();
  await mouseDblclick(page, await pointOn(page, line!, 0.3));
  await page.keyboard.press('Control+a');
  await page.keyboard.insertText(text);
  await mouseClick(page, await emptySpot(page));
  await settle(page);
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.revision)).toBe(revision);
}

// The second step has a target a later worker cannot find. Leave its UI transition and the workspace intact.
async function journal(page: Page, mode?: 'missing' | 'legacy' | 'ambiguous') {
  return page.evaluate(async change => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('oo-pdf-engine-journal', 2);
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    try {
      const tx = db.transaction('sessions', change ? 'readwrite' : 'readonly');
      const store = tx.objectStore('sessions');
      const rows = await new Promise<any[]>((resolve, reject) => {
        const request = store.getAll();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const record = rows.find(row => row.entries?.length);
      const edits = record.entries.filter((entry: any) => entry.status === 'committed');
      if (change) {
        if (change === 'missing') edits[1].commands[0].targetId = 'object-that-no-longer-exists';
        else {
          const first = edits[0];
          delete first.linePieces;
          delete first.targetPageIds;
          const { payload } = first.commands[0];
          delete payload.sourceText;
          delete payload.semanticText;
          if (change === 'ambiguous') delete first.uiTransition.after.textEdits[payload.semanticSourceId].sourceBaselineX;
        }
        store.put(record);
        await new Promise<void>((resolve, reject) => {
          tx.oncomplete = () => resolve();
          tx.onabort = () => reject(tx.error);
        });
      }
      return edits.map((row: any) => [row.transactionId, row.commands[0].targetId]);
    } finally { db.close(); }
  }, mode);
}

test('recovery keeps the whole journal until the user chooses the version with earlier edits', async ({ page }) => {
  await openEveryday(page, 'recovery-invoice');
  await replaceLine(page, 'Markt', 'Mühlenstraße 27', 1);
  await replaceLine(page, 'Rechnungsdatum', 'Rechnungsdatum: 28.12.2026', 2);
  const original = await journal(page, 'missing');
  expect(original).toHaveLength(2);
  const choice = page.getByRole('alert', { name: 'Some changes could not be restored' });
  page.once('dialog', dialog => dialog.accept());
  await page.reload();
  await expect(choice).toContainText('Edited text “Rechnungsdatum: 14.12.2026” on page 1', { timeout: 20_000 });
  expect(await journal(page)).toEqual(original);

  page.once('dialog', dialog => dialog.accept());
  await choice.getByRole('button', { name: 'Retry recovery' }).click();
  await expect(choice).toBeVisible({ timeout: 20_000 });
  expect(await journal(page)).toEqual(original);
  await expect(choice.getByRole('button', { name: 'Restore all' })).toHaveCount(0);
  const copy = await clickAndDownload(page, () => choice.getByRole('button', { name: 'Save a copy' }).click(), 'safe-copy');
  const earlier = (await extractPdfText(copy.bytes)).replace(/\s+/gu, '');
  expect(earlier).toContain('Mühlenstraße27');
  expect(earlier).toContain('14.12.2026');
  expect(await journal(page)).toEqual(original);
  await choice.getByRole('button', { name: 'Discard 1 change' }).click();
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  await expect.poll(() => journal(page)).toHaveLength(1);
  await expect(page.getByRole('button', { name: 'Edit PDF', exact: true })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();
  const saved = await clickAndDownload(page,
    () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'invoice-partial');
  const text = (await extractPdfText(saved.bytes)).replace(/\s+/gu, '');
  expect(text).toContain('Mühlenstraße27');
  expect(text).toContain('14.12.2026');
  expect(text).not.toContain('28.12.2026');
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(async () => (await nativeObjects(page)).some(item => item.text.includes('Markt'))).toBe(true);
});

for (const mode of ['legacy', 'ambiguous'] as const) {
  test('a move from an old journal and a later change, ' + mode, async ({ page }) => {
    await openEveryday(page, 'recovery-invoice', { viewport: { width: 1280, height: 800 } });
    const street = (await nativeObjects(page)).find(item => item.text.includes('Markt'))!;
    await dragObject(page, street, 42, 0);
    await mouseClick(page, await emptySpot(page));
    await replaceLine(page, 'Rechnungsdatum', 'Rechnungsdatum: 28.12.2026', 2);
    const original = await journal(page, mode);
    const before = await nativeObjects(page);
    expect(before.find(item => item.text.includes('Markt'))!.bounds.left).toBeGreaterThan(street.bounds.left + 30);
    page.once('dialog', dialog => dialog.accept());
    await page.reload();
    const choice = page.getByRole('alert', { name: 'Some changes could not be restored' });
    if (mode === 'ambiguous') {
      await expect(choice).toContainText('Moved text “Am Markt 12” on page 1 and 1 later change', { timeout: 20_000 });
      await expect(choice).toBeInViewport({ ratio: 0.99 });
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(choice).toBeInViewport({ ratio: 0.99 });
      await expect(choice.getByRole('button', { name: 'Save a copy' })).toBeInViewport({ ratio: 0.99 });
      expect(await journal(page)).toEqual(original);
      await choice.getByRole('button', { name: 'Restore all' }).click();
      await expect(page.getByRole('alert', { name: 'Restored with differences' })).toContainText('Am Markt 12');
    }
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 20_000 });
    expect(await nativeObjects(page)).toEqual(before);
    await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();
  });
}
