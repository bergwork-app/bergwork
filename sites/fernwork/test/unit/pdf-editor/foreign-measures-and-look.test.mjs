// What another program's shapes and measurements say that Fernwork does not draw or work out itself: it stays.
import assert from 'node:assert/strict';
import test from 'node:test';
import * as PDFLib from 'pdf-lib';
import { nativeAnnotationWorker } from '../../helpers/native-annotation-worker.mjs';
import { pictureAlongLine, redrawsForeignLook } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/foreign-appearance.js';
import { measurementWrite, shapeWrite } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/native-annotation-writes.js';
import { pageMarkupDataFromNative, pageScaleEntry, viewportsFromSyntax } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/native-page-markup.js';
import { readPageMarkup } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/markup-annotations.js';
import { parsePdfSyntax, plainPdf } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/pdf-syntax.js';
import { measurementsToCsv, rescaledMeasurements, scaleForPoint, scaleFromRatio } from '../../../../../packages/pdf-editor/src/pdf-editor/model/pdf-measure.js';

const format = (unit, factor, extra = '/D 100 /F /D') => `<</Type /NumberFormat /U (${unit}) /C ${factor} ${extra}>>`;
const measure = (x, rest = '', d = format('m', 1)) => `<</Type /Measure /Subtype /RL /R (Plan) /X [${x}] /D [${d}] /A [${format('qm', 1)}] ${rest}>>`;
const METRES = measure(format('m', 0.035278));
const SECTION = measure(format('m', 0.35278), `/Y [${format('m', 0.035278)}]`);   // lengths 1:1000, heights 1:100
const FEET = measure(format('ft', 0.0555556, '/D 1'), '', `${format('ft', 1, '/D 1')} ${format('in', 12, '/D 8 /F /F')}`);
const GEO = '<</Type /Measure /Subtype /GEO /GCS 5 0 R>>';
const read = (value, extra = {}, viewports = null) => pageMarkupDataFromNative({ pages: [{ pageIndex: 0, ...(viewports ? { viewports } : {}), annotations: [{ index: 0, objectNumber: 7, subtype: 4,
  rect: [0, 0, 120, 30], entries: { L: '[10 10 110 10]', IT: '/LineDimension', ...(value ? { Measure: value } : {}), Contents: '(35,28 m)', ...extra } }] }] }).pages[0];
const plain = syntax => plainPdf(parsePdfSyntax(syntax));

test('a measure Fernwork cannot work out is never written over: heights at their own scale, feet and inches, coordinates', () => {
  for (const [name, value, beyond] of [['metres', METRES, undefined], ['section', SECTION, 'axes'], ['feet', FEET, 'units'], ['coordinates', GEO, 'geo']]) {
    const [item] = read(value).items;
    assert.equal(item.beyond, beyond, name);
    const write = () => measurementWrite({ kind: 'distance', points: [{ x: 10, y: 10 }, { x: 210, y: 10 }], scale: item.scale, existing: item });
    if (!beyond) { assert.match(write().payload.entries.Contents, /7/u); continue; }
    assert.throws(write, /Nothing was changed/u, name);
    assert.deepEqual(rescaledMeasurements([item], { after: { viewports: [{ bbox: [0, 0, 500, 500], scale: scaleFromRatio(500, 'm') }] } }), [], name);
    const row = measurementsToCsv([item], { locale: 'en', pageLabel: () => 1 }).split('\r\n')[1];
    assert.match(row, /^1,[^,]+,,,,/u, `${name}: no number of ours`);
    assert.match(row, /35,28 m/u, `${name}: the program's own text`);
  }
});

test('a measurement drawn in a section without a /Measure of its own takes the protection of its viewport', () => {
  const viewports = `[<</Type /Viewport /BBox [0 0 500 500] /Name (Grundriss) /Measure ${METRES}>> <</Type /Viewport /BBox [0 0 200 200] /Name (Schnitt) /Measure ${SECTION}>>]`;
  assert.equal(read(null, {}, viewports).items[0].beyond, 'axes');
});

