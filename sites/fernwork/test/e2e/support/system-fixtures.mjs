// Synthetic PDFs for the bug-finding system (PDF-T8): small, deterministic, built with pdf-lib on demand into
// test/fixtures/ (gitignored). They stand in for the private plans so the checks run on every machine:
//   system-plan.pdf      3 landscape pages, text and line work on each, a scale bar (page commands, writes, lint)
//   system-cad-scale.pdf 1 page whose drawing carries its own CAD viewport /VP with a 1:499.5 /Measure (PDF-F10)
//   system-dense.pdf     1 page with more page objects than the editor inspects at once (progressive banner, PDF-F11)
//   system-dense-2p.pdf  a text cover page, then the dense page (page commands on dense plans, PDF-F15)
//   system-pages-100.pdf 100 office pages (text, a small table): opening a long document (PDF-P3)
//   system-embedded-font.pdf one page of text in an embedded non-standard font (DejaVu Serif, "… (from the PDF)")
//   system-dense-40k.pdf 1 page with 40 000 path objects, all inspected at once (Properties on a dense page, PDF-F47)
//   system-dense-36k.pdf 1 page with 36 000 path objects, all in view at the opening zoom: Ctrl+A selects them all, as on
//                        the map of the real plan (36 227); -2k, -8k, -16k the same with fewer (the curve of that time)
//   system-dense-text-last.pdf 1 page with 50 040 path objects, then three text lines along the bottom edge: a page just over the batch limit
//                        whose texts lie in its last batch (a command on such a page, U1c review F7)
//   system-dense-text-last-2p.pdf the same page twice (two pages whose text-only inspection can fail, review U1d4)
//   system-labels.pdf    1 A0 plan page with 3000 text labels and 3000 framed shapes (Ctrl+A on a labelled plan, PDF-F47)
//   system-mixed-sizes.pdf 3 pages of different size and orientation (A4 portrait letter, A4 landscape plan, small portrait note): a page
//                        shown with the picture of another page is stretched, which a plan of equal pages hides (page commands and Undo)
//   system-colour-plan.pdf 1 page of saturated colour fields (red like the editor's default measurement colour, green, blue,
//                        black hatching, grey): a new measurement or markup in its default colour must show on every one (PDF-F45)
// Run directly (`node test/e2e/support/system-fixtures.mjs`) to (re)build them.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFArray, PDFDocument, PDFName, PDFString, StandardFonts, rgb } from 'pdf-lib';

const here = dirname(fileURLToPath(import.meta.url));
export const SYSTEM_FIXTURES = resolve(here, '..', '..', 'fixtures');
const VERSION = 'v2';

function outPath(name) {
  return join(SYSTEM_FIXTURES, name.replace(/\.pdf$/, `.${VERSION}.pdf`));
}

async function planPdf() {
  const pdf = await PDFDocument.create();
  pdf.setTitle('System plan fixture');
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  for (let index = 0; index < 3; index += 1) {
    const page = pdf.addPage([842, 595]);
    page.drawText(`Plan sheet ${index + 1}`, { x: 60, y: 530, size: 28, font: bold, color: rgb(0.1, 0.1, 0.1) });
    page.drawText(`CAD plan ${index + 1}: Flurstueck 4711, Massstab 1:500`, { x: 60, y: 495, size: 14, font });
    page.drawText('Editable text line for the write checks', { x: 60, y: 470, size: 12, font });
    // Line work like a plan: a building, a parcel, hatching.
    page.drawRectangle({ x: 300, y: 180, width: 220, height: 140, borderColor: rgb(0.8, 0.1, 0.1), borderWidth: 2,
      color: rgb(1, 0.85, 0.85) });
    page.drawRectangle({ x: 120, y: 90, width: 600, height: 320, borderColor: rgb(0.1, 0.2, 0.8), borderWidth: 1.5 });
    // Three filled shapes stacked on one spot (objects at one point: the phone's "next object" controls).
    page.drawRectangle({ x: 560, y: 220, width: 120, height: 120, color: rgb(0.85, 0.9, 1) });
    page.drawRectangle({ x: 580, y: 240, width: 80, height: 80, color: rgb(0.6, 0.75, 1) });
    page.drawEllipse({ x: 620, y: 280, xScale: 25, yScale: 25, color: rgb(0.3, 0.5, 0.9) });
    for (let i = 0; i < 24; i += 1) {
      page.drawLine({ start: { x: 130 + i * 24, y: 100 }, end: { x: 150 + i * 24, y: 160 }, thickness: 0.5,
        color: rgb(0.2, 0.6, 0.2) });
    }
    // Scale bar 0 to 10 m at 1:500 (10 m = 20 mm = 56.69 pt).
    page.drawLine({ start: { x: 600, y: 60 }, end: { x: 656.69, y: 60 }, thickness: 2, color: rgb(0, 0, 0) });
    page.drawText('0', { x: 597, y: 66, size: 8, font });
    page.drawText('10 m', { x: 646, y: 66, size: 8, font });
  }
  return pdf.save({ useObjectStreams: false });
}

