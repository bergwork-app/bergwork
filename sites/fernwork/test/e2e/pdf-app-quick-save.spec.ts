import { expect, test, type Page } from '@playwright/test';
import { statSync, writeFileSync } from 'node:fs';
import { PDFDict, PDFDocument, PDFHexString, PDFName, PDFString, StandardFonts } from 'pdf-lib';
import { waitIdle } from './support/editor';
import { extractPdfText, openPdfTools, selectAllObjects, selectPdfTool, uploadPdf } from './util';

// Hand test of 0.1.4 on a busy computer: Ctrl+X, Ctrl+V, Ctrl+S one after the other. The file had an older state (once without the line), and
// the app then said that another program had changed it. Here the engine answers late, and the disk writes when the test says so.
async function open(page: Page, at: string, form = false) {
  const pdf = await PDFDocument.create(), sheet = pdf.addPage([420, 300]), font = await pdf.embedFont(StandardFonts.Helvetica);
  sheet.drawText('Erste Zeile', { x: 40, y: 240, size: 20, font });
  sheet.drawText('Zweite Zeile', { x: 40, y: 150, size: 20, font });
  if (form) pdf.getForm().createTextField('draft').addToPage(sheet, { x: 40, y: 40, width: 220, height: 40 });
  writeFileSync(at, await pdf.save({ useObjectStreams: false }));
  await page.addInitScript(() => {
    const w = window as any, post = Worker.prototype.postMessage as (...args: any[]) => void;
    let due = 0;
    Worker.prototype.postMessage = function (this: Worker, ...args: any[]) {
      if (!w.__engineDelay) return post.apply(this, args);
      due = Math.max(due, performance.now() + w.__engineDelay);
      setTimeout(() => post.apply(this, args), due - performance.now()); // in their order: due never goes back
    } as any;
    let modifiedMs = 1;
    w.__disk = { writing: 0, written: [] as number[][], gate: Promise.resolve() };
    const handle = (nativeFile: any) => {
      const own = { kind: 'file', name: 'plan.pdf', nativeFile, async createWritable() {
        const parts: any[] = [];
        return { write: async (data: any) => { parts.push(data); }, abort: async () => {}, close: async () => {
          w.__disk.writing += 1;
          await w.__disk.gate;
          w.__disk.written.push([...new Uint8Array(await new Blob(parts).arrayBuffer())]);
          own.nativeFile = { ...nativeFile, stamp: { modifiedMs: modifiedMs += 1, size: 1 } };
        } };
      } };
      return own;
    };
    w.__appHost = { capabilities: { shell: { version: 1, desktop: {
      nativeFileOf: () => ({ path: '/home/plan.pdf', stamp: { modifiedMs: 1, size: 1 }, bindingVersion: 1 }),
      saveHandle: (file: any) => (file ? handle(file) : null), filesForDrop: () => undefined, fileActionsBlocked: () => false,
      recentFiles: async () => [], connect: (editor: any) => { w.__editor = editor; return () => {}; }, documentsChanged: () => {},
    } } } };
  });
  await page.route(/\/tools\/js\/pdf-tools-shell\.js/u, async route => {
    const answer = await route.fetch(), source = await answer.text();
    expect(source).toContain('bundle.mount(host, {');
    await route.fulfill({ response: answer, body: source.replace('bundle.mount(host, {', 'bundle.mount(host, { host: window.__appHost,') });
  });
  await openPdfTools(page, 'document', { disableNativeSavePicker: false });
  await page.evaluate(() => { (window as any).showSaveFilePicker = async () => { throw new Error('no question expected'); }; });
  await uploadPdf(page, at);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  if (form) return page.locator('[data-field-name=draft]').first();
  await selectAllObjects(page);
  const line = page.locator('.oo-pdf-textbox[data-current-text="Erste Zeile"]');
  await line.first().click();
  await expect(line.first()).toHaveClass(/is-selected/u);
  await page.evaluate(() => { (window as any).__engineDelay = 250; });
  return line;
}
const state = (page: Page) => page.evaluate(() => {
  const w = window as any, [doc] = w.__editor.documents();
  return { writes: w.__disk.written.length, stamp: doc.nativeFile?.stamp?.modifiedMs, unsaved: doc.unsaved, saving: doc.saving };
});

