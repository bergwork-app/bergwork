// An unsaved draft of an earlier version, as the browser kept it: IndexedDB, files of the origin and the settings. Recorded with that
// version and put back before the editor opens, so that the present one restores it. Fonts of the library are not in the fixture, they
// are taken from the package by name.
import { readFileSync } from 'node:fs';
import { expect, type Page } from '@playwright/test';
import { gotoEditor, waitIdle } from './editor';

export async function openSavedDraft(page: Page, fixture: string) {
  const draft = JSON.parse(readFileSync(new URL(`../../fixtures/${fixture}`, import.meta.url), 'utf8'));
  for (const file of draft.files) {
    if (file.font) file.bytes = readFileSync(new URL(`../../../../../packages/pdf-editor/assets/fallback-fonts/latin/${file.font}`, import.meta.url)).toString('base64');
  }
  await gotoEditor(page);
  const editor = page.url();
  await page.goto(new URL('/robots.txt', editor).href); // same origin, nothing of the editor open
  await page.evaluate(async saved => {
    const bytesOf = (text: string) => Uint8Array.from(atob(text), letter => letter.charCodeAt(0));
    const value = (packed: any): any => {
      if (Array.isArray(packed)) return packed.map(value);
      if (!packed || typeof packed !== 'object') return packed;
      if (packed.$u) return undefined;
      if ('$b' in packed) return new Blob([bytesOf(packed.$b)], { type: packed.t });
      if ('$a' in packed) return packed.k === 'ArrayBuffer' ? bytesOf(packed.$a).buffer : bytesOf(packed.$a);
      return Object.fromEntries(Object.entries(packed.$o).map(([key, item]) => [key, value(item)]));
    };
    const done = <T,>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    for (const { name, version, stores } of saved.dbs) {
      await done(indexedDB.deleteDatabase(name));
      const opening = indexedDB.open(name, version);
      opening.onupgradeneeded = () => {
        for (const { s, keyPath, auto, indexes } of stores) {
          const store = opening.result.createObjectStore(s, { ...(keyPath == null ? {} : { keyPath }), autoIncrement: auto });
          for (const index of indexes) store.createIndex(index.name, index.keyPath, index);
        }
      };
      const db = await done(opening);
      for (const { s, keyPath, rows } of stores) {
        for (const row of rows) {
          const store = db.transaction(s, 'readwrite').objectStore(s);
          await done(keyPath == null ? store.put(value(row.v), value(row.k)) : store.put(value(row.v)));
        }
      }
      db.close();
    }
    for (const { path, bytes } of saved.files) {
      let folder: any = await navigator.storage.getDirectory();
      for (const part of path.slice(0, -1)) folder = await folder.getDirectoryHandle(part, { create: true });
      const writer = await (await folder.getFileHandle(path.at(-1), { create: true })).createWritable();
      await writer.write(bytesOf(bytes));
      await writer.close();
    }
  }, draft);
  await page.goto(editor);
  await restored(page);
}

export async function restored(page: Page) {
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
  await waitIdle(page);
  await expect(page.getByText('Some changes could not be restored')).toHaveCount(0);
}
