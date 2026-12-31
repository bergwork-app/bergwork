import { expect, test, type Page } from '@playwright/test';
import { PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { gotoEditor, openPdf, planFixture, recordToasts, shippedDefaults, waitIdle } from './support/editor';
import { clickAndDownload, openLayers, selectPdfTool } from './util';
import { decodePng } from '../helpers/drag-composition-pixels';

// Rückmeldung 2026-12-22: shapes should behave like in PowerPoint. A double click in a rectangle or ellipse, or typing with it
// selected, writes in it; the text wraps in the shape, stands in the middle, moves, turns and resizes with it; Escape ends
// the writing; saved and opened again it is still the shape's.
test.beforeEach(({ page }) => page.addInitScript(() =>
  Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined })));
test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!) as any) });

type Box = { x: number; y: number; width: number; height: number };
const at = async (page: Page, fx: number, fy: number) => {
  const box = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
  return { x: box.x + box.width * fx, y: box.y + box.height * fy };
};
async function draw(page: Page, tool: string, from: [number, number], to: [number, number]) {
  await selectPdfTool(page, tool);
  const [a, b] = [await at(page, ...from), await at(page, ...to)];
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 6 });
  await page.mouse.up();
  await waitIdle(page);
}
const shape = (page: Page, type = 'rect') => page.locator(`.oo-pdf-object.type-${type}`);
const editor = (page: Page) => page.getByRole('textbox', { name: 'Text in the shape' });
/** Where the dark ink inside the shape's edge lies: its box and count, in the picture of the shape. */
async function textInk(page: Page, box: Box, inset = 6) {
  const clip = { x: Math.round(box.x + inset), y: Math.round(box.y + inset), width: Math.round(box.width - 2 * inset), height: Math.round(box.height - 2 * inset) };
  const image = decodePng(await page.screenshot({ clip, scale: 'css' }));
  let count = 0, left = Infinity, right = 0, top = Infinity, bottom = 0;
  for (let y = 0; y < image.height; y += 1) for (let x = 0; x < image.width; x += 1) {
    const i = (y * image.width + x) * 4;
    if (image.rgba[i] < 120 && image.rgba[i + 1] < 120 && image.rgba[i + 2] < 120) { count += 1; left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y); }
  }
  return { count, left, right, top, bottom, width: image.width, height: image.height };
}
const centred = (ink: Awaited<ReturnType<typeof textInk>>) => {
  expect(Math.abs((ink.left + ink.right) / 2 - ink.width / 2), 'centred across').toBeLessThan(4);
  expect(Math.abs((ink.top + ink.bottom) / 2 - ink.height / 2), 'centred up and down').toBeLessThan(5);
};
/** The letters the file shows, its annotations drawn into the page (pdftotext reads the page alone). */
function drawnText(file: string, flat: string) {
  execFileSync('qpdf', ['--flatten-annotations=all', file, flat]);
  return execFileSync('pdftotext', ['-layout', flat, '-'], { encoding: 'utf8' });
}
async function start(page: Page) {
  const recorder = await recordToasts(page);
  await gotoEditor(page);
  await openPdf(page, await planFixture());
  await page.addStyleTag({ content: '.oo-pdf-resize, .oo-pdf-rotate-handle, .oo-pdf-mini-toolbar { opacity: 0 }' });
  return recorder;
}