for (const pause of [60, 700]) test(`Cut, Paste and Save ${pause} ms apart: the file has what was done before the Save`, async ({ page }, info) => {
  const line = await open(page, info.outputPath('plan.pdf'));
  for (const key of ['x', 'v', 's']) {
    await page.keyboard.press(`ControlOrMeta+${key}`);
    await page.waitForTimeout(pause);
  }
  await expect.poll(async () => (await state(page)).writes, { timeout: 45_000 }).toBe(1);
  await page.waitForTimeout(4_000); // what comes late changes the document again
  await expect(line).toHaveCount(1);
  // Nothing done before the Save is left over.
  expect(await state(page)).toEqual({ writes: 1, stamp: 2, unsaved: false, saving: false });
  const text = await extractPdfText(Buffer.from(await page.evaluate(() => (window as any).__disk.written[0])));
  expect(text.match(/Erste Zeile/gu)).toHaveLength(1);
});

for (const pause of [300, 900, 1_500]) test(`a Paste while the file is written (${pause} ms) leaves the document its file`, async ({ page }, info) => {
  const line = await open(page, info.outputPath('plan.pdf'));
  await page.keyboard.press('ControlOrMeta+c');
  await page.waitForTimeout(1_500);
  await page.evaluate(() => { const disk = (window as any).__disk; disk.gate = new Promise(resolve => { disk.finish = resolve; }); });
  await page.keyboard.press('ControlOrMeta+s');
  await expect.poll(() => page.evaluate(() => (window as any).__disk.writing), { timeout: 45_000 }).toBe(1);
  await page.keyboard.press('ControlOrMeta+v');
  await page.waitForTimeout(pause);
  await page.evaluate(() => (window as any).__disk.finish());
  await expect(line).toHaveCount(2, { timeout: 45_000 });
  await page.waitForTimeout(1_500);
  // The stamp of our own write: another one is taken for a change by another program.
  expect(await state(page)).toEqual({ writes: 1, stamp: 2, unsaved: true, saving: false });
});

// 100 MB on Windows and Linux: changed again and saved again while "Saving…" stood there. The second Save did nothing, the file had the first change only.
for (const changed of [true, false]) test(`Save pressed again while one runs: ${changed ? 'the change made meanwhile is saved too' : 'nothing new, no second write'}`, async ({ page }, info) => {
  const line = await open(page, info.outputPath('plan.pdf'));
  await page.keyboard.press('ControlOrMeta+c');
  await page.keyboard.press('ControlOrMeta+v');
  await expect(line).toHaveCount(2, { timeout: 45_000 });
  await page.evaluate(() => { const disk = (window as any).__disk; disk.gate = new Promise(resolve => { disk.finish = resolve; }); });
  await page.keyboard.press('ControlOrMeta+s');
  await expect.poll(() => page.evaluate(() => (window as any).__disk.writing), { timeout: 45_000 }).toBe(1);
  if (changed) {
    await page.keyboard.press('ControlOrMeta+v');
    await expect(line).toHaveCount(3, { timeout: 45_000 });
  }
  for (let press = 0; press < 3; press++) await page.keyboard.press('ControlOrMeta+s');
  await page.evaluate(() => (window as any).__disk.finish());
  const writes = changed ? 2 : 1;
  await expect.poll(async () => (await state(page)).writes, { timeout: 45_000 }).toBe(writes);
  await page.waitForTimeout(4_000);
  expect(await state(page)).toEqual({ writes, stamp: writes + 1, unsaved: false, saving: false });
  const text = await extractPdfText(Buffer.from(await page.evaluate(() => (window as any).__disk.written.at(-1))));
  expect(text.match(/Erste Zeile/gu)).toHaveLength(changed ? 3 : 2);
});

