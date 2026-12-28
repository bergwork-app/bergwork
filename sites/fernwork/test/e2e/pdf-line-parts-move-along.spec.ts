// A line with a bold word and a raised digit is several fields (one per font). Typed longer, the first ran over the next: the
// parts behind it keep their distance now, on the page while typing, after the commit and in the saved file. Shipped
// defaults, real mouse and keys.
import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, StandardFonts } from 'pdf-lib';
import { clickAndDownload } from './util';
import { deselect, find, mouseDblclick, nativeObjects, openEveryday, outFile, PAGE_H, PAGE_W, settle, TAG, toScreen } from './support/everyday';
import { shippedDefaults } from './support/editor';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), trace: 'off', video: 'off' });

const SIZE = 14;
const LEFT = 72;
const BASELINE = 600;

// "The river is very wide² in spring" with "wide" in bold, a column behind a wide gap, and the next line.
async function fixture() {
  const pdf = await PDFDocument.create();
  const plain = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const sheet = pdf.addPage([PAGE_W, PAGE_H]);
  const space = plain.widthOfTextAtSize(' ', SIZE);
  const width = (text: string, font = plain, size = SIZE) => font.widthOfTextAtSize(text, size);
  const wide = LEFT + width('The river is very') + space;
  const digit = wide + width('wide', bold);
  const rest = digit + width('2', plain, 8) + space;
  sheet.drawText('The river is very', { x: LEFT, y: BASELINE, size: SIZE, font: plain });
  sheet.drawText('wide', { x: wide, y: BASELINE, size: SIZE, font: bold });
  sheet.drawText('2', { x: digit, y: BASELINE + 5, size: 8, font: plain });
  sheet.drawText('in spring', { x: rest, y: BASELINE, size: SIZE, font: plain });
  sheet.drawText('Column', { x: 420, y: BASELINE, size: SIZE, font: plain });
  sheet.drawText('The next line stays', { x: LEFT, y: BASELINE - 20, size: SIZE, font: plain });
  // A highlight of the editor's kind on the bold word.
  const [left, right] = [wide, digit];
  sheet.node.set(PDFName.of('Annots'), pdf.context.obj([pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Highlight',
    C: [1, 0.9, 0.2], F: 4, Rect: [left, BASELINE - 3, right, BASELINE + 11],
    QuadPoints: [left, BASELINE + 11, right, BASELINE + 11, left, BASELINE - 3, right, BASELINE - 3] }))]));
  const file = outFile('parts.pdf');
  writeFileSync(file, await pdf.save({ useObjectStreams: false }));
  return { file, wide, digit, rest, width: (text: string) => width(text), bold: (text: string) => width(text, bold) };
}

/** The left edge of the highlight in the file, and on the page in page points. */
async function highlight(page: Page, bytes: Uint8Array) {
  const annotation = (await PDFDocument.load(bytes)).getPage(0).node.lookup(PDFName.of('Annots'), PDFArray).lookup(0, PDFDict);
  const shown = (await page.locator('.oo-pdf-text-markup').first().boundingBox())!;
  const [a, b] = [await toScreen(page, 0, BASELINE), await toScreen(page, 100, BASELINE)];
  return { file: (annotation.lookup(PDFName.of('Rect'), PDFArray).lookup(0, PDFNumber)).asNumber(), page: (shown.x - a.x) / (b.x - a.x) * 100 };
}

async function retype(page: Page, x: number, text: string) {
  await mouseDblclick(page, await toScreen(page, x, BASELINE + 4));
  await expect(page.locator('.oo-pdf-textbox textarea')).toBeFocused({ timeout: 15_000 });
  await page.keyboard.press('End');
  await page.keyboard.type(text, { delay: 30 });
}

const band = async (page: Page, name: string) => {
  const a = await toScreen(page, LEFT - 10, BASELINE + 16);
  const b = await toScreen(page, PAGE_W - 40, BASELINE - 28);
  return page.screenshot({ path: outFile(`${name}.png`), clip: { x: a.x, y: a.y, width: b.x - a.x, height: b.y - a.y }, caret: 'hide' });
};

