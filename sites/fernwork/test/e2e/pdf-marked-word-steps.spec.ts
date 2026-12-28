// Styles on a marked word that were refused or did nothing (random runs of 2026-12-25): a line that ends with a space, a key
// pressed while the bar is empty (right after an Undo), two keys in a row, a second size step, a turned page.
import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts, beginText, degrees, endText, setFontAndSize, setTextMatrix, showText } from 'pdf-lib';
import { selectPdfTool } from './util';
import { gotoEditor, openPdf, recordToasts, shippedDefaults, waitIdle } from './support/editor';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), trace: 'off', video: 'off' });

type Piece = { text: string; x: number; y: number; size?: number };
async function fixture(file: string, pieces: Piece[], { turned = false, embedded = false } = {}) {
  const document = await PDFDocument.create();
  const page = document.addPage([612, 792]);
  if (turned) page.setRotation(degrees(90));
  const font = await document.embedFont(StandardFonts.TimesRoman);
  const { context } = document;
  // As Word writes it: the font program in the file.
  const own = () => context.register(context.obj({ Type: 'Font', Subtype: 'TrueType', BaseFont: 'TimesNewRoman', Encoding: 'WinAnsiEncoding', FirstChar: 32, LastChar: 126,
    Widths: Array.from({ length: 95 }, (_, index) => Math.round(font.widthOfTextAtSize(String.fromCharCode(32 + index), 1000))),
    FontDescriptor: context.register(context.obj({ Type: 'FontDescriptor', FontName: 'TimesNewRoman', Flags: 34, FontBBox: [-200, -220, 1000, 900], ItalicAngle: 0, Ascent: 891, Descent: -216, CapHeight: 662, StemV: 80,
      FontFile2: context.register(context.flateStream(readFileSync(new URL('../../../../packages/pdf-editor/assets/fallback-fonts/latin/LiberationSerif-Regular.ttf', import.meta.url)))) })) }));
  const key = page.node.newFontDictionary(font.name, embedded ? own() : font.ref);
  for (const { text, x, y, size = 18 } of pieces) {
    page.pushOperators(beginText(), setFontAndSize(key, size), setTextMatrix(1, 0, 0, 1, x, y), showText(font.encodeText(text)), endText());
  }
  writeFileSync(file, await document.save({ useObjectStreams: false }));
}
type Letter = { text: string; size: number; font: string; y: number };
/** The letters of page 1 in the file, spaces left out. A text frame has an object for each letter. */
function lettersOf(file: string): Letter[] {
  const xml = execFileSync('mutool', ['draw', '-F', 'stext', file, '1'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  return [...xml.matchAll(/<font name="([^"]*)" size="([\d.]+)">(.*?)<\/font>/gsu)].flatMap(([, font, size, chars]) => [...chars.matchAll(/<char [^>]*>/gu)].map(([char]) => ({
    font, size: Math.round(Number(size)), y: Math.round(Number(/ y="([\d.]+)"/u.exec(char)?.[1])), text: / c="([^"]*)"/u.exec(char)?.[1] ?? '' }))).filter(letter => letter.text.trim());
}
/** A word of the file: its fonts, sizes and baselines, each once. */
function wordOf(letters: Letter[], word: string) {
  const at = letters.map(letter => letter.text).join('').indexOf(word);
  const own = at < 0 ? [] : letters.slice(at, at + word.length);
  const once = (values: (string | number)[]) => [...new Set(values)].join('|'); // "TimesNewRoman,Bold" is one name
  return { fonts: once(own.map(letter => letter.font)), size: once(own.map(letter => letter.size)), y: once(own.map(letter => letter.y)) };
}
async function open(page: Page, file: string) {
  await page.addInitScript(() => { Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined }); });
  await gotoEditor(page);
  await openPdf(page, file);
  const edit = page.getByRole('button', { name: 'Edit PDF', exact: true }).first();
  if (await edit.getAttribute('aria-pressed') !== 'true') await edit.click();
  await expect(line(page, '')).toBeVisible({ timeout: 30_000 });
}
const line = (page: Page, text: string) => page.locator(`.oo-pdf-textbox[data-source-text${text && `*="${text}"`}], .oo-pdf-object.type-text[data-source-text${text && `*="${text}"`}]`).filter({ visible: true }).first();
const bar = (page: Page, label: string) => page.locator(`.oo-pdf-mini-toolbar button[aria-label="${label}"]`).first();
const smaller = (page: Page) => page.locator('.oo-pdf-mini-toolbar button[aria-label*="Decrease"]').first();
const depth = (page: Page) => page.evaluate(() => Number(document.querySelector<HTMLElement>('.oo-pdf-shell')?.dataset.historyDepth));
type Box = { x: number; y: number; width: number; height: number };
/** Marks the word at this part of the line's box, as a double click does. Changed once, the line is another object in the same place. */
async function mark(page: Page, box: Box, word: string, at: { x: number; y?: number }) {
  await page.mouse.dblclick(box.x + box.width * at.x, box.y + box.height * (at.y ?? 0.5), { delay: 25 });
  await expect.poll(() => page.evaluate(() => {
    const field = document.activeElement as HTMLTextAreaElement | null;
    return field?.tagName === 'TEXTAREA' ? field.value.slice(field.selectionStart, field.selectionEnd).trim() : null;
  })).toBe(word);
  // The bar of the line becomes the bar of the marked word now; nobody reaches a button in that moment.
  await page.waitForTimeout(350);
}
async function save(page: Page) {
  await waitIdle(page);
  const wait = page.waitForEvent('download', { timeout: 30_000 });
  await page.keyboard.press('Control+s');
  const file = test.info().outputPath('after.pdf');
  await (await wait).saveAs(file);
  return lettersOf(file);
}
/** Nothing was refused: these notes all start with "Bold was not applied", "The panel was closed" and the like. */
const refused = (toasts: { type: string; text: string }[]) => toasts.map(toast => toast.text).filter(text => /not applied|not in it|meanwhile|as a whole|try again/u.test(text));

