import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { degrees, PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { shippedDefaults } from './support/editor';
import { mouseDblclick, openEveryday, outFile, PAGE_H, PAGE_W, selectedText, settle, surfaceBox, toScreen } from './support/everyday';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)) });

const line = 'Rückfrage an die Planung: Anschluss der Fenster im Erdgeschoss';
const positions = { Rückfrage: 82, Planung: 171, Erdgeschoss: 356 };
async function mark(page: Page, word: keyof typeof positions) {
  await mouseDblclick(page, await toScreen(page, positions[word], PAGE_H - 297));
  await expect.poll(() => selectedText(page)).toBe(word);
}

async function choose(page: Page, name: string) {
  const bar = page.locator('.oo-pdf-mini-toolbar:visible');
  await bar.getByRole('combobox', { name: 'Font', exact: true }).click({ timeout: 5000 });
  await page.getByRole('option', { name, exact: true }).first().click({ timeout: 5000 });
  await settle(page);
}

async function download(page: Page, name: string) {
  const file = outFile(name + '.pdf');
  const pending = page.waitForEvent('download');
  await page.keyboard.press('Control+s');
  await (await pending).saveAs(file);
  await settle(page);
  return file;
}
function popplerRuns(file: string) {
  const xml = execFileSync('pdftohtml', ['-xml', '-i', '-stdout', '-zoom', '1', '-noroundcoord', file], { encoding: 'utf8' });
  const families = new Map([...xml.matchAll(/<fontspec id="(\d+)"[^>]* family="([^"]+)"/g)]
    .map(m => [m[1], m[2].replace(/^[A-Z]{6}\+/, '')]));
  return [...xml.matchAll(/<text top="([\d.]+)" left="([\d.]+)"[^>]* font="(\d+)">(.*?)<\/text>/g)]
    .map(m => ({ y: Number(m[1]), x: Number(m[2]), text: m[4].replace(/<[^>]*>/g, ''), family: families.get(m[3]) }));
}

// Read the actual saved Writer line with Poppler, including the letters outside the mark.
async function saved(page: Page, name: string, rotation?: number) {
  const file = await download(page, name);
  let reading = file;
  if (rotation !== undefined) {
    const pdf = await PDFDocument.load(readFileSync(file));
    const first = pdf.getPage(0);
    expect(first.getRotation().angle).toBe(rotation);
    // Poppler reports the displayed coordinates. Read the line in the original coordinate system.
    if (rotation) {
      first.setRotation(degrees(0));
      reading = outFile(name + '-upright.pdf');
      writeFileSync(reading, await pdf.save());
    }
  }
  const runs = popplerRuns(reading).filter(run => Math.abs(run.y - 291) < 4);
  expect(runs.map(r => r.text).join('')).toBe(line);
  expect(runs[0].x).toBeCloseTo(65.3, 1);
  const fonts = runs.flatMap(r => Array.from(r.text, () => r.family));
  const check = (word: string, family: RegExp) => {
    const start = line.indexOf(word);
    expect(start).toBeGreaterThanOrEqual(0);
    for (const font of new Set(fonts.slice(start, start + word.length))) expect(font, word).toMatch(family);
  };
  return { file, check, runs };
}

for (const word of ['Rückfrage', 'Planung', 'Erdgeschoss'] as const) {
  test('font picker changes only the marked word ' + word + ' and one Undo restores the original', async ({ page }) => {
    await openEveryday(page, 'office-everyday');
    await mark(page, word);
    await choose(page, 'Times');
    await expect.poll(() => selectedText(page)).toBe(word);
    const changed = await saved(page, 'times-word');
    changed.check(word, /^LiberationSerif$/);
    for (const rest of line.split(word).filter(Boolean)) changed.check(rest, /^LiberationSans$/);
    await expect(page.getByRole('button', { name: 'Undo', exact: true }).first()).toBeEnabled();
    await page.keyboard.press('Control+z');
    await expect(page.getByRole('button', { name: 'Redo', exact: true }).first()).toBeEnabled();
    await settle(page);
    const original = await saved(page, 'undo');
    original.check(line, /^LiberationSans$/);
    expect(original.runs).toHaveLength(1);
  });
}

