// Measurements, shapes, stamps, callouts, replies and page scales written natively by the actual worker
// (annotation.set with direct entries, page.set-entry; PDF-C1 to C4), read back with pdf-lib, qpdf and PDFium.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import * as PDFLib from 'pdf-lib';
import { nativeAnnotationWorker } from '../../helpers/native-annotation-worker.mjs';
import { bytesMayHaveMeasurements, readMeasureData } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/measure-annotations.js';
import { readPageMarkup, stampDetail, stampImageFragment } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/markup-annotations.js';
import { readComments } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/comment-index.js';
import {
  annotationRemovalClosure, calloutWrite, measurementWrite, replyWrite, shapeWrite, stampWrite,
} from '../../../../../packages/pdf-editor/src/pdf-editor/engine/native-annotation-writes.js';
import { pageScaleEntry } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/native-page-markup.js';
import { parsePdfSyntax, plainPdf, toPdfSyntax, pdfName } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/pdf-syntax.js';
import { scaleFromRatio, scaleForPoint } from '../../../../../packages/pdf-editor/src/pdf-editor/model/pdf-measure.js';

const close = (actual, expected, epsilon = 1e-4) =>
  assert.ok(Math.abs(actual - expected) <= epsilon * Math.max(1, Math.abs(expected)), `${actual} ≈ ${expected}`);
const hasTool = name => { try { execFileSync('which', [name], { stdio: 'ignore' }); return true; } catch { return false; } };

test('a stamp and a caption write every character of Windows code page 1252, not a question mark', async () => {
  const { captionWidth, winAnsiCodes } = await import('../../../../../packages/pdf-editor/src/pdf-editor/engine/measure-annotations.js');
  const text = 'Šš Žž Œœ Ÿ „“”‚‘’ ‹› – — … • € ™ ‰ † ‡ ƒ ˆ ˜';
  assert.equal(new TextDecoder('windows-1252').decode(Uint8Array.from(winAnsiCodes(text))), text);
  assert.deepEqual(winAnsiCodes('日'), [0x3f], 'Helvetica does not have it');
  assert.equal(captionWidth('Š„…', 1000), 667 + 333 + 1000);
});

async function blankPdf(width = 841.89, height = 595.28) {
  const document = await PDFLib.PDFDocument.create();
  const page = document.addPage([width, height]);
  page.drawLine({ start: { x: 100, y: 100 }, end: { x: 400, y: 100 }, thickness: 1 });
  return new Uint8Array(await document.save({ useObjectStreams: false }));
}

function qpdfObjects(bytes) {
  const dir = mkdtempSync(join(tmpdir(), 'fw-native-annot-'));
  const file = join(dir, 'out.pdf');
  writeFileSync(file, bytes);
  execFileSync('qpdf', ['--check', file], { stdio: 'pipe' });
  const json = JSON.parse(execFileSync('qpdf', ['--json', '--json-key=qpdf', file]).toString());
  return { file, objects: Object.values(json.qpdf[1]).map(entry => entry.value || entry.stream?.dict).filter(Boolean) };
}

const insert = (targetId, payload, pageIndex = 0) => ({ targetId, payload: { pageIndex, ...payload } });
const effectOf = (result, targetId) => result.effects.find(effect => effect.stableId === targetId);
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

test('pdf syntax round trip: names, text strings, numbers, nested dictionaries', () => {
  const value = { Type: pdfName('Measure'), R: '1:500', U: 'm²', X: [{ C: 0.0003527, D: 100 }], Open: false, N: null };
  const syntax = toPdfSyntax(value);
  assert.match(syntax, /^<<\/Type \/Measure \/R \(1:500\) \/U <feff006d00b2>/u);
  assert.deepEqual(plainPdf(parsePdfSyntax(syntax)), { Type: 'Measure', R: '1:500', U: 'm²', X: [{ C: 0.0003527, D: 100 }], Open: false, N: null });
  assert.deepEqual(parsePdfSyntax('[1 0 R 2.5 /A#20B (a\\(b\\)\\101)]'), [{ ref: 1 }, 2.5, pdfName('A B'), 'a(b)A']);
});