for (const embedded of [true, false]) test(`a word at the end of a line that ends with a space, in ${embedded ? 'a font of the file' : 'a standard font'}: Bold on and off again`, async ({ page }) => {
  const file = test.info().outputPath('space.pdf');
  // The space is read as part of the text only with another one in the same line.
  await fixture(file, [{ text: 'da ', x: 72, y: 690 }, { text: 'die Anerkennung', x: 140, y: 690 }, { text: 'Eine andere Zeile', x: 72, y: 560 }], { embedded });
  const recorder = await recordToasts(page);
  await open(page, file);
  const box = (await line(page, 'da').boundingBox())!;
  await mark(page, box, 'da', { x: 0.3 });
  for (let time = 0; time < 2; time += 1) { await bar(page, 'Bold').click(); await page.waitForTimeout(900); }
  expect(refused(recorder.toasts), 'after Bold on and off').toEqual([]);
  await expect.poll(() => depth(page)).toBe(2);
  expect(wordOf(await save(page), 'da').fonts).not.toMatch(/Bold/u);
  // Marked again after two steps, a line in a standard font takes none (third-style-on-a-word-marked-again.md).
  if (!embedded) return;
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await mark(page, box, 'da', { x: 0.3 });
  await bar(page, 'Bold').click();
  await expect.poll(() => depth(page)).toBe(3);
  expect(wordOf(await save(page), 'da').fonts).toMatch(/^[^|]*Bold[^|]*$/u);
  expect(refused(recorder.toasts)).toEqual([]);
});

// govdocs1 464166: the line begins with a space in the file, the field shows it without. Bold went to " paramete", the mark was gone.
for (const embedded of [true, false]) test(`a word of a line that begins with a space, in ${embedded ? 'a font of the file' : 'a standard font'}: Ctrl+B and Ctrl+I take the whole word, it stays marked, typing replaces it`, async ({ page }) => {
  const file = test.info().outputPath('leading.pdf');
  await fixture(file, [{ text: ' Hier steht parameter in der Zeile', x: 72, y: 690 }, { text: 'Eine andere Zeile', x: 72, y: 560 }], { embedded });
  const recorder = await recordToasts(page);
  await open(page, file);
  const marked = () => page.evaluate(() => { const field = document.activeElement as HTMLTextAreaElement | null; return field?.tagName === 'TEXTAREA' ? field.value.slice(field.selectionStart, field.selectionEnd) : null; });
  await mark(page, (await line(page, 'Hier').boundingBox())!, 'parameter', { x: 0.45 });
  for (const [step, key] of ['Control+b', 'Control+i'].entries()) {
    await page.keyboard.press(key);
    await expect.poll(() => depth(page)).toBe(step + 1);
    await expect.poll(marked, `still marked after ${key}`).toBe('parameter');
  }
  const letters = await save(page);
  const fonts = Object.fromEntries(['steht', 'parameter', 'in'].map(word => [word, wordOf(letters, word === 'in' ? 'inder' : word).fonts]));
  expect(fonts.parameter, JSON.stringify(fonts)).toMatch(/^[^|]*Bold.?(Ital|Obl)[^|]*$/u);
  expect(fonts.steht + fonts.in, JSON.stringify(fonts)).not.toMatch(/Bold|Ital|Obl/u);
  if (await marked() === null) await mark(page, (await line(page, 'Hier').boundingBox())!, 'parameter', { x: 0.45 });
  await page.keyboard.type('Wert', { delay: 40 });
  await page.keyboard.press('Escape');
  await waitIdle(page);
  expect((await save(page)).map(letter => letter.text).join('')).toContain('HierstehtWertinderZeile');
  expect(refused(recorder.toasts)).toEqual([]);
});

