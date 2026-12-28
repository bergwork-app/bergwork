import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { PDFDocument, PDFName } from 'pdf-lib';
import { decodePng } from '../helpers/drag-composition-pixels';
import { clickAndDownload, openPdfTools, selectAllObjects, uploadPdf } from './util';
import { settle, surfaceOf } from './support/text-over-shape';

// Found by the matrix (apps/bergwork-pdf/tests/matrix, 2026-12-22): text that is filled and outlined (render mode 2, a
// bold the font does not have) and drawn in a scaled coordinate system, as macOS prints. Changing anything else on the
// page drew it four times as heavy: on screen, in the saved file and still after Undo. Text used as a clip (a colour or
// picture inside letters) lost the clip the same way. The core's cases: test/unit/pdf-editor/pdf-rewritten-text-keeps-its-stroke.

type Box = { x: number; y: number; w: number; h: number }; // pt from the top left of a 595 x 842 page
const LINE: Box = { x: 40, y: 140, w: 450, h: 70 }; // the scaled outlined line; the shape is at 60..180 x 302..362
const SHAPE = { x: 120, y: 332 };
const PLAIN = { x: 120, y: 238 };

async function fixture(info: TestInfo, name: string, content: string) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([595, 842]);
  const font = (BaseFont: string) => pdf.context.register(pdf.context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont, Encoding: 'WinAnsiEncoding' }));
  page.node.set(PDFName.of('Resources'), pdf.context.obj({ Font: { F1: font('Helvetica'), F2: font('Helvetica-Bold') } }));
  page.node.set(PDFName.of('Contents'), pdf.context.register(pdf.context.stream(`${content}\n0.2 0.4 0.8 rg 60 480 120 60 re f\n`)));
  const file = info.outputPath(`${name}.pdf`);
  writeFileSync(file, await pdf.save({ useObjectStreams: false }));
  return file;
}
// The page of apps/bergwork-pdf/tests/corpus/office/umrandeter-text.quartz.pdf (that folder does not go to Oracle).
const outlinedText = (info: TestInfo) => fixture(info, 'outlined-text', [
  'q 0.5 w 2 Tr BT /F1 24 Tf 60 740 Td (Umrandet in voller Groesse) Tj ET Q',
  'q 0.24 0 0 0.24 0 0 cm 2.1 w 2 Tr BT /F1 100 Tf 250 2750 Td (Umrandet, verkleinert) Tj ET Q',
  'BT /F1 12 Tf 60 600 Td (Eine gewoehnliche Zeile darunter.) Tj ET',
].join('\n'));
const clippedText = (info: TestInfo) => fixture(info, 'clipped-text',
  'q 7 Tr BT /F2 48 Tf 60 660 Td (Farbe im Text) Tj ET 0 0.5 0.2 rg 40 640 450 60 re f Q');

/** Ink of a box as poppler draws it: another program than the editor's. */
function popplerInk(pdf: string, out: string, box: Box) {
  const at = (value: number) => String(value * 2);
  execFileSync('pdftoppm', ['-r', '144', '-singlefile', '-x', at(box.x), '-y', at(box.y), '-W', at(box.w), '-H', at(box.h), '-gray', pdf, out]);
  const image = readFileSync(`${out}.pgm`);
  const header = /^P5\s+\d+\s+\d+\s+\d+\s/.exec(image.toString('latin1', 0, 40))![0].length;
  return image.subarray(header).reduce((sum, value) => sum + 255 - value, 0) / 255;
}

async function open(page: Page, file: string) {
  await page.goto('/');
  await page.evaluate(() => { localStorage.clear(); localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); localStorage.setItem('oo-cookie-dismissed-v1', '1'); });
  await page.reload();
  await openPdfTools(page, 'document');
  await uploadPdf(page, file);
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.status || ''), { timeout: 60_000 }).toBe('open');
  await selectAllObjects(page);
  await settle(page);
}

const point = async (page: Page, x: number, y: number) => {
  const box = (await surfaceOf(page).boundingBox())!;
  return { x: box.x + box.width * x / 595, y: box.y + box.height * y / 842 };
};

