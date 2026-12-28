import { expect, test, type Locator, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { degrees, PDFDocument, PDFName, PDFString, StandardFonts, rgb } from 'pdf-lib';
import {
  clickAndDownload, openDetails, openLayers, openPdfJsNodeDocument, openPdfTools, resetAppState, selectAllObjects,
  uploadPdf,
} from './util';

// pdf note moved-text-leaves-link-behind (release blocker, group block): a line with a link annotation is moved and
// its clickable area has to go with it, in the PDF (/Rect, read here by PDF.js like another viewer would), in the
// editor (the link layer's area) and through Undo, Redo, save and a cold reopen. The link of another line stays.
// Before the fix the text moved and the /Rect stayed where it was.

const LINKED = 'Open the website';
const OTHER = 'Jump to chapter two';
const URL = 'https://example.com/moved-link';

async function linkFixture(path: string, { rotation = 0 } = {}) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const first = doc.addPage([420, 560]);
  const second = doc.addPage([420, 560]);
  if (rotation) first.setRotation(degrees(rotation));
  first.drawText(LINKED, { x: 40, y: 420, size: 14, font, color: rgb(0, 0, 0.8) });
  first.drawText(OTHER, { x: 40, y: 300, size: 14, font, color: rgb(0, 0, 0.8) });
  first.drawText('Plain words without a link', { x: 40, y: 200, size: 14, font, color: rgb(0, 0, 0) });
  second.drawText('Chapter two', { x: 40, y: 500, size: 18, font, color: rgb(0, 0, 0) });
  const annotation = (rect: number[], extra: Record<string, unknown>) => doc.context.register(doc.context.obj({
    Type: 'Annot', Subtype: 'Link', Rect: rect, Border: [0, 0, 0], ...extra,
  }));
  first.node.set(PDFName.of('Annots'), doc.context.obj([
    annotation([38, 414, 160, 434], { A: doc.context.obj({ Type: 'Action', S: 'URI', URI: PDFString.of(URL) }) }),
    annotation([38, 294, 180, 314], { Dest: [second.ref, PDFName.of('XYZ'), 0, 560, null] }),
  ]));
  writeFileSync(path, await doc.save({ useObjectStreams: false }));
}

type FileState = { linked: number[]; other: number[]; linkedLink: number[]; otherLink: number[] };

// What another viewer reads from the saved file: where the two lines start and where their link areas are.
async function fileState(bytes: Uint8Array): Promise<FileState> {
  const pdf = await openPdfJsNodeDocument(bytes);
  try {
    const page = await pdf.getPage(1);
    const items = (await page.getTextContent()).items as any[];
    const start = (text: string) => {
      const item = items.find(entry => String(entry.str || '').startsWith(text.split(' ')[0]));
      expect(item, `${text} is in the saved file`).toBeTruthy();
      return [Number(item.transform[4]), Number(item.transform[5])];
    };
    const links = ((await page.getAnnotations()) as any[]).filter(entry => entry.subtype === 'Link');
    expect(links).toHaveLength(2);
    const linkedLink = links.find(entry => (entry.url || entry.unsafeUrl) === URL);
    const otherLink = links.find(entry => entry.dest);
    expect(linkedLink && otherLink, 'both links are still in the file').toBeTruthy();
    return { linked: start(LINKED), other: start(OTHER), linkedLink: linkedLink.rect, otherLink: otherLink.rect };
  } finally {
    await pdf.destroy();
  }
}

// The link area keeps its place on its line: same offset from the line start as in the original (-2, -6).
function expectLinkOnLine(state: FileState, label: string) {
  expect(Math.abs(state.linkedLink[0] - state.linked[0] - -2), `${label}: link left edge on its line ` +
    JSON.stringify(state)).toBeLessThan(0.75);
  expect(Math.abs(state.linkedLink[1] - state.linked[1] - -6), `${label}: link bottom on its line ` +
    JSON.stringify(state)).toBeLessThan(0.75);
  expect(state.linkedLink[2] - state.linkedLink[0]).toBeCloseTo(122, 1);
  expect(state.linkedLink[3] - state.linkedLink[1]).toBeCloseTo(20, 1);
  // The other line and its link did not move.
  expect(state.other[0]).toBeCloseTo(40, 1);
  expect(state.other[1]).toBeCloseTo(300, 1);
  expect(state.otherLink.map(value => Math.round(value * 100) / 100), `${label}: the other link stays`)
    .toEqual([38, 294, 180, 314]);
}

