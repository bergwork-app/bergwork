/**
 * Generates sample PDF fixtures under test/fixtures/ for the Playwright E2E suite.
 *
 * Usage:  node test/fixtures/generate.js
 *
 * Uses pdf-lib plus the same qpdf-WASM runtime as the product. No native
 * executable is required, and the encrypted fixture is deterministic.
 */
import { writeFileSync, readFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts, degrees, PDFName, PDFString, rgb } from 'pdf-lib';
import { createPdfToolkit } from 'pdfstudio';
import { deflateSync } from 'node:zlib';
import { makeDensePlan } from './generate-dense-plan.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = here;
if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true });

function save(name, bytes) {
  writeFileSync(join(outDir, name), bytes);
  console.log('  wrote', name, `(${bytes.length} bytes)`);
}

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const name = Buffer.from(type, 'ascii');
  const length = Buffer.alloc(4); length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4); checksum.writeUInt32BE(crc32(Buffer.concat([name, data])));
  return Buffer.concat([length, name, data, checksum]);
}

function rgbPng(width, height, pixel) {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * (width * 3 + 1);
    for (let x = 0; x < width; x += 1) {
      const [r, g, b] = pixel(x, y);
      raw[row + 1 + x * 3] = r; raw[row + 2 + x * 3] = g; raw[row + 3 + x * 3] = b;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'), pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 6 })), pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

async function makeTextBasic() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page1 = doc.addPage([595, 842]);
  page1.drawText('Hello World', { x: 60, y: 780, size: 24, font });
  page1.drawText('This is page one of the basic fixture.', { x: 60, y: 750, size: 14, font });
  page1.drawText('It contains the magic word FINDME for search tests.', { x: 60, y: 720, size: 14, font });
  const page2 = doc.addPage([595, 842]);
  page2.drawText('Second page', { x: 60, y: 780, size: 24, font });
  page2.drawText('More searchable text. Another FINDME here.', { x: 60, y: 750, size: 14, font });
  doc.setTitle('Basic text fixture');
  doc.setAuthor('Fernwork tests');
  doc.setSubject('E2E');
  doc.setKeywords(['test', 'fixture']);
  save('text-basic.pdf', await doc.save());
}

async function makeScanned() {
  // Create a minimal image-only PDF (OCR tests use it as input).
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 300]);
  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  page.drawRectangle({ x: 0, y: 0, width: 400, height: 300, color: rgb(0.95, 0.95, 0.95) });
  page.drawText('SCANNED', { x: 60, y: 150, size: 48, font, color: rgb(0.1, 0.1, 0.1) });
  save('scanned.pdf', await doc.save());
}

async function makeImageOnlyOcr() {
  const doc = await PDFDocument.create();
  const image = await doc.embedPng(readFileSync(join(here, '../assets/ocr-readable.png')));
  const first = doc.addPage([600, 240]);
  first.drawImage(image, { x: 0, y: 0, width: 600, height: 240 });
  const rotated = doc.addPage([240, 600]);
  // Counter-rotate the scan content so /Rotate 90 displays it upright. OCR's
  // saved text basis must therefore be vertical in unrotated PDF coordinates.
  rotated.drawImage(image, { x: 240, y: 0, width: 600, height: 240, rotate: degrees(90) });
  rotated.setRotation(degrees(90));
  const reversed = doc.addPage([240, 600]);
  reversed.drawImage(image, { x: 0, y: 600, width: 600, height: 240, rotate: degrees(-90) });
  reversed.setRotation(degrees(270));
  save('ocr-image-only-rotated.pdf', await doc.save({ useObjectStreams: false }));
}