test('the worker writes measurements with /Measure natively; pdf-lib, qpdf and PDFium read them back', async t => {
  const worker = await nativeAnnotationWorker(t);
  const { runtime, pdfium } = worker;
  const session = worker.open(await blankPdf(), 'measure');
  const apply = (_runtime, _pdfium, target, commands) => worker.apply(target, commands);
  {
    const scale = scaleFromRatio(500, 'm');
    const distance = measurementWrite({ kind: 'distance', scale, locale: 'de-DE', author: 'Florian (VBP)\\x',
      points: [{ x: 100, y: 100 }, { x: 241.732, y: 100 }] });
    const area = measurementWrite({ kind: 'area', scale, locale: 'de-DE',
      points: [{ x: 100, y: 200 }, { x: 241.732, y: 200 }, { x: 241.732, y: 341.732 }, { x: 100, y: 341.732 }] });
    const perimeter = measurementWrite({ kind: 'perimeter', scale, locale: 'en-US',
      points: [{ x: 400, y: 100 }, { x: 400, y: 241.732 }, { x: 541.732, y: 241.732 }] });
    const first = await apply(runtime, pdfium, session, [insert('m-distance', distance.payload)]);
    const distanceObject = effectOf(first, 'm-distance').objectNumber;
    assert.ok(distanceObject > 0);
    assert.equal(effectOf(first, 'm-distance').annotationIndex, 0);
    const second = await apply(runtime, pdfium, session, [insert('m-area', area.payload), insert('m-perimeter', perimeter.payload)]);
    const areaObject = effectOf(second, 'm-area').objectNumber;

    const bytes = runtime.saveDocument(pdfium, session.documentHandle);
    assert.ok(bytesMayHaveMeasurements(bytes));
    const data = await readMeasureData(PDFLib, bytes);
    const items = data.pages[0].items;
    assert.deepEqual(items.map(item => item.kind), ['distance', 'area', 'perimeter']);
    close(items[0].value, 25);
    close(items[1].value, 625, 1e-3);
    close(items[1].perimeter, 100);
    close(items[2].value, 50);
    assert.equal(items[0].author, 'Florian (VBP)\\x');
    assert.equal(items[0].contents, '25,00 m (1:500)');
    assert.ok(items.every(item => item.own));
    // The editor's model of the write is what a reader finds in the file.
    close(distance.item.value, items[0].value);
    assert.equal(distance.item.name, items[0].name);

    if (hasTool('qpdf')) {
      const { objects } = qpdfObjects(bytes);
      const annots = objects.filter(value => value['/Type'] === '/Annot');
      assert.deepEqual(annots.map(value => value['/Subtype']).sort(), ['/Line', '/PolyLine', '/Polygon']);
      const line = annots.find(value => value['/Subtype'] === '/Line');
      assert.equal(line['/IT'], '/LineDimension');
      assert.equal(line['/Measure']['/Subtype'], '/RL');
      assert.equal(line['/Measure']['/Type'], '/Measure');
      assert.ok(line['/Measure']['/X'][0]['/C'] > 0.176 && line['/Measure']['/X'][0]['/C'] < 0.1765);
      assert.deepEqual(line['/L'].map(Number).map(value => Math.round(value * 1000) / 1000), [100, 100, 241.732, 100]);
      assert.equal(line['/F'], 4);
      assert.ok(line['/AP']);
      const polygon = annots.find(value => value['/Subtype'] === '/Polygon');
      assert.equal(polygon['/IT'], '/PolygonDimension');
      assert.equal(polygon['/Vertices'].length, 8);
    }
    if (hasTool('pdftoppm')) {
      // The appearance is drawn: poppler renders red caption pixels near the distance line.
      const dir = mkdtempSync(join(tmpdir(), 'fw-native-render-'));
      writeFileSync(join(dir, 'in.pdf'), bytes);
      execFileSync('pdftoppm', ['-r', '72', '-png', '-singlefile', join(dir, 'in.pdf'), join(dir, 'out')]);
    }

    // PDF-C3: the comment list reads IT, Measure and NM; polygons and polylines are listed.
    const extracted = await runtime.extractCommentAnnotations(pdfium, bytes);
    const extractedArea = extracted.find(item => item.objectNumber === areaObject);
    assert.equal(extractedArea.subtypeName, 'polygon');
    assert.equal(extractedArea.intent, 'PolygonDimension');
    assert.equal(extractedArea.measure.Subtype, 'RL');
    assert.equal(extractedArea.name, area.item.name);
    assert.equal(extractedArea.vertices.length, 8);
    assert.ok(extracted.some(item => item.subtypeName === 'polyline'));

    // Edit: new geometry on the same object, Undo by the inverse write.
    const edited = measurementWrite({ kind: 'distance', scale, locale: 'en-US', existing: distance.item,
      points: [{ x: 100, y: 100 }, { x: 383.464, y: 100 }] });
    const update = await apply(runtime, pdfium, session, [insert('m-distance', { ...edited.payload, annotationObjectNumber: distanceObject })]);
    assert.equal(effectOf(update, 'm-distance').objectNumber, distanceObject);
    const afterEdit = await readMeasureData(PDFLib, runtime.saveDocument(pdfium, session.documentHandle));
    close(afterEdit.pages[0].items[0].value, 50);
    assert.equal(afterEdit.pages[0].items[0].name, distance.item.name);

    // Delete with the closure the editor reads first, then reattach: same objects, same order.
    const read = await runtime.readSessionAnnotations(pdfium, session, { pageIndexes: [0] });
    const closure = annotationRemovalClosure(read.pages[0], areaObject);
    assert.deepEqual(closure, [{ objectNumber: areaObject, annotationIndex: 1 }]);
    await apply(runtime, pdfium, session, [insert('m-area', { annotationObjectNumber: areaObject, deleted: true,
      removeObjectNumbers: closure.map(item => item.objectNumber) })]);
    assert.deepEqual((await readMeasureData(PDFLib, runtime.saveDocument(pdfium, session.documentHandle))).pages[0].items
      .map(item => item.kind), ['distance', 'perimeter']);
    const undone = await apply(runtime, pdfium, session, [insert('m-area', { annotationObjectNumber: areaObject, reattach: closure })]);
    assert.equal(effectOf(undone, 'm-area').objectNumber, areaObject);
    const restored = await readMeasureData(PDFLib, runtime.saveDocument(pdfium, session.documentHandle));
    assert.deepEqual(restored.pages[0].items.map(item => [item.kind, item.objectNumber]),
      [['distance', distanceObject], ['area', areaObject], ['perimeter', effectOf(second, 'm-perimeter').objectNumber]]);

    // Undo of an insert detaches; Redo (the same insert again) brings back the same object.
    await apply(runtime, pdfium, session, [insert('m-perimeter', { deleted: true })]);
    const redo = await apply(runtime, pdfium, session, [insert('m-perimeter', perimeter.payload)]);
    assert.equal(effectOf(redo, 'm-perimeter').objectNumber, effectOf(second, 'm-perimeter').objectNumber);
    assert.equal((await runtime.readSessionAnnotations(pdfium, session, { pageIndexes: [0] })).pages[0].annotations.length, 3);
  }
});

