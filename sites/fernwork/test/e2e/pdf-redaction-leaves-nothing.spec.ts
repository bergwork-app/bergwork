// What is redacted is in no saved file, whatever the PDF is made of: several files, marks another program left, form fields that tags or
// the calculation order point to. Where it cannot be taken out, no file is written and the message says why
// (interne Notiz redacted-content-left-in-the-file). Each file is read as text and object by object.
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import JSZip from 'jszip';
import { PDFDict, PDFDocument, PDFName, PDFOperator, PDFString, StandardFonts } from 'pdf-lib';
import { shippedDefaults } from './support/editor';
import { openEveryday, settle } from './support/everyday';
import { mountWithShare, WAYS_OUT } from './support/pdf-ways-out';
import { clickAndDownload, openToolbarPopover, selectDrawerTool, selectPdfTool, switchTab, uploadPdf } from './util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)) });
test.describe.configure({ timeout: 150_000 });

const SECRET = 'Tulpenweg7734';
type Made = { pages?: number; tagged?: boolean; letter?: string; mark?: number; field?: 'tags' | 'order' | 'plain'; said?: boolean; spare?: boolean; over?: [size: number, higher: number] };
/** Page n says "Page <letter>n", page 1 the secret below it. `mark`: the page another program left a redaction mark on, over its secret.
 * `said`: the tag of that line says it again for a screen reader. `spare`: a form field on page 2. `over`: another line lies over the secret. */
async function made(path: string, { pages = 1, tagged = false, letter = 'A', mark = 0, field, said = false, spare = false, over }: Made = {}) {
  const pdf = await PDFDocument.create(), font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let index = 1; index <= pages; index += 1) {
    const page = pdf.addPage([400, 300]);
    page.drawText(`Page ${letter}${index}`, { x: 60, y: 240, size: 20, font });
    if ((letter !== 'A' && !mark) || field || index !== (mark || 1)) continue;
    if (said) page.pushOperators(PDFOperator.of('BDC' as any, [PDFName.of('Span'), pdf.context.obj({ MCID: 0 }) as any]));
    page.drawText(SECRET, { x: 60, y: 150, size: 20, font });
    if (over) page.drawText('MMMMMMMMMMMM', { x: 58, y: 150 + over[1], size: over[0], font });
    if (said) page.pushOperators(PDFOperator.of('EMC' as any));
  }
  if (spare) pdf.getForm().createTextField('spare').addToPage(pdf.getPage(1), { x: 60, y: 60, width: 200, height: 20, font });
  const elements: any[] = [];
  if (field) {
    const text = pdf.getForm().createTextField('account');
    text.addToPage(pdf.getPage(0), { x: 60, y: 140, width: 220, height: 30, font });
    const widget = pdf.getPage(0).node.Annots()!.get(0);
    if (field === 'order') (pdf.getForm().acroForm.dict as any).set(PDFName.of('CO'), pdf.context.obj([(text.acroField as any).ref]));
    if (field === 'tags') elements.push(pdf.context.register(pdf.context.obj({ Type: 'StructElem', S: 'Form', Pg: pdf.getPage(0).ref, K: { Type: 'OBJR', Obj: widget, Pg: pdf.getPage(0).ref } })));
  }
  if (said) elements.push(pdf.context.register(pdf.context.obj({ Type: 'StructElem', S: 'Span', Pg: pdf.getPage(0).ref, K: 0, ActualText: PDFString.of(SECRET), Alt: PDFString.of(SECRET) })));
  if (tagged || said || field === 'tags') {
    const root = pdf.context.register(pdf.context.obj({ Type: 'StructTreeRoot', ParentTree: { Nums: elements.length ? [1, elements[0]] : [] } }));
    const document = pdf.context.register(pdf.context.obj({ Type: 'StructElem', S: 'Document', P: root, K: elements }));
    (pdf.context.lookup(root) as any).set(PDFName.of('K'), document);
    pdf.catalog.set(PDFName.of('StructTreeRoot'), root);
    pdf.catalog.set(PDFName.of('MarkInfo'), pdf.context.obj({ Marked: true }));
  }
  if (mark) {
    const box = [55, 142, 260, 172];
    pdf.getPage(mark - 1).node.addAnnot(pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Redact', F: 4, Rect: box, IC: [0, 0, 0],
      QuadPoints: [box[0], box[3], box[2], box[3], box[0], box[1], box[2], box[1]] })));
  }
  writeFileSync(path, await pdf.save({ useObjectStreams: false }));
  return path;
}

/** Whether the secret is anywhere in the file: read as text, or in any object, in every way a string is written. */
function heldIn(path: string, secret = SECRET) {
  const found: string[] = [];
  if (execFileSync('pdftotext', ['-layout', path, '-'], { encoding: 'utf8' }).replace(/\s+/gu, '').includes(secret)) found.push('text of a page');
  const plain = path.replace(/\.pdf$/u, '.qdf');
  try { execFileSync('qpdf', ['--decrypt', '--qdf', '--preserve-unreferenced', '--object-streams=disable', '--decode-level=all', path, plain], { stdio: 'pipe' }); } catch { /* warnings */ }
  const raw = readFileSync(plain), wide = Buffer.from(secret, 'utf16le').swap16();
  for (const [name, bytes] of Object.entries({ 'plain letters': Buffer.from(secret), 'wide letters': wide })) {
    if (raw.includes(bytes)) found.push(name);
    if (raw.toString('latin1').toLowerCase().includes(bytes.toString('hex'))) found.push(`${name} in hexadecimal`);
  }
  return found;
}

/** The question about marks another program left. */
const waiting = (page: Page) => page.getByRole('dialog', { name: 'Apply the redactions?' });