async function cadScalePdf() {
  const pdf = await PDFDocument.create();
  pdf.setTitle('CAD viewport fixture');
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([842, 595]);
  page.drawText('CAD plot with its own viewport (1:499.5)', { x: 40, y: 560, size: 14, font });
  page.drawRectangle({ x: 40, y: 40, width: 762, height: 500, borderColor: rgb(0, 0, 0), borderWidth: 1 });
  for (let i = 0; i < 20; i += 1) {
    page.drawLine({ start: { x: 60 + i * 36, y: 80 }, end: { x: 60 + i * 36, y: 500 }, thickness: 0.4, color: rgb(0.3, 0.3, 0.3) });
  }
  // Exporters write the drawing area as a viewport with a measure that is close to, but not exactly, the plotted
  // ratio (here 1:499.5). Real length per point in metres: 499.5 * 0.0254 / 72.
  const context = pdf.context;
  const numberFormat = (unit, conversion) => context.obj({ Type: 'NumberFormat', U: PDFString.of(unit), C: conversion, D: 100, F: 'D' });
  const factor = 499.5 * 0.0254 / 72;
  const measure = context.obj({
    Type: 'Measure', Subtype: 'RL', R: PDFString.of('1:499.50'),
    X: [numberFormat('m', factor)], Y: [numberFormat('m', factor)], D: [numberFormat('m', 1)],
    A: [numberFormat('sq m', 1)], T: [numberFormat('°', 1)],
  });
  const viewport = context.obj({ Type: 'Viewport', BBox: [40, 40, 802, 540], Name: PDFString.of('Layout1'), Measure: measure });
  page.node.set(PDFName.of('VP'), context.obj([viewport]));
  return pdf.save({ useObjectStreams: false });
}

async function densePdf(count = 52_000, { cover = false } = {}) {
  const pdf = await PDFDocument.create();
  pdf.setTitle('Dense objects fixture');
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  if (cover) {
    const first = pdf.addPage([842, 595]);
    first.drawText('Cover sheet: Mitteilung geplanter Arbeiten', { x: 60, y: 520, size: 18, font });
    first.drawText('Anlage: CAD plan', { x: 60, y: 490, size: 12, font });
  }
  const page = pdf.addPage([842, 595]);
  page.drawText(`Dense map: ${count} separate path objects`, { x: 40, y: 565, size: 14, font });
  // One short stroked path per object, like the hatching of a vector map.
  const ops = [];
  for (let i = 0; i < count; i += 1) {
    const x = 20 + (i % 400) * 2;
    const y = 30 + Math.floor(i / 400) * 4;
    ops.push(`${x} ${y} m ${x + 1.5} ${y + 3} l S`);
  }
  const stream = context => context.flateStream(`q 0.2 0.4 0.2 RG 0.3 w\n${ops.join('\n')}\nQ\n`);
  const contents = pdf.context.register(stream(pdf.context));
  const existing = page.node.Contents();
  page.node.set(PDFName.of('Contents'), pdf.context.obj(existing ? [existing, contents] : [contents]));
  return pdf.save({ useObjectStreams: false });
}

