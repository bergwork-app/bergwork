import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFArray, PDFDict, PDFDocument, PDFName, StandardFonts, rgb } from 'pdf-lib';
import { gotoEditor, openPdf, recordToasts, shippedDefaults, waitIdle } from './support/editor';
import { clickAndDownload, extractPdfText, layerMenuItem, openLayers, openToolbarPopover, selectPdfTool } from './util';

// Found 2026-12-26, live: one shape sent to the back, then another one deleted, moved or written in. The screen showed the right thing; the
// saved file had the change on a different shape. The Stable IDs stayed at the old places of the page's list when its order changed.
// Every case here looks at the saved file.
test.describe.configure({ mode: 'parallel' });
test.beforeEach(({ page }) => page.addInitScript(() =>
  Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined })));
test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!) as any), viewport: { width: 1280, height: 860 } });

/** Bare paper, clear of a panel on the right. */
const FREE = [60, 560] as const;
const SIZE = 900, LEFT = 100, MIDDLE = 300, RIGHT = 500, Y = 120;
async function at(page: Page, x: number, y: number) {
  const box = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
  return [box.x + box.width * x / SIZE, box.y + box.height * y / SIZE] as const;
}
async function drag(page: Page, from: readonly [number, number], to: readonly [number, number]) {
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.keyboard.down('Alt');
  await page.mouse.move(...to, { steps: 8 });
  await page.mouse.up();
  await page.keyboard.up('Alt');
  await waitIdle(page);
}
async function start(page: Page, info: TestInfo) {
  const plan = await PDFDocument.create(), sheet = plan.addPage([SIZE, SIZE]), font = await plan.embedFont(StandardFonts.Helvetica);
  sheet.drawText('First line', { x: 100, y: 300, size: 20, font });
  sheet.drawText('Second line', { x: 300, y: 300, size: 20, font });
  sheet.drawRectangle({ x: 500, y: 290, width: 90, height: 60, color: rgb(0.8, 0.1, 0.1) });
  const path = info.outputPath('plan.pdf');
  writeFileSync(path, await plan.save({ useObjectStreams: false }));
  const recorder = await recordToasts(page);
  await gotoEditor(page);
  await openPdf(page, path);
  return recorder;
}
async function reload(page: Page) {
  await page.reload();
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
  await waitIdle(page);
}
async function rect(page: Page, x: number) {
  await selectPdfTool(page, 'Rect');
  await drag(page, await at(page, x, Y), await at(page, x + 90, Y + 60));
}
/** Chooses the shape drawn at x, by its upper edge beside the grip. */
async function choose(page: Page, x: number, y = Y) {
  await selectPdfTool(page, 'Select');
  await page.mouse.click(...await at(page, ...FREE));
  await expect(page.locator('.oo-pdf-object.is-selected')).toHaveCount(0);
  await page.mouse.click(...await at(page, x + 22, y + 0.5));
  await expect(page.locator('.oo-pdf-object.is-selected')).toHaveCount(1);
}
/** What the saved file holds, back to front: kind@x/y, its text and whether it is filled. */
async function file(page: Page, name: string) {
  const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), name);
  const annots = (await PDFDocument.load(bytes, { updateMetadata: false })).getPages()[0].node.Annots();
  const list = Array.from({ length: annots?.size() || 0 }, (_, index) => {
    const dict = annots!.lookup(index, PDFDict), [x, , , top] = dict.lookup(PDFName.of('Rect'), PDFArray).asArray().map((value: any) => value.asNumber());
    const text = (dict.lookup(PDFName.of('Contents')) as any)?.decodeText?.() || '';
    return `${String(dict.get(PDFName.of('Subtype'))).slice(1)}@${Math.round(x / 20) * 20}/${Math.round((SIZE - top) / 20) * 20}${text ? ` "${text}"` : ''}${dict.has(PDFName.of('IC')) ? ' filled' : ''}`;
  });
  return { list, bytes };
}
/** The drawn rectangles the editor knows of, left to right. */
const screen = (page: Page) => page.locator('.oo-pdf-object.type-rect').evaluateAll((nodes, size) => nodes.map(node => {
  const r = node.getBoundingClientRect(), s = node.closest('.oo-pdf-page-surface')!.getBoundingClientRect();
  return `Square@${Math.round((r.x - s.x) / s.width * size / 20) * 20}/${Math.round((r.y - s.y) / s.height * size / 20) * 20}`;
}).sort(), SIZE);
const plain = (list: string[]) => list.filter(one => one.startsWith('Square')).map(one => one.split(' ')[0]).sort();
const [L, M, R] = [LEFT, MIDDLE, RIGHT].map(x => `Square@${x}/${Y}`);