/** Where the parts begin, by the ink: a letter's own left bearing stays the same. */
async function starts(page: Page) {
  const objects = await nativeObjects(page);
  return ['wide', '2', 'in spring', 'Column', 'The next line'].map(text => find(objects, text).bounds.left);
}
const movedBy = (actual: number[], before: number[], by: number[], label: string) => actual.forEach((value, index) =>
  expect(Math.abs(value - before[index] - by[index]), `${label}, part ${index}: ${(value - before[index]).toFixed(2)} instead of ${by[index].toFixed(2)}`)
    .toBeLessThan(0.3));

test('a longer beginning: the bold word, the raised digit and the text behind them move; column and next line stay', { tag: TAG }, async ({ page }) => {
  const { file, wide, width } = await fixture();
  await openEveryday(page, file);
  const before = await starts(page);
  await retype(page, LEFT + 20, ' much too');
  await page.waitForTimeout(700);
  await band(page, 'typing');
  await expect(page.locator('.oo-pdf-text-overflow-warning'), 'nothing is in the way: the parts behind it move').toHaveCount(0);
  await page.keyboard.press('Control+Enter');
  await settle(page);
  await deselect(page);
  await band(page, 'committed');
  const by = width(' much too');
  movedBy(await starts(page), before, [by, by, by, 0, 0], 'committed');

  await page.keyboard.press('Control+z');
  await settle(page);
  movedBy(await starts(page), before, [0, 0, 0, 0, 0], 'one Undo takes everything back');
  await page.keyboard.press('Control+Shift+z');
  await settle(page);
  movedBy(await starts(page), before, [by, by, by, 0, 0], 'Redo');

  const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'parts');
  const saved = outFile('saved.pdf');
  writeFileSync(saved, bytes);
  expect(execFileSync('pdftotext', ['-layout', saved, '-'], { encoding: 'utf8' }).replace(/\s+/gu, ' '))
    .toMatch(/The river is very much too wide ?2 in spring Column/u);
  const mark = await highlight(page, bytes);
  expect(Math.abs(mark.file - wide - by), `highlight in the file at ${mark.file.toFixed(1)}, the word at ${(wide + by).toFixed(1)}`).toBeLessThan(0.5);
  expect(Math.abs(mark.page - wide - by), `highlight on the page at ${mark.page.toFixed(1)}, the word at ${(wide + by).toFixed(1)}`).toBeLessThan(1.5);
});

test('a part changed before keeps its text and its new place when the beginning grows, and is edited there again', { tag: TAG }, async ({ page }) => {
  const { file, wide, width, bold } = await fixture();
  await openEveryday(page, file);
  const before = await starts(page);
  await retype(page, wide + 10, 'st');
  await page.keyboard.press('Control+Enter');
  await settle(page);
  const grown = bold('widest') - bold('wide');
  movedBy(await starts(page), before, [0, grown, grown, 0, 0], 'the bold word longer');

  await retype(page, LEFT + 20, ' very');
  await page.keyboard.press('Control+Enter');
  await settle(page);
  const by = width(' very');
  movedBy(await starts(page), before, [by, by + grown, by + grown, 0, 0], 'the beginning longer');

  await page.keyboard.press('Control+z');
  await settle(page);
  movedBy(await starts(page), before, [0, grown, grown, 0, 0], 'Undo of the beginning');
  await page.keyboard.press('Control+Shift+z');
  await settle(page);
  movedBy(await starts(page), before, [by, by + grown, by + grown, 0, 0], 'Redo of the beginning');

  // Its frame stands where its letters are: a click there opens it, and it does not jump back.
  await retype(page, wide + by + 10, 's');
  await page.keyboard.press('Control+Enter');
  await settle(page);
  await deselect(page);
  await band(page, 'edited-again');
  const more = bold('widests') - bold('wide');
  movedBy(await starts(page), before, [by, by + more, by + more, 0, 0], 'edited again');
  find(await nativeObjects(page), 'widests');
});