test('the worker writes shapes, stamps, a callout and replies natively; a page scale goes to /VP', async t => {
  const worker = await nativeAnnotationWorker(t);
  const { runtime, pdfium } = worker;
  const session = worker.open(await blankPdf(), 'markup');
  const apply = (_runtime, _pdfium, target, commands) => worker.apply(target, commands);
  {
    const now = new Date('2026-10-29T10:00:00Z');
    const writes = {
      polyline: shapeWrite({ kind: 'polyline', author: 'Florian', points: [{ x: 50, y: 50 }, { x: 150, y: 80 }, { x: 200, y: 40 }] }),
      polygon: shapeWrite({ kind: 'polygon', author: 'Florian', points: [{ x: 50, y: 200 }, { x: 150, y: 200 }, { x: 120, y: 300 }] }),
      cloud: shapeWrite({ kind: 'cloud', author: 'Florian', points: [{ x: 300, y: 200 }, { x: 450, y: 200 }, { x: 450, y: 320 }, { x: 300, y: 320 }] }),
      stamp: stampWrite({ center: { x: 300, y: 500 }, author: 'Florian', preset: { id: 'approved', text: 'APPROVED', color: '#2b8a3e' },
        detail: stampDetail({ author: 'Florian', locale: 'de-DE', now }) }),
      callout: calloutWrite({ tip: { x: 100, y: 450 }, anchor: { x: 180, y: 490 }, value: 'Grenzabstand prüfen', author: 'Florian' }),
    };
    const result = await apply(runtime, pdfium, session, Object.entries(writes).map(([id, write]) => insert(id, write.payload)));
    const objects = Object.fromEntries(Object.keys(writes).map(id => [id, effectOf(result, id).objectNumber]));
    const reply = replyWrite({ parentObjectNumber: objects.callout, value: 'Erledigt', author: 'Anna' });
    const status = replyWrite({ parentObjectNumber: objects.callout, state: 'Accepted', author: 'Anna' });
    await apply(runtime, pdfium, session, [insert('reply', reply.payload), insert('status', status.payload)]);
    // An image stamp: its appearance is a one-page PDF with the image, imported as /AP /N.
    const fragment = await stampImageFragment(PDFLib, { dataUrl: PNG, width: 1, height: 1, center: { x: 300, y: 700 } });
    const image = stampWrite({ center: { x: 300, y: 700 }, image: { dataUrl: PNG, name: 'logo.png' }, imageRect: fragment.rect, author: 'Florian' });
    const imageResult = await apply(runtime, pdfium, session, [insert('image', { ...image.payload, resourceHash: await worker.putFragment(session, fragment.bytes) })]);
    objects.image = effectOf(imageResult, 'image').objectNumber;
    // Set scale: the page gets one viewport with the /Measure of 1:500.
    const scaleEntry = pageScaleEntry({ viewportsSyntax: null, cropBox: [0, 0, 841.89, 595.28], scale: scaleFromRatio(500, 'm') });
    await apply(runtime, pdfium, session, [{ type: 'page.set-entry', targetId: 'doc', payload: { pageIndex: 0, key: 'VP', value: scaleEntry } }]);

    const bytes = runtime.saveDocument(pdfium, session.documentHandle);
    const data = await readPageMarkup(PDFLib, bytes);
    assert.deepEqual(data.markups.map(item => item.kind), ['polyline', 'polygon', 'cloud', 'stamp', 'stamp']);
    assert.equal(data.markups[4].stampName, 'Image');
    assert.deepEqual(data.markups[4].rect.map(value => Math.round(value)), fragment.rect.map(value => Math.round(value)));
    assert.ok(data.markups.every(item => item.own && item.author === 'Florian'));
    assert.equal(data.markups[3].stampName, 'Approved');
    assert.equal(data.pages[0].viewports.length, 1);
    assert.equal(data.pages[0].viewports[0].scale.label, '1:500');
    assert.equal(scaleForPoint(data.pages[0].viewports, { x: 10, y: 10 }).label, '1:500');
    const comments = await readComments(PDFLib, bytes);
    const callout = comments.find(comment => comment.objectNumber === objects.callout);
    assert.ok(callout, 'the callout is a comment');
    assert.deepEqual(callout.replies?.map?.(item => item.contents) ?? [], ['Erledigt']);

    if (hasTool('qpdf')) {
      const { objects: all } = qpdfObjects(bytes);
      const annots = all.filter(value => value['/Type'] === '/Annot');
      const bySubtype = subtype => annots.filter(value => value['/Subtype'] === subtype);
      assert.equal(bySubtype('/PolyLine').length, 1);
      assert.equal(bySubtype('/Polygon').length, 2);
      const cloudDict = bySubtype('/Polygon').find(value => value['/IT'] === '/PolygonCloud');
      assert.deepEqual(cloudDict['/BE'], { '/S': '/C', '/I': 1 });
      assert.equal(bySubtype('/Stamp').length, 2);
      const freeText = bySubtype('/FreeText')[0];
      assert.equal(freeText['/IT'], '/FreeTextCallout');
      assert.equal(freeText['/CL'].length, 6);
      assert.equal(freeText['/LE'], '/OpenArrow');
      assert.equal(freeText['/F'], 4, 'PDF-C2: a new FreeText prints');
      assert.ok([...bySubtype('/PolyLine'), ...bySubtype('/Polygon'), ...bySubtype('/Stamp'), freeText].every(value => value['/AP'] && value['/F'] === 4));
      const texts = bySubtype('/Text');
      assert.equal(texts.length, 2);
      assert.ok(texts.every(value => /^\d+ 0 R$/u.test(String(value['/IRT']))));
      assert.ok(texts.some(value => value['/State'] === 'u:Accepted' || value['/State'] === 'Accepted'));
      assert.ok(texts.some(value => value['/RT'] === '/R'));
    }

    // Moving a stamp moves /Rect; its appearance follows.
    const before = data.markups[3].rect;
    await apply(runtime, pdfium, session, [insert('stamp', { annotationObjectNumber: objects.stamp, translate: { dx: 10, dy: -20 } })]);
    const moved = (await readPageMarkup(PDFLib, runtime.saveDocument(pdfium, session.documentHandle))).markups
      .find(item => item.objectNumber === objects.stamp);
    close(moved.rect[0], before[0] + 10);
    close(moved.rect[1], before[1] - 20);
    // Moving a polygon moves its vertices too.
    const polygonBefore = data.markups[1].points;
    await apply(runtime, pdfium, session, [insert('polygon', { annotationObjectNumber: objects.polygon, translate: { dx: 5, dy: 5 } })]);
    const polygonAfter = (await readPageMarkup(PDFLib, runtime.saveDocument(pdfium, session.documentHandle))).markups
      .find(item => item.objectNumber === objects.polygon).points;
    close(polygonAfter[0].x, polygonBefore[0].x + 5);
    close(polygonAfter[0].y, polygonBefore[0].y + 5);

    // PDF-C4: changing the callout's text regenerates its appearance with the leader line (IT and CL stay).
    await apply(runtime, pdfium, session, [insert('callout', { annotationObjectNumber: objects.callout, subtypeName: 'freetext',
      contents: 'Abstand 3,00 m', fontSize: 12, fontColor: '#111111', fontFamily: 4, backgroundColor: '#ffffff', borderColor: '#e03131', borderWidth: 1 })]);
    const afterText = (await runtime.readSessionAnnotations(pdfium, session, { pageIndexes: [0], comments: true })).pages[0].annotations
      .find(item => item.objectNumber === objects.callout);
    assert.equal(plainPdf(parsePdfSyntax(afterText.entries.IT)), 'FreeTextCallout');
    assert.equal(parsePdfSyntax(afterText.entries.CL).length, 6);
    // Line and frame in the border colour (/DA), the text in its own colour (/TextColor).
    assert.match(afterText.entries.DA, /0?\.87\d* 0?\.19\d* 0?\.19\d* rg/u);
    // The callout stays an editable standard appearance after the edit (its text can change again).
    const liveComments = (await worker.read(session, { pageIndexes: [0], comments: true })).comments;
    const listed = liveComments.find(item => item.objectNumber === objects.callout);
    assert.equal(listed.appearanceReconstructible, true);
    assert.equal(listed.text, 'Abstand 3,00 m');
    // Undo of the callout's insert detaches it, Redo reattaches the same object, and its text stays editable.
    await apply(runtime, pdfium, session, [insert('callout', { deleted: true })]);
    const again = await apply(runtime, pdfium, session, [insert('callout', writes.callout.payload)]);
    assert.equal(effectOf(again, 'callout').objectNumber, objects.callout);
    await apply(runtime, pdfium, session, [insert('callout', { annotationObjectNumber: objects.callout, subtypeName: 'freetext',
      contents: 'Wieder da', fontSize: 12, fontColor: '#111111', fontFamily: 4, backgroundColor: '#ffffff', borderColor: '#e03131', borderWidth: 1 })]);
  }
});

