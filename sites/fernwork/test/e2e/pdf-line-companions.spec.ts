// What belongs to a line of text goes with it when the text changes: the underline Word draws as a path of its own, a
// link's area, a mark of another program. Typing, a longer and a deleted word, Undo and Redo, saving and opening again;
// table rules stay. The picture while typing is the picture after the commit. Shipped defaults, real mouse and keys.
import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFString, StandardFonts } from 'pdf-lib';
import { clickAndDownload } from './util';
import { deselect, find, mouseDblclick, nativeObjects, openEveryday, outFile, PAGE_H, PAGE_W, pointOn, settle, TAG,
  toScreen, type NativeObject } from './support/everyday';
import { shippedDefaults } from './support/editor';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), trace: 'off', video: 'off' });

const LINE = 'Read the short manual before you start';
const SIZE = 14;
const LEFT = 72;
const BASELINE = 600;
const TARGET = 'https://example.com/manual';

async function fixture() {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const sheet = pdf.addPage([PAGE_W, PAGE_H]);
  const edge = (text: string) => LEFT + font.widthOfTextAtSize(text, SIZE);
  sheet.drawText(LINE, { x: LEFT, y: BASELINE, size: SIZE, font });
  const [short, manual, start] = [['Read the ', 'short'], ['Read the short ', 'manual'], ['Read the short manual before you ', 'start']]
    .map(([lead, word]) => ({ from: edge(lead), to: edge(lead + word) }));
  for (const { from, to } of [short, manual]) sheet.drawRectangle({ x: from, y: BASELINE - 2.2, width: to - from, height: 0.8 });
  // A table rule right below the line, longer than it: never an underline.
  sheet.drawRectangle({ x: LEFT - 6, y: BASELINE - 5, width: 420, height: 0.6 });
  const quad = [start.from, BASELINE + 11, start.to, BASELINE + 11, start.from, BASELINE - 3, start.to, BASELINE - 3];
  sheet.node.set(PDFName.of('Annots'), pdf.context.obj([
    pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Link', Border: [0, 0, 0],
      Rect: [manual.from, BASELINE - 3, manual.to, BASELINE + 11], A: { S: 'URI', URI: PDFString.of(TARGET) } })),
    pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Highlight', C: [1, 0.9, 0.2], F: 4,
      Rect: [start.from, BASELINE - 3, start.to, BASELINE + 11], QuadPoints: quad })),
  ]));
  const file = outFile('line-companions.pdf');
  writeFileSync(file, await pdf.save({ useObjectStreams: false }));
  return { file, edge };
}

const underlines = (objects: NativeObject[]) => objects.filter(object => object.type === 'path' &&
  object.bounds.right - object.bounds.left < 300).map(object => [object.bounds.left, object.bounds.right]).sort((a, b) => a[0] - b[0]);
const rule = (objects: NativeObject[]) => objects.filter(object => object.type === 'path' &&
  object.bounds.right - object.bounds.left > 300).map(object => [object.bounds.left, object.bounds.right]);

const save = async (page: Page, name: string) => new Uint8Array((await clickAndDownload(page,
  () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), `${name}-${process.pid}`)).bytes);

async function annotationsOf(bytes: Uint8Array) {
  const doc = await PDFDocument.load(bytes);
  const list = doc.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray);
  const result: Record<string, { left: number; right: number; target?: string }> = {};
  for (let index = 0; index < list.size(); index += 1) {
    const dict = list.lookup(index, PDFDict);
    const rect = dict.lookup(PDFName.of('Rect'), PDFArray).asArray().map(value => (value as PDFNumber).asNumber());
    const action = dict.lookupMaybe(PDFName.of('A'), PDFDict);
    result[dict.lookup(PDFName.of('Subtype'), PDFName).decodeText()] = { left: rect[0], right: rect[2],
      ...(action ? { target: (action.lookup(PDFName.of('URI')) as PDFString).asString() } : {}) };
  }
  return result;
}

const near = (actual: number[], expected: number[], label: string) => actual.forEach((value, index) =>
  expect(Math.abs(value - expected[index]), `${label}: ${actual.map(item => item.toFixed(1))} instead of ${expected.map(item => item.toFixed(1))}`)
    .toBeLessThan(0.8));

/** Double click on a word of the line and type over it. */
async function retype(page: Page, x: number, text: string) {
  await mouseDblclick(page, await toScreen(page, x, BASELINE + 4));
  if (!(await page.evaluate(() => document.activeElement?.tagName === 'TEXTAREA' &&
      (document.activeElement as HTMLTextAreaElement).selectionStart !== (document.activeElement as HTMLTextAreaElement).selectionEnd))) {
    await mouseDblclick(page, await toScreen(page, x, BASELINE + 4));
  }
  await page.keyboard.type(text, { delay: 30 });
}

