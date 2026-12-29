// The desktop app after its update from 0.1.2: the updater starts the new version with the file on the command line, and the session brings the
// same document back. It stood in two tabs (seen 2 of 2 times on Linux, 2026-12-26), and each could overwrite the other on Save.
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { clickDocTab, openPdfTools, selectAllObjects } from './util';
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
const AT = '/home/plan.pdf', STAMP = 1_000;

/** The stored documents; `bind` gives each the path 0.1.2 kept for it: without a bindingVersion. */
const stored = (page: Page, bind: { path: string; stamp: { modifiedMs: number; size: number } } | null = null) => page.evaluate(async file => {
  const answer = <T,>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
  const database = await answer(indexedDB.open('oo-pdf-workbench', 1));
  try {
    const store = database.transaction('workspaces', file ? 'readwrite' : 'readonly').objectStore('workspaces');
    const record: any = await answer(store.get('default'));
    if (file) { for (const doc of record.docs) doc.nativeFile = file; await answer(store.put(record)); }
    return (record?.docs || []).map((doc: any) => ({ name: doc.name, editVersion: Number(doc.editVersion || 0) })) as { name: string; editVersion: number }[];
  } finally { database.close(); }
}, bind);

/** plan.pdf is open in 0.1.2, with a change that was never saved when `draft` is given; then the app is closed. */
async function oldVersion(context: BrowserContext, file: string, bytes: Buffer, draft = '') {
  writeFileSync(file, bytes);
  const page = await context.newPage();
  await openPdfTools(page, 'document');
  await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(file);
  await ready(page);
  if (draft) {
    await selectAllObjects(page);
    await line(page, 'Erster Stand').dblclick();
    await page.locator('.oo-pdf-textbox textarea').first().fill(draft);
    await page.locator('.oo-pdf-textbox textarea').first().press('Control+Enter');
  }
  await expect.poll(async () => (await stored(page)).map(doc => doc.editVersion > 0), { timeout: 30_000 }).toEqual([Boolean(draft)]);
  await page.close();
  const blank = await context.newPage();
  await blank.goto('/robots.txt');
  await stored(blank, { path: AT, stamp: { modifiedMs: STAMP, size: bytes.length } });
  await blank.close();
}

const NATIVE = nativeFilesSource();

/** The new version starts; `disk` is plan.pdf, on the command line when `launch`. The app's own file code runs over a host made here. */
async function newVersion(context: BrowserContext, disk: { bytes: Buffer; modifiedMs: number } | null, launch = Boolean(disk)) {
  const page = await context.newPage();
  await page.addInitScript(offerFiles);
  await page.addInitScript(([at, file, started]) => {
    const w = window as any;
    w.__TAURI__ = {
      core: { invoke: async (command: string, args: any) => (command === 'take_launch_files' ? (started ? [[at, null]] : [])
        : command === 'file_stamp' ? file && { modifiedMs: file.modifiedMs, size: file.data.length }
          : command === 'read_file' ? w.__offerFile(file!.data) : command === 'receive_block' ? w.__nextBlock(args.transfer) : null) },
      webviewWindow: { getCurrentWebviewWindow: () => ({ listen: async (name: string, run: any) => { (w.__events ??= {})[name] = run; } }) },
    };
    w.__appHost = { capabilities: { shell: { version: 1, desktop: {
      nativeFileOf: (given: File) => w.__native?.nativeFileOf(given) ?? null,
      saveHandle: () => null, filesForDrop: () => undefined, fileActionsBlocked: () => false, recentFiles: async () => [],
      connect: (editor: any) => { w.__editor = editor; return () => {}; },
      documentsChanged: (paths: string[]) => { w.__paths = paths; },
    } } } };
  }, [AT, disk && { data: [...disk.bytes], modifiedMs: disk.modifiedMs }, launch] as const);
  await page.route(/\/tools\/js\/pdf-tools-shell\.js/u, async route => {
    const answer = await route.fetch(), source = await answer.text();
    expect(source).toContain('bundle.mount(host, {');
    await route.fulfill({ response: answer, body: source.replace('bundle.mount(host, {', 'bundle.mount(host, { host: window.__appHost,') });
  });
  await page.goto('/tools/pdf-tools#document');
  await expect.poll(() => page.evaluate(() => Boolean((window as any).__editor)), { timeout: 60_000 }).toBe(true);
  await page.addScriptTag({ type: 'module', content: `${NATIVE}
    window.__native = { nativeFileOf };
    setDocumentShower((path, page) => {
      const doc = window.__editor.documents().find(item => item.nativeFile?.path === path);
      if (doc) window.__editor.show(doc.id, page);
      return Boolean(doc);
    });
    void openDocumentsFromSystem();` });
  await ready(page);
  await page.waitForTimeout(1_500);
  return page;
}
/** The system asks the running app for plan.pdf, as a double click in the file manager does. */
async function doubleClick(page: Page) {
  await page.evaluate(at => (window as any).__events['bergwork://open-files']({ payload: [[at, null]] }), AT);
  await page.waitForTimeout(1_500);
}
const binding = (page: Page) => page.evaluate(() => (window as any).__editor.documents().map((doc: any) => doc.nativeFile?.path ?? null));

