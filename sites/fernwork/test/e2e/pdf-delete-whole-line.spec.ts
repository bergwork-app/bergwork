import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { PDFDocument, PDFName, StandardFonts, rgb } from 'pdf-lib';
import { deselect, emptySpot, find, mouseClick, mouseDblclick, nativeObjects, openEveryday, PAGE_H, PAGE_W, pointOn } from './support/everyday';
import { settle } from './support/text-over-shape';

// text-delete-whole-line-crash (2026-12-23): a double click on a word that is a text object of its own, Backspace, a click
// beside: PDFium stopped ("unreachable"), the document was locked and the change lost. So did emptying any whole line, in
// nearly every PDF. Now the line goes as with the Delete key, with its underline and link, and Undo brings it back.

async function fixture(info: TestInfo, marked = false) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([PAGE_W, PAGE_H]), font = await pdf.embedFont(StandardFonts.Helvetica);
  page.drawText('Description', { x: 60, y: 300, size: 16, font });
  page.drawText('Erste Zeile bleibt', { x: 60, y: 250, size: 16, font });
  page.drawText('Zweite Zeile mit Link', { x: 60, y: 200, size: 16, font });
  page.drawRectangle({ x: 60, y: 197, width: 150, height: 1, color: rgb(0, 0, 0) });
  page.node.set(PDFName.of('Annots'), pdf.context.obj([pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Link',
    Rect: [60, 196, 210, 215], Border: [0, 0, 0], A: { S: 'URI', URI: 'https://example.org/' } })),
    ...(marked ? [pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Highlight', Rect: [60, 195, 110, 216], C: [1, 1, 0], F: 4,
      QuadPoints: [60, 216, 110, 216, 60, 195, 110, 195] }))] : [])]));
  const file = info.outputPath('zeilen.pdf');
  writeFileSync(file, await pdf.save({ useObjectStreams: false }));
  return file;
}
const texts = async (page: Page) => (await nativeObjects(page)).filter(object => object.text?.trim()).map(object => object.text.trim()).sort();
const ALL = ['Description', 'Erste Zeile bleibt', 'Zweite Zeile mit Link'];
const healthy = async (page: Page) => {
  expect(await page.evaluate(() => (window as any).__fernworkPdfSession?.status), 'the document can still be edited').toBe('open');
  await expect(page.getByText('Editing and export paused')).toHaveCount(0);
};
const saved = (page: Page) => page.evaluate(async () => {
  const bytes = new Uint8Array((await (window as any).__fernworkPdfDebugRuntime.engine.export()).bytes);
  let text = ''; for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
});

for (const [name, start, select, leave] of [
  ['one word, Backspace, a click beside', 'Description', null, 'click'],
  ['a whole line, all selected, Delete, Ctrl+Enter', 'Erste', 'ControlOrMeta+a', 'Control+Enter'],
] as const) test(`emptying a text deletes it: ${name}`, async ({ page }, info) => {
  await openEveryday(page, await fixture(info));
  const line = find(await nativeObjects(page), start);
  await mouseDblclick(page, await pointOn(page, line, 0.5), { wait: 0 });
  await expect(page.locator('.oo-pdf-textbox textarea')).toBeFocused();
  if (select) await page.keyboard.press(select);
  await page.keyboard.press(select ? 'Delete' : 'Backspace');
  await expect(page.locator('.oo-pdf-textbox textarea')).toHaveValue('');
  if (leave === 'click') await mouseClick(page, await emptySpot(page), { wait: 0 }); else await page.keyboard.press(leave);
  await settle(page);
  await healthy(page);
  const rest = ALL.filter(text => !text.startsWith(start));
  expect(await texts(page)).toEqual(rest);
  await deselect(page);
  await page.keyboard.press('ControlOrMeta+z');
  await settle(page);
  expect(await texts(page), 'one Undo brings it back').toEqual(ALL);
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await settle(page);
  expect(await texts(page), 'Redo deletes it again').toEqual(rest);
  // Work goes on afterwards, and the file is written.
  const other = find(await nativeObjects(page), rest[0].slice(0, 6));
  await mouseDblclick(page, await pointOn(page, other, 0.5), { wait: 0 });
  await page.keyboard.press('End');
  await page.keyboard.type(' neu');
  await mouseClick(page, await emptySpot(page), { wait: 0 });
  await settle(page);
  await healthy(page);
  expect(await texts(page)).toEqual([`${rest[0]} neu`, rest[1]].sort());
});

test('emptied, then written anew in the same field: the new text, no deletion', async ({ page }, info) => {
  await openEveryday(page, await fixture(info));
  await mouseDblclick(page, await pointOn(page, find(await nativeObjects(page), 'Description'), 0.5), { wait: 0 });
  await page.keyboard.press('Backspace');
  await page.waitForTimeout(400); // PDFium draws the empty line
  await page.keyboard.type('Neuer Text');
  await mouseClick(page, await emptySpot(page), { wait: 0 });
  await settle(page);
  await healthy(page);
  expect(await texts(page)).toEqual(['Erste Zeile bleibt', 'Neuer Text', 'Zweite Zeile mit Link']);
});

