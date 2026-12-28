import { test, expect, Page, TestInfo } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import JSZip from 'jszip';
import { AFRelationship, PDFDocument, PDFName, PDFString, StandardFonts } from 'pdf-lib';
import { recordToasts } from './support/editor';
import { mountWithShare, WAYS_OUT } from './support/pdf-ways-out';
import { clickAndDownload, openPdfTools, saveWorkspaceFromSettings, selectPdfTool, switchTab, uploadPdf } from './util';

// A redaction covers a page. An attached file and the document properties can hold the same text: an electronic invoice
// (ZUGFeRD, Factur-X) is attached to itself as XML. Found by the click test of 26 December: every way to write the PDF gave
// the attachment away without a word. Now the user is asked once, and "without" is the first choice.

const SECRET = 'Tulpenweg-7734';
const HEIGHT = 400;
type Carried = { attachment?: boolean; clip?: boolean; properties?: boolean; scan?: boolean; field?: boolean };

async function writeFixture(info: TestInfo, { attachment, clip, properties, scan, field }: Carried, pages = 1) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let index = 0; index < pages; index += 1) {
    const page = pdf.addPage([500, HEIGHT]);
    page.drawText('The first line stays.', { x: 60, y: 340, size: 14, font });
    page.drawText(`Access code ${SECRET} until Monday`, { x: 60, y: 300, size: 14, font });
  }
  if (field) pdf.getForm().createTextField('name').addToPage(pdf.getPage(0), { x: 60, y: 200, width: 200, height: 20 });
  if (properties) { pdf.setTitle(`File ${SECRET}`); pdf.setKeywords([SECRET]); }
  if (attachment) {
    await pdf.attach(new TextEncoder().encode(`<?xml version="1.0"?><Invoice><Buyer>${SECRET}</Buyer></Invoice>`), 'factur-x.xml',
      { mimeType: 'text/xml', afRelationship: AFRelationship.Alternative });
  }
  if (scan) await pdf.attach(new Uint8Array([0x50, 0x4b, 3, 4, 0, 0]), 'table.xlsx');
  if (clip) {
    const file = pdf.context.register(pdf.context.flateStream(new TextEncoder().encode(SECRET), { Type: 'EmbeddedFile' }));
    const spec = pdf.context.register(pdf.context.obj({ Type: 'Filespec', F: PDFString.of('clip.txt'), UF: PDFString.of('clip.txt'), EF: { F: file } }));
    pdf.getPage(0).node.addAnnot(pdf.context.register(pdf.context.obj({
      Type: 'Annot', Subtype: 'FileAttachment', Rect: [420, 340, 440, 360], F: 4, FS: spec, Contents: PDFString.of('A clip') })));
  }
  const path = info.outputPath('file.pdf');
  writeFileSync(path, await pdf.save());
  return path;
}

async function open(page: Page, path: string) {
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
}

/** Drags a redaction mark over a band of page 1, given in fractions of the page. */
async function redact(page: Page, [left, top, right, bottom] = [0.1, 0.215, 0.7, 0.265]) {
  await selectPdfTool(page, 'Redact');
  const box = (await page.locator('.oo-pdf-sheet[data-page-index="0"] .oo-pdf-page-canvas').boundingBox())!;
  await page.mouse.move(box.x + box.width * left, box.y + box.height * top);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * right, box.y + box.height * bottom, { steps: 8 });
  await page.mouse.up();
  await expect(page.locator('.oo-pdf-object.type-redact')).toHaveCount(1, { timeout: 30_000 });
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
}

async function append(page: Page, path: string) {
  await switchTab(page, 'document');
  await page.getByRole('button', { name: 'Append PDF or image' }).click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('dialog', { name: 'Add pages' }).getByRole('button', { name: 'Open PDF or image', exact: true }).click();
  await (await chooser).setFiles(path);
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(2, { timeout: 60_000 });
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
}

