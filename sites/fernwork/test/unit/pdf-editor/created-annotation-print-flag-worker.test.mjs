// Every annotation the editor's tools create carries the Print flag, as Acrobat writes it (pdf note
// drawn-shapes-not-printed-by-other-viewers): Ghostscript -dPrinted, pdf.js' print intent, Acrobat and printer drivers
// leave out annotations without it. Until 06.12.2026 the worker set /F 4 only on a new FreeText (PDF-C2), so a drawn
// rectangle, ellipse, arrow, freehand line, text markup or note was missing on paper. Another program's annotation
// keeps its flags; Undo and Redo keep ours.
import assert from 'node:assert/strict';
import test from 'node:test';
import * as PDFLib from 'pdf-lib';
import { nativeAnnotationWorker } from '../../helpers/native-annotation-worker.mjs';

async function pageWithForeignSquare() {
  const document = await PDFLib.PDFDocument.create();
  const page = document.addPage([612, 792]);
  page.drawText('Some text to mark', { x: 72, y: 700, size: 14, font: await document.embedFont(PDFLib.StandardFonts.Helvetica) });
  // Another program's square without /F (flags 0): it decides itself whether it prints.
  const foreign = document.context.register(document.context.obj({
    Type: 'Annot', Subtype: 'Square', Rect: [400, 80, 500, 160], C: [0, 0, 1], NM: PDFLib.PDFString.of('foreign-square'),
  }));
  page.node.set(PDFLib.PDFName.of('Annots'), document.context.obj([foreign]));
  return { bytes: new Uint8Array(await document.save({ useObjectStreams: false })), foreignObjectNumber: foreign.objectNumber };
}

async function flagsByObject(bytes) {
  const document = await PDFLib.PDFDocument.load(bytes, { updateMetadata: false });
  const annots = document.getPage(0).node.lookup(PDFLib.PDFName.of('Annots'), PDFLib.PDFArray);
  const out = [];
  for (let index = 0; index < annots.size(); index += 1) {
    const annotation = annots.lookup(index, PDFLib.PDFDict);
    const flags = annotation.lookup(PDFLib.PDFName.of('F'));
    out.push({
      objectNumber: annots.get(index).objectNumber,
      subtype: String(annotation.get(PDFLib.PDFName.of('Subtype'))).slice(1),
      flags: flags instanceof PDFLib.PDFNumber ? flags.asNumber() : null,
    });
  }
  return out;
}

const bounds = (left, bottom, right, top) => ({ left, bottom, right, top });
const quad = (left, bottom, right, top) => [left, top, right, top, left, bottom, right, bottom];
const shape = { fillColor: '#2563eb', strokeColor: '#1e3a8a', fillEnabled: true, strokeEnabled: true, borderWidth: 2, opacity: 1 };

// The payloads commitLiveAnnotation sends for the draw, markup, text and comment tools (no /F of their own).
const CREATED = {
  rect: { subtypeName: 'square', bounds: bounds(60, 400, 200, 480), ...shape },
  ellipse: { subtypeName: 'circle', bounds: bounds(240, 400, 380, 480), ...shape },
  arrow: { subtypeName: 'line', bounds: bounds(60, 280, 200, 340), color: '#dc2626', borderWidth: 2, opacity: 1, line: [62, 282, 198, 338] },
  ink: { subtypeName: 'ink', bounds: bounds(240, 280, 380, 340), color: '#16a34a', borderWidth: 2, opacity: 1,
    inkPoints: [[242, 282], [300, 330], [378, 290]] },
  highlight: { subtypeName: 'highlight', bounds: bounds(72, 696, 180, 714), color: '#facc15', opacity: 1, quadPoints: quad(72, 696, 180, 714) },
  underline: { subtypeName: 'underline', bounds: bounds(72, 696, 180, 714), color: '#2563eb', opacity: 1, quadPoints: quad(72, 696, 180, 714) },
  strikeout: { subtypeName: 'strikeout', bounds: bounds(72, 696, 180, 714), color: '#dc2626', opacity: 1, quadPoints: quad(72, 696, 180, 714) },
  freetext: { subtypeName: 'freetext', bounds: bounds(60, 160, 240, 196), contents: 'Printed text box', opacity: 1,
    fontColor: '#111111', fontSize: 11, fontFamily: 4, backgroundColor: 'transparent', borderColor: 'transparent', borderWidth: 0 },
  note: { subtypeName: 'text', bounds: bounds(500, 600, 524, 624), contents: 'Printed note', title: 'Test', color: '#facc15', opacity: 1 },
};
const EXPECTED = { Square: 4, Circle: 4, Line: 4, Ink: 4, Highlight: 4, Underline: 4, StrikeOut: 4, FreeText: 4, Text: 28 };