for (const draft of ['', 'Neuer Stand']) test(`the file of the last session is not opened a second time${draft ? ', its unsaved change is in front' : ''}`, async ({ context }, info) => {
  const bytes = await pdf('Erster Stand');
  await oldVersion(context, info.outputPath('plan.pdf'), bytes, draft);
  const page = await newVersion(context, { bytes, modifiedMs: STAMP });
  await expect(tabs(page)).toHaveCount(1);
  await selectAllObjects(page);
  await expect(line(page, draft || 'Erster Stand')).toBeAttached({ timeout: 30_000 });
  // The file is what the document was made from: Save goes there again, and opening it once more finds it by its path.
  expect(await binding(page)).toEqual([AT]);
  await doubleClick(page);
  await expect(tabs(page)).toHaveCount(1);
});

for (const draft of ['', 'Neuer Stand']) test(`a double click while the app runs brings the document of the last session forward${draft ? ', with its unsaved change' : ''}`, async ({ context }, info) => {
  const bytes = await pdf('Erster Stand');
  await oldVersion(context, info.outputPath('plan.pdf'), bytes, draft);
  const page = await newVersion(context, { bytes, modifiedMs: STAMP }, false);
  await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles({ name: 'anderes.pdf', mimeType: 'application/pdf', buffer: await pdf('Etwas anderes') });
  await expect(tabs(page)).toHaveCount(2, { timeout: 30_000 });
  await ready(page);
  await selectAllObjects(page);
  await expect(line(page, 'Etwas anderes')).toBeAttached({ timeout: 30_000 });
  await doubleClick(page);
  await expect(tabs(page)).toHaveCount(2);
  await ready(page);
  await expect(line(page, draft || 'Erster Stand')).toBeAttached({ timeout: 30_000 });
  await expect(line(page, 'Etwas anderes')).toHaveCount(0);
  expect((await binding(page)).filter(Boolean)).toEqual([AT]);
});

test('a file changed since then: the unsaved document stays in front, is not bound to it, and the message says so', async ({ context }, info) => {
  await oldVersion(context, info.outputPath('plan.pdf'), await pdf('Erster Stand'), 'Neuer Stand');
  const page = await newVersion(context, { bytes: await pdf('Von anderer Hand geschrieben'), modifiedMs: STAMP + 5_000 });
  await expect(page.getByText(/plan\.pdf is open from the last session\. The file has changed since/u)).toBeVisible();
  await expect(tabs(page)).toHaveCount(1);
  expect(await binding(page)).toEqual([null]);
  await selectAllObjects(page);
  await expect(line(page, 'Neuer Stand')).toBeAttached({ timeout: 30_000 });
});

test('started without a file, or with the file gone, the document is there once and Save asks for the target', async ({ context }, info) => {
  await oldVersion(context, info.outputPath('plan.pdf'), await pdf('Erster Stand'), 'Neuer Stand');
  const page = await newVersion(context, null);
  await expect(tabs(page)).toHaveCount(1);
  expect(await binding(page)).toEqual([null]);
  await selectAllObjects(page);
  await expect(line(page, 'Neuer Stand')).toBeAttached({ timeout: 30_000 });
});

test('a double click on an already open file keeps the text being typed in another one', async ({ context }) => {
  const page = await newVersion(context, { bytes: await pdf('First file'), modifiedMs: STAMP });
  await expect.poll(() => binding(page)).toEqual([AT]);
  await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles({
    name: 'other.pdf', mimeType: 'application/pdf', buffer: await pdf('Other file'),
  });
  await expect(tabs(page).last()).toContainText('other.pdf');
  await ready(page);
  await selectAllObjects(page);
  await line(page, 'Other file').dblclick();
  await page.locator('.oo-pdf-textbox textarea').fill('Still typing');
  await doubleClick(page);
  await expect(line(page, 'First file')).toBeVisible();
  await clickDocTab(tabs(page).last());
  await expect(line(page, 'Still typing')).toBeVisible();
});
