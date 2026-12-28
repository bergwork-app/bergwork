// U1a: the page inspection carries font data per text object and the page's text lines (`textLines`), read only.
// The lines are what the shell shows as one text row today (normalizePdfTextItems + collapseNativeTextRunMembers +
// textItemsWithValidatedFrames); the browser oracle against the real rows is e2e/pdf-text-lines-oracle.spec.ts.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { inspectionWorker } from '../../helpers/inspection-worker.mjs';
import { wordLikeFixture, skiaType3Fixture, rotatedFixture, textFrameFixture } from '../../helpers/text-line-fixtures.mjs';

let shared = null;
async function worker(t) {
  shared ||= await inspectionWorker({ extraExports: ['inspectionTextLines'] });
  t.after(() => shared.closeSessions());
  return shared;
}
test.after(() => shared?.close());

const fixture = async name => new Uint8Array(Buffer.from(
  await readFile(new URL(`../../fixtures/${name}.pdf.base64`, import.meta.url), 'utf8'), 'base64'));
const texts = inspection => inspection.textLines.map(line => line.text);

test('a text descriptor names its font as PDF.js does: base name, family, embedded, bold and italic', async t => {
  const w = await worker(t);
  const office = w.inspect(w.open(await fixture('office-report')));
  const fontOf = text => office.objects.find(object => object.typeName === 'text' && object.text.startsWith(text)).font;
  assert.deepEqual(
    { ...fontOf('NORDLICHT') },
    { name: 'LiberationSans-Bold', family: 'Liberation Sans', substituteFamily: '', embedded: true, bold: true,
      italic: false, black: false, weight: 400, serif: false, fixedPitch: false },
    'Writer writes no /FontWeight: the bold face is bold by its name, as for PDF.js',
  );
  assert.equal(fontOf('Anlage 3').italic, true);
  assert.equal(fontOf('Anlage 3').name, 'LiberationSans-Italic');
  assert.equal(fontOf('Projektleitung').bold, false);
  const word = w.inspect(w.open(await wordLikeFixture()));
  const bold = word.objects.find(object => object.text?.startsWith('Montag')).font;
  assert.equal(bold.name, 'Helvetica-Bold');
  assert.equal(bold.embedded, false);
  assert.equal(bold.family, '', 'a font the file does not embed has no family of its own');
  assert.ok(bold.substituteFamily, 'PDFium\'s substitute face is named apart');
  assert.equal(bold.bold, true);
});

test('lines of a Word-style page: one object per word joins, a bold word, table cells and a raised mark stay apart', async t => {
  const w = await worker(t);
  const inspection = w.inspect(w.open(await wordLikeFixture()));
  assert.deepEqual(texts(inspection), [
    'Angebot Nr. 2026-114',
    'Sehr geehrte Damen und Herren,',
    'der Termin am', 'Montag', 'ist bestätigt.',
    'Position', 'Menge', 'Preis',
    'Alle Preise verstehen sich zuzüglich Umsatzsteuer.',
    '1', 'Lieferung frei Haus', 'innerhalb Deutschlands.',
    'Mit freundlichen Grüßen',
  ]);
  const greeting = inspection.textLines[1];
  assert.equal(greeting.members.length, 5);
  assert.equal(greeting.kind, 'text');
  assert.equal(greeting.stableId, greeting.members[0].stableId, 'the first word carries the line');
  assert.ok(greeting.members.every(member => member.stableId && member.locator.objectId));
  assert.equal(greeting.font.name, 'Helvetica');
  assert.equal(Math.round(greeting.fontSize), 11);
  assert.equal(greeting.angle, 0);
  assert.deepEqual(greeting.baseline, { x: 72, y: 720 });
  assert.equal(greeting.pageQuad.length, 4);
  assert.ok(greeting.pageBounds.left <= 73 && greeting.pageBounds.right > 230);
});

