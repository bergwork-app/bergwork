// A line with a raised "th" in it stands in the file as several pieces ("between the 240", " ", "and 260"): the first change writes it as one object, and every
// further one was refused, "the page changed" (Word files, found by the random runs of 2026-12-25). Any change has to go on
// the result of the one before, at any speed, and each Undo takes one back. A second line with the same text stays as it is.
import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts, beginText, endText, setFontAndSize, setTextMatrix, showText } from 'pdf-lib';
import { gotoEditor, openPdf, recordToasts, shippedDefaults, waitIdle } from './support/editor';

const TEXT = 'folgt der 240 Ausgabe von 2019.';
test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), trace: 'off', video: 'off' });

/** The size of the raised letters; they are a text of their own and stay as they are. */
const RAISED = 10;
async function fixture(file: string) {
  const document = await PDFDocument.create();
  const page = document.addPage([612, 792]);
  const font = await document.embedFont(StandardFonts.TimesRoman);
  const key = page.node.newFontDictionary(font.name, font.ref);
  for (const y of [690, 560]) {
    let x = 72;
    for (const piece of ['folgt der 240', 'th', ' ', 'Ausgabe von 2019.']) {
      const size = piece === 'th' ? RAISED : 18;
      page.pushOperators(beginText(), setFontAndSize(key, size), setTextMatrix(1, 0, 0, 1, x, piece === 'th' ? y + 6 : y), showText(font.encodeText(piece)), endText());
      x += font.widthOfTextAtSize(piece, size);
    }
  }
  writeFileSync(file, await document.save({ useObjectStreams: false }));
}
const depth = (page: Page) => page.evaluate(() => Number(document.querySelector<HTMLElement>('.oo-pdf-shell')?.dataset.historyDepth));
const lineAt = (page: Page, nth: number) => page.locator('.oo-pdf-textbox[data-source-text]:not([data-source-text="th"]), .oo-pdf-object.type-text:not([data-source-text="th"])').filter({ visible: true }).nth(nth);
/** Every line of page 1 in the file without its raised letters: text, baseline, size, fonts, colours. */
function linesOf(file: string) {
  const xml = execFileSync('mutool', ['draw', '-F', 'stext', file, '1'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const rows = new Map<number, { size: number; font: string; text: string; from: number; to: number; colours: string[] }[]>();
  // The pieces of one baseline are one line, also when the raised letters over them make MuPDF start a new one.
  for (const [, font, size, chars] of xml.matchAll(/<font name="([^"]*)" size="([\d.]+)">(.*?)<\/font>/gsu)) {
    if (Math.round(Number(size)) === RAISED) continue;
    const y = Math.round(Number(/<char [^>]* y="([\d.]+)"/u.exec(chars)?.[1]));
    const quads = [...chars.matchAll(/ quad="([^"]*)"/gu)].map(([, quad]) => quad.split(' ').map(Number));
    rows.set(y, [...rows.get(y) || [], { size: Math.round(Number(size)), font, from: quads[0]?.[0], to: quads.at(-1)?.[2] ?? 0, text: [...chars.matchAll(/ c="([^"]*)"/gu)].map(m => m[1]).join(''),
      colours: [...chars.matchAll(/ color="([^"]*)"/gu)].map(m => m[1]) }]);
  }
  return [...rows].map(([y, parts]) => ({ y, // A gap between two pieces is a space; a frame opened again has a piece for each letter.
    text: parts.map((part, at) => (at && part.from - parts[at - 1].to > part.size * 0.15 ? ' ' : '') + part.text).join('').replace(/\s+/gu, ' ').trim(),
    size: [...new Set(parts.filter(part => part.text.trim()).map(part => part.size))].join(), fonts: [...new Set(parts.map(part => part.font))].join(','),
    colour: [...new Set(parts.flatMap(part => part.colours))].join(',') })).filter(line => line.text);
}
async function save(page: Page, name: string, idle = true) {
  if (idle) await waitIdle(page);
  const wait = page.waitForEvent('download', { timeout: 30_000 });
  await page.keyboard.press('Control+s');
  const file = test.info().outputPath(`${name}.pdf`);
  await (await wait).saveAs(file);
  return file;
}
async function open(page: Page, file: string) {
  // A download instead of the save dialog.
  await page.addInitScript(() => { Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined }); });
  await gotoEditor(page);
  await openPdf(page, file);
  const edit = page.getByRole('button', { name: 'Edit PDF', exact: true }).first();
  if (await edit.getAttribute('aria-pressed') !== 'true') await edit.click();
  await expect(lineAt(page, 1)).toBeVisible({ timeout: 30_000 });
}
const bar = (page: Page, label: string) => page.locator(`.oo-pdf-mini-toolbar button[aria-label*="${label}"]`).first();
type Step = 'smaller' | 'bold' | 'colour' | 'font' | 'type' | 'move' | 'delete';
const STEPS: Record<Step, (page: Page) => Promise<unknown>> = {
  smaller: page => bar(page, 'Decrease').click({ timeout: 8000 }),
  bold: page => bar(page, 'Bold').click({ timeout: 8000 }),
  colour: async page => { await bar(page, 'Text colour').click({ timeout: 8000 }); await page.locator('.oo-pdf-color-pop').getByRole('button').nth(3).click({ timeout: 8000 }); },
  font: async page => {
    await page.locator('.oo-pdf-mini-toolbar .oo-pdf-font-field [role="combobox"]').first().click({ timeout: 8000 });
    await page.locator('.oo-pdf-select-popover [role="option"]').filter({ hasText: /^Courier/u }).first().click({ timeout: 8000 });
  },
  type: async page => { const b = (await lineAt(page, 0).boundingBox())!; await page.mouse.dblclick(b.x + b.width * 0.8, b.y + b.height / 2); await page.waitForTimeout(250); await page.keyboard.press('End'); await page.keyboard.type(' neu'); await page.keyboard.press('Control+Enter'); },
  move: async page => { const b = (await lineAt(page, 0).boundingBox())!; const [x, y] = [b.x + b.width * 0.8, b.y + b.height / 2]; await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 20, y + 30, { steps: 6 }); await page.mouse.move(x + 30, y + 45, { steps: 6 }); await page.mouse.up(); },
  delete: page => page.keyboard.press('Delete'),
};
const CASES: { steps: Step[]; pause: number; reopen?: boolean }[] = [
  ...[60, 250, 700].map(pause => ({ steps: ['smaller', 'smaller', 'smaller', 'smaller'] as Step[], pause })),
  { steps: ['smaller', 'smaller'], pause: 10_000 },
  ...(['bold', 'colour', 'font', 'type', 'move', 'delete'] as Step[]).map(second => ({ steps: ['smaller', second] as Step[], pause: 250, reopen: second !== 'delete' })),
  ...(['bold', 'colour', 'font', 'type', 'move'] as Step[]).map(first => ({ steps: [first, 'smaller'] as Step[], pause: 250 })),
  { steps: ['type', 'bold', 'colour', 'move', 'smaller'], pause: 250, reopen: true },
];

for (const { steps, pause, reopen } of CASES) test(`${steps.join(', ')}, ${pause} ms apart: every step lands and Undo takes them back one by one`, async ({ page }) => {
  test.setTimeout(90_000);
  const file = test.info().outputPath('pieces.pdf');
  await fixture(file);
  const [, twin] = linesOf(file);
  const recorder = await recordToasts(page);
  await open(page, file);
  const box = (await lineAt(page, 0).boundingBox())!;
  await page.mouse.click(box.x + box.width * 0.8, box.y + box.height / 2);
  await expect(bar(page, 'Decrease')).toBeVisible();
  const reached: number[] = [];
  for (const step of steps) { await STEPS[step](page); await page.waitForTimeout(pause); reached.push(await depth(page)); }
  await waitIdle(page);
  const errors = () => recorder.toasts.filter(toast => toast.type === 'error' || toast.type === 'warning').map(toast => toast.text);
  expect(errors(), `after ${steps.join(', ')} (${reached})`).toEqual([]);
  // Clicks closer together than one change are one step.
  if (pause >= 250) await expect.poll(() => depth(page), { message: `steps that landed (${reached})` }).toBe(steps.length);
  const landed = await depth(page);
  const after = linesOf(await save(page, 'after'));
  const line = after.find(each => Math.abs(each.y - twin.y) > 5 && each.text.startsWith('folgt'));
  if (steps.includes('delete')) expect(line).toBeUndefined();
  else {
    expect(line!.size).toBe(String(18 - steps.filter(step => step === 'smaller').length));
    expect(line!.text).toBe(steps.includes('type') ? `${TEXT} neu` : TEXT);
    if (steps.includes('bold')) expect(line!.fonts).toMatch(/Bold/u);
    if (steps.includes('colour')) expect(line!.colour).not.toBe(twin.colour);
    if (steps.includes('font')) expect(line!.fonts).toMatch(/Cour|Mono/u);
    if (steps.includes('move')) expect(line!.y).toBeGreaterThan(linesOf(file)[0].y + 10);
  }
  expect(after.find(each => Math.abs(each.y - twin.y) <= 1), 'the line with the same text').toEqual(twin);
  if (reopen) {
    await open(page, test.info().outputPath('after.pdf'));
    const again = (await lineAt(page, 0).boundingBox())!;
    await page.mouse.click(again.x + again.width * 0.8, again.y + again.height / 2);
    await expect(bar(page, 'Decrease')).toBeVisible();
    for (let time = 0; time < 2; time += 1) { await STEPS.smaller(page); await page.waitForTimeout(250); }
    await waitIdle(page);
    expect(errors(), 'after opening the saved file').toEqual([]);
    await expect.poll(() => depth(page)).toBe(2);
    // The steps after opening go on from the size the file has.
    const later = linesOf(await save(page, 'later')).find(each => Math.abs(each.y - twin.y) > 5 && each.text.startsWith('folgt'));
    expect(later!.size).toBe(String(Number(line!.size) - 2));
    expect(later!.text).toBe(line!.text);
    return;
  }
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  for (let left = landed - 1; left >= 0; left -= 1) { await page.keyboard.press('Control+z'); await expect.poll(() => depth(page), { timeout: 15_000 }).toBe(left); }
  for (let again = 1; again <= landed; again += 1) { await page.keyboard.press('Control+y'); await expect.poll(() => depth(page), { timeout: 15_000 }).toBe(again); }
  for (let left = landed - 1; left >= 0; left -= 1) { await page.keyboard.press('Control+z'); await expect.poll(() => depth(page), { timeout: 15_000 }).toBe(left); }
  await waitIdle(page);
  expect(errors(), 'after Undo and Redo').toEqual([]);
  const box2 = (await lineAt(page, 0).boundingBox())!;
  await page.mouse.click(box2.x + box2.width * 0.8, box2.y + box2.height / 2);
  await STEPS.smaller(page);
  await expect.poll(() => depth(page), { message: 'a new step after all Undos' }).toBe(1);
  expect(errors()).toEqual([]);
});

// The bar's list of texts is the one of the page in view. A word at the top of the next page, two quick styles, a click beside it: its
// row was gone and the second style was dropped ("The text was deselected or read again from the PDF meanwhile").
for (const then of ['a click beside it', 'Save at once']) test(`two quick styles on a word at the top of page 2 while page 1 is the page in view both land: ${then}`, async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  const file = test.info().outputPath('two-pages.pdf');
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.TimesRoman);
  document.addPage([612, 792]).drawText('Seite eins', { x: 72, y: 700, size: 18, font });
  document.addPage([612, 792]).drawText('Hier begegnen sich alle.', { x: 72, y: 740, size: 18, font });
  writeFileSync(file, await document.save({ useObjectStreams: false }));
  const recorder = await recordToasts(page);
  await page.addInitScript(() => { Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined }); });
  await gotoEditor(page);
  await openPdf(page, file);
  const edit = page.getByRole('button', { name: 'Edit PDF', exact: true }).first();
  if (await edit.getAttribute('aria-pressed') !== 'true') await edit.click();
  const sheet = page.locator('.oo-pdf-sheet').nth(1);
  // Only the top of page 2 comes into view.
  const top = (await sheet.boundingBox())!.y;
  await page.mouse.move(700, 500);
  if (top > 750) await page.mouse.wheel(0, top - 750);
  const line = sheet.locator('.oo-pdf-textbox[data-source-text*="begegnen"]').first();
  await expect(line).toBeVisible({ timeout: 30_000 });
  await waitIdle(page);
  const box = (await line.boundingBox())!;
  await page.mouse.dblclick(box.x + box.width * 0.35, box.y + box.height / 2);
  await expect.poll(() => page.evaluate(() => window.document.activeElement?.tagName)).toBe('TEXTAREA');
  await page.keyboard.press('Control+i');
  await page.keyboard.press('Control+b');
  await page.mouse.click(box.x + box.width + 120, box.y + 60);
  if (then === 'a click beside it') await waitIdle(page);
  const saved = await save(page, 'styled', then === 'a click beside it');
  await expect.poll(() => depth(page)).toBe(2);
  expect(recorder.toasts.filter(toast => toast.type === 'error' || toast.type === 'warning').map(toast => toast.text)).toEqual([]);
  const xml = execFileSync('mutool', ['draw', '-F', 'stext', saved, '2'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const styled = [...xml.matchAll(/<font name="([^"]*)"[^>]*>(.*?)<\/font>/gsu)].filter(([, name]) => /Bold/u.test(name) && /Italic|Oblique/u.test(name))
    .map(([, , chars]) => [...chars.matchAll(/ c="([^"]*)"/gu)].map(m => m[1]).join('')).join('').trim();
  expect(styled).toBe('begegnen');
});