/** DENSE_TEXT_LAST: strokes first, the texts at the end of the page's object list (below the strokes, baseline 12: the batch banner lies over the page's top). */
export const DENSE_TEXT_LAST = Object.freeze({ paths: 50_040, texts: Object.freeze([
  Object.freeze({ text: 'Beschriftung Nord', x: 60, y: 12 }),
  Object.freeze({ text: 'Beschriftung Mitte', x: 320, y: 12 }),
  Object.freeze({ text: 'Beschriftung Ost', x: 580, y: 12 }),
]), size: 12 });
async function denseTextLastPdf(pageCount = 1) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const ops = [];
  for (let i = 0; i < DENSE_TEXT_LAST.paths; i += 1) {
    const x = 20 + (i % 400) * 2;
    const y = 30 + Math.floor(i / 400) * 4;
    ops.push(`${x} ${y} m ${x + 1.5} ${y + 3} l S`);
  }
  const strokes = pdf.context.register(pdf.context.flateStream(`q 0.2 0.4 0.2 RG 0.3 w\n${ops.join('\n')}\nQ\n`));
  for (let index = 0; index < pageCount; index += 1) {
    const page = pdf.addPage([842, 595]);
    for (const { text, x, y } of DENSE_TEXT_LAST.texts) page.drawText(text, { x, y, size: DENSE_TEXT_LAST.size, font });
    // The strokes before the texts' streams: the texts are the last objects of the page.
    const existing = page.node.Contents();
    const parts = !existing ? [] : existing instanceof PDFArray ? existing.asArray() : [existing];
    page.node.set(PDFName.of('Contents'), pdf.context.obj([strokes, ...parts]));
  }
  return pdf.save({ useObjectStreams: false });
}

/** A labelled plan like CAD plan, five times as many objects: 3000 text labels and 3000 framed shapes (PDF-F47). */
async function labelsPdf(count = 3000) {
  const pdf = await PDFDocument.create();
  pdf.setTitle('Labelled plan fixture');
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([3370, 2384]);
  for (let i = 0; i < count; i += 1) {
    const x = 30 + (i % 60) * 54;
    const y = 40 + Math.floor(i / 60) * 46;
    page.drawText(`L${i + 1} 1,5m`, { x, y: y + 20, size: 7, font });
    // A framed shape (a path, not a straight line: selected alone it has a rotate handle and the path badge).
    page.drawRectangle({ x, y, width: 40, height: 12, borderColor: rgb(0.2, 0.3, 0.8), borderWidth: 0.6 });
  }
  return pdf.save({ useObjectStreams: false });
}

/** Pages of different size: a stretched or swapped page picture shows as a wrong aspect ratio. */
async function mixedSizesPdf() {
  const pdf = await PDFDocument.create();
  pdf.setTitle('Mixed page sizes fixture');
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const letter = pdf.addPage([595, 842]);
  letter.drawText('Cover letter (portrait)', { x: 60, y: 760, size: 22, font: bold });
  for (let i = 0; i < 18; i += 1) letter.drawText(`Line ${i + 1} of the cover letter with some text to look at`, { x: 60, y: 700 - i * 20, size: 11, font });
  const plan = pdf.addPage([842, 595]);
  plan.drawText('Plan (landscape)', { x: 60, y: 540, size: 22, font: bold });
  plan.drawRectangle({ x: 120, y: 120, width: 560, height: 340, borderColor: rgb(0.1, 0.2, 0.8), borderWidth: 2, color: rgb(0.9, 0.95, 1) });
  plan.drawEllipse({ x: 400, y: 290, xScale: 120, yScale: 80, color: rgb(0.85, 0.2, 0.2) });
  const note = pdf.addPage([400, 560]);
  note.drawText('Note (small portrait)', { x: 40, y: 500, size: 18, font: bold });
  note.drawRectangle({ x: 40, y: 80, width: 320, height: 380, borderColor: rgb(0.1, 0.5, 0.2), borderWidth: 2 });
  return pdf.save({ useObjectStreams: false });
}

