// BW-MEAS-5: a measurement's caption reads on screen on a page with /Rotate 90, 180 or 270, as in PDF-XChange and
// Acrobat. The appearance is drawn in user space and every viewer turns the page after it, so the caption's text
// matrix, turned by the page's /Rotate, must run left to right on screen (never sideways, never upside down).
import test from 'node:test';
import assert from 'node:assert/strict';
import * as PDFLib from 'pdf-lib';
import { measurementAppearance, readMeasureData, turnOwnMeasurementCaptions } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/measure-annotations.js';
import { measurementWrite } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/native-annotation-writes.js';
import { xfdfAnnotationWrites } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/xfdf.js';
import { scaleFromRatio } from '../../../../../packages/pdf-editor/src/pdf-editor/model/pdf-measure.js';

const ROTATIONS = [0, 90, 180, 270];
const DEG = 180 / Math.PI;

/** The caption's baseline direction in user space: the a b of its `… Tm`. */
function captionDirection(content) {
  const match = /(-?[\d.]+) (-?[\d.]+) -?[\d.]+ -?[\d.]+ -?[\d.]+ -?[\d.]+ Tm/u.exec(content);
  assert.ok(match, 'the caption has a text matrix');
  return { x: Number(match[1]), y: Number(match[2]) };
}

/** The caption's centre in user space: the e f of the box's `… cm`. */
function captionCentre(content) {
  const match = /-?[\d.]+ -?[\d.]+ -?[\d.]+ -?[\d.]+ (-?[\d.]+) (-?[\d.]+) cm/u.exec(content);
  assert.ok(match, 'the caption box has a matrix');
  return { x: Number(match[1]), y: Number(match[2]) };
}

/** A user-space vector as the screen shows it (x right, y up) on a page turned clockwise by `rotation` degrees. */
function onScreen(vector, rotation) {
  const turn = -rotation / DEG;
  return { x: vector.x * Math.cos(turn) - vector.y * Math.sin(turn), y: vector.x * Math.sin(turn) + vector.y * Math.cos(turn) };
}

const screenDegrees = (vector, rotation) => {
  const screen = onScreen(vector, rotation);
  return Math.atan2(screen.y, screen.x) * DEG;
};

for (const rotation of ROTATIONS) {
  test(`area caption is horizontal on screen on a page turned ${rotation}° (BW-MEAS-5)`, () => {
    const square = [{ x: 100, y: 100 }, { x: 300, y: 100 }, { x: 300, y: 300 }, { x: 100, y: 300 }];
    const { content } = measurementAppearance('area', square, '40,00 m²', {}, { rotation });
    assert.ok(Math.abs(screenDegrees(captionDirection(content), rotation)) < 0.5,
      `${screenDegrees(captionDirection(content), rotation)}° on screen`);
    const centre = captionCentre(content);
    assert.ok(Math.abs(centre.x - 200) < 1e-6 && Math.abs(centre.y - 200) < 1e-6, 'the caption stays at the centroid');
  });

  // Lines in every direction of user space: the caption runs along the line and reads left to right on screen.
  for (const lineDegrees of [0, 30, 90, 135, 180, 225, 270, 315]) {
    for (const kind of ['distance', 'perimeter']) {
      test(`${kind} caption along a ${lineDegrees}° line reads on a page turned ${rotation}° (BW-MEAS-5)`, () => {
        const a = { x: 300, y: 300 };
        const b = { x: 300 + Math.cos(lineDegrees / DEG) * 200, y: 300 + Math.sin(lineDegrees / DEG) * 200 };
        const { content, rect } = measurementAppearance(kind, [a, b], '12,34 m', {}, { rotation });
        const direction = captionDirection(content);
        const shown = screenDegrees(direction, rotation);
        assert.ok(shown > -90.001 && shown < 90.001, `${shown.toFixed(1)}° on screen`);
        // Along the line (either way round).
        const cross = Math.abs(direction.x * Math.sin(lineDegrees / DEG) - direction.y * Math.cos(lineDegrees / DEG));
        assert.ok(cross < 1e-3, 'the caption runs along the line');
        // Above the line as seen: on the screen's up side of it (or to the left of a vertical one, as its text's top).
        const centre = captionCentre(content);
        const offset = onScreen({ x: centre.x - (a.x + b.x) / 2, y: centre.y - (a.y + b.y) / 2 }, rotation);
        const up = onScreen({ x: -direction.y, y: direction.x }, rotation);
        assert.ok(offset.x * up.x + offset.y * up.y > 0, 'the caption sits on the side its text stands on');
        assert.ok(rect[0] < Math.min(a.x, b.x) && rect[2] > Math.max(a.x, b.x), 'the rect holds the line');
      });
    }
  }
}