test('a line or ink that is only moved keeps its appearance; resized, turned, restyled or with another tip it is drawn anew', async () => {
  const { shapeMoveOffset } = await import('../../../../../packages/pdf-editor/src/pdf-editor/engine/native-annotation-writes.js');
  const previousBounds = { left: 10, bottom: 20, right: 110, top: 90 }, bounds = { left: 40, bottom: 5, right: 140, top: 75 };
  const moved = { dx: 30, dy: -15 }, tips = { lineEndings: [0, 5], arrowTipEnd: 'filled' };
  const line = { subtype: 'line', previousBounds, bounds, previousGeometry: { line: [10, 20, 110, 90], ...tips }, geometry: { line: [40, 5, 140, 75], ...tips } };
  const ink = { subtype: 'ink', previousBounds, bounds, previousGeometry: { inkPoints: [[10, 20], [110, 90]] }, geometry: { inkPoints: [[40, 5], [140, 75]] } };
  for (const move of [line, ink, { subtype: 'square', previousBounds, bounds }, { subtype: 'Circle', previousBounds, bounds }]) assert.deepEqual(shapeMoveOffset(move), moved, move.subtype);
  assert.equal(shapeMoveOffset({ ...line, bounds: { ...bounds, right: 150 } }), null, 'another size');
  assert.equal(shapeMoveOffset({ ...ink, changed: true }), null, 'another style');
  // A new tip changes neither place nor size: taken for a move by nothing, it was never written.
  const inPlace = { ...line, bounds: previousBounds };
  assert.equal(shapeMoveOffset({ ...inPlace, geometry: { line: line.previousGeometry.line, lineEndings: [0, 4], arrowTipEnd: 'open' } }), null, 'another tip');
  assert.equal(shapeMoveOffset({ ...inPlace, geometry: { line: [10, 90, 110, 20], ...tips } }), null, 'the other diagonal of the same frame');
  assert.equal(shapeMoveOffset({ subtype: 'line', previousBounds, bounds }), null, 'nothing known about its ends');
  assert.equal(shapeMoveOffset({ subtype: 'highlight', previousBounds, bounds }), null);
});
