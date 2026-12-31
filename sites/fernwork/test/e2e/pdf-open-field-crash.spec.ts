// Words typed in a field that is still open and was never saved: after a crash of the page they are there again, in a
// line, a text box, a shape and a comment. The pause that stores them must change nothing the user sees.
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFString, StandardFonts } from 'pdf-lib';
import { waitIdle } from './support/editor';
import { clickAndDownload, clickInDocumentMenu, extractPdfText, openPdfTools, selectAllObjects, selectPdfTool, uploadPdf } from './util';

test.setTimeout(150_000);

const KINDS = ['line', 'text box', 'written text box', 'shape', 'comment'] as const;
type Kind = typeof KINDS[number];
// The promise under test is a time: about a second after the last key the words are safe. Twice that for a busy machine.
const PAUSE = 2_500;

async function pdf(path: string, first = 'First line') {
  const doc = await PDFDocument.create(), page = doc.addPage([420, 300]), font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText(first, { x: 40, y: 250, size: 18, font });
  page.drawText('Second line', { x: 40, y: 210, size: 18, font });
  writeFileSync(path, await doc.save({ useObjectStreams: false }));
  return path;
}
const line = (page: Page, text: string) => page.locator(`.oo-pdf-textbox[data-current-text="${text}"]`).first();
const field = (page: Page) => page.locator('textarea:focus');
const unsaved = (page: Page) => page.locator('.oo-pdf-doc-tab').getByLabel('Unsaved changes');
const depth = (page: Page) => page.locator('.oo-pdf-shell').getAttribute('data-history-depth');
const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
const ready = async (page: Page) => {
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 45_000 });
  await waitIdle(page);
};
async function start(page: Page, ...paths: string[]) {
  await openPdfTools(page, 'document');
  for (const path of paths) await uploadPdf(page, path);
  await ready(page);
  await selectAllObjects(page);
}
/** The renderer goes at once: no pagehide, no blur, nothing is written on the way out. */
async function crash(context: BrowserContext, page: Page) {
  await page.goto('chrome://crash').catch(() => {});
  await page.close().catch(() => {});
  const next = await context.newPage();
  // As after a new start of the app: nothing of the old page is left. A slow machine clears its lock only after a while,
  // and a page opened before that offers "Continue here" (the last test).
  await next.goto('/robots.txt');
  await expect.poll(() => next.evaluate(async () => ((await navigator.locks.query()).held || [])
    .filter(lock => lock.name?.startsWith('fernwork-pdf-writer:')).length), { timeout: 60_000 }).toBe(0);
  await openPdfTools(next, 'document');
  return next;
}
async function openField(page: Page, kind: Kind) {
  if (kind === 'line') {
    await line(page, 'First line').dblclick();
    await page.keyboard.press('End');
  } else {
    const sheet = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
    const x = sheet.x + sheet.width * 0.3, y = sheet.y + sheet.height * 0.6;
    await selectPdfTool(page, kind === 'shape' ? 'Rect' : kind === 'comment' ? 'Comment' : 'Text');
    if (kind === 'shape') {
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 200, y + 80, { steps: 6 });
      await page.mouse.up();
      await waitIdle(page);
      await page.mouse.dblclick(x + 100, y + 40);
    } else await page.mouse.click(x, y);
    if (kind === 'written text box') {
      await expect(field(page)).toBeVisible();
      await page.keyboard.type('Old');
      await page.keyboard.press('Control+Enter');
      await waitIdle(page);
      await page.locator('.oo-pdf-object.type-text').first().dblclick();
      await expect(field(page)).toHaveValue('Old');
      await page.keyboard.press('Control+End');
    }
  }
  await expect(field(page)).toBeVisible();
  // A new comment is written into the page while its field is already open.
  await waitIdle(page);
}
/** Every text of the saved file: the page's, and the words of notes and shapes, without spaces (single positioned letters come apart). */
async function savedText(page: Page, name: string) {
  await waitIdle(page);
  const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).first().click(), name);
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const annots = doc.getPage(0).node.lookupMaybe(PDFName.of('Annots'), PDFArray);
  const notes = (annots?.asArray() || []).map(ref => {
    const note = doc.context.lookup(ref, PDFDict);
    const text = ['/Text', '/Square'].includes(String(note.get(PDFName.of('Subtype')))) ? note.lookup(PDFName.of('Contents')) : null;
    return text instanceof PDFString || text instanceof PDFHexString ? text.decodeText() : '';
  });
  return [await extractPdfText(bytes), ...notes].join(' ').replace(/\s+/gu, '');
}
const count = (text: string, word: string) => text.split(word).length - 1;