// The right one goes to the back; then something is done to the left one.
const EDITS: Record<string, { run: (page: Page) => Promise<unknown>; file: string[] }> = {
  deleted: { run: page => page.keyboard.press('Delete'), file: [R, M] },
  moved: { run: async page => drag(page, await at(page, LEFT + 22, Y + 0.5), await at(page, LEFT + 22, Y + 200.5)), file: [R, `Square@${LEFT}/${Y + 200}`, M] },
  'written in': { run: async page => { await page.keyboard.type('Links'); await page.keyboard.press('Escape'); }, file: [R, `${L} "Links"`, M] },
  filled: { run: async page => {
    await page.locator('.oo-pdf-mini-toolbar').getByRole('button', { name: 'Fill colour', exact: true }).click();
    await page.getByRole('dialog', { name: 'Fill colour' }).getByRole('button').nth(3).click();
    await waitIdle(page);
    await page.keyboard.press('Escape');
  }, file: [R, `${L} filled`, M] },
  'deleted and undone': { run: async page => { await page.keyboard.press('Delete'); await waitIdle(page); await page.keyboard.press('Control+z'); }, file: [R, L, M] },
};
for (const [name, edit] of Object.entries(EDITS)) {
  test(`one shape sent to the back, another ${name}: the file has it on the right one`, async ({ page }, info) => {
    const recorder = await start(page, info);
    for (const x of [LEFT, MIDDLE, RIGHT]) await rect(page, x);
    await choose(page, RIGHT);
    await page.keyboard.press('Control+Shift+BracketLeft');
    await waitIdle(page);
    expect((await file(page, 'umgeordnet')).list).toEqual([R, L, M]);
    await choose(page, LEFT);
    await edit.run(page);
    await waitIdle(page);
    const { list } = await file(page, 'geaendert');
    expect(list).toEqual(edit.file);
    expect(await screen(page), 'the screen says the same').toEqual(plain(list));
    // The reloaded tab goes on from there: the next change still finds its shape.
    await reload(page);
    await expect.poll(() => screen(page)).toEqual(plain(list));
    await choose(page, MIDDLE);
    await page.keyboard.press('Delete');
    await waitIdle(page);
    const without = edit.file.filter(one => one !== M);
    expect((await file(page, 'neu-geladen')).list).toEqual(without);
    // And once more, with the last change taken back afterwards.
    await reload(page);
    await expect.poll(() => screen(page)).toEqual(plain(without));
    await page.keyboard.press('Control+z');
    await waitIdle(page);
    expect((await file(page, 'zweimal-neu-geladen')).list).toEqual(edit.file);
    expect(recorder.toasts.filter(toast => toast.type === 'error')).toEqual([]);
    expect(recorder.errors).toEqual([]);
  });
}

// The text of a shape is a small picture beside the step. The step did not name it, so a reload could not send it again and locked the
// document: "Some changes could not be restored".
test('a text written in a shape is there after a reload, twice, and Undo takes it away', async ({ page }, info) => {
  const recorder = await start(page, info);
  await rect(page, LEFT);
  await choose(page, LEFT);
  await page.keyboard.type('Links');
  await page.keyboard.press('Escape');
  await waitIdle(page);
  for (const time of ['einmal', 'zweimal']) {
    await reload(page);
    expect((await file(page, time)).list).toEqual([`${L} "Links"`]);
  }
  await page.keyboard.press('Control+z');
  await waitIdle(page);
  expect((await file(page, 'zurueck')).list).toEqual([L]);
  expect(recorder.toasts.filter(toast => toast.type === 'error')).toEqual([]);
  expect(recorder.errors).toEqual([]);
});