test('lines of a Skia page (one Type 3 glyph per object) and of slanted and vertical text', async t => {
  const w = await worker(t);
  const skia = w.inspect(w.open(await skiaType3Fixture()));
  assert.deepEqual(texts(skia), ['Hinweis zur Lieferung', 'Bitte pruefen', 'Seite']);
  assert.equal(skia.textLines[0].members.length, 19);
  const rotated = w.inspect(w.open(await rotatedFixture()));
  assert.deepEqual(texts(rotated), ['Gerade Zeile oben', 'Schraege Beschriftung am Hang', 'Senkrecht am Rand']);
  assert.deepEqual(rotated.textLines.map(line => Math.round(line.angle)), [0, 30, 90]);
  assert.deepEqual(rotated.textLines.map(line => line.members.length), [3, 4, 3]);
});

test('a validated Fernwork frame is one line of its own; its glyph objects are not listed again', async t => {
  const w = await worker(t);
  const inspection = w.inspect(w.open(await textFrameFixture(w)));
  const frame = inspection.textLines.find(line => line.kind === 'frame');
  assert.ok(frame, 'the frame is listed');
  assert.equal(frame.text, 'RAHMEN TEXT');
  assert.equal(frame.members.length, 1);
  assert.equal(frame.stableId, inspection.objects.find(object => object.textFrame === true).stableId);
  assert.deepEqual(inspection.textLines.filter(line => line.kind === 'text').map(line => line.text),
    ['Ueberschrift ohne Rahmen', 'Fusszeile ohne Rahmen']);
});

test('office documents: every visible line once, the footer\'s page number field joins its line', async t => {
  const w = await worker(t);
  const report = w.inspect(w.open(await fixture('office-report')));
  assert.equal(report.textLines.length, 14);
  const footer = report.textLines.find(line => line.text.startsWith('Interne Arbeitsunterlage |'));
  assert.equal(footer.members.length, 2);
  const letter = w.inspect(w.open(await fixture('writer-office-letter')));
  assert.equal(letter.textLines.length, 13);
  assert.equal(new Set(letter.textLines.flatMap(line => line.members.map(member => member.locator.objectId))).size,
    letter.textLines.reduce((sum, line) => sum + line.members.length, 0), 'no object is in two lines');
});

test('read only: the lines change no binding and no descriptor; hit inspections and batches carry none', async t => {
  const w = await worker(t);
  const session = w.open(await fixture('office-report'));
  const first = w.inspect(session);
  const bindings = JSON.stringify([...session.bindings.values()]);
  const descriptors = JSON.stringify(first.objects);
  const lines = w.api.inspectionTextLines(first.objects, [...session.bindings.values()]);
  assert.deepEqual(lines, first.textLines, 'the same lines from the same descriptors');
  assert.equal(JSON.stringify([...session.bindings.values()]), bindings);
  assert.equal(JSON.stringify(first.objects), descriptors);
  const again = w.inspect(session);
  assert.equal(JSON.stringify([...session.bindings.values()]), bindings, 'a second inspection binds the same');
  assert.deepEqual(again.textLines, first.textLines);
  const hit = w.api.inspectSessionPage(w.pdfium, session, { pageIndex: 0, hitPoint: { x: 100, y: 400 } });
  assert.equal(hit.textLines, undefined);
  assert.ok(hit.objects.every(object => object.typeName !== 'text' || object.font), 'hits carry the font data');
  const batch = w.api.inspectSessionPage(w.pdfium, session, { pageIndex: 0, objectCursor: 0, objectBatchSize: 5 });
  assert.equal(batch.textLines, undefined);
});

// The rules on descriptors alone (no PDF): upright runs in PDF user space.
function run(objectIndex, text, left, baseline, { size = 10, font = 'Helvetica', width = text.length * size * 0.5,
  nested = false, parentObjectIndex = null, formPath = [], stableId = `s${objectIndex}` } = {}) {
  return {
    objectId: nested ? `p0:o${parentObjectIndex}/f${objectIndex}` : `p0:o${objectIndex}`, objectIndex, typeName: 'text',
    nested, parentObjectIndex, formPath, text, stableId, bindingStatus: 'bound', nativeFontSize: size, fontSize: size,
    matrix: { a: 1, b: 0, c: 0, d: 1, e: left, f: baseline },
    bounds: { left, right: left + width, bottom: baseline - size * 0.2, top: baseline + size * 0.75 },
    font: { name: font, bold: /bold/i.test(font), italic: false }, renderMode: 0,
  };
}

