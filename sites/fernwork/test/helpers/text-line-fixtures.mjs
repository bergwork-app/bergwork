// U1a: generated PDFs for the text line oracle (PDFium line list from the inspection against the shell's text rows).
// Each one stands for a kind of producer whose lines are built differently:
// - wordLike: Word/Writer style, one text object per word or chunk, a bold word inside a line, a table row with wide
//   column gaps, a justified line with wide word spaces, a smaller raised footnote mark.
// - skiaType3: Chrome/Skia "Save as PDF", one Tj per glyph in nameless Type 3 fonts.
// - rotated: lines at 30° and 90° from one object per word, beside an upright line.
// - textFrame (needs the worker): a Fernwork text frame made by text-block.replace beside plain lines.
import { PDFDocument, PDFName, StandardFonts, degrees, rgb } from 'pdf-lib';

function wordsAt(page, font, size, x, y, words, { gap = null } = {}) {
  let cursor = x;
  const space = gap ?? font.widthOfTextAtSize(' ', size);
  for (const word of words) {
    page.drawText(word.text ?? word, { x: cursor, y: y + (word.rise || 0), size: word.size || size, font: word.font || font,
      color: rgb(0, 0, 0) });
    cursor += (word.font || font).widthOfTextAtSize(word.text ?? word, word.size || size) + (word.gap ?? space);
  }
}

export async function wordLikeFixture() {
  const pdf = await PDFDocument.create();
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const page = pdf.addPage([595, 842]);
  wordsAt(page, bold, 16, 72, 760, ['Angebot', 'Nr.', '2026-114']);
  wordsAt(page, regular, 11, 72, 720, ['Sehr', 'geehrte', 'Damen', 'und', 'Herren,']);
  wordsAt(page, regular, 11, 72, 700, ['der', 'Termin', 'am', { text: 'Montag', font: bold }, 'ist', 'bestätigt.']);
  // A table row: three cells far apart.
  page.drawText('Position', { x: 72, y: 660, size: 10, font: regular });
  page.drawText('Menge', { x: 300, y: 660, size: 10, font: regular });
  page.drawText('Preis', { x: 450, y: 660, size: 10, font: regular });
  // Justified: word spaces of 6 pt at 11 pt stay one line.
  wordsAt(page, regular, 11, 72, 630, ['Alle', 'Preise', 'verstehen', 'sich', 'zuzüglich', 'Umsatzsteuer.'], { gap: 6 });
  wordsAt(page, regular, 11, 72, 610, ['Lieferung', 'frei', 'Haus', { text: '1', size: 7, rise: 4, gap: 3 }, 'innerhalb', 'Deutschlands.']);
  page.drawText('Mit freundlichen Grüßen', { x: 72, y: 570, size: 11, font: regular });
  return new Uint8Array(await pdf.save({ useObjectStreams: false }));
}

function type3Font(context, glyphs) {
  const codes = glyphs.map(glyph => glyph.charCodeAt(0));
  const firstChar = Math.min(...codes);
  const lastChar = Math.max(...codes);
  const hex = code => code.toString(16).padStart(4, '0').toUpperCase();
  const toUnicode = context.register(context.flateStream([
    '/CIDInit /ProcSet findresource begin 12 dict begin begincmap',
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
    '/CMapName /Adobe-Identity-UCS def /CMapType 2 def',
    '1 begincodespacerange <00> <FF> endcodespacerange',
    `${codes.length} beginbfchar`,
    ...codes.map(code => `<${hex(code).slice(2)}> <${hex(code)}>`),
    'endbfchar endcmap CMapName currentdict /CMap defineresource pop end end',
  ].join('\n')));
  const charProcs = {};
  for (const glyph of glyphs) {
    charProcs[glyph] = context.register(context.flateStream('600 0 0 0 600 700 d1 50 0 500 700 re f'));
  }
  return context.register(context.obj({
    Type: 'Font', Subtype: 'Type3',
    FontBBox: [0, 0, 600, 700], FontMatrix: [0.001, 0, 0, 0.001, 0, 0],
    CharProcs: context.obj(Object.fromEntries(glyphs.map(glyph => [glyph, charProcs[glyph]]))),
    Encoding: context.obj({ Type: 'Encoding', Differences: context.obj(
      glyphs.flatMap(glyph => [glyph.charCodeAt(0), PDFName.of(glyph)])) }),
    FirstChar: firstChar, LastChar: lastChar,
    Widths: context.obj(Array.from({ length: lastChar - firstChar + 1 }, () => 600)),
    Resources: context.obj({}), ToUnicode: toUnicode,
  }));
}