for (const rotation of [0, 90]) test(`reloading an unsaved word font, Undo and Redo on a ${rotation}° page`, async ({ page }) => {
  test.setTimeout(90_000);
  await openEveryday(page, 'office-everyday');
  if (rotation) {
    await page.getByRole('button', { name: 'Rotate page right', exact: true }).click();
    await expect.poll(async () => { const box = await surfaceBox(page); return box.width > box.height; }).toBe(true);
    await settle(page);
    const box = await surfaceBox(page);
    await mouseDblclick(page, { x: box.x + (PAGE_H - 297) * box.width / PAGE_H, y: box.y + positions.Planung * box.height / PAGE_W });
  } else {
    await mark(page, 'Planung');
  }
  await expect.poll(() => selectedText(page)).toBe('Planung');
  await choose(page, 'Times');
  await expect.poll(() => selectedText(page)).toBe('Planung');
  const undo = page.getByRole('button', { name: 'Undo', exact: true }).first();
  const redo = page.getByRole('button', { name: 'Redo', exact: true }).first();
  await expect(undo).toBeEnabled();
  await page.waitForTimeout(2_000); // Wait for the workspace write without invoking Save.
  page.once('dialog', dialog => dialog.accept());
  await page.reload();
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
  await settle(page);
  await expect(page.getByRole('alert', { name: 'Restored with differences' })).toHaveCount(0);
  await expect(undo).toBeEnabled();
  await page.keyboard.press('Control+z');
  await expect(redo).toBeEnabled();
  await settle(page);
  (await saved(page, 'undo-after-reload', rotation)).check(line, /^LiberationSans$/);
  await page.keyboard.press('Control+y');
  await expect(redo).toBeDisabled();
  await settle(page);
  const again = await saved(page, 'redo-after-reload', rotation);
  again.check('Planung', /^LiberationSerif$/);
  for (const rest of line.split('Planung')) again.check(rest, /^LiberationSans$/);
});

test('the restored mark gives Undo to the document until the first keystroke', async ({ page }) => {
  await openEveryday(page, 'office-everyday');
  await mark(page, 'Planung');
  await choose(page, 'Times');
  await expect.poll(() => selectedText(page)).toBe('Planung');
  await page.keyboard.press('Control+z');
  await expect(page.getByRole('button', { name: 'Redo', exact: true }).first()).toBeEnabled();
  await settle(page);
  (await saved(page, 'immediate-undo')).check(line, /^LiberationSans$/);
  await mark(page, 'Planung');
  await choose(page, 'Times');
  await expect.poll(() => selectedText(page)).toBe('Planung');
  const box = page.locator('.oo-pdf-textbox textarea');
  await page.keyboard.type('Test');
  await expect(box).toHaveValue(line.replace('Planung', 'Test'));
  await page.keyboard.press('Control+z');
  await expect(box).toHaveValue(line);
  (await saved(page, 'typing-undo')).check('Planung', /^LiberationSerif$/);
});

test('two successive word fonts survive reopening and picking Times again', async ({ page }) => {
  await openEveryday(page, 'office-everyday');
  await mark(page, 'Planung');
  await choose(page, 'Times');
  await expect.poll(() => selectedText(page)).toBe('Planung');
  await mark(page, 'Erdgeschoss');
  await choose(page, 'Courier');
  await expect.poll(() => selectedText(page)).toBe('Erdgeschoss');
  const both = await saved(page, 'two-words');
  both.check('Planung', /^LiberationSerif$/);
  both.check(': Anschluss der Fenster im ', /^LiberationSans$/);
  both.check('Erdgeschoss', /^LiberationMono$/);
  await openEveryday(page, both.file);
  await mark(page, 'Planung');
  await choose(page, 'Times');
  // A no-op leaves focus in the chooser and the range held by the editor.
  await expect.poll(() => page.locator('.oo-pdf-textbox textarea').evaluate((n: HTMLTextAreaElement) =>
    n.value.slice(n.selectionStart, n.selectionEnd))).toBe('Planung');
  expect((await saved(page, 'reopened')).runs).toEqual(both.runs);
  await mark(page, 'Erdgeschoss');
  await choose(page, 'Helvetica');
  const next = await saved(page, 'third-change');
  next.check('Erdgeschoss', /^LiberationSans$/);
  next.check('Planung', /^LiberationSerif$/);
  expectSameOrigins(both.file, next.file, ['Rückfrage an die Planung: Anschluss der Fenster im']);
});

