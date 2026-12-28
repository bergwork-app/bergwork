// interne Notiz inserted-pages-missing-from-the-file: after a page had been deleted, the pages of another PDF with tags
// were counted and shown, but as pages of the open document, and the saved file had none of them. Whatever was done to the
// pages before: the inserted ones are shown as they are, the file has them, and no notice says that something is missing.
import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { PDFDocument, PDFName, StandardFonts, rgb } from 'pdf-lib';
import { shippedDefaults } from './support/editor';
import { openEveryday, settle } from './support/everyday';
import { clickAndDownload, selectPdfTool, switchTab } from './util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), trace: 'off', video: 'off' });
test.setTimeout(150_000);

/** Pages named A1, A2, …, all of one colour, so a page on screen shows which file it is from. */
async function file(path: string, letter: string, count: number, tagged: boolean) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let index = 1; index <= count; index += 1) {
    const page = pdf.addPage([400, 300]);
    page.drawRectangle({ x: 0, y: 0, width: 400, height: 200, color: letter === 'A' ? rgb(0, 0, 1) : rgb(1, 0, 0) });
    page.drawText(`Page ${letter}${index}`, { x: 60, y: 240, size: 24, font });
  }
  if (tagged) {
    const root = pdf.context.register(pdf.context.obj({ Type: 'StructTreeRoot', ParentTree: { Nums: [] } }));
    const document = pdf.context.register(pdf.context.obj({ Type: 'StructElem', S: 'Document', P: root, K: [] }));
    (pdf.context.lookup(root) as any).set(PDFName.of('K'), document);
    pdf.catalog.set(PDFName.of('StructTreeRoot'), root);
    pdf.catalog.set(PDFName.of('MarkInfo'), pdf.context.obj({ Marked: true }));
  }
  writeFileSync(path, await pdf.save({ useObjectStreams: false }));
  return path;
}

const labels = (path: string) => execFileSync('pdftotext', ['-layout', path, '-'], { encoding: 'utf8' }).split('\f').slice(0, -1).map(text => text.trim().replace(/^Page /u, ''));
/**
 * The file each page on screen is from, in order: the colour in the middle of its picture. The app holds the view after a
 * page turn and takes only wheel, pointer and keys for the user's own scrolling, not the scrolling here. A look during
 * which the page moved shows its neighbour or the gap and does not count.
 */
async function shown(page: Page, count: number) {
  const seen: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const sheet = page.locator(`.oo-pdf-sheet[data-page-index="${index}"]`);
    const colour = async () => {
      await sheet.evaluate(node => node.scrollIntoView({ block: 'center' })); // a turn may still be putting the view back
      const box = (await sheet.boundingBox())!;
      if (box.y + box.height / 2 < 130 || box.y + box.height / 2 > 850) return '?';
      const shot = await page.screenshot({ clip: { x: box.x + box.width / 2, y: box.y + box.height / 2 + 5, width: 2, height: 2 } });
      const after = (await sheet.boundingBox())!;
      if (after.x !== box.x || after.y !== box.y) return '?';
      return page.evaluate(async bytes => {
        const picture = await createImageBitmap(new Blob([new Uint8Array(bytes)]));
        const canvas = new OffscreenCanvas(2, 2); const context = canvas.getContext('2d')!; context.drawImage(picture, 0, 0);
        const [r, , b] = context.getImageData(0, 0, 1, 1).data; return r > 200 && b < 80 ? 'B' : b > 200 && r < 80 ? 'A' : '?';
      }, [...shot]);
    };
    let look = '?';
    await expect.poll(async () => (look = await colour()), { timeout: 15_000, message: `page ${index + 1} is drawn` }).not.toBe('?');
    seen.push(look);
  }
  return seen.join('');
}

