// The desktop app on a slow or busy computer: after five seconds without an answer from the storage it gave up on the documents of the last
// session, said they "could not be read", also at the very first start, and brought none back (release check on Linux, 2026-12-26: 3 of 5).
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import path from 'node:path';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { openPdfTools, selectAllObjects, switchDocument } from './util';
import { nativeFilesSource, offerFiles } from './support/native-host';

test.setTimeout(200_000);
test.describe.configure({ mode: 'parallel' });

const pdf = async (text: string) => {
  const made = await PDFDocument.create(), page = made.addPage([595, 420]);
  page.drawText(text, { x: 60, y: 300, size: 18, font: await made.embedFont(StandardFonts.Helvetica) });
  return Buffer.from(await made.save());
};
const ready = (page: Page) => expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 90_000 });
const line = (page: Page, text: string) => page.locator(`.oo-pdf-textbox[data-current-text="${text}"]`).first();
const tabs = (page: Page) => page.locator('.oo-pdf-doc-tab');
const notice = (page: Page) => page.getByText('The PDFs of your last visit could not be read.');
const notKept = (page: Page) => page.getByText('Your changes cannot be backed up or saved right now');

/** The storage stops answering, as when its process hangs: a transaction of another page keeps every store until `release`. */
async function storageHangs(context: BrowserContext) {
  const holder = await context.newPage();
  await holder.goto('/robots.txt');
  await holder.evaluate(async () => {
    const hold = async (name: string, version: number, stores: string[]) => {
      const database = await new Promise<IDBDatabase>((resolve, reject) => { const open = indexedDB.open(name, version); open.onsuccess = () => resolve(open.result); open.onerror = () => reject(open.error); });
      await new Promise<void>(held => {
        const store = database.transaction(stores, 'readwrite').objectStore(stores[0]);
        const next = () => { held(); if (!(window as any).__release) store.count().onsuccess = next; };
        store.count().onsuccess = next;
      });
    };
    await hold('oo-pdf-workbench', 1, ['workspaces']);
    await hold('oo-pdf-engine-journal', 2, ['sessions', 'resources']);
  });
  return () => holder.evaluate(() => { (window as any).__release = true; });
}

const stored = (page: Page) => page.evaluate(async () => {
  const answer = <T,>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
  const database = await answer(indexedDB.open('oo-pdf-workbench', 1));
  try {
    const record: any = await answer(database.transaction('workspaces', 'readonly').objectStore('workspaces').get('default'));
    return Object.fromEntries((record?.docs || []).map((doc: any) => [doc.name, Number(doc.editVersion || 0) > 0])) as Record<string, boolean>;
  } finally { database.close(); }
});

/** Writes `to` over `from` in the document shown. */
async function change(page: Page, from: string, to: string) {
  await selectAllObjects(page);
  await line(page, from).dblclick();
  await page.locator('.oo-pdf-textbox textarea').first().fill(to);
  await page.locator('.oo-pdf-textbox textarea').first().press('Control+Enter');
  await expect(line(page, to)).toBeAttached({ timeout: 30_000 });
}

/** The last session: one document as it was opened, one with a change that was never saved to a file. */
async function lastSession(context: BrowserContext, folder: (name: string) => string) {
  const page = await context.newPage();
  await openPdfTools(page, 'document');
  for (const [name, text] of [['altes.pdf', 'Altes Dokument'], ['entwurf.pdf', 'Erster Entwurf']]) {
    writeFileSync(folder(name), await pdf(text));
    await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(folder(name));
    await expect(tabs(page).filter({ hasText: name })).toHaveCount(1, { timeout: 30_000 });
    await ready(page);
  }
  await change(page, 'Erster Entwurf', 'Neuer Entwurf');
  await expect.poll(() => stored(page), { timeout: 30_000 }).toEqual({ 'altes.pdf': false, 'entwurf.pdf': true });
  await page.close();
}