async function makeImageHeavyStructured() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const imageBytes = rgbPng(1400, 1000, (x, y) => {
    const noise = (x * 31 + y * 17 + ((x * y) % 251)) & 255;
    return [(x + noise) & 255, (y * 2 + noise) & 255, ((x + y) * 3 + noise) & 255];
  });
  const image = await doc.embedPng(imageBytes);
  const page = doc.addPage([612, 792]);
  page.drawImage(image, { x: 56, y: 300, width: 500, height: 357 });
  // Reuse the same XObject at a different display size. The optimizer must
  // detach each invocation before replacement so shared resources cannot
  // make the large and small placements overwrite one another.
  page.drawImage(image, { x: 400, y: 175, width: 120, height: 86 });
  page.drawText('SEARCHABLE STRUCTURE SURVIVES', { x: 56, y: 720, size: 18, font });
  const form = doc.getForm();
  const field = form.createTextField('optimizer-name');
  field.setText('Fernwork');
  field.addToPage(page, { x: 56, y: 245, width: 220, height: 24 });
  const ctx = doc.context;
  const link = ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [56, 200, 260, 225], Border: [0, 0, 0],
    A: { Type: 'Action', S: 'URI', URI: PDFString.of('https://example.com/fernwork') } });
  const linkRef = ctx.register(link);
  const annots = page.node.lookup(PDFName.of('Annots'));
  annots.push(linkRef);
  const outline = ctx.obj({ Type: 'Outlines', Count: 1 });
  const outlineRef = ctx.register(outline);
  const chapter = ctx.obj({ Title: PDFString.of('Image chapter'), Parent: outlineRef,
    Dest: ctx.obj([page.ref, PDFName.of('Fit')]) });
  const chapterRef = ctx.register(chapter);
  outline.set(PDFName.of('First'), chapterRef); outline.set(PDFName.of('Last'), chapterRef);
  doc.catalog.set(PDFName.of('Outlines'), outlineRef);
  save('image-heavy-structured.pdf', await doc.save({ useObjectStreams: false }));
}

async function makeFormSimple() {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText('Name:', { x: 60, y: 780, size: 14, font });
  page.drawText('Email:', { x: 60, y: 740, size: 14, font });
  page.drawText('Subscribe?', { x: 60, y: 700, size: 14, font });
  const form = doc.getForm();
  const nameF = form.createTextField('name');
  nameF.addToPage(page, { x: 140, y: 770, width: 300, height: 22 });
  const emailF = form.createTextField('email');
  emailF.addToPage(page, { x: 140, y: 730, width: 300, height: 22 });
  const sub = form.createCheckBox('subscribe');
  sub.addToPage(page, { x: 160, y: 696, width: 16, height: 16 });
  save('form-simple.pdf', await doc.save());
}

async function makeBookmarked() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const p1 = doc.addPage([595, 842]); p1.drawText('Chapter 1', { x: 60, y: 780, size: 28, font });
  const p2 = doc.addPage([595, 842]); p2.drawText('Chapter 2', { x: 60, y: 780, size: 28, font });
  const p3 = doc.addPage([595, 842]); p3.drawText('Chapter 3 - Section A', { x: 60, y: 780, size: 24, font });
  const ctx = doc.context;
  const PDFName = (await import('pdf-lib')).PDFName;
  const PDFString = (await import('pdf-lib')).PDFString;
  // Build a simple outline: Chapter 1, Chapter 2 (with child 3).
  const makeDest = (page) => ctx.obj([page.ref, PDFName.of('Fit')]);
  const outline = ctx.obj({ Type: 'Outlines', Count: 3 });
  const outlineRef = ctx.register(outline);
  const ch1 = ctx.obj({ Title: PDFString.of('Chapter 1'), Parent: outlineRef, Dest: makeDest(p1) });
  const ch1Ref = ctx.register(ch1);
  const ch2 = ctx.obj({ Title: PDFString.of('Chapter 2'), Parent: outlineRef, Dest: makeDest(p2) });
  const ch2Ref = ctx.register(ch2);
  const ch3 = ctx.obj({ Title: PDFString.of('Section A'), Parent: ch2Ref, Dest: makeDest(p3) });
  const ch3Ref = ctx.register(ch3);
  ch2.set(PDFName.of('First'), ch3Ref);
  ch2.set(PDFName.of('Last'), ch3Ref);
  ch2.set(PDFName.of('Count'), ctx.obj(1));
  ch1.set(PDFName.of('Next'), ch2Ref);
  ch2.set(PDFName.of('Prev'), ch1Ref);
  outline.set(PDFName.of('First'), ch1Ref);
  outline.set(PDFName.of('Last'), ch2Ref);
  doc.catalog.set(PDFName.of('Outlines'), outlineRef);
  save('bookmarked.pdf', await doc.save());
}