test('a whole original line still gets a real standard font', async ({ page }) => {
  await openEveryday(page, 'office-everyday');
  await mark(page, 'Planung');
  await page.keyboard.press('Control+a');
  await expect.poll(() => selectedText(page)).toBe(line);
  await choose(page, 'Times');
  (await saved(page, 'whole')).check(line, /^Times$/);
});

// An original with two families, one Kern pair, extra character/word spacing and
// a neighbouring column. PDFium reads every untouched glyph origin back from the file.
function origins(file: string, word: string): number[][] {
  const result = execFileSync(process.execPath, ['test/helpers/inspect-native-text-characters.mjs', file, word], { encoding: 'utf8' });
  return JSON.parse(result).characters.map((letter: { origin: number[] }) => letter.origin);
}

function expectSameOrigins(original: string, file: string, words: string[]) {
  for (const word of words) {
    const before = origins(original, word), after = origins(file, word);
    expect(after).toHaveLength(before.length);
    after.forEach(([x, y], i) => {
      expect(x, word).toBeCloseTo(before[i][0], 2);
      expect(y, word).toBeCloseTo(before[i][1], 2);
    });
  }
}

test('changing a third word keeps the other two families and the next column in place', async ({ page }) => {
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([PAGE_W, PAGE_H]);
  const serif = await pdf.embedFont(StandardFonts.TimesRoman);
  const sans = await pdf.embedFont(StandardFonts.Helvetica);
  const widths = Array.from({ length: 95 }, (_, i) => Math.round(sans.widthOfTextAtSize(String.fromCharCode(i + 32), 1000)));
  const { context } = pdf;
  const source = context.register(context.obj({
    Type: 'Font', Subtype: 'TrueType', BaseFont: 'LiberationSans', Encoding: 'WinAnsiEncoding',
    FirstChar: 32, LastChar: 126, Widths: widths,
    FontDescriptor: context.register(context.obj({
      Type: 'FontDescriptor', FontName: 'LiberationSans', Flags: 32, FontBBox: [-500, -250, 1400, 1000],
      ItalicAngle: 0, Ascent: 905, Descent: -212, CapHeight: 688, StemV: 80,
      FontFile2: context.register(context.flateStream(readFileSync(new URL(
        '../../../../packages/pdf-editor/assets/fallback-fonts/latin/LiberationSans-Regular.ttf', import.meta.url)))),
    })),
  }));
  sheet.node.set(PDFName.of('Resources'), context.obj({ Font: { A: serif.ref, B: source } }));
  sheet.node.addContentStream(context.register(context.flateStream(
    'BT /A 16 Tf 60 540 Td (Erster) Tj /B 16 Tf 45 0 Td 0.6 Tc 3 Tw [(A) 55 (Viertel Planung)] TJ 0 Tc 0 Tw 320 0 Td (Spalte) Tj ET',
  )));
  const original = outFile('mixed-original.pdf');
  writeFileSync(original, await pdf.save());
  await openEveryday(page, original);
  await mouseDblclick(page, await toScreen(page, 193, 545));
  await expect.poll(() => selectedText(page)).toBe('Planung');
  await choose(page, 'Courier');
  await expect.poll(() => selectedText(page)).toBe('Planung');
  const file = await download(page, 'mixed-result');
  expectSameOrigins(original, file, ['Erster', 'AViertel', 'Spalte']);
  expect(popplerRuns(file).map(run => [run.text.trim(), run.family])).toEqual([
    ['Erster', 'Times'], ['AViertel', 'LiberationSans'], ['Planung', 'LiberationMono'], ['Spalte', 'LiberationSans'],
  ]);
});