for (const kind of KINDS) test(`a crash keeps what was typed in an open ${kind} that was never saved`, async ({ page, context }, info) => {
  await start(page, await pdf(info.outputPath('open.pdf')));
  await openField(page, kind);
  const before = { depth: await depth(page), revision: await revision(page) };
  await page.keyboard.type('AlphaBeta');
  const typed = await field(page).inputValue();
  await field(page).evaluate(node => (node as HTMLTextAreaElement).setSelectionRange(1, 4));
  await page.waitForTimeout(PAUSE);
  // The pause took no step, and the field is as it was.
  expect(await revision(page)).toBe(before.revision);
  if (kind !== 'comment') expect(await depth(page)).toBe(before.depth); // typing in a comment shows in the document at once
  await expect(field(page)).toHaveValue(typed);
  expect(await field(page).evaluate(node => [(node as HTMLTextAreaElement).selectionStart, (node as HTMLTextAreaElement).selectionEnd])).toEqual([1, 4]);

  const next = await crash(context, page);
  await ready(next);
  await expect(unsaved(next)).toBeAttached({ timeout: 15_000 });
  await selectAllObjects(next);
  if (kind === 'line') await expect(line(next, 'First lineAlphaBeta')).toBeVisible({ timeout: 15_000 });
  expect(count(await savedText(next, `crash-${kind.replaceAll(' ', '-')}`), 'AlphaBeta')).toBe(1);
  // One step of its own, as if the field had been left.
  await next.locator('.oo-pdf-page-surface').first().press('Control+z');
  await waitIdle(next);
  const undone = await savedText(next, `crash-undone-${kind.replaceAll(' ', '-')}`);
  expect(count(undone, 'AlphaBeta')).toBe(0);
  if (kind === 'written text box') expect(count(undone, 'Old')).toBe(1);
  if (kind === 'line') expect(count(undone, 'Firstline')).toBe(1);
  // Only once: the next start does not write it again.
  const last = await crash(context, next);
  await ready(last);
  expect(count(await savedText(last, `crash-again-${kind.replaceAll(' ', '-')}`), 'AlphaBeta')).toBe(0);
});

for (const [name, leave] of [
  ['Escape', async (page: Page) => page.keyboard.press('Escape')],
  ['a click beside it', async (page: Page) => {
    const sheet = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
    await page.mouse.click(sheet.x + sheet.width * 0.9, sheet.y + sheet.height * 0.9);
  }],
] as const) test(`a line left with ${name} is there once after a crash, and undone it stays away`, async ({ page, context }, info) => {
  await start(page, await pdf(info.outputPath('left.pdf')));
  await openField(page, 'line');
  await page.keyboard.type('Gamma');
  await page.waitForTimeout(PAUSE);
  await leave(page);
  await waitIdle(page);
  await expect(line(page, 'First lineGamma')).toBeVisible();
  let next = await crash(context, page);
  await ready(next);
  await selectAllObjects(next);
  await expect(line(next, 'First lineGamma')).toBeVisible();
  expect(await depth(next)).toBe('1');
  await next.locator('.oo-pdf-page-surface').first().press('Control+z');
  await waitIdle(next);
  await expect(line(next, 'First line')).toBeVisible();
  await expect(unsaved(next)).toHaveCount(0);
  next = await crash(context, next);
  await ready(next);
  await selectAllObjects(next);
  await expect(line(next, 'First line')).toBeVisible();
  expect(count(await savedText(next, 'left-undone'), 'Gamma')).toBe(0);
});