test('the worker gives every annotation it creates Acrobat\'s Print flag; a foreign one keeps its flags', async t => {
  const worker = await nativeAnnotationWorker(t);
  const { bytes, foreignObjectNumber } = await pageWithForeignSquare();
  const session = worker.open(bytes, 'print-flag');
  const objectOf = {};
  for (const [targetId, payload] of Object.entries(CREATED)) {
    const result = await worker.apply(session, [{ targetId, payload: { pageIndex: 0, ...payload } }]);
    objectOf[targetId] = result.effects.find(effect => effect.stableId === targetId).objectNumber;
  }
  // A payload that names /F itself keeps it (replies: 28, XFDF: the file's flags).
  const named = await worker.apply(session, [{ targetId: 'named', payload: { pageIndex: 0, ...CREATED.rect,
    bounds: bounds(60, 40, 120, 80), entries: { F: '2' } } }]);
  objectOf.named = named.effects.find(effect => effect.stableId === 'named').objectNumber;
  // A style change of the foreign square writes into it but does not touch its flags.
  await worker.apply(session, [{ targetId: 'foreign', payload: { pageIndex: 0, annotationObjectNumber: foreignObjectNumber,
    subtypeName: 'square', bounds: bounds(400, 80, 500, 160), ...shape } }]);

  const flags = await flagsByObject(worker.save(session));
  const byObject = new Map(flags.map(item => [item.objectNumber, item]));
  for (const targetId of Object.keys(CREATED)) {
    const item = byObject.get(objectOf[targetId]);
    assert.ok(item, `${targetId} is on the page`);
    assert.equal(item.flags, EXPECTED[item.subtype], `${targetId} (${item.subtype}) /F`);
  }
  assert.equal(byObject.get(objectOf.named).flags, 2, 'an explicit /F wins');
  assert.equal(byObject.get(foreignObjectNumber).flags, null, 'the foreign square keeps no /F');
  assert.ok(flags.filter(item => item.subtype === 'Popup').every(item => item.flags !== 4), 'a popup is not printed');

  // Undo (detach) and Redo (reattach) of a drawn rectangle, Undo of deleting the foreign square: flags unchanged.
  await worker.apply(session, [{ targetId: 'rect', payload: { pageIndex: 0, annotationObjectNumber: objectOf.rect, deleted: true } }]);
  await worker.apply(session, [{ targetId: 'rect', payload: { pageIndex: 0, ...CREATED.rect } }]);
  await worker.apply(session, [{ targetId: 'foreign', payload: { pageIndex: 0, annotationObjectNumber: foreignObjectNumber, deleted: true } }]);
  await worker.apply(session, [{ targetId: 'foreign', payload: { pageIndex: 0, subtypeName: 'square', bounds: bounds(400, 80, 500, 160), ...shape } }]);
  const after = new Map((await flagsByObject(worker.save(session))).map(item => [item.objectNumber, item]));
  assert.equal(after.get(objectOf.rect)?.flags, 4, 'Redo puts the same rectangle back, still printed');
  assert.equal(after.get(foreignObjectNumber)?.flags, null, 'Undo of the delete puts the foreign square back as it was');
});