const APP = path.resolve('../../apps/bergwork-pdf/web/src');
const NATIVE = nativeFilesSource();
const editor = readFileSync(path.join(APP, 'editor.ts'), 'utf8');
const between = (from: string, to: string) => editor.slice(editor.indexOf(from), editor.indexOf(to));
// The app's own scan for the windows of the last run, and what it tells the editor when that finds no answer.
const SCAN = stripTypeScriptTypes(between('export async function scanDesktopWindows', '/** The editor stylesheet goes first'));
const GIVES_UP = /restoreUnavailable: true/u.test(editor);

/**
 * The app starts with neu.pdf on the command line; its storage answers `seconds` after the start (null: never). `shortLimit`: the
 * editor's 30 s for reading the last session pass in 3 s.
 */
async function start(context: BrowserContext, seconds: number | null, shortLimit = false) {
  const page = await context.newPage(), file = [...await pdf('Neues Dokument')];
  if (shortLimit) await page.addInitScript(() => { const wait = window.setTimeout; (window as any).setTimeout = (run: any, ms?: number, ...rest: any[]) => wait(run, ms === 30_000 ? 3_000 : ms, ...rest); });
  await page.addInitScript(offerFiles);
  await page.addInitScript(([bytes, wait, givesUp]) => {
    const w = window as any, begun = performance.now(), open = IDBFactory.prototype.open;
    IDBFactory.prototype.open = function (this: IDBFactory, ...args: [string, number?]) {
      const request = open.apply(this, args);
      const left = wait == null ? Infinity : wait * 1_000 - (performance.now() - begun);
      if (args[0] !== 'oo-pdf-workbench' || left <= 0) return request;
      let own: any = null;
      if (left < Infinity) request.addEventListener('success', event => setTimeout(() => own?.call(request, event), left));
      Object.defineProperty(request, 'onsuccess', { configurable: true, get: () => own, set: run => { own = run; } });
      return request;
    };
    w.__TAURI__ = {
      core: { invoke: async (command: string, args: any) => (command === 'take_launch_files' ? [['/home/neu.pdf', null]]
        : command === 'file_stamp' ? { modifiedMs: 1, size: bytes.length } : command === 'read_file' ? w.__offerFile(bytes) : command === 'receive_block' ? w.__nextBlock(args.transfer) : null) },
      webviewWindow: { getCurrentWebviewWindow: () => ({ listen: async () => {} }) },
    };
    // Save writes into the file the document came from.
    const saveHandle = (file: any) => (file ? { kind: 'file', name: 'neu.pdf', nativeFile: file,
      createWritable: async () => ({ write: async () => { w.__saved = (w.__saved || 0) + 1; }, close: async () => {}, abort: async () => {} }) } : null);
    w.__appHost = (orphans: unknown) => ({ capabilities: { shell: { version: 1, desktop: {
      nativeFileOf: (given: File) => w.__native?.nativeFileOf(given) ?? null, saveHandle, filesForDrop: () => undefined,
      fileActionsBlocked: () => false, recentFiles: async () => [], documentsChanged: () => {}, connect: (api: any) => { w.__editor = api; return () => {}; },
      ...(orphans === null && givesUp ? { restoreUnavailable: true } : {}),
    } } } });
  }, [file, seconds, GIVES_UP] as const);
  await page.route(/\/tools\/js\/pdf-tools-shell\.js/u, async route => {
    const answer = await route.fetch(), source = await answer.text();
    const mount = 'controller = bundle.mount(host, {', check = 'await checkStoredSession();';
    expect(source).toContain(mount);
    expect(source).toContain(check);
    await route.fulfill({ response: answer, body: `${SCAN}\n${source.replace(check, '')
      .replace(mount, 'const orphans = await scanDesktopWindows(async () => true, bundle); controller = bundle.mount(host, { host: window.__appHost(orphans),')}` });
  });
  await page.goto('/tools/pdf-tools#document');
  await expect.poll(() => page.evaluate(() => Boolean((window as any).__editor)), { timeout: 60_000 }).toBe(true);
  await page.addScriptTag({ type: 'module', content: `${NATIVE}
    window.__native = { nativeFileOf };
    void openDocumentsFromSystem();` });
  return page;
}