/** A coloured plan: large saturated fields, one of them in exactly the editor's default measurement colour (#e03131). */
async function colourPlanPdf() {
  const pdf = await PDFDocument.create();
  pdf.setTitle('Colour plan fixture');
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([842, 595]);
  page.drawText('Colour plan: Gebaeude rot, Gruenflaeche, Wasser', { x: 40, y: 560, size: 14, font });
  const field = (x, y, width, height, color) => page.drawRectangle({ x, y, width, height, color, borderColor: rgb(0.1, 0.1, 0.1), borderWidth: 0.6 });
  field(60, 280, 330, 230, rgb(224 / 255, 49 / 255, 49 / 255)); // the building, in the default measurement colour
  field(430, 280, 330, 230, rgb(0.18, 0.54, 0.27)); // green
  field(60, 40, 330, 210, rgb(0.11, 0.45, 0.84)); // water
  field(430, 40, 330, 210, rgb(0.97, 0.82, 0.2)); // yellow
  // Dense black and red hatching over the building and a grey road: a measurement in the editor's colour hides among them.
  for (let i = 0; i < 55; i += 1) {
    page.drawLine({ start: { x: 60 + i * 5.5, y: 280 }, end: { x: 60 + i * 5.5 + 20, y: 510 }, thickness: 0.4, color: rgb(0.55, 0.1, 0.1) });
  }
  page.drawRectangle({ x: 60, y: 255, width: 700, height: 20, color: rgb(0.55, 0.55, 0.55) });
  return pdf.save({ useObjectStreams: false });
}

/** A long office document: 100 A4 pages of headings, paragraphs and a small table each (opening long files, PDF-P3). */
async function pagesPdf(count = 100) {
  const pdf = await PDFDocument.create();
  pdf.setTitle('Long document fixture');
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const words = 'Der Bauherr beantragt die Genehmigung fuer den Neubau eines Wohnhauses mit Garage auf dem Flurstueck'.split(' ');
  for (let index = 0; index < count; index += 1) {
    const page = pdf.addPage([595, 842]);
    page.drawText(`Section ${index + 1}: Baubeschreibung`, { x: 60, y: 770, size: 18, font: bold });
    for (let line = 0; line < 30; line += 1) {
      const text = Array.from({ length: 12 }, (_, w) => words[(index + line + w) % words.length]).join(' ');
      page.drawText(text, { x: 60, y: 735 - line * 15, size: 10, font });
    }
    for (let row = 0; row < 4; row += 1) {
      for (let col = 0; col < 3; col += 1) {
        page.drawRectangle({ x: 60 + col * 160, y: 200 - row * 24, width: 160, height: 24, borderColor: rgb(0.3, 0.3, 0.3), borderWidth: 0.5 });
        page.drawText(`Zeile ${row + 1} / ${col + 1}`, { x: 66 + col * 160, y: 208 - row * 24, size: 9, font });
      }
    }
    page.drawText(`Seite ${index + 1} von ${count}`, { x: 270, y: 40, size: 8, font });
  }
  return pdf.save({ useObjectStreams: false });
}

/** The page of pdf-edit-embedded-font.pdf.base64 (text in the embedded DejaVu Serif): the font list names it "(from the PDF)". */
async function embeddedFontPdf() {
  return Buffer.from(readFileSync(join(SYSTEM_FIXTURES, 'pdf-edit-embedded-font.pdf.base64'), 'utf8'), 'base64');
}

const BUILDERS = {
  'system-embedded-font.pdf': embeddedFontPdf,
  'system-plan.pdf': planPdf,
  'system-cad-scale.pdf': cadScalePdf,
  'system-dense.pdf': () => densePdf(),
  'system-dense-2p.pdf': () => densePdf(52_000, { cover: true }),
  'system-pages-100.pdf': () => pagesPdf(),
  'system-labels.pdf': () => labelsPdf(),
  'system-dense-40k.pdf': () => densePdf(40_000),
  'system-dense-36k.pdf': () => densePdf(36_000),
  'system-dense-16k.pdf': () => densePdf(16_000),
  'system-dense-8k.pdf': () => densePdf(8_000),
  'system-dense-2k.pdf': () => densePdf(2_000),
  'system-dense-text-last.pdf': () => denseTextLastPdf(),
  'system-dense-text-last-2p.pdf': () => denseTextLastPdf(2),
  'system-colour-plan.pdf': colourPlanPdf,
  'system-mixed-sizes.pdf': mixedSizesPdf,
};

/** Path of a system fixture, built on first use. */
export async function systemFixture(name) {
  const builder = BUILDERS[name];
  if (!builder) throw new Error(`Unknown system fixture ${name}`);
  const file = outPath(name);
  if (!existsSync(file)) {
    mkdirSync(SYSTEM_FIXTURES, { recursive: true });
    writeFileSync(file, await builder());
  }
  return file;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  for (const name of Object.keys(BUILDERS)) console.log(await systemFixture(name));
}