/** Saves. The file, or what the editor says when it writes none. */
async function save(page: Page, info: TestInfo, name: string) {
  let download: any = null;
  page.on('download', item => { download = item; });
  await page.getByRole('button', { name: 'Save PDF', exact: true }).first().click();
  const said = page.locator('.toast-error, .toast-warning, [role="alertdialog"], [role="dialog"]');
  await expect.poll(async () => Boolean(download) || await waiting(page).isVisible() || await said.filter({ visible: true }).count() > 0, { timeout: 60_000 }).toBe(true);
  if (!download && await waiting(page).isVisible()) {
    await waiting(page).getByRole('button', { name: 'Apply', exact: true }).click();
    await expect.poll(() => Boolean(download), { timeout: 60_000 }).toBe(true);
  }
  const message = (await said.filter({ visible: true }).allInnerTexts()).join(' | ');
  await page.screenshot({ path: info.outputPath(`${name}.png`) });
  if (!download) return { path: '', message };
  const path = info.outputPath(`${name}.pdf`);
  await download.saveAs(path);
  return { path, message };
}
function expectNothingLeft(saved: { path: string; message: string }, info: TestInfo) {
  writeFileSync(info.outputPath('result.json'), JSON.stringify({ ...saved, left: saved.path ? heldIn(saved.path) : null }));
  if (saved.path) expect(heldIn(saved.path), `the redacted text is still in the file (${saved.message})`).toEqual([]);
  else expect(saved.message, 'no file, and the reason is said').toMatch(/redact/iu);
}
/** Drags over a page, in its points from the lower left. */
async function drag(page: Page, index: number, from: [number, number], to: [number, number]) {
  const sheet = page.locator(`.oo-pdf-sheet[data-page-index="${index}"]`);
  await sheet.evaluate(node => node.scrollIntoView({ block: 'center' }));
  const box = (await sheet.locator('.oo-pdf-page-canvas').first().boundingBox())!, at = ([x, y]: [number, number]) => [box.x + x / 400 * box.width, box.y + (300 - y) / 300 * box.height] as const;
  await page.mouse.move(...at(from));
  await page.mouse.down();
  await page.mouse.move(...at(to), { steps: 8 });
  await page.mouse.up();
}
async function redact(page: Page) {
  await selectPdfTool(page, 'Redact');
  await drag(page, 0, [50, 178], [300, 134]);
  await expect(page.locator('.oo-pdf-object.type-redact')).toHaveCount(1, { timeout: 30_000 });
  await settle(page);
}
const VIEW = { viewport: { width: 1280, height: 900 } };

/**
 * A tagged PDF without its last page, and a second tagged one behind it: no editing session holds the two together. The secret is on page 1,
 * redacted here before, and on page 4, under a mark the second file came with.
 */
async function openTwoFiles(page: Page, info: TestInfo) {
  await openEveryday(page, await made(info.outputPath('own.pdf'), { pages: 4, tagged: true }), VIEW);
  await redact(page);
  await switchTab(page, 'document');
  // Page 4 goes: with tags on both sides the pages of the other file then come in beside the document, not into it.
  await page.locator('.oo-pdf-page-pill input').first().fill('4');
  await page.locator('.oo-pdf-page-pill input').first().press('Enter');
  await page.getByRole('button', { name: 'Delete page', exact: true }).click();
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(3, { timeout: 30_000 });
  await settle(page);
  await page.getByRole('button', { name: 'Append PDF or image' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add pages' });
  await dialog.getByRole('combobox').first().selectOption('end');
  const chooser = page.waitForEvent('filechooser');
  await dialog.getByRole('button', { name: 'Open PDF or image', exact: true }).click();
  await (await chooser).setFiles(await made(info.outputPath('other.pdf'), { pages: 2, tagged: true, letter: 'B', mark: 1 }));
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(5, { timeout: 60_000 });
  await page.waitForTimeout(1_500);
}

for (const kept of [false, true]) test(`a PDF made of two files, ${kept ? 'its pages then kept in a fresh PDF' : 'the question about its pages open'}: redacted text is not in the file`, async ({ page }, info) => {
  await openTwoFiles(page, info);
  const question = page.getByRole('status', { name: 'Page order needs a choice' });
  await expect(question).toBeVisible();
  // While the pages wait for an answer nothing can be drawn, and the question says so.
  await selectPdfTool(page, 'Redact');
  await drag(page, 1, [50, 260], [300, 230]);
  await expect(question).toContainText('Answer the question about the pages first. Then you can edit again.');
  if (kept) {
    await question.getByRole('button', { name: /^Keep the pages/u }).click();
    await expect(question).toHaveCount(0, { timeout: 60_000 });
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
    await settle(page);
    // The mark that came with the second file is still a mark, and a further one can be drawn.
    const sheet = page.locator('.oo-pdf-sheet[data-page-index="3"]');
    await sheet.evaluate(node => node.scrollIntoView({ block: 'center' }));
    await expect(sheet.locator('.oo-pdf-object.type-redact')).toHaveCount(1, { timeout: 30_000 });
    await selectPdfTool(page, 'Redact');
    await drag(page, 1, [50, 262], [200, 232]);
    await expect(page.locator('.oo-pdf-sheet[data-page-index="1"] .oo-pdf-object.type-redact')).toHaveCount(1, { timeout: 30_000 });
    await settle(page);
  }
  const saved = await save(page, info, 'saved');
  expectNothingLeft(saved, info);
  expect(saved.path, 'a file was written').not.toBe('');
  const text = execFileSync('pdftotext', ['-layout', saved.path, '-'], { encoding: 'utf8' });
  for (const other of ['Page A1', 'Page A3', 'Page B1', 'Page B2']) expect(text).toContain(other);
  if (kept) expect(text).not.toContain('Page A2');
});

for (const [name, pages, mark] of [['on the page in sight', 1, 1], ['on a page not looked at yet', 14, 14]] as const) test(`a mark another program left ${name}: opened and saved, its text is not in the file`, async ({ page }, info) => {
  await openEveryday(page, await made(info.outputPath('marked.pdf'), { pages, mark }), VIEW);
  await settle(page);
  // Nothing goes for good without a question; Cancel writes nothing.
  let downloads = 0;
  page.on('download', () => { downloads += 1; });
  const click = () => page.getByRole('button', { name: 'Save PDF', exact: true }).first().click();
  await click();
  await expect(waiting(page)).toContainText('has one redaction that is not applied yet. Saving removes the content under it for good.', { timeout: 30_000 });
  await page.screenshot({ path: info.outputPath('question.png') });
  await page.keyboard.press('Escape');
  await expect(waiting(page)).toHaveCount(0);
  await page.waitForTimeout(1_000);
  expect(downloads).toBe(0);
  expectNothingLeft(await save(page, info, 'saved'), info);
  // Asked once per document.
  const again = await clickAndDownload(page, click, 'leaves-nothing-again');
  await expect(waiting(page)).toHaveCount(0);
  expect(heldIn(again.path)).toEqual([]);
});

test('a mark that came with the file, deleted here: no question, and the text stays', async ({ page }, info) => {
  await openEveryday(page, await made(info.outputPath('marked.pdf'), { mark: 1 }), VIEW);
  await settle(page);
  const mark = page.locator('.oo-pdf-object.type-redact');
  await expect(mark).toHaveCount(1, { timeout: 30_000 });
  await selectPdfTool(page, 'Select');
  // On its text: the mark lies over it, so the click means the mark, and Delete takes the mark and not the line. Undo brings it back.
  const box = (await mark.boundingBox())!;
  const removeMark = async () => {
    await page.mouse.click(box.x + box.width * 0.25, box.y + box.height / 2);
    await expect(mark).toHaveClass(/is-selected/);
    await page.keyboard.press('Delete');
    await expect(mark).toHaveCount(0, { timeout: 30_000 });
    await settle(page);
  };
  await removeMark();
  await page.keyboard.press('Control+z');
  await expect(mark).toHaveCount(1, { timeout: 30_000 });
  await settle(page);
  await page.keyboard.press('Escape');
  await removeMark();
  await settle(page);
  const saved = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).first().click(), 'leaves-nothing-deleted-mark');
  await expect(waiting(page)).toHaveCount(0);
  expect(heldIn(saved.path)).toContain('text of a page');
  // The saved file opened again: the mark is gone for good, the text is there, and Save asks nothing.
  await uploadPdf(page, saved.path);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
  await settle(page);
  await expect(mark).toHaveCount(0);
  const again = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).first().click(), 'leaves-nothing-deleted-mark-again');
  await expect(waiting(page)).toHaveCount(0);
  expect(heldIn(again.path)).toContain('text of a page');
});