test('without a page turn the appearance is the one written before (BW-MEAS-5)', () => {
  const points = [{ x: 100, y: 100 }, { x: 300, y: 180 }];
  assert.equal(measurementAppearance('distance', points, '12,34 m', {}).content,
    measurementAppearance('distance', points, '12,34 m', {}, { rotation: 0 }).content);
  assert.equal(measurementAppearance('distance', points, '12,34 m', {}, { rotation: 360 }).content,
    measurementAppearance('distance', points, '12,34 m', {}, { rotation: 0 }).content);
  assert.equal(measurementAppearance('distance', points, '12,34 m', {}, { rotation: -90 }).content,
    measurementAppearance('distance', points, '12,34 m', {}, { rotation: 270 }).content);
});

// The editor's writes (new measurement, moved corner) and an XFDF import take the page's turn the same way.
test('a measurement written on a page turned 90° carries the turned caption (BW-MEAS-5)', () => {
  const square = [{ x: 100, y: 100 }, { x: 300, y: 100 }, { x: 300, y: 300 }, { x: 100, y: 300 }];
  const write = measurementWrite({ kind: 'area', points: square, scale: scaleFromRatio(500, 'm'), rotation: 90 });
  const direction = captionDirection(write.payload.appearance.content);
  assert.ok(Math.abs(screenDegrees(direction, 90)) < 0.5);
  const plain = measurementWrite({ kind: 'area', points: square, scale: scaleFromRatio(500, 'm') });
  assert.equal(plain.item.value, write.item.value, 'the value does not change');
});

test('an XFDF measurement imported onto a page turned 180° reads on screen (BW-MEAS-5)', () => {
  const xfdf = `<?xml version="1.0" encoding="UTF-8"?><xfdf xmlns="http://ns.adobe.com/xfdf/" xml:space="preserve"><annots>
    <polygon page="0" rect="90,90,310,310" color="#E03131" width="1" intent="PolygonDimension" name="a">
      <contents>40,00 m²</contents><vertices>100,100;300,100;300,300;100,300</vertices>
      <measure rateValue="1:500"><axis c="0.17639" d="100" f="D" u="m"/><distance c="1" d="100" f="D" u="m"/><area c="1" d="100" f="D" u="m²"/></measure>
    </polygon></annots></xfdf>`;
  const plan = xfdfAnnotationWrites(xfdf, { pageCount: 1, rotationOf: () => 180 });
  assert.equal(plan.writes.length, 1);
  const direction = captionDirection(plan.writes[0].payload.appearance.content);
  assert.ok(Math.abs(screenDegrees(direction, 180)) < 0.5, `${screenDegrees(direction, 180)}° on screen`);
});

// A page turned while its native session is retired (after a page command the worker refused): the turned page's own
// measurements get their caption redrawn for the new turn in a pdf-lib copy of the page (measurement-caption-turn
// in the shell). The caption keeps its text and size; foreign measurements stay as their program drew them.
async function planWithArea({ own = true, rotation = 0 } = {}) {
  const square = [{ x: 100, y: 100 }, { x: 300, y: 100 }, { x: 300, y: 300 }, { x: 100, y: 300 }];
  const write = measurementWrite({ kind: 'area', points: square, scale: scaleFromRatio(500, 'm'), locale: 'de-DE',
    style: { fontSize: 14 }, rotation });
  const document = await PDFLib.PDFDocument.create();
  const page = document.addPage([400, 400]);
  page.setRotation(PDFLib.degrees(rotation));
  const { context } = document;
  const stream = context.flateStream(write.payload.appearance.content, { Type: 'XObject', Subtype: 'Form',
    BBox: write.payload.appearance.rect, Resources: context.obj({ Font: { Helv: { Type: 'Font', Subtype: 'Type1',
      BaseFont: 'Helvetica', Encoding: 'WinAnsiEncoding' } }, ExtGState: { GSbox: { Type: 'ExtGState', ca: 0.92 },
      GSfill: { Type: 'ExtGState', ca: 0.14 } } }) });
  const entries = Object.entries({ ...write.payload.entries, ...(own ? {} : { NM: '(PDF-XChange-0001)' }) })
    .filter(([, value]) => value != null).map(([key, value]) => `/${key} ${value}`).join(' ');
  const syntax = `<< /Type /Annot /Subtype /Polygon /Rect [${write.payload.appearance.rect.join(' ')}] ${entries} /AP << /N ${context.register(stream)} >> >>`;
  const dict = PDFLib.PDFObjectParser.forBytes(new TextEncoder().encode(syntax), context).parseObject();
  page.node.set(PDFLib.PDFName.of('Annots'), context.obj([context.register(dict)]));
  return { document, page, dict, write };
}

