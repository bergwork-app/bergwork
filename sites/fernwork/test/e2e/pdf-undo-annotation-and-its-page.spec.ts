// Hand test of 27 December: a file with a stamp opened, the stamp deleted, its page deleted, Undo twice: "PDFium could not reattach annotation", and
// editing and export were paused until the file was opened again (deleted-annotation-lost-after-a-page-undo).
import { expect, test, type Locator, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, PDFString } from 'pdf-lib';
import { clickAndDownload, closeToolsDrawer, openPdfTools, selectPdfTool, switchTab, uploadPdf } from './util';
import { waitIdle } from './support/editor';
import { layOpen } from './support/qdf';

test.setTimeout(120_000);
const WORD = 'Vertraulich4711';
const settle = async (page: Page) => { await waitIdle(page); await page.waitForTimeout(500); await waitIdle(page); };
/** A click on a comment opens its text, where the Delete key is for the letters. */
const deleteFromMenu = async (page: Page, pin: Locator) => { await pin.click({ button: 'right' }); await page.getByRole('menuitem', { name: /^Delete/u }).first().click(); };
const sheets = (page: Page) => page.locator('.oo-pdf-sheet');
const KINDS = { stamp: '.oo-pdf-measure-item.is-stamp', shape: '.oo-pdf-object.type-rect', comment: '.oo-pdf-object.type-comment' } as const;

async function file(path: string) {
  const pdf = await PDFDocument.create(), { context } = pdf;
  for (let index = 0; index < 2; index += 1) {
    const page = pdf.addPage([420, 420]);
    const look = (ops: string) => ({ N: context.register(context.flateStream(ops, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 100, 40], Resources: {} })) });
    const add = (entries: Record<string, any>) => page.node.addAnnot(context.register(context.obj({ Type: 'Annot', F: 4, Contents: PDFString.of(`${WORD} ${index}`), ...entries })));
    add({ Subtype: 'Stamp', Name: 'Approved', Rect: [80, 300, 180, 340], AP: look('0 .5 .3 rg 0 0 100 40 re f') });
    add({ Subtype: 'Square', Rect: [240, 300, 340, 340], C: [0, 0, 1], IC: [1, 0, 0] });
    add({ Subtype: 'Text', Rect: [200, 200, 220, 220] });
  }
  writeFileSync(path, await pdf.save({ useObjectStreams: false }));
  return path;
}
/** How often the word is on page 2 of the file, in any object. */
const wordsIn = (path: string) => layOpen(path).toString('latin1').split(`${WORD} 1`).length - 1;
const save = (page: Page, name: string) => clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).first().click(), name);

for (const [kind, selector] of Object.entries(KINDS)) test(`a ${kind} of the file deleted, then its page: Undo brings back both, and the file has only what is there`, async ({ page }, info) => {
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await openPdfTools(page, 'document');
  await uploadPdf(page, await file(info.outputPath('two.pdf')));
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  await selectPdfTool(page, 'Select');
  await settle(page);
  const go = async () => { const pill = page.locator('.oo-pdf-page-pill input').first(); await pill.fill('2'); await pill.press('Enter'); await settle(page); };
  const key = async (name: string) => { await page.keyboard.press(name); await settle(page); };
  const on = sheets(page).nth(1).locator(selector), paused = page.getByText('Editing and export paused');
  await go();
  await expect(on).toHaveCount(1);
  if (kind !== 'comment') await (kind === 'stamp' ? on.locator('.oo-pdf-measure-hit').first() : on).click();
  if (kind === 'comment') await deleteFromMenu(page, on);
  else await page.keyboard.press('Delete');
  await settle(page);
  await expect(on).toHaveCount(0);
  expect(wordsIn((await save(page, 'deleted')).path)).toBe(2);
  await switchTab(page, 'document');
  await page.getByRole('button', { name: 'Delete page', exact: true }).first().click();
  await expect(sheets(page)).toHaveCount(1);
  await closeToolsDrawer(page);
  await settle(page);
  for (let round = 0; round < 2; round += 1) {
    await key('Control+z');
    await expect(sheets(page)).toHaveCount(2);
    await expect(on).toHaveCount(0);
    expect(wordsIn((await save(page, `page-back-${round}`)).path)).toBe(2);
    await key('Control+z');
    await expect(paused).toHaveCount(0);
    await expect(on).toHaveCount(1, { timeout: 15_000 });
    await key('Control+Shift+z');
    await expect(on).toHaveCount(0);
    await key('Control+Shift+z');
    await expect(sheets(page)).toHaveCount(1);
  }
  await key('Control+z');
  await key('Control+z');
  const whole = await save(page, 'whole');
  expect(wordsIn(whole.path)).toBe(3);
  await uploadPdf(page, whole.path);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
  // The reopened file starts in Pan (b0aa8ff). Inspect the stamp's edit target in Select as before.
  await selectPdfTool(page, 'Select');
  await go();
  await expect(on).toHaveCount(1);
});

// qpdf packs every saved file and drops what nothing names. Without a connection for it the file goes out as the engine wrote it: there the note stood.
for (const packed of [true, false]) test(`a note written and deleted again is nowhere in the saved file${packed ? '' : ', also when the program that packs it does not load'}`, async ({ page }, info) => {
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  if (!packed) await page.route(/\/qpdf\.wasm/u, route => route.abort('internetdisconnected'));
  await openPdfTools(page, 'document');
  await uploadPdf(page, await file(info.outputPath('two.pdf')));
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  await settle(page);
  const holds = (path: string, word: string) => {
    const raw = layOpen(path), wide = Buffer.from(word, 'utf16le').swap16(), text = raw.toString('latin1').toLowerCase();
    return [Buffer.from(word), wide].some(bytes => raw.includes(bytes) || text.includes(bytes.toString('hex'))); };
  const surface = sheets(page).first().locator('.oo-pdf-page-canvas').first();
  await selectPdfTool(page, 'Comment');
  await surface.click({ position: { x: 60, y: 330 } });
  const typing = page.locator('.oo-pdf-comment-popover textarea').first();
  await typing.fill('Notizwort4711');
  await typing.blur();
  await settle(page);
  await selectPdfTool(page, 'Select');
  const own = sheets(page).first().locator(KINDS.comment);
  await expect(own).toHaveCount(2);
  expect(holds((await save(page, 'written')).path, 'Notizwort4711')).toBe(true);
  await deleteFromMenu(page, own.last());
  await settle(page);
  await expect(own).toHaveCount(1);
  const clean = await save(page, 'note-deleted');
  if (!packed) await expect(page.getByText('The file is a little larger than usual.').first()).toBeVisible();
  expect(holds(clean.path, 'Notizwort4711')).toBe(false);
});