const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));

async function committed(page: Page, before: number) {
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBeGreaterThan(before);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/u, { timeout: 60_000 });
  await expect(page.getByText(/Applying (change|\d+ changes)/u)).toHaveCount(0, { timeout: 60_000 });
  expect(await page.evaluate(() => (window as any).__fernworkLastLivePdfError || '')).toBe('');
}

// The download lands in the shared artifacts folder: a name per worker process, else parallel repeats overwrite each
// other's file while it is read (an empty PDF).
const save = async (page: Page, name: string) => new Uint8Array((await clickAndDownload(page,
  () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), `${name}-${process.pid}`)).bytes);

async function open(page: Page, file: string) {
  await uploadPdf(page, file);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
  await selectAllObjects(page);
  const sheet = page.locator('.oo-pdf-sheet').first();
  const line = sheet.locator(`.oo-pdf-textbox[data-source-text="${LINKED}"]`).first();
  const link = sheet.locator('.oo-pdf-link.is-external').first();
  await expect(line).toBeVisible({ timeout: 30_000 });
  await expect(link).toHaveCount(1, { timeout: 30_000 });
  // Outlines on, so the pictures show where the clickable area is (a pure view option).
  const outlines = page.getByRole('button', { name: 'Show link outlines' });
  if (await outlines.isVisible()) await outlines.click();
  return { sheet, line, link };
}

// Where the editor's link area sits relative to its line (screen pixels).
async function editorOffset(line: Locator, link: Locator) {
  const text = (await line.boundingBox())!;
  const area = (await link.boundingBox())!;
  return { dx: area.x - text.x, dy: (area.y + area.height / 2) - (text.y + text.height / 2) };
}

async function expectEditorLinkOnLine(line: Locator, link: Locator, original: { dx: number; dy: number }, label: string) {
  await expect.poll(async () => {
    const now = await editorOffset(line, link);
    return Math.abs(now.dx - original.dx) < 4 && Math.abs(now.dy - original.dy) < 4 ? 'on its line' : JSON.stringify(now);
  }, { timeout: 15_000, message: `${label}: the editor's link area follows the line` }).toBe('on its line');
}

async function drag(page: Page, line: Locator, dx: number, dy: number) {
  const before = await revision(page);
  const box = (await line.boundingBox())!;
  const start = { x: box.x + box.width * 0.4, y: box.y + box.height / 2 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + dx, start.y + dy, { steps: 12 });
  await page.mouse.up();
  await committed(page, before);
  await expect(line).toHaveClass(/is-selected/u);
}