const appearanceContent = (dict) => {
  const normal = dict.lookup(PDFLib.PDFName.of('AP')).lookup(PDFLib.PDFName.of('N'));
  return new TextDecoder().decode(PDFLib.decodePDFRawStream(normal).decode());
};

for (const rotation of [90, 180, 270]) {
  test(`turning a page without a session redraws its own area caption for ${rotation}° (seitendreh, BW-MEAS-5)`, async () => {
    const { document, page, dict, write } = await planWithArea();
    const before = appearanceContent(dict);
    const valueBefore = (await readMeasureData(PDFLib, await document.save())).pages[0].items[0].value;
    assert.ok(Math.abs(screenDegrees(captionDirection(before), rotation)) > 45, 'before: the caption does not read on the turned page');
    assert.equal(turnOwnMeasurementCaptions(PDFLib, document, page, rotation, { locale: 'de-DE' }), 1);
    const after = appearanceContent(dict);
    assert.ok(Math.abs(screenDegrees(captionDirection(after), rotation)) < 0.5, `${screenDegrees(captionDirection(after), rotation)}° on screen`);
    assert.match(after, /\/Helv 14 Tf/u, 'the caption keeps its size');
    assert.equal(after.match(/<[0-9a-f]+> Tj/u)[0], before.match(/<[0-9a-f]+> Tj/u)[0], 'the caption keeps its text');
    const square = write.item.points;
    assert.equal(after, measurementAppearance('area', square, '', { fontSize: 14 }, { rotation }).content
      .replace('<> Tj', before.match(/<[0-9a-f]+> Tj/u)[0])
      .replace(/-?[\d.]+ -?[\d.]+ -?[\d.]+ -?[\d.]+ re f/u, after.match(/-?[\d.]+ -?[\d.]+ -?[\d.]+ -?[\d.]+ re f/u)[0])
      .replace(/(-?[\d.]+ ){6}Tm/u, after.match(/(-?[\d.]+ ){6}Tm/u)[0]), 'only the caption turns: lines and fill stay');
    page.setRotation(PDFLib.degrees(rotation));
    const saved = await readMeasureData(PDFLib, await document.save());
    assert.equal(saved.pages[0].items.length, 1);
    assert.equal(saved.pages[0].items[0].value, valueBefore, 'the value does not change');
    assert.equal(saved.pages[0].items[0].name, write.item.name, 'the measurement keeps its name');
  });
}

test('turning a page without a session leaves foreign measurements as their program drew them (seitendreh)', async () => {
  const { document, page, dict } = await planWithArea({ own: false });
  const before = dict.lookup(PDFLib.PDFName.of('AP')).get(PDFLib.PDFName.of('N'));
  assert.equal(turnOwnMeasurementCaptions(PDFLib, document, page, 90), 0);
  assert.equal(dict.lookup(PDFLib.PDFName.of('AP')).get(PDFLib.PDFName.of('N')), before);
});

test('turning back to 0° redraws the caption as it was written on an unturned page (seitendreh)', async () => {
  const turned = await planWithArea({ rotation: 90 });
  turnOwnMeasurementCaptions(PDFLib, turned.document, turned.page, 0);
  const plain = await planWithArea({ rotation: 0 });
  const caption = content => content.replace(/<[0-9a-f]+> Tj/u, '');
  assert.equal(caption(appearanceContent(turned.dict)), caption(appearanceContent(plain.dict)));
});