for (const seconds of [6, 20]) {
  test(`the storage answers after ${seconds} s: the last session is back with its unsaved change, and the new file opens beside it`, async ({ context }, info) => {
    await lastSession(context, name => info.outputPath(name));
    const page = await start(context, seconds);
    await expect(tabs(page).filter({ hasText: 'neu.pdf' })).toHaveCount(1, { timeout: 90_000 });
    await ready(page);
    await expect(tabs(page)).toHaveCount(3);
    await expect(notice(page)).toHaveCount(0);
    await switchDocument(page, 'entwurf.pdf');
    await ready(page);
    await selectAllObjects(page);
    await expect(line(page, 'Neuer Entwurf')).toBeAttached({ timeout: 30_000 });
    await expect.poll(() => stored(page), { timeout: 30_000 }).toEqual({ 'altes.pdf': false, 'entwurf.pdf': true, 'neu.pdf': false });
  });

  test(`the first start of all, the storage answers after ${seconds} s: the file opens and nothing is said`, async ({ context }) => {
    const page = await start(context, seconds);
    await expect(tabs(page).filter({ hasText: 'neu.pdf' })).toHaveCount(1, { timeout: 90_000 });
    await ready(page);
    await page.waitForTimeout(1_000);
    await expect(notice(page)).toHaveCount(0);
  });
}

/** Save, as the button does; the document counts as saved afterwards. */
async function save(page: Page) {
  await page.getByRole('button', { name: 'Save PDF', exact: true }).first().click();
  await expect.poll(() => page.evaluate(() => (window as any).__saved || 0), { timeout: 60_000 }).toBe(1);
  await expect.poll(() => page.evaluate(() => (window as any).__editor.documents().find((doc: any) => doc.name === 'neu.pdf').unsaved), { timeout: 30_000 }).toBe(false);
}
/** A normal start: both documents of the last session are there, the draft with its change. */
async function sessionIsBack(context: BrowserContext, count: number) {
  const next = await context.newPage();
  await openPdfTools(next, 'document');
  await expect(tabs(next)).toHaveCount(count, { timeout: 60_000 });
  await expect(tabs(next).filter({ hasText: 'altes.pdf' })).toHaveCount(1);
  await switchDocument(next, 'entwurf.pdf');
  await ready(next);
  await selectAllObjects(next);
  await expect(line(next, 'Neuer Entwurf')).toBeAttached({ timeout: 30_000 });
}

test('the storage never answers: the file opens after the limit, a change says that it is not kept, and the last session is back the next time', async ({ context }, info) => {
  await lastSession(context, name => info.outputPath(name));
  const page = await start(context, null);
  await expect(tabs(page).filter({ hasText: 'neu.pdf' })).toHaveCount(1, { timeout: 90_000 });
  await expect(notice(page)).toBeVisible();
  await ready(page);
  await page.waitForTimeout(12_000);
  await expect(notKept(page)).toHaveCount(0); // nothing is changed yet
  await change(page, 'Neues Dokument', 'Trotzdem geschrieben');
  await expect(notKept(page)).toContainText('PDFs from your last visit are kept', { timeout: 30_000 });
  await expect(notice(page)).toHaveCount(0); // one message, not two
  await page.close();
  await sessionIsBack(context, 2);
});