const before: Record<string, { run: (page: Page) => Promise<void>; own: string[] }> = {
  nothing: { run: async () => {}, own: ['A1', 'A2', 'A3', 'A4'] },
  'a page deleted': { run: async page => { await page.getByRole('button', { name: 'Delete page', exact: true }).click(); await expect(page.locator('.oo-pdf-sheet')).toHaveCount(3, { timeout: 30_000 }); }, own: ['A2', 'A3', 'A4'] },
  'a page moved': { run: async page => { await page.locator('.oo-pdf-drawer').getByRole('button', { name: 'Move down', exact: true }).click(); }, own: ['A2', 'A1', 'A3', 'A4'] },
  'all pages turned': { run: async page => { await page.getByRole('button', { name: 'Rotate all right', exact: true }).click(); await page.getByRole('button', { name: 'Rotate all left', exact: true }).click(); }, own: ['A1', 'A2', 'A3', 'A4'] },
};
for (const [ownTags, otherTags] of [[true, true], [true, false], [false, true], [false, false]] as const) {
  for (const [name, change] of Object.entries(before)) {
    test(`${ownTags ? 'tagged' : 'plain'} PDF, ${name}, then pages of a ${otherTags ? 'tagged' : 'plain'} PDF: shown and saved`, async ({ page }, info) => {
      await openEveryday(page, await file(info.outputPath('own.pdf'), 'A', 4, ownTags), { viewport: { width: 1280, height: 900 } });
      await switchTab(page, 'document');
      await change.run(page);
      await settle(page);
      await page.getByRole('button', { name: 'Append PDF or image' }).click();
      const dialog = page.getByRole('dialog', { name: 'Add pages' });
      await dialog.getByRole('combobox').first().selectOption('end');
      const chooser = page.waitForEvent('filechooser');
      await dialog.getByRole('button', { name: 'Open PDF or image', exact: true }).click();
      await (await chooser).setFiles(await file(info.outputPath('other.pdf'), 'B', 3, otherTags));
      const expected = [...change.own, 'B1', 'B2', 'B3'];
      await expect(page.locator('.oo-pdf-sheet')).toHaveCount(expected.length, { timeout: 60_000 });
      // The question what to do about the tags may stay open: it is not work in progress.
      await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
      await page.waitForTimeout(1000);
      await page.addStyleTag({ content: '.oo-pdf-session-notice, .toast-container { visibility: hidden !important; }' });
      expect.soft(await shown(page, expected.length), 'the pages on screen').toBe(expected.map(label => label[0]).join(''));
      const saved = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), `insert-${info.workerIndex}-${info.title.replace(/\W+/gu, '-').slice(0, 60)}`);
      expect.soft(labels(saved.path), 'the pages in the file').toEqual(expected);
      await page.waitForTimeout(500);
      expect(await page.locator('.toast').filter({ hasText: /not in (it|them)/u }).count(), 'no notice about a missing change').toBe(0);
    });
  }
}

const choices: Array<{ name: string; button: RegExp; pages: string[] }> = [
  { name: 'kept in a fresh PDF', button: /^Keep the pages/u, pages: ['A2', 'A3', 'A4', 'B1', 'B2', 'B3'] },
  // Takes back the last page change, here the insertion; the page deleted before stays away.
  { name: 'the page change undone', button: /^Undo the page change$/u, pages: ['A2', 'A3', 'A4'] },
];
for (const choice of choices) {
  test(`a page deleted, tagged pages inserted, then ${choice.name}: shown and saved`, async ({ page }, info) => {
    await openEveryday(page, await file(info.outputPath('own.pdf'), 'A', 4, true), { viewport: { width: 1280, height: 900 } });
    await switchTab(page, 'document');
    await before['a page deleted'].run(page);
    await settle(page);
    await page.getByRole('button', { name: 'Append PDF or image' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add pages' });
    await dialog.getByRole('combobox').first().selectOption('end');
    const chooser = page.waitForEvent('filechooser');
    await dialog.getByRole('button', { name: 'Open PDF or image', exact: true }).click();
    await (await chooser).setFiles(await file(info.outputPath('other.pdf'), 'B', 3, true));
    await expect(page.locator('.oo-pdf-sheet')).toHaveCount(6, { timeout: 60_000 });
    await page.getByRole('status', { name: 'Page order needs a choice' }).getByRole('button', { name: choice.button }).click();
    await expect(page.locator('.oo-pdf-sheet')).toHaveCount(choice.pages.length, { timeout: 60_000 });
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
    await settle(page);
    expect.soft(await shown(page, choice.pages.length)).toBe(choice.pages.map(label => label[0]).join(''));
    const saved = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), `insert-choice-${choice.pages.length}`);
    expect(labels(saved.path)).toEqual(choice.pages);
  });
}

