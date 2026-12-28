// What was written and deleted again, and what a text box said before, is in no file the editor hands out: Save and every other way out
// (deleted-comment-stayed-in-the-saved-file). Each file is read object by object: no reader shows these leftovers.
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import JSZip from 'jszip';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { shippedDefaults } from './support/editor';
import { openEveryday, settle } from './support/everyday';
import { WAYS_OUT } from './support/pdf-ways-out';
import { layOpen } from './support/qdf';
import { clickAndDownload, fixturePath, openToolbarPopover, selectPdfTool, uploadPdf } from './util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)) });
test.describe.configure({ timeout: 170_000 });
const NOTE = 'Notizwort4711', BEFORE = 'Kastenwort4711', NOW = 'Anderswort4711', W = 400, H = 300;

/** Two pages, a form field on the second. */
async function start(path: string) {
  const pdf = await PDFDocument.create(), font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let index = 1; index <= 2; index += 1) pdf.addPage([W, H]).drawText(`Page ${index}`, { x: 40, y: 260, size: 18, font });
  pdf.getForm().createTextField('spare').addToPage(pdf.getPage(1), { x: 60, y: 60, width: 200, height: 20, font });
  writeFileSync(path, await pdf.save({ useObjectStreams: false }));
  return path;
}
/** The file laid open: its words in every way a string is written, and how many pictures it has. */
function read(path: string) {
  const raw = layOpen(path), text = raw.toString('latin1'), lower = text.toLowerCase();
  const has = (word: string) => [Buffer.from(word), Buffer.from(word, 'utf16le').swap16()].some(bytes => raw.includes(bytes) || lower.includes(bytes.toString('hex')));
  return { note: has(NOTE), before: has(BEFORE), now: has(NOW), stamps: text.split('/Subtype /Stamp').length - 1, pictures: text.split('/Subtype /Image').length - 1 };
}
const surface = (page: Page) => page.locator('.oo-pdf-page-surface').first();
async function at(page: Page, x: number, y: number) {
  const box = (await surface(page).boundingBox())!;
  return [box.x + box.width * x / W, box.y + box.height * y / H] as const;
}
const save = async (page: Page, info: TestInfo, name: string) => {
  const path = info.outputPath(`${name}.pdf`);
  writeFileSync(path, (await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).first().click(), name)).bytes);
  return read(path);
};
const items = { note: '.oo-pdf-object.type-comment', box: '.oo-pdf-object.type-text', stamp: '.oo-pdf-measure-item.is-stamp', picture: '.oo-pdf-object.type-image' } as const;

/** Writes a note, a text box, a stamp and a picture; changes the box; deletes the note, the stamp and the picture. */
async function work(page: Page, info: TestInfo, checked: boolean) {
  await openEveryday(page, await start(info.outputPath('start.pdf')), { viewport: { width: 1280, height: 900 } });
  await selectPdfTool(page, 'Comment');
  await page.mouse.click(...await at(page, 330, 90));
  const typing = page.locator('.oo-pdf-comment-popover textarea').first();
  await typing.fill(NOTE);
  await typing.blur();
  await settle(page);
  await selectPdfTool(page, 'Text');
  await page.mouse.click(...await at(page, 60, 120));
  await expect(page.locator('textarea:focus')).toHaveCount(1);
  await page.keyboard.type(BEFORE);
  await page.keyboard.press('Escape');
  await settle(page);
  await (await openToolbarPopover(page, 'Markup')).getByRole('button', { name: 'Stamp', exact: true }).click();
  await page.locator('.oo-pdf-sheet .oo-pdf-measure-layer').first().click({ position: { x: 250, y: 200 } });
  await expect(page.locator(items.stamp)).toHaveCount(1, { timeout: 30_000 });
  await settle(page);
  await page.locator('.oo-pdf-shell input[type="file"][accept*="image/"]').first().setInputFiles(fixturePath('images/img-blue.png'));
  await page.mouse.click(...await at(page, 90, 230));
  await expect(page.locator(items.picture)).toHaveCount(1, { timeout: 30_000 });
  await settle(page);
  await selectPdfTool(page, 'Select');
  if (checked) {
    const all = await save(page, info, 'all');
    expect({ ...all, pictures: all.pictures > 0 }).toEqual({ note: true, before: true, now: false, stamps: 1, pictures: true });
  }
  // The box says something else.
  const box = (await page.locator(items.box).first().boundingBox())!;
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.locator('textarea:focus, [contenteditable="true"]:focus')).toHaveCount(1);
  await page.keyboard.press('Control+a');
  await page.keyboard.type(NOW);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await settle(page);
  for (const [kind, press] of [['note', items.note], ['picture', items.picture], ['stamp', `${items.stamp} .oo-pdf-measure-hit`]] as const) {
    // A click on a note opens its text, where the Delete key is for the letters.
    await page.locator(press).first().click({ button: kind === 'note' ? 'right' : 'left' });
    if (kind === 'note') await page.getByRole('menuitem', { name: /^Delete/u }).first().click(); else await page.keyboard.press('Delete');
    await expect(page.locator(items[kind])).toHaveCount(0);
    await settle(page);
  }
}
const CLEAN = { note: false, before: false, now: true, stamps: 0, pictures: 0 };

test('Save: what is there, and nothing else; the same after it was opened again and saved once more', async ({ page }, info) => {
  await work(page, info, true);
  expect(await save(page, info, 'clean')).toEqual(CLEAN);
  await uploadPdf(page, info.outputPath('clean.pdf'));
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
  await settle(page);
  expect(await save(page, info, 'again')).toEqual(CLEAN);
});

for (const way of WAYS_OUT) test(`${way.name}: nothing that was deleted`, async ({ page }, info) => {
  await work(page, info, false);
  const downloading = page.waitForEvent('download', { timeout: 120_000 });
  await way.start(page);
  const file = info.outputPath(way.zip ? 'out.zip' : 'out.pdf');
  await (await downloading).saveAs(file);
  const paths = way.zip ? [] as string[] : [file];
  if (way.zip) for (const entry of Object.values((await JSZip.loadAsync(readFileSync(file))).files)) {
    paths.push(info.outputPath(`part-${paths.length + 1}.pdf`));
    writeFileSync(paths.at(-1)!, await entry.async('nodebuffer'));
  }
  expect(paths.length).toBeGreaterThan(0);
  for (const path of paths) {
    const plain = way.password ? path.replace(/\.pdf$/u, '-open.pdf') : path;
    if (way.password) execFileSync('qpdf', [`--password=${way.password}`, '--decrypt', '--preserve-unreferenced', path, plain]);
    // A way out may draw the words, or add a picture of its own: only what was deleted counts.
    const { note, before } = read(plain);
    expect({ note, before }, path).toEqual({ note: false, before: false });
  }
});