test('a moved line takes its link area along: mouse, arrow keys, X field, Undo, Redo, save and reopen', async ({ page }, info) => {
  test.setTimeout(300_000);
  const fixture = info.outputPath('moved-link.pdf');
  await linkFixture(fixture);
  await resetAppState(page);
  await openPdfTools(page, 'document');
  const { sheet, line, link } = await open(page, fixture);
  const original = await editorOffset(line, link);
  await sheet.screenshot({ path: info.outputPath('1-original.png') });

  // Mouse.
  await drag(page, line, 70, 60);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);
  await sheet.screenshot({ path: info.outputPath('2-moved.png') });
  const moved = await fileState(await save(page, 'moved-link-mouse'));
  expect(moved.linked[0], 'the line moved').toBeGreaterThan(60);
  expectLinkOnLine(moved, 'mouse');
  await expectEditorLinkOnLine(line, link, original, 'mouse');

  // Undo puts both back in one step, Redo moves both again.
  let before = await revision(page);
  await page.keyboard.press('Control+z');
  await committed(page, before);
  const undone = await fileState(await save(page, 'moved-link-undone'));
  expect(undone.linked[0]).toBeCloseTo(40, 1);
  expect(undone.linkedLink.map(value => Math.round(value * 100) / 100)).toEqual([38, 414, 160, 434]);
  expectLinkOnLine(undone, 'undo');
  await expectEditorLinkOnLine(line, link, original, 'undo');
  before = await revision(page);
  await page.keyboard.press('Control+Shift+z');
  await committed(page, before);
  const redone = await fileState(await save(page, 'moved-link-redone'));
  expect(redone.linked[0]).toBeCloseTo(moved.linked[0], 1);
  expectLinkOnLine(redone, 'redo');
  await expectEditorLinkOnLine(line, link, original, 'redo');

  // Arrow keys.
  await page.keyboard.press('Escape');
  await line.focus();
  before = await revision(page);
  await page.keyboard.press('Shift+ArrowRight');
  await committed(page, before);
  before = await revision(page);
  await page.keyboard.press('Shift+ArrowUp');
  await committed(page, before);
  const nudged = await fileState(await save(page, 'moved-link-arrows'));
  expect(Math.abs(nudged.linked[0] - redone.linked[0]) + Math.abs(nudged.linked[1] - redone.linked[1]),
    'the arrow keys moved the line').toBeGreaterThan(4);
  expectLinkOnLine(nudged, 'arrow keys');
  await expectEditorLinkOnLine(line, link, original, 'arrow keys');

  // The X field in Properties.
  await expect(line).toHaveClass(/is-selected/u);
  await openLayers(page, 'Properties');
  await openDetails(page.locator('.oo-pdf-geometry-section'));
  const x = page.getByRole('group', { name: 'Position and size' }).getByLabel('X', { exact: true });
  const x0 = Number(await x.inputValue());
  before = await revision(page);
  await x.fill(String(x0 + 30));
  await x.press('Enter');
  await committed(page, before);
  const typed = await fileState(await save(page, 'moved-link-x'));
  expect(typed.linked[0] - nudged.linked[0], 'the X field moved the line').toBeGreaterThan(20);
  expectLinkOnLine(typed, 'X field');
  await expectEditorLinkOnLine(line, link, original, 'X field');
  await sheet.screenshot({ path: info.outputPath('3-moved-x.png') });

  // Cold reopen of the saved file (a new document, its own session): the link sits on its line in the editor and goes
  // along with the next move.
  const savedPath = info.outputPath('moved-link-saved.pdf');
  writeFileSync(savedPath, await save(page, 'moved-link-saved'));
  await page.keyboard.press('Escape');
  const reopened = await open(page, savedPath);
  await expectEditorLinkOnLine(reopened.line, reopened.link, original, 'reopened');
  await drag(page, reopened.line, -40, 50);
  await page.keyboard.press('Escape');
  await expectEditorLinkOnLine(reopened.line, reopened.link, original, 'reopened and moved');
  await reopened.sheet.screenshot({ path: info.outputPath('4-reopened-moved.png') });
  const again = await fileState(await save(page, 'moved-link-reopened'));
  expect(Math.abs(again.linked[0] - typed.linked[0]), 'the reopened line moved').toBeGreaterThan(20);
  expectLinkOnLine(again, 'reopened');
});

test('on a turned page the moved line takes its link area along, and Undo brings both back', async ({ page }, info) => {
  test.setTimeout(180_000);
  const fixture = info.outputPath('moved-link-turned.pdf');
  await linkFixture(fixture, { rotation: 90 });
  await resetAppState(page);
  await openPdfTools(page, 'document');
  const { sheet, line, link } = await open(page, fixture);
  const original = await editorOffset(line, link);
  await drag(page, line, 60, 50);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);
  await sheet.screenshot({ path: info.outputPath('turned-moved.png') });
  const moved = await fileState(await save(page, 'moved-link-turned'));
  expect(Math.abs(moved.linked[0] - 40) + Math.abs(moved.linked[1] - 420), 'the line moved').toBeGreaterThan(20);
  expectLinkOnLine(moved, 'turned page');
  await expectEditorLinkOnLine(line, link, original, 'turned page');

  const before = await revision(page);
  await page.keyboard.press('Control+z');
  await committed(page, before);
  const undone = await fileState(await save(page, 'moved-link-turned-undone'));
  expect(undone.linkedLink.map(value => Math.round(value * 100) / 100)).toEqual([38, 414, 160, 434]);
  expectLinkOnLine(undone, 'turned page undo');
});
