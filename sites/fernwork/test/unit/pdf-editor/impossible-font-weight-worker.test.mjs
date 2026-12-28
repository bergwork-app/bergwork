import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, afterEach, before, test } from 'node:test';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { emboldenTrueType } from '../../../../../packages/pdf-editor/src/pdf-editor/ocr/truetype-embolden.js';
import { inspectionWorker } from '../../helpers/inspection-worker.mjs';

// pdfbox/pdf_GlyphLayoutDIN91379Form.pdf says /StemV 426 for "Arimo-Regular". PDFium reads weight 1844 out of it, the editor took
// the line for bold, and typed anew it was.
let worker;
before(async () => { worker = await inspectionWorker(); });
afterEach(() => worker.closeSessions());
after(() => worker.close());

async function fontOf(name, stem, flags = 32, face = null, thicken = 0) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 200]);
  page.drawText('Latin Letters', { x: 40, y: 100, size: 12, font: await doc.embedFont(StandardFonts.Helvetica) });
  await doc.flush();
  const fonts = page.node.Resources().lookup(PDFName.of('Font'));
  const font = fonts.lookup(fonts.keys()[0]);
  font.set(PDFName.of('Subtype'), PDFName.of('TrueType'));
  font.set(PDFName.of('BaseFont'), PDFName.of(name));
  font.set(PDFName.of('FirstChar'), doc.context.obj(32));
  font.set(PDFName.of('LastChar'), doc.context.obj(126));
  font.set(PDFName.of('Widths'), doc.context.obj(Array(95).fill(556)));
  const file = face && await readFile(new URL(`../../../../../packages/pdf-editor/assets/fallback-fonts/latin/${face}.ttf`, import.meta.url));
  const program = file && emboldenTrueType(new Uint8Array(file), thicken);
  font.set(PDFName.of('FontDescriptor'), doc.context.register(doc.context.obj({ Type: 'FontDescriptor', FontName: name, Flags: flags,
    FontBBox: [-200, -220, 1000, 900], ItalicAngle: 0, Ascent: 905, Descent: -212, CapHeight: 716, StemV: stem,
    ...(program ? { FontFile2: doc.context.register(doc.context.flateStream(program, { Length1: program.length })) } : {}) })));
  const session = worker.open(await doc.save({ useObjectStreams: false }));
  return worker.inspect(session).textLines[0].font;
}

test('a stem no font has says nothing about the weight; the name and the flag still do', async () => {
  const nonsense = await fontOf('Arimo-Regular', 426);
  assert.deepEqual([nonsense.bold, nonsense.weight], [false, null]);
  assert.equal((await fontOf('Arimo-Bold', 426)).bold, true, 'the name');
  assert.equal((await fontOf('Arimo-Regular', 426, 32 + 262144)).bold, true, 'the flag');
  const real = await fontOf('Arimo', 165);
  assert.ok(real.bold && real.weight >= 600 && real.weight <= 1000, `a real bold stem: ${real.weight}`);
  assert.equal((await fontOf('Arimo-Regular', 80)).bold, false);
});

test('a bold stem that neither the name nor the flags confirm is held against the letters of the font', async () => {
  // A plan of 2025: "ArialMT" with StemV 146, "Arial-BoldMT" with 123. B was lit on every line, and a word typed anew made its line bold.
  const regular = await fontOf('ArialMT', 146, 4, 'LiberationSans-Regular');
  assert.deepEqual([regular.bold, regular.weight], [false, null]);
  assert.equal((await fontOf('Arial-BoldMT', 123, 4, 'LiberationSans-Bold')).bold, true, 'the name');
  const unnamed = await fontOf('ABCDEF+F1', 146, 4, 'LiberationSans-Bold');
  assert.ok(unnamed.bold && unnamed.weight >= 600, `bold letters, bold stem: ${unnamed.weight}`);
});

test('Courier New Bold has strokes of a tenth of its size, the thinnest of the bold faces: it stays bold', async () => {
  // "CIDFont+F2" of an invoice: a word typed into its bold line came out thin. Liberation Mono has 0.088 em, with 0.012 more the same.
  assert.ok((await fontOf('CIDFont+F2', 146, 6, 'LiberationMono-Regular', 0.012)).bold);
  // The invoice says /StemV 600 for both of its fonts, a weight no font has: the letters decide.
  const invoice = await fontOf('CIDFont+F2', 600, 6, 'LiberationMono-Regular', 0.012);
  assert.deepEqual([invoice.bold, invoice.weight], [true, null]);
  assert.equal((await fontOf('CIDFont+F1', 600, 6, 'LiberationMono-Regular')).bold, false);
  // The heaviest of the regular ones (Roboto Slab, 0.096 em).
  assert.equal((await fontOf('CIDFont+F1', 146, 6, 'RobotoSlab-Regular')).bold, false);
});