const question = (page: Page) => page.getByRole('dialog', { name: 'Redacted content may still be in the file' });
const without = (page: Page) => question(page).getByRole('button', { name: /^Save without / });
const savePdf = (page: Page) => page.getByRole('button', { name: 'Save PDF', exact: true }).click();
const run = (tool: string, ...args: string[]) => execFileSync(tool, args, { encoding: 'latin1', maxBuffer: 1 << 28 });

/** Attached files, properties and text as other programs read them, and every byte of the file unpacked. */
function outside(path: string, password = '') {
  const plain = password ? path.replace(/\.pdf$/u, '-open.pdf') : path;
  if (password) run('qpdf', `--password=${password}`, '--decrypt', path, plain);
  return { files: run('pdfdetach', '-list', plain).trim(), info: run('pdfinfo', plain), text: run('pdftotext', '-layout', plain, '-'),
    raw: run('qpdf', '--qdf', '--preserve-unreferenced', '--object-streams=disable', plain, '-') };
}

function expectClean(path: string, password = '') {
  const file = outside(path, password);
  expect(file.files).toBe('0 embedded files');
  expect(file.info).not.toContain(SECRET);
  expect(file.text).not.toContain(SECRET);
  expect(file.text).toContain('The first line stays.');
  expect(file.raw).not.toContain(SECRET);
  expect(file.raw).not.toContain('factur-x');
}