test('the join rules are the shell\'s merge rules (gap, baseline, font, container)', async t => {
  const { api } = await worker(t);
  const lines = descriptors => api.inspectionTextLines(descriptors, []).map(line => line.text);
  // Gap up to max(5, 0.85 · size) joins, with a space once it is wider than 0.22 · size.
  // ('ab' ends at 110.)
  assert.deepEqual(lines([run(0, 'ab', 100, 500), run(1, 'cd', 110, 500)]), ['abcd']);
  assert.deepEqual(lines([run(0, 'ab', 100, 500), run(1, 'cd', 111.5, 500)]), ['abcd']);
  assert.deepEqual(lines([run(0, 'ab', 100, 500), run(1, 'cd', 113, 500)]), ['ab cd']);
  assert.deepEqual(lines([run(0, 'ab', 100, 500), run(1, 'cd', 118, 500)]), ['ab cd']);
  assert.deepEqual(lines([run(0, 'ab', 100, 500), run(1, 'cd', 119, 500)]), ['ab', 'cd']);
  // A baseline more than max(2.2, 0.34 · size) off is another row.
  assert.deepEqual(lines([run(0, 'ab', 100, 500), run(1, 'cd', 111, 503.6)]), ['cd', 'ab']);
  assert.deepEqual(lines([run(0, 'ab', 100, 500), run(1, 'cd', 111, 502)]), ['abcd']);
  // Another font is another row (textMergeSignature), as is another Form.
  assert.deepEqual(lines([run(0, 'ab', 100, 500), run(1, 'cd', 111, 500, { font: 'Helvetica-Bold' })]), ['ab', 'cd']);
  assert.deepEqual(lines([run(0, 'ab', 100, 500, { nested: true, parentObjectIndex: 3, formPath: [0] }),
    run(1, 'cd', 111, 500)]).sort(), ['ab', 'cd']);
  // Overlapping runs (a bold overprint, a shadow) are not one line.
  assert.deepEqual(lines([run(0, 'abcd', 100, 500), run(1, 'cd', 108, 500)]), ['abcd', 'cd']);
});

test('the carrier of a line is the object an existing logical group is bound to', async t => {
  const { api } = await worker(t);
  const descriptors = [run(0, 'Sehr', 100, 500), run(1, 'geehrte', 123, 500)];
  const group = { stableId: 's1', status: 'bound', locator: { objectId: 'p0:o1' },
    logicalTextGroup: { members: [{}, {}] } };
  const [line] = api.inspectionTextLines(descriptors, [group]);
  assert.equal(line.stableId, 's1');
  assert.equal(line.carrierObjectId, 'p0:o1');
  const [plain] = api.inspectionTextLines(descriptors, []);
  assert.equal(plain.stableId, 's0');
});

// U1c part 2: per-glyph objects on one baseline are one line even where an underscore's ink lies below the baseline
// (the ink overlap test split "EMBEDDED_FONT_ORIGINAL" into five lines; PDF.js reads it as one row).
test('per-glyph objects on one baseline with underscores between them are one line', async t => {
  const w = await worker(t);
  const { systemFixture } = await import('../../e2e/support/system-fixtures.mjs');
  const bytes = new Uint8Array(await readFile(await systemFixture('system-embedded-font.pdf')));
  const inspection = w.inspect(w.open(bytes));
  assert.deepEqual(texts(inspection), ['EMBEDDED_FONT_ORIGINAL', 'EARLIER_EDIT_SURVIVES']);
  assert.deepEqual(inspection.textLines.map(line => line.members.length), [22, 21]);
});