function perGlyphLine(text, x, y, size) {
  return [...text].map((glyph, index) => {
    const move = index ? `${(0.6 * size).toFixed(2)} 0 Td` : `${x} ${y} Td`;
    return glyph === ' ' ? `${move}` : `${move} (${glyph}) Tj`;
  }).join(' ');
}

export async function skiaType3Fixture() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([400, 300]);
  const context = pdf.context;
  const lines = [['Hinweis zur Lieferung', 40, 240, 12], ['Bitte pruefen', 40, 200, 12], ['Seite', 40, 60, 9]];
  const glyphs = [...new Set(lines.flatMap(([text]) => [...text.replace(/\s/g, '')]))];
  page.node.set(PDFName.of('Resources'), context.obj({ Font: context.obj({ F1: type3Font(context, glyphs) }) }));
  const ops = lines.map(([text, x, y, size]) => `BT /F1 ${size} Tf ${perGlyphLine(text, x, y, size)} ET`).join('\n');
  page.node.set(PDFName.of('Contents'), context.register(context.flateStream(ops)));
  return new Uint8Array(await pdf.save({ useObjectStreams: false }));
}

export async function rotatedFixture() {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([595, 842]);
  const along = (x, y, angle, words, size) => {
    const radians = angle * Math.PI / 180;
    let cursor = 0;
    for (const word of words) {
      page.drawText(word, { x: x + cursor * Math.cos(radians), y: y + cursor * Math.sin(radians), size, font,
        rotate: degrees(angle) });
      cursor += font.widthOfTextAtSize(`${word} `, size);
    }
  };
  along(72, 760, 0, ['Gerade', 'Zeile', 'oben'], 12);
  along(100, 400, 30, ['Schraege', 'Beschriftung', 'am', 'Hang'], 14);
  along(520, 200, 90, ['Senkrecht', 'am', 'Rand'], 12);
  return new Uint8Array(await pdf.save({ useObjectStreams: false }));
}

// A Fernwork text frame (text-block.replace on a plain line) beside two plain lines, saved by the worker.
export async function textFrameFixture(worker) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([612, 792]);
  page.drawText('Ueberschrift ohne Rahmen', { x: 72, y: 720, size: 18, font });
  page.drawText('RAHMEN TEXT', { x: 90, y: 650, size: 24, font });
  page.drawText('Fusszeile ohne Rahmen', { x: 72, y: 80, size: 10, font });
  const session = worker.open(new Uint8Array(await pdf.save({ useObjectStreams: false })));
  const target = worker.inspect(session, 0).objects.find(object => object.text === 'RAHMEN TEXT');
  const { left, right, top, bottom } = target.bounds;
  const result = await worker.api.applySessionTransaction(worker.pdfium, session, {
    transactionId: 'frame', revision: session.revision,
    payload: { commands: [{ commandId: 'frame', type: 'text-block.replace', targetId: target.stableId, payload: {
      pageIndex: 0, text: 'RAHMEN TEXT', sourceText: 'RAHMEN TEXT', textBlock: true, textFrame: false,
      complexText: false, fontOverride: false, fontSizeOverride: false, fontSize: 24, allowNaturalWidth: false,
      sourceFontName: 'Helvetica', pdfFontName: 'Helvetica',
      sourceX: left, sourceY: 792 - top, sourceW: right - left, sourceH: top - bottom,
      targetSourceX: left, targetSourceY: 792 - top, targetSourceW: right - left + 40, targetSourceH: top - bottom + 4,
      block: { width: right - left + 40, height: top - bottom + 4, fontSize: 24, lineHeight: 1.2, minFontSize: 4,
        align: 'left', verticalAlign: 'top', overflow: 'visible' },
    } }] },
  });
  if (result.committedRevision !== 1) throw new Error('the text frame fixture was not written');
  return new Uint8Array(worker.api.saveDocument(worker.pdfium, session.documentHandle));
}