const band = async (page: Page, name: string) => {
  const a = await toScreen(page, LEFT - 10, BASELINE + 14);
  const b = await toScreen(page, PAGE_W - 60, BASELINE - 8);
  return page.screenshot({ path: outFile(`${name}.png`), clip: { x: a.x, y: a.y, width: b.x - a.x, height: b.y - a.y }, caret: 'hide' });
};

async function expectLine(page: Page, edge: (text: string) => number, word: string, label: string) {
  const objects = await nativeObjects(page);
  const lead = 'Read the short ';
  near(underlines(objects).flat(), [edge('Read the '), edge('Read the short'), edge(lead), edge(lead + word)], `${label}, underlines`);
  near(rule(objects).flat(), [LEFT - 6, LEFT + 414], `${label}, table rule`);
}

test('a longer word: underline, link and highlight follow; Undo, Redo, saving and opening again', { tag: TAG }, async ({ page }) => {
  const { file, edge } = await fixture();
  await openEveryday(page, file);
  await retype(page, (edge('Read the short ') + edge('Read the short manual')) / 2, 'instructions');
  await page.waitForTimeout(700);
  await band(page, 'typing');
  await page.keyboard.press('Control+Enter');
  await settle(page);
  await deselect(page);
  await band(page, 'committed');
  find(await nativeObjects(page), 'Read the short instructions');
  await expectLine(page, edge, 'instructions', 'committed');
  const lead = 'Read the short instructions';
  const saved = await save(page, 'line-companions');
  const annotations = await annotationsOf(saved);
  near([annotations.Link.left, annotations.Link.right], [edge('Read the short '), edge(lead)], 'link');
  expect(annotations.Link.target).toBe(TARGET);
  near([annotations.Highlight.left, annotations.Highlight.right], [edge(`${lead} before you `), edge(`${lead} before you start`)], 'highlight');

  await page.keyboard.press('Control+z');
  await settle(page);
  await expectLine(page, edge, 'manual', 'one Undo takes everything back');
  await page.keyboard.press('Control+Shift+z');
  await settle(page);
  await expectLine(page, edge, 'instructions', 'Redo');

  const again = outFile('again.pdf');
  writeFileSync(again, saved);
  await openEveryday(page, again);
  await expectLine(page, edge, 'instructions', 'opened again');
});

test('a deleted line takes its underlines and its link along, the table rule stays; one Undo', { tag: TAG }, async ({ page }) => {
  const { file, edge } = await fixture();
  await openEveryday(page, file);
  const line = find(await nativeObjects(page), 'Read the short');
  const at = await pointOn(page, line, 0.05);
  await page.mouse.click(at.x, at.y);
  await page.waitForTimeout(700);
  await page.keyboard.press('Delete');
  await settle(page);
  const objects = await nativeObjects(page);
  expect(underlines(objects)).toEqual([]);
  near(rule(objects).flat(), [LEFT - 6, LEFT + 414], 'table rule');
  expect((await annotationsOf(await save(page, 'line-deleted'))).Link).toBeUndefined();
  await page.keyboard.press('Control+z');
  await settle(page);
  await expectLine(page, edge, 'manual', 'Undo');
});

test('a dragged line takes the underlines of its words along', { tag: TAG }, async ({ page }) => {
  const { file, edge } = await fixture();
  await openEveryday(page, file);
  const line = find(await nativeObjects(page), 'Read the short');
  const from = await pointOn(page, line, 0.05);
  const [a, b] = [await toScreen(page, 100, 400), await toScreen(page, 100, 360)];
  await page.mouse.move(from.x, from.y, { steps: 4 });
  await page.mouse.down();
  await page.mouse.move(from.x, from.y - (b.y - a.y), { steps: 15 });
  await page.waitForTimeout(300);
  await page.mouse.up();
  await settle(page);
  const after = await nativeObjects(page);
  const moved = find(after, 'Read the short').bounds;
  const [dx, dy] = [moved.left - line.bounds.left, moved.bottom - line.bounds.bottom];
  expect(dy).toBeGreaterThan(30);
  near(underlines(after).flat(), [edge('Read the '), edge('Read the short'), edge('Read the short '), edge('Read the short manual')]
    .map(value => value + dx), 'underlines');
  near(after.filter(object => object.type === 'path' && object.bounds.right - object.bounds.left < 300)
    .map(object => object.bounds.bottom), [BASELINE - 2.2 + dy, BASELINE - 2.2 + dy], 'height');
  near(rule(after).flat(), [LEFT - 6, LEFT + 414], 'table rule');
});