test('a line of names typed anew: the raised digits stand behind the new text, none on a letter or left of the line', { tag: TAG }, async ({ page }) => {
  // "N. Connolly⁵, K. Dawson¹": one field, the digits stand between its letters. On 2026-12-24 one was left of the line, one on the text.
  const pdf = await PDFDocument.create();
  const plain = await pdf.embedFont(StandardFonts.Helvetica);
  const sheet = pdf.addPage([PAGE_W, PAGE_H]);
  let x = LEFT;
  for (const [text, raised] of [['N. Connolly', false], ['5', true], [', K. Dawson', false], ['1', true]] as [string, boolean][]) {
    sheet.drawText(text, { x, y: BASELINE + (raised ? 5 : 0), size: raised ? 8 : SIZE, font: plain });
    x += plain.widthOfTextAtSize(text, raised ? 8 : SIZE);
  }
  const file = outFile('names.pdf');
  writeFileSync(file, await pdf.save({ useObjectStreams: false }));
  await openEveryday(page, file);
  await mouseDblclick(page, await toScreen(page, LEFT + 40, BASELINE + 4));
  await expect(page.locator('.oo-pdf-textbox textarea')).toBeFocused({ timeout: 15_000 });
  await expect(page.locator('.oo-pdf-textbox textarea')).toHaveValue(/Connolly.*Dawson/u);
  await page.keyboard.press('Control+a');
  await page.keyboard.type('Old goods, new', { delay: 30 });
  await page.waitForTimeout(700);
  await band(page, 'anew-typing');
  await page.keyboard.press('Control+Enter');
  await settle(page);
  await deselect(page);
  await band(page, 'anew-committed');
  const objects = await nativeObjects(page);
  const [text, five, one] = ['Old goods', '5', '1'].map(part => find(objects, part).bounds);
  expect(Math.abs(text.left - LEFT)).toBeLessThan(1.5);
  expect(five.left, 'the first digit behind the text').toBeGreaterThan(text.right - 0.5);
  expect(one.left, 'the second behind the first').toBeGreaterThan(five.right - 0.5);
  expect(one.right, 'and close to it').toBeLessThan(text.right + 16);
  const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'names');
  const saved = outFile('names-saved.pdf');
  writeFileSync(saved, bytes);
  expect(execFileSync('pdftotext', [saved, '-'], { encoding: 'utf8' }).replace(/\s+/gu, '')).toBe('Oldgoods,new51');
});

// Raised and lowered digits anywhere in a line, `^` raised and `_` lowered. On 2026-12-24 "Members (13²)" with a shorter first word was
// saved as "Boats (13 )   ²": right while typing, wrong from the commit on.
const DIGITS: [string, string, string, string][] = [
  ['at the start', '^1Members of the club', 'Members', '1{}oftheclub'],
  ['in the middle, in brackets', 'Members (13^2) here', 'Members', '{}(132)here'],
  ['at the end', 'Surface of 50 m^2', 'Surface', '{}of50m2'],
  ['twice', 'Length x^2 and y^3 there', 'Length', '{}x2andy3there'],
  ['lowered', 'Water H_2O flows', 'Water', '{}H2Oflows'],
];
interface Glyph { text: string; left: number; right: number; size: 'line' | 'digit' }

/** The visible letters of the saved line from left to right, read by another program. */
function lineLetters(file: string): Glyph[] {
  const xml = execFileSync('mutool', ['draw', '-q', '-F', 'stext', file, '1'], { encoding: 'utf8' });
  return [...xml.matchAll(/<font [^>]*size="([\d.]+)"|<char [^>]*>/gu)].reduce(({ found, size }, [tag, fontSize]) => {
    if (fontSize) return { found, size: Number(fontSize) };
    const text = /\bc="([^"]*)"/u.exec(tag)![1];
    const quad = /\bquad="([^"]*)"/u.exec(tag)![1].split(' ').map(Number);
    if (text.trim()) found.push({ text, left: quad[0], right: quad[2], size: size < SIZE - 1 ? 'digit' : 'line' });
    return { found, size };
  }, { found: [] as Glyph[], size: 0 }).found.sort((a, b) => a.left - b.left);
}

