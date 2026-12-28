// A file opened while the documents of the last visit are still being read: it was taken into the list and the list then replaced by the
// old one, so the file was gone without a word and "opening" never ended (random walks, 2026-12-25: 13 of 349 times in a second tab).
// And the other way round: an old document that cannot be read took all others with it, and the next save removed them from the storage.
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import path from 'node:path';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { openPdfTools, selectAllObjects, switchDocument } from './util';
import { nativeFilesSource, offerFiles } from './support/native-host';

test.setTimeout(150_000);

const pdf = async (text: string) => {
  const made = await PDFDocument.create(), page = made.addPage([595, 420]);
  page.drawText(text, { x: 60, y: 300, size: 18, font: await made.embedFont(StandardFonts.Helvetica) });
  return Buffer.from(await made.save());
};
const ready = (page: Page) => expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
const line = (page: Page, text: string) => page.locator(`.oo-pdf-textbox[data-current-text="${text}"]`).first();
const tabs = (page: Page) => page.locator('.oo-pdf-doc-tab');
const restoring = (page: Page) => page.getByRole('heading', { name: 'Restoring PDF session' });

/** The browser's storage answers late, as on a full machine or with large documents: the site's check first, then the editor. */
const slowStorage = (page: Page, ms: number) => page.addInitScript(wait => {
  const open = IDBFactory.prototype.open;
  let late = 2;
  IDBFactory.prototype.open = function (this: IDBFactory, ...args: [string, number?]) {
    const request = open.apply(this, args);
    if (args[0] !== 'oo-pdf-workbench' || late < 1) return request;
    late -= 1;
    let own: any = null;
    request.addEventListener('success', event => setTimeout(() => own?.call(request, event), wait));
    Object.defineProperty(request, 'onsuccess', { configurable: true, get: () => own, set: run => { own = run; } });
    return request;
  };
}, ms);

/** The stored documents by name: how often each was edited. `damage` makes the original of that one unreadable. */
const stored = (page: Page, damage = '') => page.evaluate(async damaged => {
  const answer = <T,>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
  const database = await answer(indexedDB.open('oo-pdf-workbench', 1));
  try {
    const store = database.transaction('workspaces', damaged ? 'readwrite' : 'readonly').objectStore('workspaces');
    const record: any = await answer(store.get('default'));
    for (const doc of record?.docs || []) if (doc.name === damaged) for (const source of doc.sources) source.bytes = new Uint8Array(300).fill(32);
    if (damaged) await answer(store.put(record));
    return Object.fromEntries((record?.docs || []).map((doc: any) => [doc.name, Number(doc.editVersion || 0)])) as Record<string, number>;
  } finally { database.close(); }
}, damage);

/** Two documents are open, one with a change that was never saved to a file; then the editor is closed. */
async function lastVisit(context: BrowserContext, folder: (name: string) => string) {
  const page = await context.newPage();
  await openPdfTools(page, 'document');
  for (const [name, text] of [['altes.pdf', 'Altes Dokument'], ['entwurf.pdf', 'Erster Entwurf']]) {
    writeFileSync(folder(name), await pdf(text));
    await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(folder(name));
    await expect(tabs(page).filter({ hasText: name })).toHaveCount(1, { timeout: 30_000 });
    await ready(page);
  }
  await selectAllObjects(page);
  await line(page, 'Erster Entwurf').dblclick();
  await page.locator('.oo-pdf-textbox textarea').first().fill('Neuer Entwurf');
  await page.locator('.oo-pdf-textbox textarea').first().press('Control+Enter');
  await expect.poll(async () => (await stored(page))['entwurf.pdf'], { timeout: 30_000 }).toBeGreaterThan(0);
  await page.close();
}

/** The draft is there with its change, in the list and in the storage, and so are all the others. */
async function complete(page: Page, names: string[]) {
  await expect.poll(async () => Object.keys(await stored(page)).sort(), { timeout: 30_000 }).toEqual([...names].sort());
  expect((await stored(page))['entwurf.pdf']).toBeGreaterThan(0);
  await switchDocument(page, 'entwurf.pdf');
  await ready(page);
  await selectAllObjects(page);
  await expect(line(page, 'Neuer Entwurf')).toBeAttached({ timeout: 30_000 });
}