test('a file with no mark, but a name that begins like one, is handed back unchanged', async ({ page }, info) => {
  const pdf = await PDFDocument.create();
  pdf.addPage([400, 300]).drawText(SECRET, { x: 60, y: 150, size: 20 });
  pdf.catalog.set(PDFName.of('RedactXyz'), PDFName.of('RedactXyz'));
  const path = info.outputPath('like-one.pdf');
  writeFileSync(path, await pdf.save({ useObjectStreams: false }));
  await openEveryday(page, path, VIEW);
  await settle(page);
  const saved = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).first().click(), 'leaves-nothing-like-one');
  expect(Buffer.compare(readFileSync(saved.path), readFileSync(path))).toBe(0);
});

for (const answer of ['Remove it there too and save', 'Keep them and save'] as const) test(`a bookmark with the redacted words is named before the file is written: ${answer}`, async ({ page }, info) => {
  const path = await made(info.outputPath('named.pdf'));
  const pdf = await PDFDocument.load(readFileSync(path)), { context } = pdf, item = context.nextRef();
  const outlines = context.register(context.obj({ Type: 'Outlines', First: item, Last: item, Count: 1 }));
  context.assign(item, context.obj({ Title: PDFString.of(`Akte ${SECRET}`), Parent: outlines, Dest: [pdf.getPage(0).ref, 'Fit'] }));
  pdf.catalog.set(PDFName.of('Outlines'), outlines);
  writeFileSync(path, await pdf.save({ useObjectStreams: false }));
  await openEveryday(page, path, VIEW);
  await redact(page);
  const click = () => page.getByRole('button', { name: 'Save PDF', exact: true }).first().click();
  await click();
  const question = page.getByRole('dialog', { name: 'Redacted content may still be in the file' });
  await expect(question.getByRole('list', { name: 'Bookmarks' })).toHaveText(`Akte ${SECRET}`, { timeout: 30_000 });
  await page.screenshot({ path: info.outputPath('question.png') });
  const saved = await clickAndDownload(page, () => question.getByRole('button', { name: answer }).click(), 'leaves-nothing-bookmark');
  if (answer.startsWith('Keep')) expect(heldIn(saved.path)).toEqual(['plain letters']);
  else {
    expect(heldIn(saved.path)).toEqual([]);
    const after = await PDFDocument.load(readFileSync(saved.path));
    const first = after.context.lookup(after.catalog.lookup(PDFName.of('Outlines'), PDFDict).get(PDFName.of('First'))) as PDFDict;
    expect((first.lookup(PDFName.of('Title')) as PDFString).decodeText()).toBe('Akte');
  }
  await clickAndDownload(page, click, 'leaves-nothing-bookmark-again');
  await expect(question).toHaveCount(0);
});