/** The distances of every digit to the letters beside it, those of the word that was typed left out by the caller. */
const digitGaps = (letters: Glyph[]) => letters.flatMap((letter, index) => letter.size !== 'digit' ? [] : [
  index ? letter.left - letters[index - 1].right : 0, index + 1 < letters.length ? letters[index + 1].left - letter.right : 0]);

for (const [where, source, word, result] of DIGITS) {
  for (const [length, typed] of [['a shorter', 'Li'], ['a longer', 'Considerable']]) {
    test(`a digit ${where} keeps its place at its letters with ${length} word; Undo and Redo`, { tag: TAG }, async ({ page }) => {
      const pdf = await PDFDocument.create();
      const plain = await pdf.embedFont(StandardFonts.Helvetica);
      const sheet = pdf.addPage([PAGE_W, PAGE_H]);
      let x = LEFT;
      let wordAt = 0;
      for (const [, shift, digit, text] of source.matchAll(/([\^_])(\d)|([^\^_]+)/gu)) {
        const size = shift ? 8 : SIZE;
        const part = shift ? digit : text;
        if (part.startsWith(word)) wordAt = x + plain.widthOfTextAtSize(word, SIZE) / 2;
        sheet.drawText(part, { x, y: BASELINE + (shift === '^' ? 5 : shift ? -3 : 0), size, font: plain });
        x += plain.widthOfTextAtSize(part, size);
      }
      const file = outFile('digits.pdf');
      writeFileSync(file, await pdf.save({ useObjectStreams: false }));
      const before = lineLetters(file);
      expect(before.filter(letter => letter.size === 'digit').length, 'the page has its digits').toBe((source.match(/[\^_]/gu) || []).length);

      await openEveryday(page, file);
      await mouseDblclick(page, await toScreen(page, wordAt, BASELINE + 4));
      await expect(page.locator('.oo-pdf-textbox textarea')).toBeFocused({ timeout: 15_000 });
      await expect.poll(() => page.evaluate(() => {
        const field = document.activeElement as HTMLTextAreaElement;
        return field.value.slice(field.selectionStart, field.selectionEnd).trim();
      })).toBe(word);
      await page.keyboard.type(typed, { delay: 30 });
      await page.waitForTimeout(500);
      await band(page, 'digits-typing');
      await page.keyboard.press('Control+Enter');
      await settle(page);
      await deselect(page);
      await band(page, 'digits-committed');

      const save = async (name: string) => {
        const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), name);
        const saved = outFile(`${name}.pdf`);
        writeFileSync(saved, bytes);
        return lineLetters(saved);
      };
      const check = (letters: Glyph[], label: string) => {
        expect(letters.map(letter => letter.text).join(''), label).toBe(result.replace('{}', typed));
        const gaps = digitGaps(before);
        digitGaps(letters).forEach((gap, index) => expect(Math.abs(gap - gaps[index]),
          `${label}: distance ${index} is ${gap.toFixed(2)} instead of ${gaps[index].toFixed(2)}`).toBeLessThan(0.3));
      };
      const committed = await save('digits-saved');
      check(committed, 'saved');

      // Letter by letter in the file, not by the names the editor gives the parts of a line it has touched.
      const same = (actual: Glyph[], expected: Glyph[], label: string) => {
        expect(actual.map(letter => letter.text).join(''), label).toBe(expected.map(letter => letter.text).join(''));
        actual.forEach((letter, index) => expect(Math.abs(letter.left - expected[index].left), `${label}: ${letter.text}`).toBeLessThan(0.05));
      };
      await page.keyboard.press('Control+z');
      await settle(page);
      same(await save('digits-undone'), before, 'one Undo takes everything back');
      await page.keyboard.press('Control+Shift+z');
      await settle(page);
      same(await save('digits-redone'), committed, 'Redo');
    });
  }
}