test('a page deleted, then tagged pages inserted after page 1: shown and saved in that place', async ({ page }, info) => {
  await openEveryday(page, await file(info.outputPath('own.pdf'), 'A', 4, true), { viewport: { width: 1280, height: 900 } });
  await switchTab(page, 'document');
  await before['a page deleted'].run(page);
  await settle(page);
  await page.getByRole('button', { name: 'Append PDF or image' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add pages' });
  await dialog.getByRole('combobox').first().selectOption('after');
  const chooser = page.waitForEvent('filechooser');
  await dialog.getByRole('button', { name: 'Open PDF or image', exact: true }).click();
  await (await chooser).setFiles(await file(info.outputPath('other.pdf'), 'B', 3, true));
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(6, { timeout: 60_000 });
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
  await page.waitForTimeout(1000);
  await page.addStyleTag({ content: '.oo-pdf-session-notice, .toast-container { visibility: hidden !important; }' });
  expect.soft(await shown(page, 6)).toBe('ABBBAA');
  const saved = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'insert-middle');
  expect(labels(saved.path)).toEqual(['A2', 'B1', 'B2', 'B3', 'A3', 'A4']);
});

const question = (page: Page) => page.getByRole('status', { name: 'Page order needs a choice' });
/** A page deleted, three pages with tags appended: the question is open. */
async function openQuestion(page: Page, own: string, other: string) {
  await openEveryday(page, await file(own, 'A', 4, true), { viewport: { width: 1280, height: 900 } });
  await switchTab(page, 'document');
  await before['a page deleted'].run(page);
  await settle(page);
  await page.getByRole('button', { name: 'Append PDF or image' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add pages' });
  await dialog.getByRole('combobox').first().selectOption('end');
  const chooser = page.waitForEvent('filechooser');
  await dialog.getByRole('button', { name: 'Open PDF or image', exact: true }).click();
  await (await chooser).setFiles(await file(other, 'B', 3, true));
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(6, { timeout: 60_000 });
  await expect(question(page)).toBeVisible();
}
const save = async (page: Page, name: string) => labels((await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), name)).path);

test('after "Undo the page change" Redo brings the inserted pages back, into the file as well', async ({ page }, info) => {
  await openQuestion(page, info.outputPath('own.pdf'), info.outputPath('other.pdf'));
  await page.screenshot({ path: info.outputPath('question.png') });
  await question(page).getByRole('button', { name: 'Undo the page change' }).click();
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(3, { timeout: 30_000 });
  expect(await save(page, 'insert-undone')).toEqual(['A2', 'A3', 'A4']);
  await page.keyboard.press('Control+y');
  await expect(page.locator('.oo-pdf-sheet')).toHaveCount(6, { timeout: 30_000 });
  await page.waitForTimeout(1500);
  expect(await save(page, 'insert-redone')).toEqual(['A2', 'A3', 'A4', 'B1', 'B2', 'B3']);
});

// Text, shapes and comments wait until the question is answered; the document's own data can be changed meanwhile.
for (const way of ['keep the pages', 'step back with Undo'] as const) {
  test(`a title written while the question is open stays: ${way}`, async ({ page }, info) => {
    await openQuestion(page, info.outputPath('own.pdf'), info.outputPath('other.pdf'));
    await switchTab(page, 'metadata');
    const title = page.getByLabel('Title', { exact: true });
    await title.fill('WRITTEN LATER');
    await title.press('Tab');
    await page.waitForTimeout(800);
    const pages = ['A2', 'A3', 'A4', 'B1', 'B2', 'B3'];
    // The last step is no longer the page change: its button would take the title away and leave the pages.
    await expect(question(page).getByRole('button', { name: 'Undo the page change' })).toHaveCount(0);
    await expect(question(page)).toContainText('step back with Undo');
    await page.screenshot({ path: info.outputPath('question-later.png') });
    const written = async (name: string) => {
      const saved = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), name);
      return [labels(saved.path), /^Title: +WRITTEN LATER$/mu.test(execFileSync('pdfinfo', [saved.path], { encoding: 'utf8' }))];
    };
    if (way === 'keep the pages') {
      await question(page).getByRole('button', { name: /^Keep the pages/u }).click();
      await expect(question(page)).toHaveCount(0, { timeout: 60_000 });
      await page.waitForTimeout(1500);
      expect(await written('insert-title-kept')).toEqual([pages, true]);
    } else {
      await page.locator('.oo-pdf-chrome-button[aria-label="Undo"]').click();
      await expect(question(page).getByRole('button', { name: 'Undo the page change' })).toBeVisible({ timeout: 15_000 });
      await expect(page.locator('.oo-pdf-sheet')).toHaveCount(6);
      await page.locator('.oo-pdf-chrome-button[aria-label="Redo"]').click();
      await page.waitForTimeout(1000);
      expect(await written('insert-title-redone')).toEqual([pages, true]);
    }
  });
}