test('a line its tag says again for a screen reader: redacted, neither is in the file', async ({ page }, info) => {
  const path = await made(info.outputPath('said.pdf'), { said: true });
  expect(heldIn(path), 'the file to start with holds it').toEqual(['text of a page', 'plain letters']);
  await openEveryday(page, path, VIEW);
  await redact(page);
  expectNothingLeft(await save(page, info, 'saved'), info);
});

for (const field of ['plain', 'tags', 'order'] as const) test(`a form field, ${{ plain: 'nothing else points to it', tags: 'in the tags', order: 'in the calculation order' }[field]}: filled in and redacted, its value is not in the file`, async ({ page }, info) => {
  await openEveryday(page, await made(info.outputPath('form.pdf'), { field }), VIEW);
  await switchTab(page, 'forms');
  await page.locator('#forms-field-list input:not([type="checkbox"])').first().fill(SECRET);
  await page.keyboard.press('Tab');
  await settle(page);
  await redact(page);
  expectNothingLeft(await save(page, info, 'saved'), info);
});

// The way the page about this editor promises: search a name, mark the matches, save.
for (const [title, made_] of Object.entries({ 'a plain text': {}, 'a PDF with tags': { said: true }, 'a filled-in form with tags': { field: 'tags' } } as Record<string, Made>)) {
  test(`find and redact, ${title}: the name is not in the saved file`, async ({ page }, info) => {
    await openEveryday(page, await made(info.outputPath('file.pdf'), made_), VIEW);
    if (made_.field) {
      await switchTab(page, 'forms');
      await page.locator('#forms-field-list input:not([type="checkbox"])').first().fill(SECRET);
      await page.keyboard.press('Tab');
      await settle(page);
    }
    await selectPdfTool(page, 'Redact');
    await page.getByRole('button', { name: 'Find and redact', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Find and redact' });
    await dialog.getByRole('searchbox').fill(SECRET);
    await dialog.getByRole('button', { name: 'Find matches' }).click();
    if (made_.field) await expect(dialog.getByRole('list', { name: 'Matches' })).toContainText(`form field Account: ${SECRET}`, { ignoreCase: true, timeout: 30_000 });
    await dialog.getByRole('button', { name: 'Mark 1 for redaction' }).click({ timeout: 30_000 });
    await expect(dialog.locator('.oo-pdf-operation-notice')).toBeVisible({ timeout: 30_000 });
    await dialog.getByRole('button', { name: 'Close' }).click();
    await settle(page);
    const saved = await save(page, info, 'saved');
    expect(saved.path, saved.message).not.toBe('');
    expect(heldIn(saved.path)).toEqual([]);
  });
}

test('find and redact finds what is on the page but not in its text: a field on two pages, a text box, a stamp; and says what it could not search', async ({ page }, info) => {
  const pdf = await PDFDocument.create(), font = await pdf.embedFont(StandardFonts.Helvetica), { context } = pdf;
  const [first, second] = [1, 2, 3].map(number => { const sheet = pdf.addPage([400, 300]); if (number < 3) sheet.drawText(`Page A${number}`, { x: 60, y: 260, size: 14, font }); return sheet; });
  const field = pdf.getForm().createTextField('account');
  field.setText(SECRET);
  for (const sheet of [first, second]) field.addToPage(sheet, { x: 60, y: 200, width: 220, height: 24, font });
  const look = (words: string) => context.register(context.flateStream(`BT /F1 12 Tf 4 6 Td (${words}) Tj ET`, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 200, 24], Resources: { Font: { F1: font.ref } } }));
  const comment = (Subtype: string, y: number, words: string, entries = {}) => first.node.addAnnot(context.register(context.obj({
    Type: 'Annot', Subtype, F: 4, Rect: [60, y, 260, y + 24], AP: { N: look(words || 'picture') }, ...(words ? { Contents: PDFString.of(words) } : {}), ...entries })));
  await font.embed();
  comment('FreeText', 140, `Box ${SECRET}`, { DA: PDFString.of('/F1 12 Tf 0 g') });
  comment('Stamp', 100, `Stamp ${SECRET}`);
  comment('Stamp', 60, '');
  const path = info.outputPath('everywhere.pdf');
  writeFileSync(path, await pdf.save({ useObjectStreams: false }));
  await openEveryday(page, path, VIEW);
  await expect(page.locator('.oo-pdf-sheet[data-page-index="0"] .oo-pdf-object.type-text')).toHaveCount(1, { timeout: 30_000 });
  await selectPdfTool(page, 'Redact');
  await page.getByRole('button', { name: 'Find and redact', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Find and redact' });
  await dialog.getByRole('searchbox').fill(SECRET);
  await dialog.getByRole('button', { name: 'Find matches' }).click();
  await expect(dialog.getByRole('list', { name: 'Matches' }).getByRole('listitem')).toHaveText([/Page 1, form field/u, /Page 1, text box/u, /Page 1, stamp/u, /Page 2, form field/u], { timeout: 30_000 });
  await expect(dialog.locator('[data-redact-not-searched]')).toHaveText('Page 3 has no text to search. If it is a scan, run Make searchable first, or mark the place by hand.' +
    'Page 1: a stamp is a picture and was not searched. Look at it yourself.');
  await page.screenshot({ path: info.outputPath('find-and-redact.png') });
  await dialog.getByRole('button', { name: 'Mark 4 for redaction' }).click();
  await expect(dialog.locator('.oo-pdf-operation-notice')).toBeVisible({ timeout: 30_000 });
  await dialog.getByRole('button', { name: 'Close' }).click();
  await settle(page);
  const saved = await save(page, info, 'saved');
  expect(saved.path, saved.message).not.toBe('');
  expect(heldIn(saved.path)).toEqual([]);
});

test('find and redact: the text in a shape is a match, and a comment is rewritten or deleted, never only said to be', async ({ page }, info) => {
  const path = await made(info.outputPath('comments.pdf'));
  const pdf = await PDFDocument.load(readFileSync(path)), { context } = pdf, font = await pdf.embedFont(StandardFonts.Helvetica);
  await font.embed();
  const text = `${SECRET} calls`, sheet = pdf.getPage(0);
  const look = context.register(context.flateStream(`0 G 1 w 1 1 198 38 re S BT /F1 14 Tf 20 14 Td (${text}) Tj ET`, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 200, 40], Resources: { Font: { F1: font.ref } } }));
  const add = (entries: Record<string, any>) => sheet.node.addAnnot(context.register(context.obj({ Type: 'Annot', F: 4, Contents: PDFString.of(text), ...entries })));
  // As this editor saves a shape with text.
  add({ Subtype: 'Square', Rect: [60, 60, 260, 100], C: [0, 0, 0], Border: [0, 0, 1], AP: { N: look },
    FWShapeText: PDFString.of(JSON.stringify({ v: 1, text, fontSize: 14, color: '#111111', fontKey: 'helvetica', fontWeight: '400', fontStyle: 'normal', align: 'center' })) });
  const rich = PDFString.of(`<?xml version="1.0"?><body xmlns="http://www.w3.org/1999/xhtml"><p>${SECRET} <b>calls</b></p></body>`);
  add({ Subtype: 'Text', Rect: [320, 240, 340, 260], RC: rich });
  add({ Subtype: 'Highlight', Rect: [60, 236, 130, 260], C: [1, 0.8, 0.1], QuadPoints: [60, 260, 130, 260, 60, 236, 130, 236] });
  writeFileSync(path, await pdf.save({ useObjectStreams: false }));
  await openEveryday(page, path, VIEW);
  await expect(page.locator('.oo-pdf-object.type-rect')).toHaveCount(1, { timeout: 30_000 });
  // One more note, written now and not saved yet.
  await selectPdfTool(page, 'Comment');
  await page.locator('.oo-pdf-sheet[data-page-index="0"] .oo-pdf-page-canvas').first().click({ position: { x: 330, y: 230 } });
  const typing = page.locator('.oo-pdf-comment-popover textarea').first();
  await typing.fill(`${SECRET} again`);
  await typing.blur();
  await settle(page);
  await selectPdfTool(page, 'Redact');
  await page.getByRole('button', { name: 'Find and redact', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Find and redact' });
  await dialog.getByRole('searchbox').fill(SECRET);
  await dialog.getByRole('button', { name: 'Find matches' }).click();
  await expect(dialog.getByRole('list', { name: 'Matches' }).getByRole('listitem')).toHaveText([new RegExp(`Page 1: .*${SECRET}`, 'u'), /Page 1, shape/u], { timeout: 30_000 });
  await expect(dialog.locator('[data-redact-elsewhere]')).toContainText('3 comments or annotations');
  await dialog.getByRole('button', { name: 'Mark 2 for redaction' }).click();
  const notice = dialog.locator('.oo-pdf-operation-notice');
  await expect(notice).toContainText('2 matches marked', { timeout: 30_000 });
  info.annotations.push({ type: 'notice', description: await notice.innerText() });
  await page.screenshot({ path: info.outputPath('notice.png') });
  await dialog.getByRole('button', { name: 'Close' }).click();
  await settle(page);
  const saved = await save(page, info, 'saved');
  expect(saved.path, saved.message).not.toBe('');
  expect(heldIn(saved.path)).toEqual([]);
  // What the highlight covers stays: only its words went.
  expect(execFileSync('pdftotext', [saved.path, '-'], { encoding: 'utf8' })).toContain('Page A1');
  // Redact chosen again in the next file is for drawing: the search does not open by itself.
  await uploadPdf(page, await made(info.outputPath('next.pdf')));
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
  await redact(page);
  await expect(dialog).toHaveCount(0);
});

// Click test of 27 December (redacting-a-reply-takes-its-comment): the reply was marked by its place, and with it went the comment it answers and the text under both.
for (const where of ['a reply', 'the comment', 'the comment and a reply', 'a reply left out of the choice'] as const) test(`find and redact, the words in ${where}: only they go, not the rest of the talk and not the text under it`, async ({ page }, info) => {
  const pdf = await PDFDocument.create(), font = await pdf.embedFont(StandardFonts.Helvetica), sheet = pdf.addPage([400, 300]);
  sheet.drawText('Under the note', { x: 60, y: 150, size: 20, font });
  if (where === 'a reply left out of the choice') sheet.drawText(SECRET, { x: 60, y: 60, size: 20, font });
  const add = (words: string, more = {}) => { const ref = pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Text', T: PDFString.of('Office'), Contents: PDFString.of(words), Rect: [60, 148, 80, 168], C: [1, 0.8, 0.1], F: 4, ...more }));
    sheet.node.addAnnot(ref); return ref; };
  const comment = add(where.startsWith('the comment') ? `Check with ${SECRET}` : 'Check this'), reply = add(where === 'the comment' ? 'Ask first' : `Ask ${SECRET}`, { IRT: comment });
  add('Thanks', { IRT: reply });
  const path = info.outputPath('talk.pdf');
  writeFileSync(path, await pdf.save({ useObjectStreams: false }));
  /** The talk in a file: each note with the one it answers. */
  const talk = async (file: string) => { const { context } = await PDFDocument.load(readFileSync(file)) as any;
    const notes = context.enumerateIndirectObjects().filter(([, item]: any) => item.get?.(PDFName.of('Subtype'))?.toString() === '/Text' && item.has(PDFName.of('Contents')));
    const words = (item: any) => context.lookup(item.get(PDFName.of('Contents'))).decodeText();
    return notes.map(([, item]: any) => `${words(item)}${item.has(PDFName.of('IRT')) ? ` > ${words(context.lookup(item.get(PDFName.of('IRT'))))}` : ''}`).sort(); };
  await openEveryday(page, path, VIEW);
  await selectPdfTool(page, 'Redact');
  await page.getByRole('button', { name: 'Find and redact', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Find and redact' });
  await dialog.getByRole('searchbox').fill(SECRET);
  await dialog.getByRole('button', { name: 'Find matches' }).click();
  const matches = dialog.getByRole('list', { name: 'Matches' }).getByRole('listitem');
  if (where === 'a reply' || where === 'the comment and a reply') {
    await expect(matches).toHaveText([/Page 1, reply/u], { timeout: 30_000 });
    await dialog.getByRole('button', { name: 'Delete 1 reply', exact: true }).click();
    await expect(dialog.locator('.oo-pdf-operation-notice')).toContainText('1 reply deleted', { timeout: 30_000 });
    if (where !== 'a reply') await expect(dialog.locator('.oo-pdf-operation-notice')).toContainText('Removed from 1 comment');
  } else if (where === 'the comment') {
    await expect(dialog.locator('[data-redact-elsewhere]')).toContainText('1 comment or annotation', { timeout: 30_000 });
    await dialog.getByRole('button', { name: 'Remove from bookmarks, properties and comments' }).click();
    await expect(dialog.locator('.oo-pdf-operation-notice')).toContainText('1 comment', { timeout: 30_000 });
  } else {
    await expect(matches).toHaveCount(2, { timeout: 30_000 });
    await matches.filter({ hasText: 'reply' }).getByRole('checkbox').click();
    await dialog.getByRole('button', { name: 'Mark 1 for redaction', exact: true }).click();
    await expect(dialog.locator('.oo-pdf-operation-notice')).toContainText('1 match marked', { timeout: 30_000 });
  }
  await dialog.getByRole('button', { name: 'Close' }).click();
  await settle(page);
  const left = where === 'a reply left out of the choice';
  await expect(page.locator('.oo-pdf-object.type-redact')).toHaveCount(left ? 1 : 0);
  const saved = await save(page, info, 'saved');
  expect(saved.path, saved.message).not.toBe('');
  const text = execFileSync('pdftotext', [saved.path, '-'], { encoding: 'utf8' });
  expect(text).toContain('Under the note');
  expect(text).not.toContain(SECRET);
  if (left) expect(await talk(saved.path)).toEqual([`Ask ${SECRET} > Check this`, 'Check this', `Thanks > Ask ${SECRET}`]);
  else expect(heldIn(saved.path)).toEqual([]);
  if (where === 'the comment') expect(await talk(saved.path)).toEqual(['Ask first > Check with', 'Check with', 'Thanks > Ask first']);
  if (where === 'the comment and a reply') expect(await talk(saved.path)).toEqual(['Check with', 'Thanks > Check with']);
  if (where !== 'a reply') return;
  expect(await talk(saved.path)).toEqual(['Check this', 'Thanks > Check this']);
  // One step back, and the reply is there again, with its answer.
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await settle(page);
  const back = await save(page, info, 'back');
  expect(await talk(back.path)).toEqual([`Ask ${SECRET} > Check this`, 'Check this', `Thanks > Ask ${SECRET}`]);
});

// Counter check of 27 December: the mark shrank to a thin line over the word, or the match was dropped, and nobody said so.
const OVER = { 'exactly over it': [20, 0], 'half a line lower': [20, -9], 'in large letters': [60, -15] } as const;
for (const [name, over] of Object.entries(OVER)) for (const way of ['found', 'drawn']) test(`another line lies ${name}: the word, ${way}, is not in the file`, async ({ page }, info) => {
  await openEveryday(page, await made(info.outputPath('over.pdf'), { over: [...over] }), VIEW);
  await selectPdfTool(page, 'Redact');
  if (way === 'drawn') await drag(page, 0, [55, 169], [300, 146]);
  else {
    await page.getByRole('button', { name: 'Find and redact', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Find and redact' });
    await dialog.getByRole('searchbox').fill(SECRET);
    await dialog.getByRole('button', { name: 'Find matches' }).click();
    await dialog.getByRole('button', { name: 'Mark 1 for redaction' }).click({ timeout: 30_000 });
    await expect(dialog.locator('.oo-pdf-operation-notice')).toContainText('1 match marked', { timeout: 30_000 });
    await dialog.getByRole('button', { name: 'Close' }).click();
  }
  await expect(page.locator('.oo-pdf-object.type-redact')).toHaveCount(1, { timeout: 30_000 });
  await settle(page);
  const saved = await save(page, info, 'saved');
  expect(saved.path, saved.message).not.toBe('');
  expect(heldIn(saved.path)).toEqual([]);
  expect(execFileSync('pdftotext', [saved.path, '-'], { encoding: 'utf8' })).toContain('Page A1');
});

test('find and redact finds a stamp set in this session, not saved yet', async ({ page }, info) => {
  await openEveryday(page, await made(info.outputPath('file.pdf')), VIEW);
  const panel = await openToolbarPopover(page, 'Markup');
  await panel.getByRole('button', { name: 'Stamp', exact: true }).click();
  await page.locator('.oo-pdf-sheet .oo-pdf-measure-layer').first().click({ position: { x: 250, y: 220 } });
  await expect(page.locator('.oo-pdf-measure-item.is-stamp')).toHaveCount(1, { timeout: 30_000 });
  await settle(page);
  await selectPdfTool(page, 'Redact');
  await page.getByRole('button', { name: 'Find and redact', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Find and redact' });
  await expect(dialog).toContainText('Text inside pictures is not searched. Look through the pages before you save.');
  await dialog.getByRole('searchbox').fill('approved');
  await dialog.getByRole('button', { name: 'Find matches' }).click();
  await expect(dialog.getByRole('list', { name: 'Matches' }).getByRole('listitem')).toHaveText([/Page 1, stamp: APPROVED/u], { timeout: 30_000 });
  await dialog.getByRole('button', { name: 'Mark 1 for redaction' }).click();
  await expect(dialog.locator('.oo-pdf-operation-notice')).toBeVisible({ timeout: 30_000 });
  await dialog.getByRole('button', { name: 'Close' }).click();
  await settle(page);
  const saved = await save(page, info, 'saved');
  expect(saved.path, saved.message).not.toBe('');
  expect(heldIn(saved.path, 'APPROVED')).toEqual([]);
  expect(heldIn(saved.path)).toContain('text of a page');
});

test('a redacted scan: it is gone although another page names it, and a page that still shows it is told', async ({ page }, info) => {
  const pdf = await PDFDocument.create(), { context } = pdf, pages = [0, 1, 2].map(() => pdf.addPage([400, 300]));
  const scan = Buffer.from(Uint8Array.from({ length: 6400 }, (_, index) => (index * 7) % 251));
  const picture = context.register(context.stream(scan, { Type: 'XObject', Subtype: 'Image', Width: 80, Height: 80, ColorSpace: 'DeviceGray', BitsPerComponent: 8 }));
  const list = context.register(context.obj({ XObject: { Scan: picture } }));
  const draw = 'q 200 0 0 200 60 60 cm /Scan Do Q';
  for (const [index, sheet] of pages.entries()) {
    sheet.node.set(PDFName.of('Resources'), list);
    sheet.node.set(PDFName.of('Contents'), context.register(context.stream(index === 1 ? '0 g' : draw)));
  }
  const holds = (path: string) => { execFileSync('qpdf', ['--qdf', '--preserve-unreferenced', '--object-streams=disable', path, `${path}.qdf`]); return readFileSync(`${path}.qdf`).includes(scan); };
  const click = () => page.getByRole('button', { name: 'Save PDF', exact: true }).first().click();
  const question = page.getByRole('dialog', { name: 'Redacted content may still be in the file' });
  for (const shown of [true, false]) {
    if (!shown) pdf.removePage(2);
    const path = info.outputPath(`scan-${shown}.pdf`);
    writeFileSync(path, await pdf.save({ useObjectStreams: false }));
    expect(holds(path)).toBe(true);
    if (shown) await openEveryday(page, path, VIEW); else await uploadPdf(page, path);
    await expect(page.locator('.oo-pdf-sheet')).toHaveCount(shown ? 3 : 2, { timeout: 30_000 });
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
    await selectPdfTool(page, 'Redact');
    await drag(page, 0, [40, 280], [280, 40]);
    await expect(page.locator('.oo-pdf-object.type-redact')).toHaveCount(1, { timeout: 30_000 });
    await settle(page);
    let saved;
    if (shown) {
      await click();
      await expect(question.locator('[data-redact-same-picture]')).toContainText('also on page 3, unchanged', { timeout: 30_000 });
      await expect(question).toContainText('cropped', { timeout: 2000 });
      await expect(question.getByRole('button', { name: 'Cancel' })).toBeFocused();
      await page.screenshot({ path: info.outputPath('question.png') });
      saved = await clickAndDownload(page, () => question.getByRole('button', { name: 'Save anyway' }).click(), 'leaves-nothing-scan-shown');
    } else {
      saved = await clickAndDownload(page, click, 'leaves-nothing-scan');
      await expect(question).toHaveCount(0);
    }
    expect(holds(saved.path)).toBe(shown);
  }
});

// The editor keeps the text of a box and of an edited line a second time, to edit it again (click test of 27 December).
for (const [title, reopen] of [['fresh', false], ['saved and opened again', true]] as const) test(`a text box and an edited line of this editor, ${title}: redacted, their words are not in the file`, async ({ page }, info) => {
  await openEveryday(page, await made(info.outputPath('file.pdf')), VIEW);
  await selectPdfTool(page, 'Text');
  const sheet = page.locator('.oo-pdf-sheet[data-page-index="0"]');
  await sheet.locator('.oo-pdf-page-canvas').first().click({ position: { x: 60, y: 200 } });
  await page.keyboard.type(`Box ${SECRET}`);
  await page.keyboard.press('Escape');
  await settle(page);
  // The line of the file: a letter more at its end.
  const box = (await sheet.locator('.oo-pdf-page-canvas').first().boundingBox())!;
  await selectPdfTool(page, 'Select');
  await page.mouse.dblclick(box.x + box.width * 100 / 400, box.y + box.height * (300 - 156) / 300);
  await page.keyboard.press('End');
  await page.keyboard.type('x');
  await page.keyboard.press('Escape');
  await settle(page);
  if (reopen) {
    const first = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).first().click(), 'leaves-nothing-own-text');
    expect(heldIn(first.path)).toContain('plain letters');
    await uploadPdf(page, first.path);
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
    await settle(page);
  }
  await selectPdfTool(page, 'Redact');
  await drag(page, 0, [50, 178], [330, 60]);
  await expect(page.locator('.oo-pdf-object.type-redact')).toHaveCount(1, { timeout: 30_000 });
  await settle(page);
  const saved = await save(page, info, 'saved');
  expect(saved.path, saved.message).not.toBe('');
  expect(heldIn(saved.path)).toEqual([]);
});

// Every way out, with a mark drawn here, one of another program, and in a PDF made of two files.
const SOURCES = { 'a mark drawn here': 'own', 'a mark of another program': 'foreign', 'a PDF made of two files': 'two' } as const;
async function openSource(page: Page, info: TestInfo, source: (typeof SOURCES)[keyof typeof SOURCES], form = false) {
  if (source === 'two') return openTwoFiles(page, info);
  await openEveryday(page, await made(info.outputPath('file.pdf'), { pages: 2, mark: source === 'foreign' ? 1 : 0, spare: form }), VIEW);
  await settle(page);
  if (source === 'own') await redact(page);
}
const answer = async (page: Page, source: string) => {
  if (source === 'own') return;
  await expect(waiting(page)).toBeVisible({ timeout: 30_000 });
  await waiting(page).getByRole('button', { name: 'Apply', exact: true }).click();
};

for (const [title, source] of Object.entries(SOURCES)) {
  for (const way of WAYS_OUT) test(`${way.name}, ${title}: the redacted text is in no file`, async ({ page }, info) => {
    test.skip(way.name === 'Save form' && source === 'two', 'the two files have no form');
    await openSource(page, info, source, way.name === 'Save form');
    // Signing makes its certificate first, which takes a while.
    const downloading = page.waitForEvent('download', { timeout: 120_000 });
    await way.start(page);
    await answer(page, source);
    const file = info.outputPath(way.zip ? 'saved.zip' : 'saved.pdf');
    await (await downloading).saveAs(file);
    let paths = [file];
    if (way.zip) {
      paths = [];
      for (const entry of Object.values((await JSZip.loadAsync(readFileSync(file))).files)) {
        paths.push(info.outputPath(`part-${paths.length + 1}.pdf`));
        writeFileSync(paths.at(-1)!, await entry.async('nodebuffer'));
      }
      expect(paths.length).toBeGreaterThan(0);
    }
    for (const path of paths) {
      const plain = way.password ? path.replace(/\.pdf$/u, '-open.pdf') : path;
      if (way.password) execFileSync('qpdf', [`--password=${way.password}`, '--decrypt', '--preserve-unreferenced', path, plain]);
      expect(heldIn(plain), path).toEqual([]);
    }
  });

  test(`Share, print and page images, ${title}: the redacted text is in none of them`, async ({ page }, info) => {
    await page.addInitScript(() => {
      const w = window as any;
      w.__shared = []; w.__blobs = [];
      w.__testShare = { connect: (request: () => void) => { w.__requestShare = request; return () => {}; },
        send: async (_: string, blob: Blob) => { w.__shared.push([...new Uint8Array(await blob.arrayBuffer())]); } };
      window.print = () => { (window.top as any).__printed = true; };
      const create = URL.createObjectURL.bind(URL);
      URL.createObjectURL = (blob: any) => { if (blob?.type === 'application/pdf') void blob.arrayBuffer().then((bytes: ArrayBuffer) => w.__blobs.push([...new Uint8Array(bytes)])); return create(blob); };
    });
    await mountWithShare(page);
    await openSource(page, info, source);
    const file = (name: string, bytes: number[]) => { const path = info.outputPath(name); writeFileSync(path, Buffer.from(bytes)); return path; };
    // The pictures first: they ask nothing, and what they show is what the file will hold.
    await selectDrawerTool(page, 'Export images');
    const images = await clickAndDownload(page, () => page.locator('.oo-pdf-drawer').getByRole('button', { name: /^Export \d+ images$/u }).click(), 'leaves-nothing-images');
    const first = Object.values((await JSZip.loadAsync(images.bytes)).files).find(entry => /-page-0*1\./u.test(entry.name))!;
    const dark = await page.evaluate(async ({ bytes, type }) => {
      const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type }));
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height), context = canvas.getContext('2d')!;
      context.drawImage(bitmap, 0, 0);
      // The band the text stood in: all of it is the black box.
      const { data } = context.getImageData(Math.round(bitmap.width * 62 / 400), Math.round(bitmap.height * 134 / 300), Math.round(bitmap.width * 100 / 400), Math.round(bitmap.height * 18 / 300));
      let count = 0;
      for (let index = 0; index < data.length; index += 4) if (data[index] < 60) count += 1;
      return count / (data.length / 4);
    }, { bytes: [...await first.async('uint8array')], type: first.name.endsWith('png') ? 'image/png' : 'image/jpeg' });
    expect(dark).toBeGreaterThan(0.98);
    await page.evaluate(() => { (window as any).__blobs = []; });
    await page.locator('.oo-pdf-viewport').click({ position: { x: 5, y: 5 } });
    await page.keyboard.press('Control+p');
    await expect.poll(() => page.evaluate(() => Boolean((window as any).__printed)), { timeout: 60_000 }).toBe(true);
    const printed = await page.evaluate(() => (window as any).__blobs as number[][]);
    for (const [index, bytes] of printed.entries()) expect(heldIn(file(`printed-${index}.pdf`, bytes)), 'printed').toEqual([]);
    await page.evaluate(() => { (window as any).__requestShare(); });
    await answer(page, source);
    await expect.poll(() => page.evaluate(() => (window as any).__shared.length), { timeout: 60_000 }).toBe(1);
    expect(heldIn(file('shared.pdf', await page.evaluate(() => (window as any).__shared[0]))), 'shared').toEqual([]);
  });
}

test('Find and redact accepts typing immediately on opening', async ({ page }, info) => {
  const path = info.outputPath('search.pdf');
  await made(path);
  await openEveryday(page, path, VIEW);
  await selectPdfTool(page, 'Redact');
  await page.getByRole('button', { name: 'Find and redact', exact: true }).click();
  const search = page.getByRole('dialog', { name: 'Find and redact' }).getByRole('searchbox');
  await expect(search).toBeFocused({ timeout: 2000 });
  await page.keyboard.type('Page');
  await expect(search).toHaveValue('Page');
});