async function makeWithLinks() {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText('Visit https://example.com', { x: 60, y: 780, size: 14, font });
  page.drawText('and https://fernwork.example for more.', { x: 60, y: 750, size: 14, font });
  save('with-links.pdf', await doc.save());
}

async function makeTables() {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const rows = [
    ['Name', 'Email', 'Age'],
    ['Alice', 'alice@example.com', '30'],
    ['Bob', 'bob@example.com', '40'],
    ['Carol', 'carol@example.com', '25']
  ];
  const colX = [60, 200, 420];
  const startY = 780;
  const rowH = 24;
  rows.forEach((r, i) => {
    r.forEach((cell, j) => {
      page.drawText(cell, { x: colX[j], y: startY - i * rowH, size: 13, font });
    });
  });
  save('tables.pdf', await doc.save());
}

async function makeBig() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < 50; i++) {
    const p = doc.addPage([595, 842]);
    p.drawText(`Page ${i + 1} of 50`, { x: 60, y: 780, size: 18, font });
    p.drawText('Lorem ipsum dolor sit amet, consectetur adipiscing elit.', { x: 60, y: 740, size: 12, font });
  }
  save('big.pdf', await doc.save());
}

async function makeImageSet() {
  // Tiny 1x1 PNG bytes (base64) for the "images → PDF" builder
  const imgs = [
    { name: 'img-red.png',   b64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==' },
    { name: 'img-green.png', b64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNg+M9QDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' },
    { name: 'img-blue.png',  b64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNgYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==' }
  ];
  const dir = join(outDir, 'images');
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  for (const i of imgs) {
    writeFileSync(join(dir, i.name), Buffer.from(i.b64, 'base64'));
    console.log('  wrote images/' + i.name);
  }
}

async function makeEncrypted() {
  const toolkit = await createPdfToolkit();
  const source = readFileSync(join(outDir, 'text-basic.pdf'));
  const encrypted = await toolkit.lock(source, {
    userPassword: 'test123',
    ownerPassword: 'fernwork-owner-test123',
    keyLength: 256,
  });
  save('encrypted.pdf', encrypted);
}

async function makeUxObjects() {
  // Same independent image/path geometry as the keyboard-precision fixture.
  // Gesture regressions must not depend on a prior local audit's output file.
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([600, 480]);
  const image = await pdf.embedPng(readFileSync(join(outDir, 'images', 'img-blue.png')));
  page.drawImage(image, { x: 100, y: 160, width: 120, height: 80 });
  page.drawRectangle({ x: 350, y: 190, width: 80, height: 75, color: rgb(0.1, 0.7, 0.3) });
  save('ux-audit-objects.pdf', await pdf.save({ useObjectStreams: false }));
}

async function main() {
  console.log('Generating fixtures in', outDir);
  await makeTextBasic();
  await makeScanned();
  await makeImageOnlyOcr();
  await makeImageHeavyStructured();
  await makeFormSimple();
  await makeBookmarked();
  await makeWithLinks();
  await makeTables();
  await makeBig();
  await makeImageSet();
  await makeUxObjects();
  await makeEncrypted();
  await makeDensePlan();
  console.log('Done.');
}

main().catch(err => { console.error(err); process.exit(1); });