type Handed = { name: string; data: number[] };
const APP = path.resolve('../../apps/bergwork-pdf/web/src');
const typed = (name: string) => stripTypeScriptTypes(readFileSync(path.join(APP, name), 'utf8').replace(/^import .*$/gmu, ''));

// Each way hands over the first list at the start and the second one a moment later, through the code of the app itself.
const WAYS: Record<string, { before: (page: Page, first: Handed[], later: Handed[]) => Promise<unknown>; start: (page: Page, first: Handed[], later: Handed[]) => Promise<unknown> }> = {
  'the desktop app': {
    before: (page, first, later) => page.addInitScript(offerFiles).then(() => page.addInitScript(([files, more]) => {
      const all = [...files, ...more], of = (at: string) => all.find(file => `/home/${file.name}` === at)!;
      const paths = (list: Handed[]) => list.map(file => [`/home/${file.name}`, null]);
      (window as any).__TAURI__ = {
        core: { invoke: async (command: string, options: any) => command === 'take_launch_files' ? paths(files)
          : command === 'file_stamp' ? { modifiedMs: 1, size: of(options.path).data.length }
            : command === 'read_file' ? (window as any).__offerFile(of(options.path).data)
              : command === 'receive_block' ? (window as any).__nextBlock(options.transfer) : null },
        webviewWindow: { getCurrentWebviewWindow: () => ({ listen: async (name: string, run: any) => {
          if (name === 'bergwork://open-files') for (const [at, file] of more.entries()) setTimeout(() => run({ payload: paths([file]) }), 200 + at * 100);
        } }) },
      };
    }, [first, later] as const)),
    start: page => page.addScriptTag({ type: 'module', content: `${nativeFilesSource()}\nvoid openDocumentsFromSystem();` }),
  },
  'the share menu of Android': {
    before: (page, first, later) => page.addInitScript(([files, more]) => {
      let last = 0; // Android gives each handed file an id of its own, also the same file shared again
      const base64 = (file: Handed) => ({ id: `share-${last += 1}`, name: file.name, mime: 'application/pdf', data: btoa(String.fromCharCode(...file.data)) });
      const waiting = [files.map(base64), more.map(base64)];
      (window as any).__TAURI__ = { core: { invoke: async (command: string) => (command === 'android_take_incoming' ? { files: waiting.shift() } : null) } };
    }, [first, later] as const),
    start: page => page.addScriptTag({ type: 'module', content: `const androidApp = true, showToast = () => {};\n${typed('android-files.ts')}
      startIncoming(file => new Promise(opened => document.dispatchEvent(new CustomEvent('oo-open-file-pdf', { detail: { file, opened } }))));` }),
  },
  'the installed web app': {
    before: (page, first, later) => page.addInitScript(([files, more]) => {
      const handles = (list: Handed[]) => ({ files: list.map(file => ({ getFile: async () => new File([new Uint8Array(file.data)], file.name, { type: 'application/pdf' }) })) });
      Object.defineProperty(window, 'launchQueue', { configurable: true, value: { setConsumer: (run: any) => {
        run(handles(files)); for (const [at, file] of more.entries()) setTimeout(() => run(handles([file])), 200 + at * 100);
      } } });
    }, [first, later] as const),
    start: page => page.addScriptTag({ type: 'module', content: `${typed('launch-files.ts')}\ninstallLaunchQueue();` }),
  },
};