test('double click writes in the shape: wrapped, centred, one Undo step; saved and reopened it is still its text', { tag: '@critical' }, async ({ page }, info) => {
  const recorder = await start(page);
  await draw(page, 'Rect', [0.55, 0.1], [0.75, 0.2]);
  const box = (await shape(page).boundingBox())!;
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
  await expect(editor(page)).toBeFocused();
  await page.keyboard.type('Eingang West mit Schleuse');
  await page.screenshot({ path: info.outputPath('1-schreiben.png') });
  // Only the letters: no frame, padding or least height of a form field.
  expect(await editor(page).evaluate(node => { const s = getComputedStyle(node); return [s.borderTopWidth, s.paddingTop, s.minHeight, s.boxShadow]; })).toEqual(['0px', '0px', '0px', 'none']);
  const typed = await textInk(page, box);
  centred(typed);
  await page.keyboard.press('Escape');
  await expect(editor(page)).toHaveCount(0);
  await waitIdle(page);
  await expect(page.locator('[data-annotation-lift]')).toHaveCount(0);
  await expect(shape(page)).toHaveClass(/is-selected/);
  await page.mouse.move(2, 2);
  await page.screenshot({ path: info.outputPath('2-fertig.png') });
  const written = await textInk(page, box);
  centred(written);
  expect(written.count).toBeGreaterThan(150);
  expect(written.bottom - written.top, 'wrapped to two lines or more').toBeGreaterThan(20);
  expect(Math.abs(written.top - typed.top), 'no jump when the writing ends').toBeLessThan(3);

  await page.keyboard.press('Control+z');
  await waitIdle(page);
  expect((await textInk(page, box)).count).toBeLessThan(10);
  await page.keyboard.press('Control+Shift+z');
  await waitIdle(page);
  expect((await textInk(page, box)).count).toBeGreaterThan(150);

  const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'form-text');
  const annots = (await PDFDocument.load(bytes, { updateMetadata: false })).getPages()[0].node.Annots()!;
  expect(annots.size()).toBe(1);
  expect((annots.lookup(0, PDFDict).lookup(PDFName.of('Contents')) as any).decodeText()).toBe('Eingang West mit Schleuse');
  const file = info.outputPath('form-text-wieder.pdf');
  writeFileSync(file, bytes);
  await gotoEditor(page);
  await openPdf(page, file);
  await selectPdfTool(page, 'Select');
  const again = (await shape(page).boundingBox())!;
  expect((await textInk(page, again)).count).toBeGreaterThan(150);
  await page.mouse.click(again.x + again.width / 2, again.y + again.height / 2);
  await expect(shape(page), 'a click on the text takes the unfilled shape').toHaveClass(/is-selected/);
  await page.waitForTimeout(500);
  await page.mouse.dblclick(again.x + again.width / 2, again.y + again.height / 2);
  await expect(editor(page)).toHaveValue('Eingang West mit Schleuse');
  await page.keyboard.type('Neu');
  await page.keyboard.press('Escape');
  await waitIdle(page);
  await expect(shape(page).locator('[data-shape-text] text')).toHaveText('Neu');
  expect(recorder.toasts.filter(toast => toast.type === 'error')).toEqual([]);
});

test('typing with the shape selected starts writing, a tool letter too; the text moves, resizes and turns with the shape', async ({ page }, info) => {
  const recorder = await start(page);
  await draw(page, 'Ellipse', [0.52, 0.1], [0.78, 0.2]);
  const ellipse = shape(page, 'ellipse');
  await expect(ellipse).toHaveClass(/is-selected/);
  await page.keyboard.type('Rampe 6 %');
  await expect(editor(page)).toHaveValue('Rampe 6 %');
  await page.keyboard.press('Control+Enter');
  await waitIdle(page);
  const box = (await ellipse.boundingBox())!;
  const before = await textInk(page, box, 24);
  expect(before.count).toBeGreaterThan(60);
  // Moved: held and after the release it is there.
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 6, box.y + box.height / 2 + 100, { steps: 8 });
  const held = (await ellipse.boundingBox())!;
  expect((await textInk(page, held, 24)).count, 'the text follows the pointer').toBeGreaterThan(before.count * 0.6);
  await page.screenshot({ path: info.outputPath('3-ziehen.png') });
  await page.mouse.up();
  await waitIdle(page);
  expect((await textInk(page, held, 24)).count).toBeGreaterThan(before.count * 0.8);
  // Narrower: it wraps.
  const east = (await ellipse.locator('.oo-pdf-resize.e').boundingBox())!;
  await page.mouse.move(east.x + east.width / 2, east.y + east.height / 2);
  await page.mouse.down();
  await page.mouse.move(east.x - 115, east.y + east.height / 2, { steps: 8 });
  await page.mouse.up();
  await waitIdle(page);
  const narrow = (await ellipse.boundingBox())!;
  const wrapped = await textInk(page, narrow, 14);
  await page.screenshot({ path: info.outputPath('4-schmaler.png') });
  expect(wrapped.bottom - wrapped.top).toBeGreaterThan(before.bottom - before.top + 6);
  // Turned with it.
  const corner = { x: narrow.x + narrow.width + 10, y: narrow.y + narrow.height + 10 };
  await page.mouse.move(corner.x, corner.y);
  await page.mouse.down();
  await page.mouse.move(corner.x - 40, corner.y + 30, { steps: 8 });
  await page.mouse.up();
  await waitIdle(page);
  await page.screenshot({ path: info.outputPath('5-gedreht.png') });
  expect((await textInk(page, (await ellipse.boundingBox())!, 24)).count).toBeGreaterThan(before.count * 0.5);
  // Emptied, the shape is a plain one again.
  await page.keyboard.press('F2');
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Delete');
  await page.keyboard.press('Escape');
  await waitIdle(page);
  await expect(ellipse.locator('[data-shape-text]')).toHaveCount(0);
  expect(recorder.toasts.filter(toast => toast.type === 'error')).toEqual([]);
});