for (const pause of [0, 40, 120, 300]) test(`Italic and Bold on a marked word right after three Undos, ${pause} ms apart`, async ({ page }) => {
  test.setTimeout(90_000);
  const file = test.info().outputPath('undo.pdf');
  await fixture(file, [{ text: 'Nummer des Kunden', x: 72, y: 690 }, { text: 'Eine andere Zeile', x: 72, y: 560 }]);
  const recorder = await recordToasts(page);
  await open(page, file);
  const other = (await line(page, 'andere').boundingBox())!;
  await page.mouse.click(other.x + 20, other.y + other.height / 2);
  for (let time = 1; time <= 3; time += 1) { await smaller(page).click(); await expect.poll(() => depth(page)).toBe(time); await page.waitForTimeout(400); }
  await waitIdle(page);
  // Slow enough that the page is still being read again when the keys come.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  const box = (await line(page, 'Nummer').boundingBox())!;
  for (let time = 0; time < 3; time += 1) await page.keyboard.press('Control+z');
  // A double click while the page is still being read can open nothing (on main, too): a person clicks again.
  await expect(async () => {
    await page.mouse.dblclick(box.x + box.width * 0.2, box.y + box.height / 2, { delay: 25 });
    await expect.poll(() => page.evaluate(() => { const field = document.activeElement as HTMLTextAreaElement | null; return field?.tagName === 'TEXTAREA' ? field.selectionEnd - field.selectionStart : 0; }), { intervals: [10], timeout: 1500 }).toBeGreaterThan(5);
  }).toPass({ timeout: 15_000 });
  await page.keyboard.press('Control+i');
  await page.waitForTimeout(pause);
  await page.keyboard.press('Control+b');
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  await expect.poll(() => depth(page), { timeout: 20_000 }).toBe(2);
  const letters = await save(page);
  expect(wordOf(letters, 'Nummer').fonts).toMatch(/^[^|]*Bold.?(Ital|Obl)[^|]*$/u); // MuPDF cuts long names
  expect(wordOf(letters, 'Kunden').fonts).not.toMatch(/Bold|Ital|Obl/u);
  expect(wordOf(letters, 'andere').size).toBe('18');
  expect(refused(recorder.toasts)).toEqual([]);
});

test('Underline and Italic, pressed at once in a new text box with nothing marked: neither is refused', async ({ page }) => {
  const file = test.info().outputPath('box.pdf');
  await fixture(file, [{ text: 'Eine Zeile', x: 72, y: 690 }]);
  const recorder = await recordToasts(page);
  await open(page, file);
  const sheet = (await page.locator('.oo-pdf-sheet').first().boundingBox())!;
  const spot = { x: sheet.x + sheet.width * 0.4, y: sheet.y + sheet.height * 0.45 };
  await selectPdfTool(page, 'Text');
  await page.mouse.click(spot.x, spot.y);
  await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).toBe('TEXTAREA');
  await page.keyboard.type('Fertig.', { delay: 8 });
  const field = (await page.evaluate(() => { const box = document.activeElement!.getBoundingClientRect(); return { x: box.x, y: box.y, height: box.height }; }));
  await page.mouse.click(spot.x + 120, spot.y + 120);
  await selectPdfTool(page, 'Select');
  await page.mouse.dblclick(field.x + 12, field.y + field.height / 2, { delay: 25 });
  await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).toBe('TEXTAREA');
  await page.keyboard.press('End');
  await page.keyboard.press('Control+u');
  await page.keyboard.press('Control+i');
  // The second waits for the first (its button is off meanwhile), as long as the box stays selected.
  await page.waitForTimeout(1500);
  await page.mouse.click(spot.x + 120, spot.y + 120);
  const { fonts } = wordOf(await save(page), 'Fertig.');
  expect(refused(recorder.toasts)).toEqual([]);
  expect(fonts).toMatch(/^[^|]*(Ital|Obl)[^|]*$/u);
});