const row = (page: Page, x: number) => page.locator('.oo-pdf-layer-item').filter({ has: page.locator('.oo-pdf-layer-row') }).nth(x === RIGHT ? 0 : x === MIDDLE ? 1 : 2);
const WAYS: Record<string, { run: (page: Page) => Promise<unknown>; file: string[] }> = {
  'to the front with the keys': { run: async page => { await choose(page, LEFT); await page.keyboard.press('Control+Shift+BracketRight'); }, file: [M, R, L] },
  'one step back with the keys': { run: async page => { await choose(page, RIGHT); await page.keyboard.press('Control+BracketLeft'); }, file: [L, R, M] },
  'to the back from the right click': { run: async page => {
    await choose(page, RIGHT);
    await page.mouse.click(...await at(page, RIGHT + 22, Y + 0.5), { button: 'right' });
    await page.getByRole('menuitem', { name: /^Send to back/ }).click();
  }, file: [R, L, M] },
  'to the back from the layer list': { run: async page => {
    await openLayers(page, 'Layers');
    await row(page, RIGHT).locator('.oo-pdf-layer-row').click();
    await (await layerMenuItem(row(page, RIGHT), 'Send to back')).click();
  }, file: [R, L, M] },
  'dragged in the layer list': { run: async page => {
    await openLayers(page, 'Layers');
    const [from, to] = [(await row(page, RIGHT).locator('.oo-pdf-layer-grip').boundingBox())!, (await row(page, LEFT).boundingBox())!];
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + 40, to.y + to.height / 2, { steps: 12 });
    await page.mouse.up();
  }, file: [R, L, M] },
};
for (const [name, way] of Object.entries(WAYS)) {
  test(`a shape goes ${name}, then the middle one is deleted`, async ({ page }, info) => {
    const recorder = await start(page, info);
    for (const x of [LEFT, MIDDLE, RIGHT]) await rect(page, x);
    await way.run(page);
    await waitIdle(page);
    expect((await file(page, 'umgeordnet')).list).toEqual(way.file);
    await choose(page, MIDDLE);
    await page.keyboard.press('Delete');
    await waitIdle(page);
    const { list } = await file(page, 'geloescht');
    expect(list).toEqual(way.file.filter(one => one !== M));
    expect(await screen(page)).toEqual(plain(list));
    expect(recorder.toasts.filter(toast => toast.type === 'error')).toEqual([]);
  });
}

test('a text box and a comment beside shapes: after a change of the order each edit reaches its own', async ({ page }, info) => {
  const recorder = await start(page, info);
  await rect(page, LEFT);
  await selectPdfTool(page, 'Text');
  await page.mouse.click(...await at(page, MIDDLE, 420));
  await page.keyboard.type('Textfeld');
  await page.keyboard.press('Control+Enter');
  await waitIdle(page);
  await selectPdfTool(page, 'Comment');
  await page.mouse.click(...await at(page, 640, 420));
  await page.keyboard.type('Notiz');
  await page.keyboard.press('Escape');
  await waitIdle(page);
  await rect(page, RIGHT);
  const kinds = (list: string[]) => list.map(one => `${one.split('@')[0]}${/"([^"]*)"/u.exec(one)?.[1] || ''}`).filter(one => !one.startsWith('Popup'));
  const before = kinds((await file(page, 'vorher')).list);
  // A text box is the page's own text or a FreeText, as the page needs it.
  const shapesAndNote = ['Square', 'Square', 'TextNotiz'];
  expect(before.filter(kind => !kind.startsWith('FreeText')).sort()).toEqual(shapesAndNote);
  await choose(page, RIGHT);
  await page.keyboard.press('Control+Shift+BracketLeft');
  await waitIdle(page);
  expect(plain((await file(page, 'umgeordnet')).list)).toEqual([L, R]);
  // The text box goes, the note stays; then the note goes, the shapes stay.
  await selectPdfTool(page, 'Select');
  const text = (await page.locator('.oo-pdf-object.type-text').boundingBox())!;
  await page.mouse.click(...await at(page, ...FREE));
  await page.mouse.click(text.x + 20, text.y + text.height / 2);
  await expect(page.locator('.oo-pdf-object.type-text.is-selected')).toHaveCount(1);
  await page.keyboard.press('Delete');
  await waitIdle(page);
  const noText = await file(page, 'ohne-textfeld');
  expect(kinds(noText.list).sort()).toEqual(shapesAndNote);
  expect(await extractPdfText(noText.bytes)).not.toContain('Textfeld');
  await choose(page, LEFT);
  await page.keyboard.press('Delete');
  await waitIdle(page);
  const { list } = await file(page, 'ohne-links');
  expect(kinds(list).sort()).toEqual(['Square', 'TextNotiz']);
  expect(plain(list)).toEqual([R]);
  expect(recorder.toasts.filter(toast => toast.type === 'error')).toEqual([]);
});