test('colour and size of the text, a copy and a group keep it', async ({ page }, info) => {
  await start(page);
  await draw(page, 'Rect', [0.55, 0.1], [0.75, 0.18]);
  await page.keyboard.type('Achse 4');
  await page.keyboard.press('Escape');
  await waitIdle(page);
  const bar = page.locator('.oo-pdf-mini-toolbar');
  await bar.getByLabel('Text size').fill('22');
  await page.keyboard.press('Enter');
  await waitIdle(page);
  const box = (await shape(page).boundingBox())!;
  const large = await textInk(page, box);
  expect(large.bottom - large.top).toBeGreaterThan(13);
  await page.keyboard.press('Escape');
  await page.mouse.click(box.x + 1, box.y + box.height / 2);
  await page.keyboard.press('Control+d');
  await waitIdle(page);
  await expect(shape(page)).toHaveCount(2);
  await expect(shape(page).locator('[data-shape-text] text')).toHaveText(['Achse 4', 'Achse 4']);
  await page.screenshot({ path: info.outputPath('6-kopie.png') });
});

// The writer's fallback faces come with the first text that needs them, inside the commit: saving waits for it.
test('saved while still writing, the first text with its faces on the way, then a Bold: the file has every letter', async ({ page }, info) => {
  test.setTimeout(120_000);
  const recorder = await start(page);
  let asked = 0;
  await page.route(/\/fallback-fonts\//u, async route => { asked += 1; await new Promise(resolve => setTimeout(resolve, 1_000)); await route.continue(); });
  const saveNow = async (name: string) => {
    const { bytes } = await clickAndDownload(page, () => page.keyboard.press('Control+s'), name);
    writeFileSync(info.outputPath(`${name}.pdf`), bytes);
    const annot = (await PDFDocument.load(bytes, { updateMetadata: false })).getPages()[0].node.Annots()!.lookup(0, PDFDict);
    return { contents: (annot.lookup(PDFName.of('Contents')) as any)?.decodeText(), look: JSON.parse((annot.lookup(PDFName.of('FWShapeText')) as any)?.decodeText() || '{}') };
  };
  await draw(page, 'Rect', [0.55, 0.1], [0.75, 0.2]);
  await page.keyboard.type('Tor 7 Łódź');
  const first = await saveNow('form-text-erster');
  expect(first.contents).toBe('Tor 7 Łódź');
  expect(asked, 'the faces were still on their way').toBeGreaterThan(0);

  await expect(editor(page)).toBeFocused();
  await page.keyboard.type('!');
  await expect(editor(page)).toHaveValue('Tor 7 Łódź!');
  await page.keyboard.press('Control+z');
  await expect(editor(page)).toHaveValue('Tor 7 Łódź');
  await page.keyboard.press('Control+y');
  await expect(editor(page)).toHaveValue('Tor 7 Łódź!');
  await page.keyboard.press('Escape');
  await waitIdle(page);
  await openLayers(page, 'Properties');
  const row = page.locator('.oo-pdf-layer-item.is-active').first();
  if (!await row.locator('.oo-pdf-layer-details').isVisible()) await row.locator('.oo-pdf-layer-row').click();
  await row.getByRole('button', { name: 'Bold', exact: true }).click();
  const box = (await shape(page).boundingBox())!;
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
  await expect(editor(page)).toBeFocused();
  await page.keyboard.press('End');
  await page.keyboard.type(' b');
  const second = await saveNow('form-text-fett');
  expect(second.contents).toBe('Tor 7 Łódź! b');
  expect(second.look.fontWeight).toBe('700');
  expect(recorder.toasts.filter(toast => toast.type === 'error')).toEqual([]);

  // What the files show, opened anew.
  for (const name of ['form-text-erster', 'form-text-fett']) {
    await gotoEditor(page);
    await openPdf(page, info.outputPath(`${name}.pdf`));
    const ink = await textInk(page, (await shape(page).boundingBox())!);
    await page.screenshot({ path: info.outputPath(`${name}.png`) });
    centred(ink);
    expect(ink.right - ink.left, 'the whole line is drawn').toBeGreaterThan(55);
    // The letters themselves: Helvetica has no Ł and ź, PDFium wrote "ÿ" for them.
    expect(drawnText(info.outputPath(`${name}.pdf`), info.outputPath(`${name}-flach.pdf`))).toContain(name === 'form-text-fett' ? 'Tor 7 Łódź! b' : 'Tor 7 Łódź');
  }
});

test('shortcuts, an open menu and other fields keep their keys', async ({ page }) => {
  await start(page);
  await draw(page, 'Rect', [0.55, 0.1], [0.75, 0.2]);
  await expect(shape(page)).toHaveClass(/is-selected/);
  await page.keyboard.press('Control+f');
  await expect(editor(page)).toHaveCount(0);
  await page.keyboard.type('Achse');
  await expect(editor(page), 'the letters went to the search').toHaveCount(0);
  await page.keyboard.press('Escape');
  const box = (await shape(page).boundingBox())!;
  await page.mouse.click(box.x + 1, box.y + box.height / 2);
  await page.mouse.click(box.x + 1, box.y + box.height / 2, { button: 'right' });
  await expect(page.getByRole('menu').first()).toBeVisible();
  await page.keyboard.press('b'); // no tool's letter: those pick their tool with a menu open too
  await expect(editor(page), 'the menu has the letter').toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(shape(page)).toHaveClass(/is-selected/);
  await page.keyboard.type('Achse');
  await expect(editor(page)).toHaveValue('Achse');
});

test('Polish, Greek and Cyrillic letters are drawn', async ({ page }, info) => {
  await start(page);
  await draw(page, 'Rect', [0.5, 0.08], [0.8, 0.2]);
  // F2 opens the editor: Playwright sends letters that are not on its keyboard without a key press.
  await page.keyboard.press('F2');
  await expect(editor(page)).toBeFocused();
  await page.keyboard.type('Łódź Őr αβ Жук čšž');
  await page.keyboard.press('Escape');
  await waitIdle(page);
  await page.screenshot({ path: info.outputPath('8-buchstaben.png') });
  const { bytes } = await clickAndDownload(page, () => page.keyboard.press('Control+s'), 'form-buchstaben');
  writeFileSync(info.outputPath('form-buchstaben.pdf'), bytes);
  const text = drawnText(info.outputPath('form-buchstaben.pdf'), info.outputPath('form-buchstaben-flach.pdf')).replace(/\s+/gu, ' ');
  for (const word of ['Łódź', 'Őr', 'αβ', 'Жук', 'čšž']) expect(text).toContain(word);
});

// A dead key (´ then o on a German keyboard) or an input method sends no key press with a letter: "Dead" or "Process",
// then a composition into whatever has the focus. The first letters typed on a selected shape or line went nowhere.
const COMPOSED = {
  'a dead key': { key: 'Dead', code: 'Equal', virtual: 221, steps: ['´'], result: 'ó' },
  'an input method': { key: 'Process', code: 'KeyN', virtual: 229, steps: ['n', 'ni', 'nih'], result: '你好' },
};
async function compose(page: Page, { key, code, virtual, steps, result }: typeof COMPOSED[keyof typeof COMPOSED]) {
  const cdp = await page.context().newCDPSession(page);
  const press = { key, code, windowsVirtualKeyCode: virtual, nativeVirtualKeyCode: virtual };
  await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...press });
  for (const text of steps) await cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
  await cdp.send('Input.insertText', { text: result });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...press });
}
for (const [how, input] of Object.entries(COMPOSED)) {
  test(`${how} typed on a selected shape starts the writing with its letter, behind what is there`, async ({ page }) => {
    await start(page);
    await draw(page, 'Rect', [0.55, 0.1], [0.75, 0.2]);
    await compose(page, input);
    await expect(editor(page)).toHaveValue(input.result);
    await page.keyboard.type('l');
    await expect(editor(page)).toHaveValue(`${input.result}l`);
    await page.keyboard.press('Escape');
    await waitIdle(page);
    await compose(page, input);
    await expect(editor(page), 'the text there stays').toHaveValue(`${input.result}l${input.result}`);
  });

  test(`${how} typed on a selected line of the PDF writes at its end`, async ({ page }) => {
    await start(page);
    await selectPdfTool(page, 'Select');
    // systemFixture reuses an existing file. The same heading had a different
    // name in older cached copies of system-plan.pdf.
    const line = page.locator('.oo-pdf-textbox:is([data-source-text="Plan sheet 1"], [data-source-text*="Lageplan 1"])').first();
    await line.click();
    await expect(line).toHaveClass(/is-selected/);
    await page.waitForTimeout(500);
    const before = String(await line.getAttribute('data-source-text'));
    await compose(page, input);
    await expect(line.locator('textarea')).toHaveValue(`${before}${input.result}`);
  });
}