// The text measurement of 2026-12-25: emptied, brought back with Undo, emptied again and written anew: the new text was in no file.
for (const [name, steps] of [['Undo', ['z']], ['Undo, Redo, Undo', ['z', 'Shift+z', 'z']]] as const) for (const how of ['emptied', 'Delete key'] as const) {
  test(`a line deleted (${how}) and brought back (${name}), then written anew: the new text`, async ({ page }, info) => {
    await openEveryday(page, await fixture(info));
    const line = find(await nativeObjects(page), 'Erste'), beside = await emptySpot(page);
    if (how === 'emptied') {
      await mouseDblclick(page, await pointOn(page, line, 0.5), { wait: 0 });
      await expect(page.locator('.oo-pdf-textbox textarea')).toBeFocused();
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.press('Backspace');
      await mouseClick(page, beside, { wait: 0 });
    } else {
      await mouseClick(page, await pointOn(page, line, 0.5), { wait: 300 });
      await page.keyboard.press('Delete');
    }
    await settle(page);
    for (const key of steps) { await page.keyboard.press(`ControlOrMeta+${key}`); await settle(page); }
    expect(await texts(page)).toEqual(ALL);
    await mouseDblclick(page, await pointOn(page, find(await nativeObjects(page), 'Erste'), 0.5), { wait: 0 });
    await expect(page.locator('.oo-pdf-textbox textarea')).toBeFocused();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('Backspace');
    await page.waitForTimeout(600); // PDFium draws the empty line
    await page.keyboard.type('Neuer Text');
    await mouseClick(page, beside, { wait: 0 });
    await settle(page);
    await healthy(page);
    const changed = ['Description', 'Neuer Text', 'Zweite Zeile mit Link'];
    expect(await texts(page)).toEqual(changed);
    await page.keyboard.press('ControlOrMeta+z');
    await settle(page);
    expect(await texts(page), 'one Undo brings the old text back').toEqual(ALL);
  });
}

test('a deleted line takes its underline and its link along', async ({ page }, info) => {
  await openEveryday(page, await fixture(info));
  await mouseDblclick(page, await pointOn(page, find(await nativeObjects(page), 'Zweite'), 0.5), { wait: 0 });
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('Backspace');
  await mouseClick(page, await emptySpot(page), { wait: 0 });
  await settle(page);
  await healthy(page);
  const left = await PDFDocument.load(Buffer.from(await saved(page), 'base64'));
  const now = { texts: await texts(page), paths: (await nativeObjects(page)).filter(object => /path/i.test(object.type)).length,
    links: left.getPage(0).node.Annots()?.size() ?? 0 };
  expect(now).toEqual({ texts: ['Description', 'Erste Zeile bleibt'], paths: 0, links: 0 });
});

test('a whole page selected and deleted, a line with its underline and link among it, and one Undo', async ({ page }, info) => {
  await openEveryday(page, await fixture(info));
  await mouseClick(page, await pointOn(page, find(await nativeObjects(page), 'Description'), 0.5), { wait: 300 });
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('Delete');
  await settle(page);
  await healthy(page);
  expect((await nativeObjects(page)).length, 'everything is gone').toBe(0);
  await page.keyboard.press('ControlOrMeta+z');
  await settle(page);
  await healthy(page);
  expect(await texts(page)).toEqual(ALL);
});