for (const how of ['keys', 'bar'] as const) test(`a marked word of a new text box takes Bold and Italic from the ${how}, the other word stays`, async ({ page }) => {
  const file = test.info().outputPath('box.pdf');
  await fixture(file, [{ text: 'Eine Zeile', x: 72, y: 690 }]);
  const recorder = await recordToasts(page);
  await open(page, file);
  const sheet = (await page.locator('.oo-pdf-sheet').first().boundingBox())!;
  const spot = { x: sheet.x + sheet.width * 0.4, y: sheet.y + sheet.height * 0.45 };
  await selectPdfTool(page, 'Text');
  await page.mouse.click(spot.x, spot.y);
  await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).toBe('TEXTAREA');
  await page.keyboard.type('Fertig heute', { delay: 8 });
  const field = await page.evaluate(() => { const box = document.activeElement!.getBoundingClientRect(); return { x: box.x, y: box.y, width: box.width, height: box.height }; });
  await page.mouse.click(spot.x + 120, spot.y + 120);
  await waitIdle(page);
  await selectPdfTool(page, 'Select');
  await page.mouse.dblclick(field.x + 12, field.y + field.height / 2, { delay: 25 });
  await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).toBe('TEXTAREA');
  await page.waitForTimeout(350);
  await mark(page, field, 'Fertig', { x: 12 / field.width });
  if (how === 'keys') { await page.keyboard.press('Control+b'); await page.waitForTimeout(40); await page.keyboard.press('Control+i'); }
  else for (const label of ['Bold', 'Italic']) { await bar(page, label).click(); await page.waitForTimeout(700); }
  await page.waitForTimeout(1500);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  const letters = await save(page);
  expect(refused(recorder.toasts)).toEqual([]);
  expect(wordOf(letters, 'Fertig').fonts).toMatch(/^[^|]*Bold.?(Ital|Obl)[^|]*$/u);
  expect(wordOf(letters, 'heute').fonts).toMatch(/^[^|]+$/u);
  expect(wordOf(letters, 'heute').fonts).not.toMatch(/Bold|Ital|Obl/u);
});

for (const turned of [false, true]) test(`a smaller, then a larger word in a table${turned ? ' on a turned page' : ''}: both steps land and the line stays where it is`, async ({ page }) => {
  const file = test.info().outputPath('table.pdf');
  const pieces = ['Pos', 'Art-Nr', 'Menge'].flatMap((text, column) => [{ text, x: 72 + column * 110, y: 690, size: 12 }, { text: ['1', '4711-A', '20'][column], x: 72 + column * 110, y: 674, size: 12 }]);
  await fixture(file, [...pieces, { text: '-Kunde', x: 214.65, y: 690, size: 12 }], { turned });
  const before = lettersOf(file);
  const recorder = await recordToasts(page);
  await open(page, file);
  await mark(page, (await line(page, 'Art').boundingBox())!, 'Art', turned ? { x: 0.5, y: 0.08 } : { x: 0.08 });
  for (const label of ['Decrease', 'Increase']) { await page.locator(`.oo-pdf-mini-toolbar [aria-label*="${label}"]`).first().click(); await page.waitForTimeout(400); }
  await page.keyboard.press('Escape');
  await expect.poll(() => depth(page), { timeout: 15_000 }).toBe(2);
  const after = await save(page);
  for (const word of ['Art-Nr', '-Kunde', '4711-A']) { const { size, y } = wordOf(after, word); expect({ word, size }).toEqual({ word, size: '12' }); expect(Math.abs(parseInt(y, 10) - parseInt(wordOf(before, word).y, 10)), word).toBeLessThanOrEqual(1); }
  // Written anew, the line comes at another place among the objects.
  const all = (letters: Letter[]) => letters.map(letter => letter.text).sort().join('');
  expect(all(after)).toBe(all(before));
  expect(refused(recorder.toasts)).toEqual([]);
});