test('another program\'s dimension line keeps its ends, line style and opacity beside its new number', () => {
  const [item] = read(METRES, { LE: '[/OpenArrow /OpenArrow]', CA: '0.5', BS: '<</W 2 /S /D /D [6 3]>>' }).items;
  const { payload, item: next } = measurementWrite({ kind: 'distance', points: [{ x: 10, y: 10 }, { x: 210, y: 10 }], scale: item.scale,
    style: { color: item.color, width: item.width }, existing: item, locale: 'de' });
  assert.equal(payload.entries.LE, undefined, 'its /LE stays');
  assert.deepEqual([payload.entries.CA, plain(payload.entries.BS)], ['0.5', { Type: 'Border', W: 2, S: 'D', D: [6, 3] }]);
  assert.match(payload.appearance.content, /^\/GSlook gs \[6 3\] 0 d/u);
  assert.equal(next.own, false, 'it stays the other program\'s for the next change');
  assert.match(payload.entries.Contents, /7,06 m/u);
  assert.equal(payload.entries.Measure, undefined, 'its own scale stays, with all it says');
  // Its line only beside the points, or Undo: the number is the same, so its own words stay. A note is never a number.
  const write = (entries, points) => { const [one] = read(METRES, entries).items; return measurementWrite({ kind: 'distance', points: points || one.points, scale: one.scale, style: { offset: 20 }, existing: one, locale: 'de' }).payload.entries; };
  const long = [{ x: 10, y: 10 }, { x: 210, y: 10 }];
  assert.deepEqual([write({ RC: '(<p>3,5</p>)' }).Contents, write({ RC: '(<p>3,5</p>)' }).RC], ['(35,28 m)', '(<p>3,5</p>)']);
  assert.equal(write({ RC: '(<p>3,5</p>)' }, long).RC, null, 'the old number in rich form goes');
  assert.equal(write({ Contents: '(Bitte pruefen)' }, long).Contents, '(Bitte pruefen)');
});

test('several scales on a page: each drawing keeps its own; Set scale changes one and lies over map coordinates', () => {
  const vp = `[<</Type /Viewport /BBox [0 0 800 600] /Name (Lageplan) /Measure ${METRES}>> <</Type /Viewport /BBox [500 0 800 200] /Name (Detail) /Measure ${measure(format('m', 0.0035278))} /PtData <</Names [/LAT]>>>>]`;
  const before = viewportsFromSyntax(vp);
  assert.deepEqual([{ x: 100, y: 100 }, { x: 600, y: 100 }].map(point => Math.round(scaleForPoint(before, point).ratio)), [100, 10]);
  const after = pageScaleEntry({ viewportsSyntax: vp, cropBox: [0, 0, 800, 600], scale: scaleFromRatio(250, 'm'), at: { x: 100, y: 100 } });
  assert.deepEqual([{ x: 100, y: 100 }, { x: 600, y: 100 }].map(point => Math.round(scaleForPoint(viewportsFromSyntax(after), point).ratio)), [250, 10]);
  assert.match(after, /\/PtData <<\/Names \[\/LAT\]>>/u);
  const map = pageScaleEntry({ viewportsSyntax: `[<</Type /Viewport /BBox [0 0 800 600] /Measure ${GEO}>>]`, cropBox: [0, 0, 800, 600], scale: scaleFromRatio(250, 'm'), at: { x: 100, y: 100 } });
  assert.match(map, /\/Subtype \/GEO/u, 'the coordinates stay in the file');
  assert.equal(Math.round(scaleForPoint(viewportsFromSyntax(map), { x: 100, y: 100 }).ratio), 250);
});