/** The page's pixels in a box, with nothing selected. */
async function screen(page: Page, info: TestInfo, name: string, box: Box) {
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.mouse.move(4, 4);
  await settle(page);
  const from = await point(page, box.x, box.y);
  const to = await point(page, box.x + box.w, box.y + box.h);
  const picture = decodePng(await page.screenshot({ path: info.outputPath(`${name}.png`),
    clip: { x: Math.round(from.x), y: Math.round(from.y), width: Math.round(to.x - from.x), height: Math.round(to.y - from.y) } }));
  let ink = 0;
  for (let i = 0; i < picture.rgba.length; i += 4) ink += 255 - (picture.rgba[i] + picture.rgba[i + 1] + picture.rgba[i + 2]) / 3;
  return { ink: ink / 255, bytes: Buffer.from(picture.rgba) };
}

async function save(page: Page, info: TestInfo, name: string, box: Box) {
  const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), name);
  writeFileSync(info.outputPath(`${name}.pdf`), bytes);
  return popplerInk(info.outputPath(`${name}.pdf`), info.outputPath(name), box);
}

const near = (value: number, reference: number, what: string, tolerance = 0.03) => {
  expect(value / reference, what).toBeGreaterThan(1 - tolerance);
  expect(value / reference, what).toBeLessThan(1 + tolerance);
};
// The clip is saved as the outlines the editor shows. The fixture's font is not embedded, so poppler draws the source
// with a substitute of its own, 3 % heavier. The lost clip had 6.6 times the ink.
const CLIP_IN_POPPLER = 0.06;

// Moving a shape is not among them: that write only wraps the shape and leaves every other byte alone.
for (const { title, file, at: target, change, paperTolerance } of [
  { title: 'deleting a shape', file: outlinedText, at: SHAPE, change: async (page: Page) => { await page.keyboard.press('Delete'); }, paperTolerance: undefined },
  { title: 'moving another line', file: outlinedText, at: PLAIN, change: async (page: Page) => { for (let i = 0; i < 3; i += 1) await page.keyboard.press('ArrowRight'); }, paperTolerance: undefined },
  { title: 'deleting a shape, colour inside letters', file: clippedText, at: SHAPE, change: async (page: Page) => { await page.keyboard.press('Delete'); }, paperTolerance: CLIP_IN_POPPLER },
]) {
  test(`${title} leaves the other text as it was, Undo restores the picture`, async ({ page }, info) => {
    const pdf = await file(info);
    await open(page, pdf);
    const paper = popplerInk(pdf, info.outputPath('paper-before'), LINE);
    const before = await screen(page, info, 'before', LINE);
    expect(before.ink, 'the line is there').toBeGreaterThan(300);
    const at = await point(page, target.x, target.y);
    await page.mouse.click(at.x, at.y);
    await change(page);
    await settle(page);
    const undo = page.getByRole('button', { name: 'Undo', exact: true });
    await expect(undo).toBeEnabled();
    near((await screen(page, info, 'after', LINE)).ink, before.ink, 'ink of the untouched line on screen');
    near(await save(page, info, 'changed', LINE), paper, 'ink of the untouched line in the saved file', paperTolerance);
    while (await undo.isEnabled()) { await undo.click(); await settle(page); }
    const undone = await screen(page, info, 'undone', LINE);
    expect(undone.bytes.equals(before.bytes), 'Undo restores every pixel').toBe(true);
    near(await save(page, info, 'undone-saved', LINE), paper, 'ink of the line in the file saved after Undo', paperTolerance);
  });
}

test('typing in outlined text keeps its weight', async ({ page }, info) => {
  const pdf = await outlinedText(info);
  await open(page, pdf);
  const paper = popplerInk(pdf, info.outputPath('paper-before'), LINE);
  const at = await point(page, 150, 177);
  await page.mouse.dblclick(at.x, at.y, { delay: 40 });
  await page.keyboard.press('End');
  await page.keyboard.type('.', { delay: 60 });
  await page.keyboard.press('Escape');
  await settle(page);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();
  const typed = await save(page, info, 'typed', LINE);
  // The full stop adds under 2 % ink; the pen in page units added about 40 %.
  expect(typed / paper).toBeGreaterThan(0.95);
  expect(typed / paper).toBeLessThan(1.06);
});