for (const style of ['Bold', 'Italic', 'Underline', 'size', 'color', 'font']) test('first edit: a marked word takes ' + style, async ({ page }, info) => {
  if (style === 'Italic') await page.addInitScript(() => localStorage.setItem('oo-theme', 'dark'));
  const file = info.outputPath('draft.pdf');
  await fixture(file, [{ text: 'Eine Zeile', x: 72, y: 690 }]);
  const recorder = await recordToasts(page);
  await open(page, file);
  const sheet = (await page.locator('.oo-pdf-sheet').first().boundingBox())!;
  await selectPdfTool(page, 'Text');
  await page.mouse.click(sheet.x + sheet.width * 0.4, sheet.y + sheet.height * 0.45);
  const area = page.locator('textarea[placeholder="Type text"]');
  await expect(area).toBeFocused();
  await page.screenshot({ path: info.outputPath('empty.png') });
  expect.soft(await area.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  await page.keyboard.type('Abgabe heute');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Schalter 3');
  const box = (await area.boundingBox())!;
  await mark(page, box, 'Abgabe', { x: 14 / box.width, y: 0.25 });
  const toolbar = page.locator('.oo-pdf-mini-toolbar:visible');
  if (style === 'font') {
    await toolbar.getByRole('combobox', { name: 'Font', exact: true }).click({ timeout: 5000 });
    await page.getByRole('option', { name: 'Times', exact: true }).first().click({ timeout: 5000 });
  } else if (style === 'color') {
    const color = toolbar.getByLabel('Rich text color');
    await color.fill('#bb2222', { timeout: 5000 });
    await color.dispatchEvent('change');
  } else if (style === 'size') {
    const size = toolbar.getByLabel('Rich text size');
    await size.fill('20', { timeout: 5000 });
    await size.press('Enter');
  } else {
    await page.keyboard.press('Control+' + style[0].toLowerCase());
  }
  await expect.poll(() => depth(page), { timeout: 10_000 }).toBe(2);
  await expect(page.locator('.oo-pdf-object textarea')).toBeFocused();
  await expect.poll(() => page.evaluate(() => {
    const field = document.activeElement as HTMLTextAreaElement;
    return field.value?.slice(field.selectionStart, field.selectionEnd).trim();
  })).toBe('Abgabe');
  if (style === 'Underline') await expect(bar(page, style)).toHaveAttribute('aria-pressed', 'true');
  await page.screenshot({ path: info.outputPath('marked.png') });
  expect(refused(recorder.toasts)).toEqual([]);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  const letters = await save(page);
  const first = wordOf(letters, 'Abgabe');
  if (style === 'Bold') expect(first.fonts).toMatch(/Bold/u);
  if (style === 'Italic') expect(first.fonts).toMatch(/Ital|Obl/u);
  if (style === 'font') expect(first.fonts).toMatch(/Times/u);
  if (style === 'size') expect(first.size).toBe('20');
  if (style === 'color') {
    const xml = execFileSync('mutool', ['draw', '-F', 'stext', info.outputPath('after.pdf'), '1'], { encoding: 'utf8' });
    expect(xml.match(/color="#bb2222"/gi)?.length).toBe(6);
  }
  for (const word of ['heute', 'Schalter']) {
    expect(wordOf(letters, word).fonts).not.toMatch(/Bold|Ital|Obl|Times/u);
    expect(wordOf(letters, word).size).toBe('18');
  }
});

test('first edit: the full prompt fits at 390 px in the dark theme', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.addInitScript(() => localStorage.setItem('oo-theme', 'dark'));
  const file = info.outputPath('draft.pdf');
  await fixture(file, [{ text: 'Eine Zeile', x: 72, y: 690 }]);
  await gotoEditor(page);
  await openPdf(page, file);
  const sheet = (await page.locator('.oo-pdf-sheet').first().boundingBox())!;
  await selectPdfTool(page, 'Text');
  await page.mouse.click(sheet.x + sheet.width * 0.4, sheet.y + sheet.height * 0.45);
  const area = page.locator('textarea[placeholder="Type text"]');
  await expect(area).toBeFocused();
  await page.screenshot({ path: info.outputPath('phone.png') });
  expect(await area.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
});