test('the file as it is opened (pdf-lib) and the live pages say the same about foreign shapes and measurements', async t => {
  const worker = await nativeAnnotationWorker(t);
  const document = await PDFLib.PDFDocument.create(), page = document.addPage([560, 420]), { context } = document;
  const S = value => PDFLib.PDFString.of(value), nf = (U, C) => [{ Type: 'NumberFormat', U: S(U), C, D: 100 }];
  const scale = extra => ({ Type: 'Measure', Subtype: 'RL', R: S('Plan'), X: nf('m', 0.35278), D: nf('m', 1), A: nf('qm', 1), ...extra });
  const section = scale({ Y: nf('m', 0.035278) }), base = { Type: 'Annot', F: 4, C: [1, 0, 0], IC: [0, 1, 0], CA: 0.5, BS: { W: 2, S: 'D', D: [6, 3] }, Contents: S('35,28 m') };
  const line = { ...base, Subtype: 'Line', IT: 'LineDimension', L: [10, 10, 110, 10], Rect: [0, 0, 120, 30], LE: ['OpenArrow', 'OpenArrow'] };
  page.node.set(PDFLib.PDFName.of('VP'), context.obj([{ Type: 'Viewport', BBox: [300, 0, 560, 200], Name: S('Schnitt'), Measure: section }]));
  page.node.set(PDFLib.PDFName.of('Annots'), context.obj([{ ...line, Measure: section }, { ...line, Measure: scale({}) }, { ...line, Measure: scale({ X: nf('ft', 1), D: [...nf('ft', 1), ...nf('in', 12)] }) },
    { ...line, L: [310, 10, 400, 10] }, { ...base, Subtype: 'PolyLine', Vertices: [10, 50, 60, 90, 110, 50], Rect: [0, 40, 120, 100], LE: ['Square', 'None'] }].map(entry => context.register(context.obj(entry)))));
  const bytes = new Uint8Array(await document.save({ useObjectStreams: false }));
  const opened = await readPageMarkup(PDFLib, bytes);
  const live = pageMarkupDataFromNative(await worker.runtime.readSessionAnnotations(worker.pdfium, worker.open(bytes, 'both'), { pageIndexes: [0] }));
  const said = ({ beyond, look, own, dimension }) => ({ beyond, look: { ...look, ...(look?.opacity ? { opacity: Math.round(look.opacity * 100) } : {}) }, own, ends: dimension?.ends });
  assert.deepEqual(opened.pages[0].items.map(said), live.pages[0].items.map(said));
  assert.deepEqual(opened.markups.map(said), live.markups.map(said));
  assert.deepEqual(opened.pages[0].items.map(item => item.beyond), ['axes', undefined, 'units', 'axes']);
  assert.deepEqual([opened.pages[0].viewports[0].beyond, live.pages[0].viewports[0].beyond], ['axes', 'axes']);
  assert.deepEqual([opened.pages[0].items[1].dimension.ends, opened.pages[0].items[1].look], ['arrow', { dash: [6, 3], opacity: 0.5, fill: '#00ff00', ends: ['OpenArrow', 'OpenArrow'] }]);
});

test('what PDFium draws from the entries, and which picture has to stay', () => {
  const objects = { path: 1 };
  for (const [name, input, redraws] of [
    ['a dashed line', { subtype: 'line', objects }, true], ['a line with a caption entry', { subtype: 'line', objects, entries: { Cap: true } }, false],
    ['a line with leader lines', { subtype: 'line', objects, entries: { LL: 12 } }, false], ['text in it', { subtype: 'polygon', objects: { path: 1, text: 1 } }, false],
    ['a hatch', { subtype: 'polygon', objects, program: '/Pattern cs /P1 scn 0 0 m 9 9 l f' }, false], ['many strokes', { subtype: 'square', objects: { path: 6 } }, false],
    ['a cloud of single arcs', { subtype: 'polygon', objects: { path: 40 }, entries: { BE: { S: 'C', I: 2 } } }, true],
  ]) assert.equal(redrawsForeignLook(input), redraws, name);
  const turned = pictureAlongLine({ line: [20, 10, 120, 10], next: [20, 10, 20, 210], rect: [10, 0, 130, 30], box: [0, 0, 120, 30] });
  assert.deepEqual(turned.rect.map(Math.round), [0, -10, 30, 230], 'turned to the new direction, twice as long, as thick as before');
});