test('Save keeps the selection and typing during the write belongs to the next Save as', async ({ page }, info) => {
  const line = await open(page, info.outputPath('typing.pdf'));
  await line.dblclick();
  const field = page.locator('.oo-pdf-textbox textarea');
  await field.press('End');
  await page.keyboard.type(' ABC');
  await field.press('Shift+ArrowLeft');
  await page.keyboard.press('ControlOrMeta+s');
  await page.keyboard.type('D');
  await expect(field).toHaveValue('Erste Zeile ABD');
  await expect(field).toBeFocused();
  await expect.poll(() => state(page)).toMatchObject({ writes: 1, unsaved: true, saving: false });
  const read = async (index: number) => extractPdfText(Buffer.from(await page.evaluate(i => (window as any).__disk.written[i], index)));
  expect(await read(0)).toContain('Erste Zeile ABC');
  await page.evaluate(() => {
    const w = window as any;
    w.showSaveFilePicker = async () => w.__appHost.capabilities.shell.desktop.saveHandle({});
  });
  await page.keyboard.press('ControlOrMeta+Shift+s');
  await expect.poll(() => state(page)).toMatchObject({ writes: 2, unsaved: false, saving: false });
  expect(await read(1)).toContain('Erste Zeile ABD');
  await expect(field).toBeFocused();
  const canLeave = () => page.evaluate(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
  await expect.poll(canLeave).toBe(true);
  await page.keyboard.type('E');
  await expect(field).toHaveValue('Erste Zeile ABDE');
  expect(await canLeave()).toBe(false);
  const mark = page.locator('.oo-pdf-doc-tab').getByLabel('Unsaved changes');
  await expect(mark).toBeAttached();
  await field.press('Control+z');
  await expect(field).toHaveValue('Erste Zeile ABD');
  await expect(mark).toHaveCount(0);
  await field.press('Control+z');
  await expect(field).toHaveValue('Erste Zeile ABC');
  await expect(mark).toBeAttached();
  // Escape ends the writing with the words as they stand, as in a line that was never saved while it was open.
  await field.press('Escape');
  await expect(page.locator('.oo-pdf-textbox[data-current-text="Erste Zeile ABC"]')).toBeVisible();
  await expect(mark).toBeAttached();
});

test('words typed after a Save stay when Escape ends the writing, and the next Save has them', async ({ page }, info) => {
  const line = await open(page, info.outputPath('escape.pdf'));
  await line.dblclick();
  const field = page.locator('.oo-pdf-textbox textarea');
  await field.press('End');
  await page.keyboard.type(' eins');
  await page.keyboard.press('ControlOrMeta+s');
  await expect.poll(() => state(page)).toMatchObject({ writes: 1, unsaved: false, saving: false });
  await expect(field).toBeFocused();
  await page.keyboard.type(' zwei');
  await page.keyboard.press('Escape');
  await expect(page.locator('.oo-pdf-textbox[data-current-text="Erste Zeile eins zwei"]')).toBeVisible();
  await expect.poll(async () => (await state(page)).unsaved).toBe(true);
  await page.keyboard.press('ControlOrMeta+s');
  await expect.poll(() => state(page)).toMatchObject({ writes: 2, unsaved: false, saving: false });
  expect(await extractPdfText(Buffer.from(await page.evaluate(() => (window as any).__disk.written[1])))).toContain('Erste Zeile eins zwei');
});

test('Save in a form starts a new typing run for Undo and Escape', async ({ page }, info) => {
  const field = await open(page, info.outputPath('form.pdf'), true);
  await field.click();
  await page.keyboard.type('AAA');
  await page.getByRole('button', { name: 'Save PDF', exact: true }).first().click();
  await expect.poll(() => state(page)).toMatchObject({ writes: 1, unsaved: false, saving: false });
  await expect(field).toBeFocused();
  await page.keyboard.type('B');
  await expect(field).toHaveValue('AAAB');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(field).toHaveValue('AAA');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(field).toHaveValue('');
  await expect(page.locator('.oo-pdf-doc-tab').getByLabel('Unsaved changes')).toBeAttached();
  await page.keyboard.press('ControlOrMeta+y');
  await expect(field).toHaveValue('AAA');
  await page.keyboard.press('ControlOrMeta+y');
  await expect(field).toHaveValue('AAAB');
  await expect.poll(async () => (await state(page)).unsaved).toBe(true);
  await page.keyboard.press('Escape');
  await expect(field).toHaveValue('AAA');
  await expect.poll(async () => (await state(page)).unsaved).toBe(false);
  await page.keyboard.press('ControlOrMeta+s');
  await expect.poll(() => state(page)).toMatchObject({ writes: 2, unsaved: false, saving: false });
  for (const bytes of await page.evaluate(() => (window as any).__disk.written)) {
    const pdf = await PDFDocument.load(Buffer.from(bytes));
    expect(pdf.getForm().getTextField('draft').getText()).toBe('AAA');
  }
});

test('Save accepts a corrected line after a glyph was refused while typing', async ({ page }, info) => {
  const line = await open(page, info.outputPath('letters.pdf'));
  await line.dblclick();
  const field = page.locator('.oo-pdf-textbox textarea');
  await field.press('End');
  await page.keyboard.insertText(' AAAᚠ');
  await field.press('Control+s');
  await page.keyboard.type('BBB');
  const notice = page.getByRole('alert', { name: 'Text not applied' });
  await expect(notice).toContainText('Erste Zeile AAAᚠBBB');
  const failure = page.locator('.toast-error').filter({ hasText: 'Nothing was saved' });
  await expect(failure).toContainText('letters.pdf');
  await expect.poll(() => state(page)).toMatchObject({ writes: 0, unsaved: true, saving: false });
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('Erste Zeile AAAᚠBBB');
  await field.press('Control+a');
  await page.keyboard.insertText('New words');
  await field.press('Control+s');
  await expect.poll(() => state(page)).toMatchObject({ writes: 1, unsaved: false, saving: false });
  const bytes = Buffer.from(await page.evaluate(() => (window as any).__disk.written[0]));
  await expect(notice).toHaveCount(0);
  await expect(failure).toHaveCount(0);
  expect(await extractPdfText(bytes)).toContain('New words');
});

for (const kind of ['frame', 'text box', 'shape', 'comment']) {
  test(`recovery includes typing after Save in an open ${kind}`, async ({ page }, info) => {
    const line = await open(page, info.outputPath('draft.pdf'));
    const revision = () => page.evaluate(() => (window as any).__fernworkPdfSession.revision);
    await page.evaluate(() => { (window as any).__engineDelay = 0; });
    if (kind === 'frame') {
      await line.dblclick();
      await page.keyboard.press('End');
      await page.keyboard.press('Enter');
      await page.keyboard.type('Next');
      await page.keyboard.press('Control+Enter');
      await waitIdle(page);
      await page.locator('.oo-pdf-textbox[data-current-text*="Next"]').first().dblclick();
      await page.keyboard.press('Control+End');
    } else {
      await selectPdfTool(page, kind === 'shape' ? 'Rect' : kind === 'comment' ? 'Comment' : 'Text');
      const box = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
      const x = box.x + box.width * 0.3, y = box.y + box.height * 0.6;
      if (kind === 'shape') {
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + 180, y + 70, { steps: 6 });
        await page.mouse.up();
        await waitIdle(page);
        await page.mouse.dblclick(x + 90, y + 35);
      } else await page.mouse.click(x, y);
    }
    const field = page.locator('textarea:focus');
    await expect(field).toBeVisible();
    await page.keyboard.type('Alpha');
    await page.keyboard.press('Control+s');
    await expect.poll(() => state(page)).toMatchObject({ writes: 1, saving: false });
    const first = await revision();
    await page.keyboard.type('Beta');
    await expect(field).toHaveValue(/AlphaBeta$/);
    await expect(page.locator('.oo-pdf-doc-tab').getByLabel('Unsaved changes')).toBeAttached();
    await expect.poll(revision, { timeout: 10_000 }).toBeGreaterThan(first);
    await expect(field).toBeFocused();
    expect((await state(page)).writes).toBe(1);
    page.on('dialog', dialog => dialog.accept());
    await page.reload();
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
    await waitIdle(page);
    await expect(page.locator('.oo-pdf-doc-tab').getByLabel('Unsaved changes')).toBeAttached();
    await page.evaluate(() => {
      const w = window as any;
      w.showSaveFilePicker = async () => w.__appHost.capabilities.shell.desktop.saveHandle({});
    });
    await page.keyboard.press('Control+s');
    await expect.poll(() => state(page)).toMatchObject({ writes: 1, saving: false });
    const bytes = Buffer.from(await page.evaluate(() => (window as any).__disk.written[0]));
    const sheet = (await PDFDocument.load(bytes)).getPage(0);
    const notes = sheet.node.Annots()?.asArray().map(ref => {
      const text = sheet.doc.context.lookup(ref, PDFDict).lookup(PDFName.of('Contents'));
      return text instanceof PDFString || text instanceof PDFHexString ? text.decodeText() : '';
    });
    // The PDF reader can return individual positioned letters as separate runs.
    const text = (await extractPdfText(bytes)).replace(/\s+/gu, '');
    expect([text, ...(notes || [])].join(' ').match(/AlphaBeta/gu)).toHaveLength(1);
  });
}

