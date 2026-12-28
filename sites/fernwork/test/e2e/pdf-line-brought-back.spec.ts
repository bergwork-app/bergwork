// A line deleted, brought back, deleted by Redo and brought back once more was still "deleted" for the next change: what was typed
// into it was on no screen and in no file (text measurement of 2026-12-26). Every next step, on the page and in the saved file.
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { mupdfGlyphs } from '../support/text-edit-measure.mjs';
import { clickBar, deselect, dragObject, emptySpot, find, mouseClick, mouseDblclick, nativeObjects, openEveryday, PAGE_H, PAGE_W, pointOn } from './support/everyday';
import { recordToasts, shippedDefaults } from './support/editor';
import { settle } from './support/text-over-shape';

// With the bar at the text, which the tests switch off and every user has.
test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)) });

const LINES = ['Oben bleibt stehen', 'Erste Zeile hier', 'Mehrere Teile hier', 'Unten bleibt stehen'];
async function fixture(info: TestInfo) {
  const pdf = await PDFDocument.create(), page = pdf.addPage([PAGE_W, PAGE_H]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  page.drawText(LINES[0], { x: 60, y: 420, size: 16, font });
  page.drawText(LINES[1], { x: 60, y: 360, size: 16, font });
  // One line of three text objects.
  let x = 60;
  for (const text of ['Mehrere ', 'Teile ', 'hier']) { page.drawText(text, { x, y: 300, size: 16, font }); x += font.widthOfTextAtSize(text, 16); }
  page.drawText(LINES[3], { x: 60, y: 200, size: 16, font });
  const file = info.outputPath('zeilen.pdf');
  writeFileSync(file, await pdf.save({ useObjectStreams: false }));
  return file;
}

type Row = { text: string; width: number; x: number; y: number; size: number; color: string; fonts: string };
/** The rows of the saved file, spaces left out, top to bottom, as MuPDF reads them. */
async function savedRows(page: Page): Promise<Row[]> {
  await settle(page);
  const wait = page.waitForEvent('download', { timeout: 30_000 });
  await page.getByRole('button', { name: 'Save PDF', exact: true }).first().click();
  const file = test.info().outputPath(`saved-${Date.now()}.pdf`);
  await (await wait).saveAs(file);
  const rows = new Map<number, any[]>();
  for (const glyph of (await mupdfGlyphs(file, 1)) as any[]) if (glyph.visible && glyph.text.trim()) { const y = Math.round(glyph.y); const key = [y, y - 1, y + 1].find(value => rows.has(value)) ?? y; rows.set(key, [...(rows.get(key) || []), glyph]); }
  return [...rows].sort(([a], [b]) => a - b).map(([y, glyphs]) => { const own = glyphs.sort((a, b) => a.x - b.x);
    return { text: own.map(glyph => glyph.text).join(''), width: own.at(-1).x - own[0].x, x: Math.round(own[0].x), y, size: Math.round(own[0].size * 10) / 10, color: own[0].color, fonts: [...new Set(own.map(glyph => glyph.font))].join('|') }; });
}
const plain = (text: string) => text.replace(/\s/gu, '');
/** The lines the editor shows, top to bottom, spaces left out. */
const onPage = async (page: Page) => (await page.locator('.oo-pdf-textbox').filter({ visible: true }).evaluateAll(nodes => nodes.map(node => ({ top: node.getBoundingClientRect().top, text: (node as HTMLElement).dataset.currentText || '' }))))
  .filter(line => line.text.trim()).sort((a, b) => a.top - b.top).map(line => plain(line.text));
const undo = async (page: Page, keys: string) => { for (const key of keys) { await page.keyboard.press(key === 'z' ? 'ControlOrMeta+z' : 'ControlOrMeta+Shift+z'); await settle(page); } };
// Undo leaves the line selected, and a click on a selected line opens its text.
const select = async (page: Page, start: string) => { await deselect(page); await mouseClick(page, await pointOn(page, find(await nativeObjects(page), start), 0.4), { wait: 500 }); };
async function remove(page: Page, start: string) { await select(page, start); await page.keyboard.press('Delete'); await settle(page); }
async function write(page: Page, start: string, text: string) {
  await mouseDblclick(page, await pointOn(page, find(await nativeObjects(page), start), 0.4), { wait: 0 });
  await expect(page.locator('.oo-pdf-textbox textarea')).toBeFocused();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('Backspace');
  await page.waitForTimeout(600); // PDFium draws the empty line
  await page.keyboard.type(text);
  await mouseClick(page, await emptySpot(page), { wait: 0 });
  await settle(page);
}
/** Page and file hold these rows, and nothing was refused. */
async function holds(page: Page, wanted: string[], toasts: { type: string; text: string }[]) {
  expect(await onPage(page), 'on the page').toEqual(wanted.map(plain));
  const rows = await savedRows(page);
  expect(rows.map(row => row.text), 'in the file').toEqual(wanted.map(plain));
  expect(toasts.filter(toast => toast.type === 'error').map(toast => toast.text)).toEqual([]);
  return rows;
}
const instead = (line: string, text: string) => LINES.map(own => (own === line ? text : own));

const NEXT: Record<string, (page: Page, line: string, before: Row, toasts: any[]) => Promise<void>> = {
  written: async (page, line, _before, toasts) => {
    await write(page, line.split(' ')[0], 'Neuer Text');
    await holds(page, instead(line, 'Neuer Text'), toasts);
    await undo(page, 'z');
    await holds(page, LINES, toasts);
  },
  moved: async (page, line, before, toasts) => {
    await dragObject(page, find(await nativeObjects(page), line.split(' ')[0]), 150, 0, 0.4);
    const row = (await holds(page, LINES, toasts)).find(item => item.text === plain(line))!;
    expect(row.x - before.x).toBeGreaterThan(120);
    expect(Math.abs(row.width - before.width), 'its pieces stay together').toBeLessThan(0.5);
  },
  coloured: async (page, line, before, toasts) => {
    await select(page, line.split(' ')[0]);
    expect(await clickBar(page, 'Text colour', { wait: 200 })).toBe(true);
    await page.locator('.oo-pdf-color-pop button[aria-label="Red"]').first().click();
    const row = (await holds(page, LINES, toasts)).find(item => item.text === plain(line))!;
    expect(row.color).not.toBe(before.color);
  },
  'made smaller': async (page, line, before, toasts) => {
    await select(page, line.split(' ')[0]);
    await page.locator('.oo-pdf-mini-toolbar button[aria-label*="Decrease"]').first().click();
    const row = (await holds(page, LINES, toasts)).find(item => item.text === plain(line))!;
    expect(row.size).toBeLessThan(before.size);
  },
  'made bold': async (page, line, _before, toasts) => {
    await select(page, line.split(' ')[0]);
    expect(await clickBar(page, 'Bold')).toBe(true);
    const row = (await holds(page, LINES, toasts)).find(item => item.text === plain(line))!;
    expect(row.fonts).toMatch(/Bold/u);
  },
  'deleted again at once': async (page, line, _before, toasts) => {
    await page.keyboard.press('Delete'); // Undo leaves it selected
    await settle(page);
    await holds(page, LINES.filter(own => own !== line), toasts);
    await undo(page, 'z');
    await holds(page, LINES, toasts);
  },
  'deleted again': async (page, line, _before, toasts) => {
    await remove(page, line.split(' ')[0]);
    await holds(page, LINES.filter(own => own !== line), toasts);
    await undo(page, 'z');
    await holds(page, LINES, toasts);
  },
};
for (const [kind, line] of [['a line', LINES[1]], ['a line of several pieces', LINES[2]]] as const) for (const [name, next] of Object.entries(NEXT)) {
  const critical = kind === 'a line' && name === 'written';
  test(`${kind} deleted, Undo, Redo, Undo, then ${name}`, critical ? { tag: '@critical' } : {}, async ({ page }, info) => {
    test.setTimeout(90_000);
    const { toasts } = await recordToasts(page);
    await openEveryday(page, await fixture(info));
    const before = (await savedRows(page)).find(row => row.text === plain(line))!;
    await remove(page, line.split(' ')[0]);
    await undo(page, 'zyz');
    await next(page, line, before, toasts);
  });
}

test('two lines deleted, both brought back, both written anew', async ({ page }, info) => {
  test.setTimeout(90_000);
  const { toasts } = await recordToasts(page);
  await openEveryday(page, await fixture(info));
  await remove(page, 'Erste');
  await remove(page, 'Mehrere');
  await undo(page, 'zzyyzz');
  await deselect(page); // the bar of the one lies over the other
  await write(page, 'Erste', 'Neu eins');
  await write(page, 'Mehrere', 'Neu zwei');
  await holds(page, [LINES[0], 'Neu eins', 'Neu zwei', LINES[3]], toasts);
});

test('a text changed, Undo, Redo, written on; and changed, Undo, Redo, Undo, written anew', async ({ page }, info) => {
  test.setTimeout(90_000);
  const { toasts } = await recordToasts(page);
  await openEveryday(page, await fixture(info));
  await write(page, 'Erste', 'Zweite Fassung');
  await undo(page, 'zy');
  await write(page, 'Zweite', 'Dritte Fassung');
  await holds(page, instead(LINES[1], 'Dritte Fassung'), toasts);
  await undo(page, 'zyz');
  await holds(page, instead(LINES[1], 'Zweite Fassung'), toasts);
  await undo(page, 'z');
  await write(page, 'Erste', 'Vierte Fassung');
  await holds(page, instead(LINES[1], 'Vierte Fassung'), toasts);
});

test('bold taken back with Undo, Redo, Undo does not return with the next text', async ({ page }, info) => {
  test.setTimeout(90_000);
  const { toasts } = await recordToasts(page);
  await openEveryday(page, await fixture(info));
  const before = (await savedRows(page)).find(row => row.text === plain(LINES[1]))!;
  await select(page, 'Erste');
  expect(await clickBar(page, 'Bold')).toBe(true);
  await undo(page, 'zyz');
  await write(page, 'Erste', 'Neuer Text');
  const row = (await holds(page, instead(LINES[1], 'Neuer Text'), toasts)).find(item => item.text === 'NeuerText')!;
  expect([row.fonts, row.size, row.x]).toEqual([before.fonts, before.size, before.x]);
});

test('a text frame deleted and brought back, then written anew', async ({ page }, info) => {
  test.setTimeout(90_000);
  const { toasts } = await recordToasts(page);
  await openEveryday(page, await fixture(info));
  // Enter makes a frame of the line.
  await mouseDblclick(page, await pointOn(page, find(await nativeObjects(page), 'Erste'), 0.4), { wait: 0 });
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('zweite Reihe');
  await mouseClick(page, await emptySpot(page), { wait: 0 });
  await settle(page);
  const withFrame = [LINES[0], LINES[1], 'zweite Reihe', LINES[2], LINES[3]];
  const rows = async () => (await savedRows(page)).map(row => row.text);
  expect(await rows()).toEqual(withFrame.map(plain));
  const frame = page.locator('.oo-pdf-textbox[data-current-text^="Erste"]').first();
  const at = async () => { const box = (await frame.boundingBox())!; return { x: box.x + 30, y: box.y + 9 }; };
  await mouseClick(page, await at(), { wait: 500 });
  await page.keyboard.press('Delete');
  await settle(page);
  expect(await rows()).toEqual([LINES[0], LINES[2], LINES[3]].map(plain));
  await undo(page, 'zyz');
  expect(await rows()).toEqual(withFrame.map(plain));
  await mouseDblclick(page, await at(), { wait: 0 });
  await expect(page.locator('.oo-pdf-textbox textarea')).toBeFocused();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('Backspace');
  await page.waitForTimeout(600);
  await page.keyboard.type('Neuer Text');
  await mouseClick(page, await emptySpot(page), { wait: 0 });
  await settle(page);
  expect(await rows()).toEqual(instead(LINES[1], 'Neuer Text').map(plain));
  await expect(page.locator('.oo-pdf-textbox[data-current-text^="Neuer Text"]')).toHaveCount(1);
  expect(toasts.filter(toast => toast.type === 'error').map(toast => toast.text)).toEqual([]);
});

async function reloadEditor(page: Page) {
  await page.waitForTimeout(2_000); // the workspace writes its record
  page.once('dialog', dialog => dialog.accept());
  await page.reload();
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
  const edit = page.getByRole('button', { name: 'Edit PDF', exact: true });
  if (await edit.getAttribute('aria-pressed') !== 'true') await edit.click();
  await settle(page);
  await expect(page.getByRole('alert', { name: 'Restored with differences' })).toHaveCount(0);
}

for (const between of ['a save', 'a reload'] as const) test(`${between} between the line that is back and the new text`, async ({ page }, info) => {
  test.setTimeout(90_000);
  const { toasts } = await recordToasts(page);
  await openEveryday(page, await fixture(info));
  await remove(page, 'Erste');
  await undo(page, 'zyz');
  await holds(page, LINES, toasts);
  if (between === 'a reload') await reloadEditor(page);
  await write(page, 'Erste', 'Neuer Text');
  await holds(page, instead(LINES[1], 'Neuer Text'), toasts);
});

for (const line of [LINES[1], LINES[2]]) test(`reloading without saving after Delete, Undo, Redo, Undo on "${line}"`, async ({ page }, info) => {
  test.setTimeout(90_000);
  const { toasts } = await recordToasts(page);
  await openEveryday(page, await fixture(info));
  const firstWord = line.split(' ')[0];
  await remove(page, firstWord);
  await undo(page, 'zyz');
  expect(await onPage(page)).toEqual(LINES.map(plain));
  await reloadEditor(page);
  expect(await onPage(page)).toEqual(LINES.map(plain));
  await write(page, firstWord, 'Neuer Text');
  await holds(page, instead(line, 'Neuer Text'), toasts);
  await undo(page, 'z');
  await holds(page, LINES, toasts);
});