test('the worker: foreign shapes keep line style, fill, opacity, ends and blend mode in a new shape; an unknown picture stays', async t => {
  const worker = await nativeAnnotationWorker(t);
  const document = await PDFLib.PDFDocument.create(), page = document.addPage([560, 420]), { context } = document;
  const gs = context.register(context.obj({ Type: 'ExtGState', CA: 0.5, ca: 0.5, BM: 'Multiply' }));
  const drawn = context.register(context.flateStream('/G gs 1 0 0 RG 3 w 5 5 m 95 60 l S', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 140, 90], Resources: { ExtGState: { G: gs } } }));
  const font = await document.embedFont(PDFLib.StandardFonts.Helvetica);
  const caption = context.register(context.flateStream('1 0 0 RG 2 w 5 10 m 135 10 l S BT /F 12 Tf 50 14 Td (Fremd) Tj ET', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 140, 30], Resources: { Font: { F: font.ref } } }));
  const base = { Type: 'Annot', F: 4, C: [0.9, 0.1, 0.1], IC: [0.6, 0.9, 0.6], CA: 0.5, BS: { W: 3, S: 'D', D: [6, 3] } };
  const refs = [
    { Subtype: 'Polygon', Vertices: [30, 170, 150, 180, 90, 250], Rect: [20, 160, 160, 260], AP: { N: drawn } },
    { Subtype: 'PolyLine', LE: ['Square', 'RClosedArrow'], Vertices: [380, 170, 440, 230, 520, 180], Rect: [370, 160, 530, 240], AP: { N: drawn } },
    { Subtype: 'Line', L: [25, 340, 155, 340], Cap: true, Rect: [20, 330, 160, 360], AP: { N: caption } },
    { Subtype: 'Line', L: [205, 340, 335, 340], Cap: true, Rect: [200, 330, 340, 360], AP: { N: caption } },
    { Subtype: 'Square', Rect: [380, 330, 520, 360], AP: { N: caption } },
    { Subtype: 'Polygon', Vertices: [380, 390, 520, 390, 520, 410], Rect: [380, 385, 520, 415], AP: { N: caption } },
  ].map(extra => context.register(context.obj({ ...base, ...extra })));
  page.node.set(PDFLib.PDFName.of('Annots'), context.obj(refs));
  const session = worker.open(new Uint8Array(await document.save({ useObjectStreams: false })), 'fremd');
  const entriesOf = async () => Object.fromEntries((await worker.runtime.readSessionAnnotations(worker.pdfium, session, { pageIndexes: [0] })).pages[0].annotations.map(record => [refs.findIndex(ref => ref.objectNumber === record.objectNumber), record]));
  const looks = async () => {
    const saved = await PDFLib.PDFDocument.load(worker.runtime.saveDocument(worker.pdfium, session.documentHandle), { updateMetadata: false });
    return saved.getPage(0).node.Annots().asArray().map(ref => {
      let form = saved.context.lookup(ref).lookup(PDFLib.PDFName.of('AP')).lookup(PDFLib.PDFName.of('N'));
      // A picture put in from a document lies in forms of its own.
      for (let inner; (inner = form.dict.lookup(PDFLib.PDFName.of('Resources'))?.lookup(PDFLib.PDFName.of('XObject'))); form = inner.lookup(inner.keys()[0]));
      const states = form.dict.lookup(PDFLib.PDFName.of('Resources'))?.lookup(PDFLib.PDFName.of('ExtGState'));
      const state = states ? states.lookup(states.keys()[0]) : null;
      return { program: Buffer.from(PDFLib.decodePDFRawStream(form).decode()).toString('latin1'), blend: String(state?.get(PDFLib.PDFName.of('BM')) ?? ''), opacity: Number(state?.get(PDFLib.PDFName.of('ca')) ?? 1) };
    });
  };
  const items = pageMarkupDataFromNative({ pages: [{ pageIndex: 0, annotations: Object.values(await entriesOf()) }] }).markups;
  const reshape = (index, points) => {
    const item = items.find(entry => entry.objectNumber === refs[index].objectNumber);
    return { targetId: `f${index}`, payload: { pageIndex: 0, annotationObjectNumber: item.objectNumber, ...shapeWrite({ kind: item.kind, points, existing: item, style: { color: item.color, width: item.width } }).payload } };
  };
  const change = (index, payload) => ({ targetId: `f${index}`, payload: { pageIndex: 0, annotationObjectNumber: refs[index].objectNumber, ...payload } });
  await worker.apply(session, [
    reshape(0, [{ x: 30, y: 170 }, { x: 160, y: 180 }, { x: 90, y: 290 }]), reshape(1, [{ x: 380, y: 170 }, { x: 440, y: 280 }, { x: 520, y: 180 }]),
    change(2, { subtypeName: 'line', bounds: { left: 20, bottom: 300, right: 160, top: 400 }, line: [25, 340, 155, 400], rotation: 0, opacity: 0.5 }),
    change(4, { subtypeName: 'square', bounds: { left: 380, bottom: 310, right: 540, top: 375 }, opacity: 0.5 }),
  ]);
  const after = await entriesOf(), shown = await looks();
  for (const index of [0, 1]) {
    assert.deepEqual(plain(after[index].entries.BS), { W: 3, S: 'D', D: [6, 3] });
    assert.match(shown[index].program, /\[\s*6 3\s*\]\s*0 d/u, 'drawn dashed');
    assert.match(shown[index].program, /0?\.60\d* 0?\.(?:9|89)\d* 0?\.60\d* rg/u, 'drawn filled');
    assert.deepEqual([shown[index].blend, shown[index].opacity], ['/Multiply', 0.5]);
  }
  for (const index of [2, 3, 4, 5]) assert.match(shown[index].program, /\(Fremd\) Tj/u, `the picture of shape ${index} stays`);
  assert.deepEqual(after[3].rect.map(Math.round), [200, 330, 340, 360], 'a shape that shares the picture is not touched');
  assert.deepEqual(after[4].rect.map(Math.round), [380, 310, 540, 375]);
  // A corner whose picture nobody else can draw: refused before anything changes, and the session goes on.
  await assert.rejects(worker.apply(session, [reshape(5, [{ x: 380, y: 390 }, { x: 520, y: 390 }, { x: 520, y: 418 }])]), /You can move the whole shape/u);
  // Nor a new colour, opacity or angle: painted anew the picture would lose its text. The stretched one counts as before.
  for (const look of [{ color: '#0000ff' }, { opacity: 0.9 }, { borderWidth: 5 }]) {
    await assert.rejects(worker.apply(session, [change(2, { subtypeName: 'line', bounds: { left: 20, bottom: 300, right: 160, top: 400 }, line: [25, 340, 155, 400], ...look })]), /change its size/u, JSON.stringify(look));
  }
  // What PDFium draws from the entries takes a new colour, and keeps the rest.
  await worker.apply(session, [change(1, { subtypeName: 'polyline', color: '#0000ff' })]);
  const blue = (await looks())[1];
  assert.match(blue.program, /0 0 1 RG/u);
  assert.match(blue.program, /\[\s*6 3\s*\]\s*0 d/u);
  assert.deepEqual([blue.blend, Math.round(blue.opacity * 100)], ['/Multiply', 50]);
  await worker.apply(session, [change(5, { translate: { dx: 3, dy: 4 } })]);
  assert.deepEqual((await entriesOf())[5].rect.map(Math.round), [383, 389, 523, 419]);
});