for (const [way, { before, start }] of Object.entries(WAYS)) test(`files from ${way} while the last documents are read open beside them, none twice`, async ({ context }, info) => {
  await lastVisit(context, name => info.outputPath(name));
  const files: Handed[] = [];
  for (const name of ['eins', 'zwei', 'drei']) files.push({ name: `${name}.pdf`, data: [...await pdf(`Dokument ${name}`)] });
  const first = files.slice(0, 2), later = [files[0], files[2]]; // the first one again
  const page = await context.newPage();
  await slowStorage(page, 5_000);
  await before(page, first, later);
  await page.goto('/tools/pdf-tools#document');
  await expect(restoring(page)).toBeVisible({ timeout: 30_000 });
  await start(page, first, later);
  if (way !== 'the desktop app') await expect(page.locator('.oo-pdf-empty [role="status"]')).toContainText(/open(s)? right after/u); // that one waits by itself
  await expect(restoring(page)).toBeVisible();
  await expect(tabs(page).filter({ hasText: 'drei.pdf' })).toHaveCount(1, { timeout: 60_000 });
  await ready(page);
  await expect(line(page, 'Dokument drei').or(page.locator('.oo-pdf-reading-text', { hasText: 'Dokument drei' })).first()).toBeAttached({ timeout: 30_000 });
  await page.waitForTimeout(1_000);
  await expect(tabs(page)).toHaveCount(5);
  await complete(page, ['altes.pdf', 'entwurf.pdf', 'eins.pdf', 'zwei.pdf', 'drei.pdf']);
});

/** Opens a file with the button while the last documents are read. */
async function openWhileRestoring(page: Page) {
  await page.goto('/tools/pdf-tools#document');
  await expect(restoring(page)).toBeVisible({ timeout: 30_000 });
  await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles({ name: 'neu.pdf', mimeType: 'application/pdf', buffer: await pdf('Neues Dokument') });
  await expect(page.locator('.oo-pdf-empty [role="status"]')).toHaveText('“neu.pdf” opens right after.');
  await expect(tabs(page).filter({ hasText: 'neu.pdf' })).toHaveCount(1, { timeout: 60_000 });
  await ready(page);
}

test('a last document that cannot be read keeps neither the others nor a new file away, and stays saved', async ({ context }, info) => {
  await lastVisit(context, name => info.outputPath(name));
  const page = await context.newPage();
  await page.goto('/robots.txt');
  await stored(page, 'altes.pdf');
  await slowStorage(page, 1_500);
  await openWhileRestoring(page);
  await expect(page.getByText('“altes.pdf” was not reopened: it could not be read.')).toBeVisible();
  await expect(tabs(page)).toHaveCount(2);
  await complete(page, ['altes.pdf', 'entwurf.pdf', 'neu.pdf']);
});

test('a storage that does not answer keeps a new file waiting for a while only, and the last documents stay saved', async ({ context }, info) => {
  await lastVisit(context, name => info.outputPath(name));
  const page = await context.newPage();
  await slowStorage(page, 9_000);
  // The limit of 30 s passes in 3 s here.
  await page.addInitScript(() => { const wait = window.setTimeout; (window as any).setTimeout = (run: any, ms?: number, ...rest: any[]) => wait(run, ms === 30_000 ? 3_000 : ms, ...rest); });
  await openWhileRestoring(page);
  await expect(page.getByText('The PDFs of your last visit could not be read.')).toBeVisible();
  await expect.poll(async () => Object.keys(await stored(page)).sort(), { timeout: 40_000 }).toEqual(['altes.pdf', 'entwurf.pdf', 'neu.pdf']);
  await page.close();
  const again = await context.newPage();
  await again.goto('/tools/pdf-tools#document');
  await expect(tabs(again)).toHaveCount(3, { timeout: 60_000 });
  await complete(again, ['altes.pdf', 'entwurf.pdf', 'neu.pdf']);
});

test('a file opened in a second tab while it reads the documents of the first opens there', async ({ context }, info) => {
  const page = await context.newPage();
  writeFileSync(info.outputPath('erstes.pdf'), await pdf('Erstes Dokument'));
  await openPdfTools(page, 'document');
  await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(info.outputPath('erstes.pdf'));
  await ready(page);
  await expect.poll(async () => Object.keys(await stored(page)), { timeout: 30_000 }).toEqual(['erstes.pdf']);
  const second = await context.newPage();
  await slowStorage(second, 1_500);
  await openWhileRestoring(second);
  await expect(tabs(second)).toHaveCount(2);
});
