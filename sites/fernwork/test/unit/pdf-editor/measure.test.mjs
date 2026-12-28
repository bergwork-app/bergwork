// Measurement model, the page scale (/VP) written natively, and reading measurements with pdf-lib.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as PDFLib from 'pdf-lib';
import {
  constrainTo45, defaultScale, formatMeasure, makeScale, measureDictValues, measurementsForScale, measurementsToCsv, measureValue,
  pathVerticesFromObjects, polygonArea, ratioLabel, rescaledMeasurements, scaleForPoint, scaleFromCalibration, scaleFromMeasureDict,
  scaleFromRatio, calibrationFromMeasurement, calibratedScale, isCalibrated, pageScale, pageScalePoint, scaleSummary, scaleTarget, severalScales, viewportsWithScale,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/pdf-measure.js';
import { measurementAppearance, readMeasureData } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/measure-annotations.js';
import { pageMarkupDataFromNative, pageScaleEntry, viewportsFromSyntax } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/native-page-markup.js';
import { measurementWrite } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/native-annotation-writes.js';
import { nativeAnnotationWorker } from '../../helpers/native-annotation-worker.mjs';

const close = (actual, expected, epsilon = 1e-6) =>
  assert.ok(Math.abs(actual - expected) <= epsilon * Math.max(1, Math.abs(expected)), `${actual} ≈ ${expected}`);

async function blankPdf(width = 841.89, height = 595.28) {
  const document = await PDFLib.PDFDocument.create();
  const page = document.addPage([width, height]);
  page.drawLine({ start: { x: 100, y: 100 }, end: { x: 400, y: 100 }, thickness: 1 });
  return new Uint8Array(await document.save({ useObjectStreams: false }));
}


test('scale from ratio and calibration', () => {
  const scale = scaleFromRatio(500, 'm');
  close(scale.factor, 500 * 0.0254 / 72);
  assert.equal(scale.label, '1:500');
  // 72 pt on paper at 1:500 is 0.0254 m * 500 = 12.7 m.
  close(measureValue('distance', [{ x: 0, y: 0 }, { x: 72, y: 0 }], scale).value, 12.7);
  const calibrated = scaleFromCalibration(141.732, 25, 'm');
  assert.equal(calibrated.label, '1:500'); // 141.732 pt = 50 mm on paper, 25 m in reality
  assert.equal(ratioLabel(0.5), '2:1');
  assert.throws(() => scaleFromCalibration(0.1, 5, 'm'));
  assert.throws(() => scaleFromCalibration(100, -1, 'm'));
  const fallback = defaultScale();
  assert.equal(fallback.unit, 'mm');
  assert.equal(fallback.label, '1:1');
});

test('area, perimeter and 45° constraint', () => {
  const square = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
  assert.equal(polygonArea(square), 100);
  const scale = makeScale({ unit: 'm', factor: 2 });
  const measured = measureValue('area', square, scale);
  assert.equal(measured.value, 400);
  assert.equal(measured.perimeter, 80);
  assert.equal(formatMeasure('area', square, scale, 'de-DE'), '400,00 m²');
  assert.equal(formatMeasure('perimeter', square, scale, 'en-US'), '60.00 m');
  const snapped = constrainTo45({ x: 0, y: 0 }, { x: 10, y: 1 });
  close(snapped.y, 0);
  close(snapped.x, 10);
  const diagonal = constrainTo45({ x: 0, y: 0 }, { x: 10, y: 9 });
  close(diagonal.x, diagonal.y);
});

test('/Measure dictionary round trip, Acrobat and CAD style', () => {
  const scale = scaleFromRatio(250, 'm');
  const back = scaleFromMeasureDict(measureDictValues(scale));
  close(back.factor, scale.factor);
  close(back.areaFactor, scale.areaFactor);
  assert.equal(back.unit, 'm');
  assert.equal(back.label, '1:250');
  // Acrobat: 1 in = 1 ft -> X C = 1/72 ft per pt; area in sq ft.
  const acrobat = scaleFromMeasureDict({ Type: 'Measure', Subtype: 'RL', R: '1 in = 1 ft',
    X: [{ U: 'ft', C: 0.0138889, D: 100 }], D: [{ U: 'ft', C: 1 }], A: [{ U: 'sq ft', C: 1 }] });
  assert.equal(acrobat.unit, 'ft');
  assert.equal(acrobat.areaLabel, 'ft²');
  close(measureValue('distance', [{ x: 0, y: 0 }, { x: 72, y: 0 }], acrobat).value, 1.0000008);
  assert.equal(scaleFromMeasureDict({ Subtype: 'GEO' }), null);
});

test('path vertices for snapping skip Bézier control points', () => {
  const points = pathVerticesFromObjects([{
    typeName: 'path', pageMatrix: { a: 1, b: 0, c: 0, d: 1, e: 10, f: 20 },
    path: { sampledSegments: [
      { type: 2, point: { x: 0, y: 0 } }, { type: 0, point: { x: 5, y: 0 } },
      { type: 1, point: { x: 6, y: 1 } }, { type: 1, point: { x: 7, y: 2 } }, { type: 1, point: { x: 8, y: 3 } },
    ] },
  }, { typeName: 'text' }]);
  assert.deepEqual(points, [{ x: 10, y: 20 }, { x: 15, y: 20 }, { x: 18, y: 23 }]);
});

test('viewport lookup: the last viewport containing the point wins', () => {
  const page = { bbox: [0, 0, 800, 600], scale: scaleFromRatio(1000, 'm') };
  const detail = { bbox: [100, 100, 200, 200], scale: scaleFromRatio(100, 'm') };
  assert.equal(scaleForPoint([page, detail], { x: 150, y: 150 }).label, '1:100');
  assert.equal(scaleForPoint([page, detail], { x: 500, y: 150 }).label, '1:1000');
  assert.equal(scaleForPoint([], { x: 1, y: 1 }).label, '1:1');
});

test('appearance stays inside its rect', () => {
  const { content, rect } = measurementAppearance('distance', [{ x: 100, y: 100 }, { x: 300, y: 180 }], '12,34 m', {});
  assert.match(content, / l S/u);
  assert.match(content, /Tj/u);
  assert.ok(rect[0] < 100 && rect[1] < 100 && rect[2] > 300 && rect[3] > 180);
});

/** Set scale as the editor does: read the page's /VP and box, write the new /VP as one native entry. */
async function setPageScale(worker, session, scale, at = null) {
  const page = (await worker.read(session, { pageIndexes: [0] })).pages[0];
  const value = pageScaleEntry({ viewportsSyntax: page.viewports || null, cropBox: page.cropBox, scale, at });
  await worker.apply(session, [{ type: 'page.set-entry', targetId: 'doc', payload: { pageIndex: 0, key: 'VP', value } }]);
  return (await readMeasureData(PDFLib, worker.save(session))).pages[0].viewports;
}

test('page scale as a viewport; detail viewports keep theirs', async t => {
  const worker = await nativeAnnotationWorker(t);
  const first = await setPageScale(worker, worker.open(await blankPdf()), scaleFromRatio(500, 'm'));
  assert.equal(first.length, 1);
  assert.equal(first[0].scale.label, '1:500');
  // A CAD-style file with a page-wide and a detail viewport.
  const document = await PDFLib.PDFDocument.create();
  const page = document.addPage([841.89, 595.28]);
  const viewport = (bbox, ratio) => {
    const dict = document.context.obj({ Type: 'Viewport', BBox: bbox });
    dict.set(PDFLib.PDFName.of('Measure'), document.context.obj({ Type: 'Measure', Subtype: 'RL',
      X: [{ U: PDFLib.PDFString.of('m'), C: scaleFromRatio(ratio, 'm').factor }] }));
    return dict;
  };
  page.node.set(PDFLib.PDFName.of('VP'), document.context.obj([viewport([0, 0, 841.89, 595.28], 500), viewport([100, 100, 300, 300], 50)]));
  const session = worker.open(new Uint8Array(await document.save({ useObjectStreams: false })));
  const read = (await readMeasureData(PDFLib, worker.save(session))).pages[0].viewports;
  assert.equal(scaleForPoint(read, { x: 200, y: 200 }).label, '1:50');
  assert.equal(scaleForPoint(read, { x: 600, y: 200 }).label, '1:500');
  // Recalibrating inside the detail changes only the detail.
  const viewports = await setPageScale(worker, session, scaleFromRatio(20, 'm'), { x: 150, y: 150 });
  assert.equal(scaleForPoint(viewports, { x: 150, y: 150 }).label, '1:20');
  assert.equal(scaleForPoint(viewports, { x: 600, y: 200 }).label, '1:500');
});

test('CSV export', () => {
  const scale = scaleFromRatio(500, 'm');
  const csv = measurementsToCsv([
    { pageNumber: 1, kind: 'distance', value: 25, unitLabel: 'm', scale, points: [{}, {}], author: 'A', contents: 'x' },
    { pageNumber: 2, kind: 'area', value: 625.5, perimeter: 100, unitLabel: 'm²', scale, points: [{}, {}, {}] },
  ], { locale: 'de-DE' });
  const lines = csv.trim().split('\r\n');
  assert.equal(lines[0], 'Page;Type;Value;Unit;Perimeter;Perimeter unit;Scale;Points;Author;Modified;Label');
  assert.equal(lines[1], '1;Distance;25,00;m;;;1:500;2;A;;x');
  assert.equal(lines[2], '2;Area;625,50;m²;100,00;m;1:500;3;;;');
  assert.match(measurementsToCsv([], { locale: 'en-US' }), /^Page,Type,/u);
});

// PDF-A20: calibration is an editor factor on top of the page's scale, never a new scale in the PDF.
test('calibration factor against the page scale', () => {
  const base = scaleFromRatio(500, 'm');
  // 141.732 pt = 50 mm on paper = 25 m at 1:500; the user says 25.05 m.
  const calibration = calibrationFromMeasurement(141.732, 25.05, 'm', base);
  close(calibration.factor, 25.05 / 25, 1e-5);
  assert.ok(isCalibrated(calibration));
  const scale = calibratedScale(base, calibration);
  assert.equal(scale.unit, 'm');
  assert.equal(scale.baseLabel, '1:500');
  close(scale.calibrationFactor, 1.002, 1e-5);
  close(measureValue('distance', [{ x: 0, y: 0 }, { x: 141.732, y: 0 }], scale).value, 25.05, 1e-5);
  close(measureValue('area', [{ x: 0, y: 0 }, { x: 72, y: 0 }, { x: 72, y: 72 }, { x: 0, y: 72 }], scale).value,
    (12.7 * 1.002) ** 2, 1e-5);
  assert.deepEqual(scaleSummary(base, calibration), { scale: '1:500', calibration: 'calibrated ×1.002' });
  assert.deepEqual(scaleSummary(base, null), { scale: '1:500', calibration: '' });
  // Another unit than the scale's: 2505 cm is the same 25.05 m.
  close(calibrationFromMeasurement(141.732, 2505, 'cm', base).factor, 1.002, 1e-5);
  // No calibration, or factor 1: the base scale unchanged.
  assert.equal(calibratedScale(base, null), base);
  assert.equal(calibratedScale(base, { factor: 1 }), base);
  assert.throws(() => calibrationFromMeasurement(0.1, 5, 'm', base));
  assert.throws(() => calibrationFromMeasurement(100, 0, 'm', base));
});

test('calibration on a page without a scale brings its unit', () => {
  const calibration = calibrationFromMeasurement(141.732, 25, 'm', null);
  close(calibration.factor, 500, 1e-4);
  const scale = calibratedScale(defaultScale(), calibration);
  assert.equal(scale.unit, 'm');
  assert.equal(scale.label, '1:500');
  assert.equal(scale.precision, 2);
  close(measureValue('distance', [{ x: 0, y: 0 }, { x: 72, y: 0 }], scale).value, 12.7, 1e-5);
  assert.deepEqual(scaleSummary(defaultScale(), calibration), { scale: '1:500', calibration: 'calibrated' });
  assert.deepEqual(scaleSummary(null, null), { scale: '', calibration: '' });
});

test('page scale: the viewport that wins at the centre of the largest viewport', () => {
  const cad = { bbox: [0, 0, 800, 600], scale: makeScale({ unit: 'm', factor: scaleFromRatio(499.5, 'm').factor, label: '1:499.50' }) };
  const detail = { bbox: [10, 10, 60, 60], scale: scaleFromRatio(50, 'm') };
  assert.deepEqual(pageScalePoint([detail, cad]), { x: 400, y: 300 });
  assert.equal(pageScale([cad, detail]).label, '1:499.50');
  assert.equal(pageScale([]), null);
});

// PDF-F10: Set 1:500 on a CAD plan with its own page-wide viewport ("1:499.50") must read back as 1:500 where the
// bar looks and where a measurement is taken.
test('setting the scale on a CAD plan changes the viewport that measures', async t => {
  const document = await PDFLib.PDFDocument.create();
  const page = document.addPage([841.89, 595.28]);
  const cad = document.context.obj({ Type: 'Viewport', BBox: [20, 20, 821.89, 575.28] });
  cad.set(PDFLib.PDFName.of('Name'), PDFLib.PDFString.of('Layout1'));
  cad.set(PDFLib.PDFName.of('Measure'), document.context.obj({ Type: 'Measure', Subtype: 'RL', R: PDFLib.PDFString.of('1:499.50'),
    X: [{ Type: 'NumberFormat', U: PDFLib.PDFString.of('m'), C: scaleFromRatio(499.5, 'm').factor, D: 100 }],
    D: [{ Type: 'NumberFormat', U: PDFLib.PDFString.of('m'), C: 1 }], A: [{ Type: 'NumberFormat', U: PDFLib.PDFString.of('sq m'), C: 1 }] }));
  page.node.set(PDFLib.PDFName.of('VP'), document.context.obj([cad]));
  const bytes = new Uint8Array(await document.save({ useObjectStreams: false }));
  const read = await readMeasureData(PDFLib, bytes);
  assert.equal(pageScale(read.pages[0].viewports).label, '1:499.50');
  const worker = await nativeAnnotationWorker(t);
  const viewports = await setPageScale(worker, worker.open(bytes), scaleFromRatio(500, 'm'), pageScalePoint(read.pages[0].viewports));
  assert.equal(viewports.length, 1, 'the CAD viewport is changed, no second one is stacked under it');
  assert.equal(pageScale(viewports).label, '1:500');
  assert.equal(scaleForPoint(viewports, { x: 100, y: 100 }).label, '1:500');
  assert.equal(viewports[0].name, 'Layout1');
});

// PDF-F45: a measurement in the default red on a red building was invisible and its caption ~7 px high. The line gets a white
// casing under its colour (it reads on any ground), and the caption defaults to 11 pt on a nearly opaque box.
test('a measurement is drawn with a white casing under its colour and a readable caption', () => {
  const { content } = measurementAppearance('distance', [{ x: 100, y: 100 }, { x: 300, y: 180 }], '12,34 m', { color: '#e03131' });
  const white = content.indexOf('1 1 1 RG');
  const casingStroke = content.indexOf(' l S');
  const colouredStroke = content.indexOf(' l S', casingStroke + 1 + content.slice(casingStroke + 1).indexOf('Q'));
  assert.ok(white >= 0 && white < casingStroke && casingStroke < colouredStroke, 'the white casing is stroked before the coloured line');
  assert.ok(content.indexOf('0.878 0.192 0.192 RG') >= 0 && content.indexOf('0.878 0.192 0.192 RG') < white, 'the colour stays the line colour');
  assert.match(content, /\/Helv 11 Tf/, 'the caption defaults to 11 pt');
});

test('measurements follow a new page scale and calibration (Rückmeldung 2026-12-22)', () => {
  const at = (id, scale, extra = {}) => ({ id, own: true, kind: 'distance', points: [{ x: 10, y: 10 }, { x: 82, y: 10 }], scale, ...extra });
  const viewport = scale => [{ bbox: [0, 0, 500, 500], scale }];
  const scale200 = scaleFromRatio(200, 'm');
  // Drawn at 1:1 before the scale was set: 72 pt are 5.08 m at 1:200.
  const [first] = rescaledMeasurements([at('a', defaultScale())], { before: {}, after: { viewports: viewport(scale200) } });
  close(measureValue('distance', first.item.points, first.scale).value, 5.08);
  assert.equal(first.scale.unitLabel, 'm');
  // Calibrated: the factor comes on top, and taking it off brings the plan's value back.
  const calibration = { factor: 1.5, unit: 'm' };
  const [second] = rescaledMeasurements([at('a', scale200)], { before: { viewports: viewport(scale200) }, after: { viewports: viewport(scale200), calibration } });
  close(measureValue('distance', second.item.points, second.scale).value, 7.62);
  assert.deepEqual(rescaledMeasurements([at('a', scale200)], { before: {}, after: { viewports: viewport(scale200) } }), []);
  // Another program's detail at its own scale keeps it; one at the page's scale follows.
  const foreign = [at('detail', scaleFromRatio(50, 'm'), { own: false }), at('page', scaleFromRatio(100, 'm'), { own: false })];
  assert.deepEqual(rescaledMeasurements(foreign, { before: { viewports: viewport(scaleFromRatio(100, 'm')) }, after: { viewports: viewport(scale200) } })
    .map(change => change.item.id), ['page']);
});

test('a moved dimension line, a chain and their style survive the file', async () => {
  // The written entries as raw PDF bytes, so the file is parsed like any other program's.
  const written = [];
  const add = args => {
    const write = measurementWrite({ scale: scaleFromRatio(100, 'm'), locale: 'en-US', ...args });
    written.push(write.payload);
    return write;
  };
  const file = () => {
    const subtype = { line: 'Line', polyline: 'PolyLine' };
    const annots = written.map(payload => `<< /Type /Annot /Subtype /${subtype[payload.subtypeName]} ${Object.entries(payload.entries)
      .filter(([, syntax]) => syntax != null).map(([key, syntax]) => `/${key} ${syntax}`).join(' ')} >>`);
    const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 300] /Annots [${annots.map((_, index) => `${index + 4} 0 R`).join(' ')}] >>`, ...annots];
    return new TextEncoder().encode(`%PDF-1.7\n${objects.map((body, index) => `${index + 1} 0 obj\n${body}\nendobj\n`).join('')}trailer\n<< /Root 1 0 R /Size ${objects.length + 1} >>\n%%EOF`);
  };
  const style = { offset: 25, ends: 'arrow', font: 'times', fontSize: 9, unit: 'cm', precision: 1, gap: 3, overshoot: 5, textPosition: 'inline' };
  const line = add({ kind: 'distance', points: [{ x: 50, y: 100 }, { x: 122, y: 100 }], style });
  assert.equal(line.payload.entries.LL, '-25'); // ISO 32000: positive is clockwise, ours is to the left
  assert.equal(line.item.contents, '254.0 cm (1:100)');
  const chain = add({ kind: 'chain', points: [{ x: 50, y: 50 }, { x: 86, y: 60 }, { x: 122, y: 50 }], style: { offset: -20 } });
  assert.equal(chain.item.contents, '1.27 + 1.27 = 2.54 m (1:100)');
  const { pages: [{ items }] } = await readMeasureData(PDFLib, file());
  // The live page's reader gives the same.
  const native = pageMarkupDataFromNative({ pages: [{ pageIndex: 0, annotations: written.map((payload, index) => ({
    index, subtype: payload.subtypeName === 'line' ? 4 : 8, objectNumber: index + 4, entries: payload.entries })) }] }).pages[0].items;
  assert.deepEqual(native.map(item => [item.kind, item.dimension, item.points, item.value]), items.map(item => [item.kind, item.dimension, item.points, item.value]));
  assert.deepEqual(items[0].dimension, line.item.dimension);
  assert.deepEqual(items[0].points, line.item.points); // the measured points did not move with the line
  assert.equal(items[0].scale.unit, 'cm');
  assert.equal(items[1].kind, 'chain');
  assert.equal(items[1].dimension.offset, -20);
  // An edit that names only the offset keeps the rest of the style; a new page scale keeps unit and decimals.
  const moved = measurementWrite({ kind: 'distance', points: items[0].points, scale: scaleFromRatio(200, 'm'), style: { offset: 40 }, existing: items[0], locale: 'en-US' });
  assert.deepEqual(moved.item.dimension, { ...line.item.dimension, offset: 40 });
  assert.equal(moved.item.contents, '508.0 cm (1:200)');
});

test('a scale offer counts only editable measurements in this drawing, even when their own ratios differ', () => {
  const before = { viewports: [{ bbox: [0, 0, 500, 300], scale: scaleFromRatio(100) },
    { bbox: [250, 0, 500, 300], scale: scaleFromRatio(50) }] };
  const at = (id, x, ratio, own = true) => ({ id, own, points: [{ x, y: 120 }], scale: scaleFromRatio(ratio) });
  const items = [at('plan', 30, 100), at('insert', 40, 20), at('other', 360, 30), at('paper', 550, 1),
    at('unrelated', 60, 2, false), at('foreign', 70, 100, false), { ...at('section', 80, 100), beyond: 'axes' }];
  const ids = x => measurementsForScale(items, before, x == null ? x : { x, y: 120 }).map(item => item.id);
  assert.deepEqual(ids(10), ['plan', 'insert', 'foreign']);
  assert.deepEqual(ids(300), ['other']);
  assert.deepEqual(ids(null), ['paper']);
  assert.deepEqual(ids(undefined), ['plan', 'insert', 'other', 'paper', 'foreign']);
});

test('with several scales on a page each measurement keeps to its own drawing', () => {
  const at = (id, x) => ({ id, own: true, kind: 'distance', points: [{ x, y: 50 }, { x: x + 72, y: 50 }], scale: scaleFromRatio(x < 200 ? 100 : 20, 'm') });
  const viewports = plan => [{ bbox: [0, 0, 200, 200], scale: scaleFromRatio(plan, 'm') }, { bbox: [200, 0, 400, 200], scale: scaleFromRatio(20, 'm') }];
  const changes = rescaledMeasurements([at('plan', 10), at('detail', 210)], { before: { viewports: viewports(100) }, after: { viewports: viewports(500) } });
  assert.deepEqual(changes.map(change => [change.item.id, change.scale.label]), [['plan', '1:500']]);
});

test('a scale shown before it is written measures as the written one, at every place of the page', () => {
  const viewport = (box, ratio, more = '') => `<< /Type /Viewport /BBox [${box.join(' ')}] /Measure << /Type /Measure /Subtype /RL /R (1:${ratio}) /X [<< /U (m) /C ${ratio * 0.0254 / 72} >>] /D [<< /U (m) /C 1 >>] /A [<< /U (sq m) /C 1 >>] >> ${more}>>`;
  const geo = '<< /Type /Viewport /BBox [0 0 600 400] /Measure << /Type /Measure /Subtype /GEO >> >>';
  const files = { 'no scale': null, 'one for the page': `[${viewport([0, 0, 600, 400], 100)}]`,
    'two drawings': `[${viewport([0, 0, 600, 400], 100)} ${viewport([400, 0, 600, 100], 20)}]`, 'two apart': `[${viewport([0, 0, 200, 400], 50)} ${viewport([250, 0, 600, 400], 200)}]`, 'a map': `[${geo}]` };
  const scale = scaleFromRatio(250, 'm'), cropBox = [0, 0, 600, 400];
  for (const [name, viewportsSyntax] of Object.entries(files)) {
    const before = viewportsFromSyntax(viewportsSyntax);
    const written = viewportsFromSyntax(pageScaleEntry({ viewportsSyntax, cropBox, scale, at: pageScalePoint(before) })), shown = viewportsWithScale(before, scale);
    assert.equal(pageScale(shown).ratio, 250, `${name}: what the bar says`);
    for (const point of [{ x: 10, y: 10 }, { x: 100, y: 200 }, { x: 300, y: 200 }, { x: 420, y: 200 }, { x: 500, y: 50 }]) {
      const [a, b] = [written, shown].map(list => scaleForPoint(list, point, null));
      assert.ok(Math.abs(a.factor / b.factor - 1) < 1e-6 && a.unitLabel === b.unitLabel, `${name}, ${point.x}/${point.y}: ${b.label} shown, ${a.label} written`);
    }
  }
});

// Coordinator 2026-12-25 after the user tour: on a sheet with several drawings Set scale changed the paper around them, and the
// measurements in the drawing stayed as they were, without a word.
test('Set scale is for the drawing measured in last; the others keep theirs', () => {
  const sheet = { index: 0, bbox: [0, 0, 900, 600], scale: scaleFromRatio(1, 'mm') };
  const left = { index: 1, bbox: [100, 100, 300, 500], scale: scaleFromRatio(3, 'mm') }, right = { index: 2, bbox: [500, 100, 800, 500], scale: scaleFromRatio(10, 'mm') };
  const before = [sheet, left, right], in_ = { left: { x: 100, y: 200 }, right: { x: 600, y: 200 }, paper: { x: 20, y: 20 } };
  assert.equal(severalScales(before), true);
  assert.equal(severalScales([left]), false);
  assert.equal(severalScales([left, { ...right, scale: left.scale }]), false, 'two drawings at one scale');
  assert.equal(severalScales([left, { ...sheet, index: 1 }]), false, 'the page-wide one lies over it');
  const untouched = scaleTarget(before);
  assert.deepEqual([untouched.scale.label, untouched.several, untouched.chosen], ['1:1', true, false]);
  const target = scaleTarget(before, in_.left);
  assert.deepEqual([target.scale.label, target.several, target.chosen], ['1:3', true, true]);

  const after = viewportsWithScale(before, scaleFromRatio(6, 'mm'), target.at);
  const label = (viewports, at) => scaleForPoint(viewports, at).label;
  assert.deepEqual(Object.values(in_).map(at => label(after, at)), ['1:6', '1:10', '1:1']);
  const item = (id, at) => ({ id, own: true, kind: 'distance', points: [at, { x: at.x + 72, y: at.y }], scale: scaleForPoint(before, at) });
  const changed = rescaledMeasurements(Object.entries(in_).map(([id, at]) => item(id, at)), { before: { viewports: before }, after: { viewports: after } });
  assert.deepEqual(changed.map(change => [change.item.id, change.scale.label]), [['left', '1:6']]);

  // The entry written into the file says the same, also for a point on the very edge of the drawing.
  const syntax = `[${[[sheet, 1], [left, 3], [right, 10]].map(([{ bbox }, ratio]) =>
    `<< /Type /Viewport /BBox [${bbox.join(' ')}] /Measure << /Type /Measure /Subtype /RL /R (1:${ratio}) /X [<< /U (mm) /C ${ratio * 25.4 / 72} >>] /D [<< /U (mm) /C 1 >>] /A [<< /U (sq mm) /C 1 >>] >> >>`).join(' ')}]`;
  for (const at of [in_.left, { x: 99.995, y: 200 }]) {
    const written = viewportsFromSyntax(pageScaleEntry({ viewportsSyntax: syntax, cropBox: [0, 0, 900, 600], scale: scaleFromRatio(6, 'mm'), at }));
    assert.deepEqual(Object.values(in_).map(point => Math.round(scaleForPoint(written, point).ratio)), [6, 10, 1]);
  }
});