// What the line, its underline and its link do together when more is selected than the line: nothing is changed twice.
const layout = async (page: Page) => {
  const objects = await nativeObjects(page), left = await PDFDocument.load(Buffer.from(await saved(page), 'base64'));
  const box = (object: { bounds: { left: number; bottom: number } }) => [Math.round(object.bounds.left), Math.round(object.bounds.bottom)];
  const annotations = (left.getPage(0).node.Annots()?.asArray() ?? []).map(ref => left.context.lookup(ref) as any)
    .map(entry => [entry.lookup(PDFName.of('Subtype')).toString(), ...entry.lookup(PDFName.of('Rect')).asRectangle ? [Math.round(entry.lookup(PDFName.of('Rect')).asRectangle().x), Math.round(entry.lookup(PDFName.of('Rect')).asRectangle().y)] : []]);
  const line = objects.find(object => object.text?.trim().startsWith('Zweite')), path = objects.find(object => /path/i.test(object.type));
  return { texts: objects.filter(object => object.text?.trim()).length, line: line && box(line), path: path && box(path), annotations };
};
const selectAll = async (page: Page) => {
  await mouseClick(page, await pointOn(page, find(await nativeObjects(page), 'Description'), 0.5), { wait: 300 });
  await page.keyboard.press('ControlOrMeta+a');
};
const moved = ([x, y]: number[], dx: number, dy: number) => [x + dx, y + dy];
for (const [name, run, check] of [
  ['cut', async (page: Page) => page.keyboard.press('ControlOrMeta+x'), (now: any) => expect([now.texts, now.path, now.annotations]).toEqual([0, undefined, []])],
  ['moved with the arrow keys', async (page: Page) => page.keyboard.press('Shift+ArrowRight'), (now: any, before: any) => {
    const dx = now.line[0] - before.line[0];
    expect(dx, 'the line moved').toBeGreaterThan(3);
    expect({ path: now.path, annotations: now.annotations }, 'underline, link and mark by the same way')
      .toEqual({ path: moved(before.path, dx, 0), annotations: before.annotations.map(([kind, ...at]: any) => [kind, ...moved(at, dx, 0)]) });
  }],
] as const) test(`everything selected with an underlined, linked and marked line, then ${name}, and one Undo`, async ({ page }, info) => {
  await openEveryday(page, await fixture(info, true));
  const before = await layout(page);
  expect(before.annotations.map(entry => entry[0]).sort()).toEqual(['/Highlight', '/Link']);
  await selectAll(page);
  await run(page);
  await settle(page);
  await healthy(page);
  check(await layout(page), before);
  await page.keyboard.press('ControlOrMeta+z');
  await settle(page);
  await healthy(page);
  expect(await layout(page), 'one Undo brings all of it back').toEqual(before);
});

test('a line and its underline alone selected, then Delete', async ({ page }, info) => {
  await openEveryday(page, await fixture(info));
  // The thin line lies in the text's own box: everything selected, then the two other lines taken out again.
  await selectAll(page);
  for (const other of ['Description', 'Erste']) {
    const at = await pointOn(page, find(await nativeObjects(page), other), 0.5);
    await page.keyboard.down('Shift');
    await page.mouse.click(at.x, at.y);
    await page.keyboard.up('Shift');
  }
  await page.keyboard.press('Delete');
  await settle(page);
  await healthy(page);
  expect(await layout(page)).toEqual({ texts: 2, line: undefined, path: undefined, annotations: [] });
  await page.keyboard.press('ControlOrMeta+z');
  await settle(page);
  expect(await texts(page)).toEqual(ALL);
});

// A line written in pieces of two faces (each piece is a text of its own in the editor), and a line inside a Form.
test('a piece of a line of several fonts and a line inside a Form are deleted, and come back', async ({ page }, info) => {
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([PAGE_W, PAGE_H]), plain = await pdf.embedFont(StandardFonts.Helvetica), bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  let x = 60;
  for (const [text, font] of [['Drei ', plain], ['fette', bold], [' Teile', plain]] as const) { sheet.drawText(text, { x, y: 300, size: 16, font }); x += font.widthOfTextAtSize(text, 16); }
  sheet.drawText('Nachbar', { x: 60, y: 250, size: 16, font: plain });
  const form = pdf.context.register(pdf.context.flateStream('BT /F0 16 Tf 1 0 0 1 0 0 Tm (Im Formular) Tj ET', { Type: 'XObject', Subtype: 'Form',
    BBox: [0, -10, 200, 30], Resources: pdf.context.obj({ Font: { F0: plain.ref } }) }));
  sheet.node.setXObject(PDFName.of('X0'), form);
  sheet.node.addContentStream(pdf.context.register(pdf.context.flateStream('q 1 0 0 1 60 200 cm /X0 Do Q')));
  const file = info.outputPath('teile.pdf');
  writeFileSync(file, await pdf.save({ useObjectStreams: false }));
  await openEveryday(page, file);
  const onPage = async () => {
    writeFileSync(info.outputPath('jetzt.pdf'), Buffer.from(await saved(page), 'base64'));
    return execFileSync('pdftotext', ['-layout', info.outputPath('jetzt.pdf'), '-'], { encoding: 'utf8' }).split('\n').map(line => line.trim()).filter(line => line && line !== '\f');
  };
  const all = ['Drei fette Teile', 'Nachbar', 'Im Formular'];
  expect(await onPage()).toEqual(all);
  for (const [text, rest] of [['Drei', ['fette Teile', 'Nachbar', 'Im Formular']], ['Im Formular', ['Drei fette Teile', 'Nachbar']]] as const) {
    const box = page.locator(`.oo-pdf-textbox[data-source-text^="${text}"]`).first();
    await box.dblclick();
    await expect(page.locator('.oo-pdf-textbox textarea')).toBeFocused();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('Backspace');
    await mouseClick(page, await emptySpot(page), { wait: 0 });
    await settle(page);
    await healthy(page);
    expect(await onPage(), `"${text}" is gone`).toEqual(rest);
    await deselect(page);
    await page.keyboard.press('ControlOrMeta+z');
    await settle(page);
    expect(await onPage(), `"${text}" is back`).toEqual(all);
  }
});