test('declining a memory warning leaves the edit unsaved and a second save can write it', async ({ page }, info) => {
  const path = info.outputPath('plan.pdf');
  const line = await open(page, path);
  await page.evaluate(() => {
    const w = window as any;
    w.__checks = [];
    w.__appHost.capabilities.shell.desktop.confirmRoomToSave = async (name: string, bytes: number) => {
      w.__checks.push({ name, bytes, writes: w.__disk.writing });
      return w.__checks.length > 1;
    };
  });
  await line.dblclick();
  const field = page.locator('.oo-pdf-textbox textarea');
  await field.fill('New words');
  await field.press('Control+s');
  const checks = () => page.evaluate(() => (window as any).__checks);
  const check = { name: 'plan.pdf', bytes: statSync(path).size, writes: 0 };
  await expect.poll(checks).toEqual([check]);
  await expect.poll(() => state(page)).toMatchObject({ writes: 0, saving: false, unsaved: true });
  await expect(field).toBeFocused();
  await field.press('Control+s');
  await expect.poll(() => state(page)).toMatchObject({ writes: 1, saving: false, unsaved: false });
  expect(await checks()).toEqual([check, check]);
  const bytes = Buffer.from(await page.evaluate(() => (window as any).__disk.written[0]));
  expect(await extractPdfText(bytes)).toContain('New words');
});