for (const way of ['Ctrl+Z', 'the arrow'] as const) {
  test(`the page change undone with ${way}: the question goes, after Redo the file is right`, async ({ page }, info) => {
    await openQuestion(page, info.outputPath('own.pdf'), info.outputPath('other.pdf'));
    if (way === 'Ctrl+Z') await page.keyboard.press('Control+z'); else await page.locator('.oo-pdf-chrome-button[aria-label="Undo"]').click();
    await expect(page.locator('.oo-pdf-sheet')).toHaveCount(3, { timeout: 30_000 });
    await expect(question(page)).toHaveCount(0);
    expect(await save(page, 'insert-undone-key')).toEqual(['A2', 'A3', 'A4']);
    if (way === 'Ctrl+Z') await page.keyboard.press('Control+y'); else await page.locator('.oo-pdf-chrome-button[aria-label="Redo"]').click();
    await expect(page.locator('.oo-pdf-sheet')).toHaveCount(6, { timeout: 30_000 });
    expect(await save(page, 'insert-redone-key')).toEqual(['A2', 'A3', 'A4', 'B1', 'B2', 'B3']);
    // Undone again and something else done: the pages are gone for good, and the question with them.
    await page.keyboard.press('Control+z');
    await expect(page.locator('.oo-pdf-sheet')).toHaveCount(3, { timeout: 30_000 });
    await switchTab(page, 'metadata');
    await page.getByLabel('Title', { exact: true }).fill('SOMETHING ELSE');
    await page.getByLabel('Title', { exact: true }).press('Tab');
    await page.waitForTimeout(800);
    await expect(question(page)).toHaveCount(0);
  });
}

const FIRST = 'Answer the question about the pages first. Then you can edit again.';
for (const tool of ['Text', 'Rect', 'Highlight', 'Comment', 'Select'] as const) {
  test(`${tool} used while the question is open: the question says what comes first`, async ({ page }, info) => {
    await openQuestion(page, info.outputPath('own.pdf'), info.outputPath('other.pdf'));
    await page.locator('.oo-pdf-drawer').getByRole('button', { name: 'Close' }).click();
    const sheet = page.locator('.oo-pdf-sheet[data-page-index="0"]');
    await sheet.evaluate(node => node.scrollIntoView({ block: 'end' }));
    await selectPdfTool(page, tool);
    await expect(question(page)).not.toContainText(FIRST);
    const box = (await sheet.boundingBox())!;
    for (let click = 0; click < 3; click += 1) await page.mouse.click(box.x + 250, box.y + box.height - 80);
    await expect(question(page)).toContainText(FIRST);
    await expect(page.getByText(FIRST)).toHaveCount(1);
    await page.screenshot({ path: info.outputPath('first.png') });
    // Answered, the tools work again and the notice is gone.
    await question(page).getByRole('button', { name: /^Keep the pages/u }).click();
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
    await expect(page.getByText(FIRST)).toHaveCount(0);
  });
}
test('on a phone the question with what comes first is in the window, its buttons too', async ({ page }, info) => {
  await openQuestion(page, info.outputPath('own.pdf'), info.outputPath('other.pdf'));
  await page.locator('.oo-pdf-drawer').getByRole('button', { name: 'Close' }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(1500);
  const box = (await page.locator('.oo-pdf-sheet[data-page-index="0"]').boundingBox())!;
  await page.mouse.click(195, box.y + box.height - 60); // between the notice above and the short messages below
  await expect(page.getByText(FIRST)).toBeVisible();
  for (const part of [page.getByText(FIRST), ...await question(page).getByRole('button').all()]) {
    const seen = await part.evaluate(node => {
      const at = node.getBoundingClientRect(), top = document.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2);
      return { inside: at.left >= 0 && at.right <= innerWidth && at.top >= 0 && at.bottom <= innerHeight, uncovered: top === node || node.contains(top) };
    });
    expect(seen).toEqual({ inside: true, uncovered: true });
  }
  await page.screenshot({ path: info.outputPath('first-phone.png') });
});