test('Undo and Redo in the field go on after the pause, and a field set back keeps nothing', async ({ page, context }, info) => {
  await start(page, await pdf(info.outputPath('undo.pdf')));
  await openField(page, 'line');
  await page.keyboard.type('Delta');
  await page.waitForTimeout(PAUSE);
  // How many letters one step takes is the browser's choice.
  const steps = async (key: string, to: string) => {
    for (let n = 0; n < 5 && await field(page).inputValue() !== to; n += 1) await page.keyboard.press(key);
    await expect(field(page)).toHaveValue(to);
  };
  await steps('Control+z', 'First line');
  await steps('Control+y', 'First lineDelta');
  await steps('Control+z', 'First line');
  await page.waitForTimeout(PAUSE);
  const next = await crash(context, page);
  await ready(next);
  await selectAllObjects(next);
  await expect(line(next, 'First line')).toBeVisible();
  await expect(unsaved(next)).toHaveCount(0);
});

for (const typed of ['', 'Gone']) test(`a new text box ${typed ? 'emptied again' : 'without words'} leaves nothing after a crash`, async ({ page, context }, info) => {
  await start(page, await pdf(info.outputPath('empty.pdf')));
  await openField(page, 'text box');
  if (typed) {
    await page.keyboard.type(typed);
    await page.waitForTimeout(PAUSE);
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Delete');
    await expect(field(page)).toHaveValue('');
  }
  await page.waitForTimeout(PAUSE);
  const next = await crash(context, page);
  await ready(next);
  await selectAllObjects(next);
  await expect(line(next, 'First line')).toBeVisible();
  await expect(next.locator('.oo-pdf-object')).toHaveCount(0);
  await expect(unsaved(next)).toHaveCount(0);
});

test('with two documents open the words come back in the one they were typed in', async ({ page, context }, info) => {
  await start(page, await pdf(info.outputPath('one.pdf'), 'One line'), await pdf(info.outputPath('two.pdf')));
  await openField(page, 'line');
  await page.keyboard.type('Epsilon');
  await page.waitForTimeout(PAUSE);
  const next = await crash(context, page);
  await ready(next);
  await selectAllObjects(next);
  await expect(line(next, 'First lineEpsilon')).toBeVisible({ timeout: 15_000 });
  await expect(unsaved(next)).toHaveCount(1);
  expect(count(await savedText(next, 'two'), 'Epsilon')).toBe(1);
  await clickInDocumentMenu(next.locator('.oo-pdf-doc-tab').filter({ hasText: 'one.pdf' }).first());
  await ready(next);
  await expect(line(next, 'One line')).toBeVisible({ timeout: 30_000 });
  expect(count(await savedText(next, 'one'), 'Epsilon')).toBe(0);
});

test('words with a letter no font has are kept with their notice, also over a second crash, until they are discarded', async ({ page, context }, info) => {
  await start(page, await pdf(info.outputPath('letter.pdf')));
  await openField(page, 'line');
  await page.keyboard.insertText(' Zetaᚠ');
  await page.waitForTimeout(PAUSE);
  const notice = (at: Page) => at.getByRole('alert', { name: 'Text not applied' });
  let next = await crash(context, page);
  await ready(next);
  await expect(notice(next)).toContainText('Zetaᚠ', { timeout: 30_000 });
  next = await crash(context, next);
  await ready(next);
  await expect(notice(next)).toContainText('Zetaᚠ', { timeout: 30_000 });
  await notice(next).getByRole('button', { name: 'Discard' }).click();
  await expect(notice(next)).toHaveCount(0);
  await waitIdle(next);
  next = await crash(context, next);
  await ready(next);
  await selectAllObjects(next);
  await expect(line(next, 'First line')).toBeVisible();
  await expect(notice(next)).toHaveCount(0);
  await expect(unsaved(next)).toHaveCount(0);
});