test('the page\'s own objects: a line goes to the front, another line is deleted', async ({ page }, info) => {
  const recorder = await start(page, info);
  await rect(page, LEFT);
  await rect(page, RIGHT);
  const line = (text: string) => page.locator(`.oo-pdf-textbox[data-source-text*="${text}"]`);
  await selectPdfTool(page, 'Select');
  await line('First').click();
  await page.keyboard.press('Control+Shift+BracketRight');
  await waitIdle(page);
  await page.mouse.click(...await at(page, ...FREE));
  await line('Second').click();
  await page.keyboard.press('Delete');
  await waitIdle(page);
  const { bytes, list } = await file(page, 'original');
  const text = await extractPdfText(bytes);
  expect(text).toContain('First line');
  expect(text).not.toContain('Second line');
  expect(plain(list)).toEqual([L, R]);
  expect(recorder.toasts.filter(toast => toast.type === 'error')).toEqual([]);
});

test('a stamp, a measurement and a placed image beside shapes: after a change of the order each edit reaches its own', async ({ page }, info) => {
  test.setTimeout(120_000);
  const recorder = await start(page, info);
  const markup = async (name: string) => (await openToolbarPopover(page, 'Markup')).getByRole('button', { name, exact: true }).click();
  await rect(page, LEFT);
  await markup('Stamp');
  await page.mouse.click(...await at(page, 350, 420));
  await waitIdle(page);
  await markup('Distance');
  await page.keyboard.down('Alt');
  for (const x of [560, 760]) await page.mouse.click(...await at(page, x, 420));
  await page.keyboard.up('Alt');
  await waitIdle(page);
  await rect(page, RIGHT);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
  await page.locator('.oo-pdf-shell input[type="file"][accept*="image/"]').first().setInputFiles({ name: 'bild.png', mimeType: 'image/png', buffer: png });
  await expect(page.locator('.oo-pdf-shell').getByText('bild.png', { exact: true }).first()).toBeVisible();
  await page.mouse.click(...await at(page, 750, 200));
  await waitIdle(page);
  const image = page.locator('.oo-pdf-object.type-image');
  await expect(image).toHaveCount(1);
  const kinds = async (name: string) => (await file(page, name)).list.map(one => one.split('@')[0]).filter(kind => kind !== 'Popup').sort();
  const before = await kinds('vorher');
  expect(before.filter(kind => ['Square', 'Line'].includes(kind))).toEqual(['Line', 'Square', 'Square']);
  expect(before).toContain('Stamp');
  await choose(page, RIGHT);
  await page.keyboard.press('Control+Shift+BracketLeft');
  await waitIdle(page);
  const without = (list: string[], kind: string) => { const next = [...list]; next.splice(next.indexOf(kind), 1); return next; };
  // The measurement, then the stamp, then the image: each time only that one goes.
  await selectPdfTool(page, 'Select');
  await page.mouse.click(...await at(page, ...FREE));
  await page.mouse.click(...await at(page, 600, 420));
  await page.keyboard.press('Delete');
  await waitIdle(page);
  const noLine = without(before, 'Line');
  expect(await kinds('ohne-mass')).toEqual(noLine);
  await page.mouse.click(...await at(page, 350, 420));
  await page.keyboard.press('Delete');
  await waitIdle(page);
  const noStamp = without(noLine, 'Stamp');
  expect(await kinds('ohne-stempel')).toEqual(noStamp);
  const picture = (await image.boundingBox())!;
  await page.mouse.click(...await at(page, ...FREE));
  await page.mouse.click(picture.x + picture.width / 2, picture.y + picture.height / 2);
  await page.keyboard.press('Delete');
  await waitIdle(page);
  const { bytes, list } = await file(page, 'ohne-bild');
  expect(plain(list)).toEqual([L, R]);
  const again = info.outputPath('ohne-bild.pdf');
  writeFileSync(again, bytes);
  await openPdf(page, again);
  await expect(page.locator('.oo-pdf-object.type-image, .oo-pdf-imagebox')).toHaveCount(0);
  expect(await screen(page)).toEqual([L, R]);
  expect(recorder.toasts.filter(toast => toast.type === 'error')).toEqual([]);
});