// The dangerous one: the last session was given up, and then the storage works again and takes what the editor writes.
for (const how of ['kept', 'discarded', 'killed'] as const) {
  test(`the storage answers after the limit, the new file is changed, the window closes (${how}): the last session is still there`, async ({ context }, info) => {
    await lastSession(context, name => info.outputPath(name));
    const page = await start(context, 14, true);
    await expect(tabs(page).filter({ hasText: 'neu.pdf' })).toHaveCount(1, { timeout: 60_000 });
    await expect(tabs(page)).toHaveCount(1);
    await expect(notice(page)).toBeVisible();
    await ready(page);
    await change(page, 'Neues Dokument', 'Weiter geschrieben');
    // The storage is back and has taken the new document.
    await expect.poll(() => stored(page), { timeout: 90_000 }).toEqual({ 'altes.pdf': false, 'entwurf.pdf': true, 'neu.pdf': true });
    if (how === 'kept') await save(page);
    if (how !== 'killed') {
      expect(await page.evaluate(async keep => {
        const editor = (window as any).__editor;
        await editor.prepareClose();
        editor.setWorkspaceClosing(true);
        return editor.closeWindow({ keepSession: keep, discard: keep ? [] : editor.documents(), saveRecovery: (run: any) => run(new AbortController().signal) });
      }, how === 'kept')).not.toBe(false);
    }
    await page.close();
    await sessionIsBack(context, how === 'discarded' ? 2 : 3);
  });
}

test('the first start of all, the storage never answers: the file opens after the limit and nothing is said', async ({ context }) => {
  const page = await start(context, null);
  await expect(tabs(page).filter({ hasText: 'neu.pdf' })).toHaveCount(1, { timeout: 90_000 });
  await page.waitForTimeout(1_000);
  await expect(notice(page)).toHaveCount(0);
});

// Whatever a start could not read stays stored, also when a new document is opened and changed on top of it.
test('work of the last session is never written over by what is done after a slow start', async ({ context }, info) => {
  await lastSession(context, name => info.outputPath(name));
  const page = await start(context, 8);
  await expect(tabs(page).filter({ hasText: 'neu.pdf' })).toHaveCount(1, { timeout: 90_000 });
  await ready(page);
  await switchDocument(page, 'neu.pdf');
  await ready(page);
  await change(page, 'Neues Dokument', 'Weiter geschrieben');
  await expect.poll(() => stored(page), { timeout: 60_000 }).toEqual({ 'altes.pdf': false, 'entwurf.pdf': true, 'neu.pdf': true });
  await page.close();
  const next = await context.newPage();
  await openPdfTools(next, 'document');
  await expect(tabs(next)).toHaveCount(3, { timeout: 60_000 });
  await switchDocument(next, 'entwurf.pdf');
  await ready(next);
  await selectAllObjects(next);
  await expect(line(next, 'Neuer Entwurf')).toBeAttached({ timeout: 30_000 });
});

test('the storage hangs while someone works: it is said once, taken back when the change is stored, and nothing is lost', async ({ context }, info) => {
  const page = await context.newPage(), name = 'arbeit.pdf';
  await openPdfTools(page, 'document');
  writeFileSync(info.outputPath(name), await pdf('Erste Fassung'));
  await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(info.outputPath(name));
  await ready(page);
  await change(page, 'Erste Fassung', 'Zweite Fassung');
  await expect.poll(() => stored(page), { timeout: 30_000 }).toEqual({ [name]: true });
  const release = await storageHangs(context);
  await page.bringToFront();
  await page.waitForTimeout(12_000);
  await expect(notKept(page)).toHaveCount(0); // everything is stored
  await change(page, 'Zweite Fassung', 'Dritte Fassung');
  await expect(notKept(page)).toHaveCount(1, { timeout: 30_000 });
  await expect(notKept(page)).not.toContainText('last visit');
  await release();
  await expect(notKept(page)).toHaveCount(0, { timeout: 30_000 });
  await page.close({ runBeforeUnload: false });
  const next = await context.newPage();
  await openPdfTools(next, 'document');
  await ready(next);
  await selectAllObjects(next);
  await expect(line(next, 'Dritte Fassung')).toBeAttached({ timeout: 30_000 });
});