test('a composition goes on over the pause, and its words are kept', async ({ page, context }, info) => {
  await start(page, await pdf(info.outputPath('compose.pdf')));
  await openField(page, 'line');
  await page.evaluate(() => {
    (window as any).__ends = 0;
    document.addEventListener('compositionend', () => { (window as any).__ends += 1; }, true);
  });
  const cdp = await context.newCDPSession(page);
  await cdp.send('Input.imeSetComposition', { text: 'Et', selectionStart: 2, selectionEnd: 2 });
  await page.waitForTimeout(PAUSE);
  expect(await page.evaluate(() => (window as any).__ends)).toBe(0);
  await cdp.send('Input.imeSetComposition', { text: 'Eta', selectionStart: 3, selectionEnd: 3 });
  await cdp.send('Input.insertText', { text: 'Eta' });
  await expect(field(page)).toHaveValue('First lineEta');
  await page.waitForTimeout(PAUSE);
  const next = await crash(context, page);
  await ready(next);
  await selectAllObjects(next);
  await expect(line(next, 'First lineEta')).toBeVisible({ timeout: 15_000 });
});

test('a document closed without saving takes its words with it', async ({ page, context }, info) => {
  const path = await pdf(info.outputPath('closed.pdf'));
  await start(page, path);
  await openField(page, 'line');
  await page.keyboard.type('Theta');
  await page.waitForTimeout(PAUSE);
  await clickInDocumentMenu(page.locator('.oo-pdf-doc-close'));
  const dialog = page.getByRole('dialog', { name: 'Keep your changes?' });
  await dialog.getByRole('button', { name: "Don't save", exact: true }).click();
  await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(0);
  await expect.poll(() => page.evaluate(async () => {
    const name = (await indexedDB.databases()).map(db => db.name!).find(db => /journal/iu.test(db));
    if (!name) return 0;
    const db = await new Promise<IDBDatabase>((resolve, reject) => { const ask = indexedDB.open(name); ask.onsuccess = () => resolve(ask.result); ask.onerror = () => reject(ask.error); });
    let rows = 0;
    for (const store of db.objectStoreNames) rows += await new Promise<number>(resolve => {
      const ask = db.transaction(store).objectStore(store).getAll();
      ask.onsuccess = () => resolve(ask.result.filter(row => JSON.stringify(row.entry || '').includes('Theta')).length);
    });
    db.close();
    return rows;
  })).toBe(0);
  const next = await crash(context, page);
  await uploadPdf(next, path);
  await ready(next);
  await selectAllObjects(next);
  await expect(line(next, 'First line')).toBeVisible();
  await expect(unsaved(next)).toHaveCount(0);
});

test('a second tab that goes on after the crash has the words, too', async ({ page, context }, info) => {
  await start(page, await pdf(info.outputPath('tabs.pdf')));
  await expect.poll(() => page.evaluate(async () => (await indexedDB.databases()).length)).toBeGreaterThan(0);
  const second = await context.newPage();
  await openPdfTools(second, 'document');
  const notice = second.getByTestId('edited-elsewhere');
  await expect(notice).toBeVisible({ timeout: 45_000 });
  await page.bringToFront();
  await openField(page, 'line');
  await page.keyboard.type('Iota');
  await page.waitForTimeout(PAUSE);
  await page.goto('chrome://crash').catch(() => {});
  await second.bringToFront();
  await notice.getByRole('button', { name: 'Continue here' }).click();
  await expect(notice).toHaveCount(0, { timeout: 60_000 });
  await ready(second);
  await selectAllObjects(second);
  await expect(line(second, 'First lineIota')).toBeVisible({ timeout: 15_000 });
  expect(count(await savedText(second, 'second-tab'), 'Iota')).toBe(1);
});