test.describe('redacting a PDF that carries more than its pages', () => {
  test.setTimeout(180_000);

  test('Save asks once, names what goes along, and saves without it on Enter; Undo brings the question back', async ({ page }, info) => {
    await open(page, await writeFixture(info, { attachment: true, clip: true, properties: true }));
    await redact(page);
    await page.keyboard.press('Control+s');
    await expect(question(page)).toBeVisible({ timeout: 30_000 });
    await expect(question(page).getByRole('list', { name: 'Attached files' })).toContainText('factur-x.xml – holds the whole invoice again as data');
    await expect(question(page).getByRole('list', { name: 'Attached files' })).toContainText('clip.txt');
    await expect(question(page).getByRole('list', { name: 'Document properties' })).toContainText(`Title: File ${SECRET}`);
    await expect(question(page).getByRole('list', { name: 'Document properties' })).toContainText(`Keywords: ${SECRET}`);
    await expect(without(page)).toHaveText('Save without attachments and properties');
    await expect(without(page)).toBeFocused();
    await page.screenshot({ path: info.outputPath('question.png') });
    // On a phone every choice stays readable and inside the window.
    await page.setViewportSize({ width: 390, height: 844 });
    for (const button of await question(page).getByRole('button').all()) {
      const box = (await button.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(390);
    }
    await page.screenshot({ path: info.outputPath('question-phone.png') });
    await page.setViewportSize({ width: 1280, height: 720 });
    await expect(without(page)).toBeFocused();
    const saved = await clickAndDownload(page, () => page.keyboard.press('Enter'), 'redact-without');
    expectClean(saved.path);

    const again = await clickAndDownload(page, () => savePdf(page), 'redact-without-again');
    await expect(question(page)).toHaveCount(0);
    expectClean(again.path);

    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await savePdf(page);
    await expect(question(page).getByRole('list', { name: 'Attached files' })).toContainText('factur-x.xml', { timeout: 30_000 });
  });

  test('Cancel writes nothing, Keep saves everything and is not asked again', async ({ page }, info) => {
    await open(page, await writeFixture(info, { attachment: true, properties: true }));
    await redact(page);
    let downloads = 0;
    page.on('download', () => { downloads += 1; });
    await savePdf(page);
    await expect(question(page)).toBeVisible({ timeout: 30_000 });
    await page.keyboard.press('Escape');
    await expect(question(page)).toHaveCount(0);
    await page.waitForTimeout(1500);
    expect(downloads).toBe(0);

    await savePdf(page);
    await expect(question(page)).toBeVisible({ timeout: 30_000 });
    const kept = await clickAndDownload(page, () => question(page).getByRole('button', { name: 'Keep them and save' }).click(), 'redact-keep');
    const file = outside(kept.path);
    expect(file.files).toContain('factur-x.xml');
    expect(file.info).toContain(`File ${SECRET}`);
    expect(file.text).not.toContain(SECRET);
    await clickAndDownload(page, () => savePdf(page), 'redact-keep-again');
    await expect(question(page)).toHaveCount(0);
  });

  test('no question without a redaction, and none when nothing goes along', async ({ page }, info) => {
    await open(page, await writeFixture(info, { attachment: true, properties: true }));
    const untouched = await clickAndDownload(page, () => savePdf(page), 'no-redaction');
    expect(outside(untouched.path).files).toContain('factur-x.xml');
    await open(page, await writeFixture(info, {}));
    await redact(page);
    const plain = await clickAndDownload(page, () => savePdf(page), 'nothing-carried');
    await expect(question(page)).toHaveCount(0);
    expectClean(plain.path);
  });

  for (const way of WAYS_OUT) {
    test(`${way.name} asks as well and leaves the attachment out`, async ({ page }, info) => {
      await open(page, await writeFixture(info, { attachment: true, clip: true, properties: true, field: way.name === 'Save form' }, 2));
      await redact(page);
      await way.start(page);
      await expect(question(page)).toBeVisible({ timeout: 30_000 });
      const saved = await clickAndDownload(page, () => without(page).click(), 'redact-way');
      const paths = way.zip ? [] : [saved.path];
      if (way.zip) {
        for (const entry of Object.values((await JSZip.loadAsync(saved.bytes)).files)) {
          paths.push(info.outputPath(`part-${paths.length + 1}.pdf`));
          writeFileSync(paths.at(-1)!, await entry.async('nodebuffer'));
        }
        expect(paths).toHaveLength(way.zip);
      }
      for (const [index, path] of paths.entries()) {
        const file = outside(path, way.password);
        expect(file.files).toBe('0 embedded files');
        expect(file.info).not.toContain(SECRET);
        expect(file.raw).not.toContain('factur-x');
        // Still what the button says: an archive file, a valid signature over the whole file.
        if (way.name === 'Save as PDF/A') expect(file.raw).toMatch(/pdfaid:part(>|=")2/u);
        if (way.name.startsWith('Signing')) {
          const signature = run('pdfsig', '-nocert', path);
          expect(signature).toContain('Signature is Valid.');
          expect(signature).toContain('Total document signed');
        }
        if (index === 0) expect(run('pdftotext', '-l', '1', way.password ? path.replace(/\.pdf$/u, '-open.pdf') : path, '-')).not.toContain(SECRET);
      }
    });
  }

  test('the browser\'s own save dialog: the question comes first, Cancel leaves no file behind', async ({ page }, info) => {
    await page.addInitScript(() => {
      const seen = (window as any).__saved = { asked: 0, bytes: [] as number[][] };
      Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: async (options: any) => {
        seen.asked += 1;
        return { name: options?.suggestedName || 'file.pdf', createWritable: async () => ({
          write: async (blob: Blob) => { seen.bytes.push([...new Uint8Array(await blob.arrayBuffer())]); }, close: async () => {}, abort: async () => {} }) };
      } });
    });
    await openPdfTools(page, 'document', { disableNativeSavePicker: false });
    await uploadPdf(page, await writeFixture(info, { attachment: true, properties: true }));
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
    await redact(page);
    await savePdf(page);
    await question(page).getByRole('button', { name: 'Cancel' }).click();
    await page.waitForTimeout(1000);
    expect(await page.evaluate(() => (window as any).__saved.asked)).toBe(0);
    await savePdf(page);
    await without(page).click();
    await expect.poll(() => page.evaluate(() => (window as any).__saved.bytes.length), { timeout: 60_000 }).toBe(1);
    const path = info.outputPath('picked.pdf');
    writeFileSync(path, Buffer.from(await page.evaluate(() => (window as any).__saved.bytes[0])));
    expectClean(path);
  });

  test('another PDF with its own attachment added after redacting: the question comes and both leave', async ({ page }, info) => {
    const other = await PDFDocument.create();
    other.addPage([500, HEIGHT]);
    await other.attach(new TextEncoder().encode(SECRET), 'other.txt');
    const second = info.outputPath('second.pdf');
    writeFileSync(second, await other.save());
    await open(page, await writeFixture(info, { attachment: true }));
    await redact(page);
    await append(page, second);
    await savePdf(page);
    await expect(question(page).getByRole('list', { name: 'Attached files' })).toContainText('factur-x.xml', { timeout: 30_000 });
    const saved = await clickAndDownload(page, () => without(page).click(), 'redact-merged');
    expectClean(saved.path);
  });

  test('a page moved after redacting: the question still comes', async ({ page }, info) => {
    await open(page, await writeFixture(info, { attachment: true }, 2));
    await redact(page);
    await switchTab(page, 'document');
    await page.getByRole('button', { name: /^Duplicate$/ }).first().click();
    await expect(page.locator('.oo-pdf-sheet')).toHaveCount(3, { timeout: 60_000 });
    await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
    await savePdf(page);
    await expect(question(page)).toBeVisible({ timeout: 30_000 });
    const saved = await clickAndDownload(page, () => without(page).click(), 'redact-moved');
    expect(outside(saved.path).files).toBe('0 embedded files');
  });

  test('marks written into the pages, then a reload: the question still comes; its answer survives a reload and another tab too', async ({ page }, info) => {
    const tagged = await PDFDocument.create();
    tagged.addPage([500, HEIGHT]);
    tagged.catalog.set(PDFName.of('StructTreeRoot'), tagged.context.register(tagged.context.obj({ Type: 'StructTreeRoot' })));
    tagged.catalog.set(PDFName.of('MarkInfo'), tagged.context.obj({ Marked: true }));
    const second = info.outputPath('tagged.pdf');
    writeFileSync(second, await tagged.save({ useObjectStreams: false }));
    await open(page, await writeFixture(info, { attachment: true, clip: true, properties: true }));
    await redact(page);
    await append(page, second);
    // This page change writes the pages anew with the mark applied: the document has no mark any more.
    await expect(page.locator('.oo-pdf-object.type-redact')).toHaveCount(0, { timeout: 60_000 });
    const reload = async () => {
      await page.waitForTimeout(2500); // the workspace is stored a moment after the last change
      await page.reload();
      await expect(page.locator('.oo-pdf-sheet')).toHaveCount(2, { timeout: 60_000 });
      await expect(page.getByRole('button', { name: 'Save PDF', exact: true })).toBeEnabled({ timeout: 60_000 });
      await page.waitForTimeout(1000);
    };
    await reload();
    await savePdf(page);
    await expect(question(page)).toBeVisible({ timeout: 30_000 });
    const saved = await clickAndDownload(page, () => without(page).click(), 'redact-reloaded');
    expectClean(saved.path);
    await reload();
    const other = info.outputPath('other.pdf');
    writeFileSync(other, await tagged.save());
    await uploadPdf(page, other);
    await page.locator('.oo-pdf-doc-menu-button').click();
    await page.locator('.oo-pdf-doc-tab').first().click();
    await expect(page.locator('.oo-pdf-sheet')).toHaveCount(2, { timeout: 60_000 });
    const again = await clickAndDownload(page, () => savePdf(page), 'redact-reloaded-again');
    await expect(question(page)).toHaveCount(0);
    expectClean(again.path);
  });

  test('a workspace file keeps the redaction and the answer', async ({ page }, info) => {
    await open(page, await writeFixture(info, { attachment: true, properties: true }));
    await redact(page);
    const reopen = async (name: string) => {
      const file = await clickAndDownload(page, () => saveWorkspaceFromSettings(page), name);
      await page.evaluate(() => { window.onbeforeunload = null; });
      const fresh = await page.context().browser()!.newContext({ storageState: await page.context().storageState(), baseURL: new URL(page.url()).origin });
      const next = await fresh.newPage();
      await openPdfTools(next, 'document');
      await next.locator('.oo-pdf-shell input[type="file"]').first().setInputFiles(file.path);
      await expect(next.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
      await expect(next.locator('.oo-pdf-object.type-redact')).toHaveCount(1, { timeout: 30_000 });
      return next;
    };
    const first = await reopen('redact-workspace');
    await savePdf(first);
    await expect(question(first)).toBeVisible({ timeout: 30_000 });
    await first.context().close();
    await savePdf(page);
    expectClean((await clickAndDownload(page, () => without(page).click(), 'redact-workspace-pdf')).path);
    const second = await reopen('redact-workspace-answered');
    const saved = await clickAndDownload(second, () => savePdf(second), 'redact-workspace-again');
    await expect(question(second)).toHaveCount(0);
    expectClean(saved.path);
    await second.context().close();
  });

  test('a file that cannot be read for this says so, and can still be saved', async ({ page }, info) => {
    await open(page, await writeFixture(info, { attachment: true, properties: true }));
    await page.evaluate(() => {
      const PDFDocument = (window as any).PDFLib.PDFDocument;
      (window as any).__load = PDFDocument.load;
      PDFDocument.load = async () => { throw new Error('unreadable'); };
    });
    await redact(page);
    await savePdf(page);
    await expect(question(page)).toContainText('It could not be checked whether file.pdf has attached files or properties', { timeout: 30_000 });
    await expect(question(page).getByRole('button', { name: 'Cancel' })).toBeVisible();
    await page.screenshot({ path: info.outputPath('question-unread.png') });
    await page.evaluate(() => { (window as any).PDFLib.PDFDocument.load = (window as any).__load; });
    const anyway = await clickAndDownload(page, () => question(page).getByRole('button', { name: 'Save anyway' }).click(), 'redact-unread');
    expect(outside(anyway.path).text).not.toContain(SECRET);
    expect(outside(anyway.path).files).toContain('factur-x.xml');
  });

  test('left out was chosen, but the file cannot be rewritten: Save says so and writes nothing', async ({ page }, info) => {
    await open(page, await writeFixture(info, { attachment: true, properties: true }));
    let downloads = 0;
    page.on('download', () => { downloads += 1; });
    await page.evaluate(() => { (window as any).PDFLib.PDFDocument.load = async () => { throw new Error('unreadable'); }; });
    await redact(page);
    await savePdf(page);
    await expect(question(page)).toContainText('It could not be checked', { timeout: 30_000 });
    await without(page).click();
    await expect(page.locator('.toast').filter({ hasText: 'Nothing was saved: the attached files and properties could not be taken out' })).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(1500);
    expect(downloads).toBe(0);
    // As the message says: Undo brings the choice back.
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await savePdf(page);
    await expect(question(page)).toBeVisible({ timeout: 30_000 });
  });

  test('Share on a phone asks first and hands over the clean file', async ({ page }, info) => {
    await page.addInitScript(() => {
      (window as any).__shared = [];
      (window as any).__testShare = { connect: (request: () => void) => { (window as any).__requestShare = request; return () => {}; },
        send: async (name: string, blob: Blob) => { (window as any).__shared.push([name, [...new Uint8Array(await blob.arrayBuffer())]]); } };
    });
    await mountWithShare(page);
    await open(page, await writeFixture(info, { attachment: true, clip: true, properties: true }));
    await redact(page);
    await page.evaluate(() => { (window as any).__requestShare(); });
    await expect(question(page)).toBeVisible({ timeout: 30_000 });
    expect(await page.evaluate(() => (window as any).__shared.length)).toBe(0);
    await without(page).click();
    await expect.poll(() => page.evaluate(() => (window as any).__shared.length), { timeout: 60_000 }).toBe(1);
    const path = info.outputPath('shared.pdf');
    writeFileSync(path, Buffer.from(await page.evaluate(() => (window as any).__shared[0][1])));
    expectClean(path);
  });

  test('Find and redact names the attached files, says which it cannot search, and leaves them out on request', async ({ page }, info) => {
    await open(page, await writeFixture(info, { attachment: true, scan: true }));
    await selectPdfTool(page, 'Redact');
    await page.getByRole('button', { name: 'Find and redact', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Find and redact' });
    await dialog.getByRole('searchbox').fill('nowhere to be found');
    await dialog.getByRole('button', { name: 'Find matches' }).click();
    await expect(dialog.locator('[data-redact-attachments-without]')).toContainText('Not found in the attached file factur-x.xml');
    await dialog.getByRole('searchbox').fill(SECRET);
    await dialog.getByRole('button', { name: 'Find matches' }).click();
    const elsewhere = dialog.locator('[data-redact-elsewhere]');
    await expect(elsewhere).toContainText('attached file factur-x.xml');
    await expect(elsewhere).toContainText('possibly in table.xlsx (attached, cannot be searched here)');
    await page.screenshot({ path: info.outputPath('find-and-redact.png') });
    await dialog.getByRole('checkbox', { name: /leave out these attached files/u }).check();
    await dialog.getByRole('button', { name: 'Mark 1 for redaction' }).click();
    await expect(dialog.locator('.oo-pdf-operation-notice')).toContainText('leaves out the attached files factur-x.xml, table.xlsx', { timeout: 30_000 });
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
    const saved = await clickAndDownload(page, () => savePdf(page), 'redact-search-attachments');
    await expect(question(page)).toHaveCount(0);
    expectClean(saved.path);
  });

  test('a real electronic invoice: the whole invoice leaves with its data file', async ({ page }) => {
    const file = [process.env.BERGWORK_PDF_CORPUS || '', join(homedir(), 'Workspace', 'bergwork-pdf-corpus'), join(homedir(), 'fw', 'text-corpus')]
      .map(root => join(root, 'zugferd', 'MustangGnuaccountingBeispielRE-20140519_499.pdf')).find(path => existsSync(path));
    test.skip(!file, 'corpus file missing (apps/bergwork-pdf/tests/corpus/fetch-corpus.mjs)');
    expect(outside(file!).files).toContain('ZUGFeRD-invoice.xml');
    await open(page, file!);
    await redact(page, [0.1, 0.2, 0.6, 0.3]);
    await savePdf(page);
    await expect(question(page).getByRole('list', { name: 'Attached files' })).toContainText('ZUGFeRD-invoice.xml – holds the whole invoice', { timeout: 30_000 });
    const saved = await clickAndDownload(page, () => without(page).click(), 'redact-invoice');
    const after = outside(saved.path);
    expect(after.files).toBe('0 embedded files');
    expect(after.raw).not.toContain('CrossIndustryDocument');
    expect(readFileSync(saved.path).byteLength).toBeGreaterThan(10_000);
  });
});

test('saving edited invoice text keeps the XML and mentions it just once', async ({ page }, info) => {
  const { toasts } = await recordToasts(page);
  const notices = () => toasts.filter(item => item.text.includes('invoice XML'));
  await open(page, await writeFixture(info, { attachment: true }));
  await clickAndDownload(page, () => savePdf(page), 'unchanged');
  expect(notices()).toHaveLength(0);

  await selectPdfTool(page, 'Select');
  await page.locator('.oo-pdf-textbox[aria-label*="Access code"]').dblclick();
  const field = page.locator('.oo-pdf-textbox textarea:focus');
  await field.fill('Access code 724 until Monday');
  await field.press('Control+Enter');
  const saved = await clickAndDownload(page, () => savePdf(page), 'edited');
  const file = outside(saved.path);
  expect(file.text).toContain('724');
  expect(file.files).toContain('factur-x.xml');
  const xml = info.outputPath('saved.xml');
  run('pdfdetach', '-save', '1', '-o', xml, saved.path);
  expect(readFileSync(xml, 'utf8')).toContain(SECRET);
  await expect.poll(notices).toHaveLength(1);
  expect(notices()[0].type).toBe('info');
  await clickAndDownload(page, () => savePdf(page), 'again');
  expect(notices()).toHaveLength(1);
});
