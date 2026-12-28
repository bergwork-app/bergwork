// While a drawn shape is moved, the page is shown once without it (worker `committed` with `hideAnnotations`,
// interaction/annotation-lift.js) and the browser draws the shape: its geometry must be what PDFium writes.
import assert from 'node:assert/strict';
import test from 'node:test';
import * as PDFLib from 'pdf-lib';
import { nativeAnnotationWorker } from '../../helpers/native-annotation-worker.mjs';
import { shapeParts } from '../../../../../packages/pdf-editor/src/pdf-editor/model/shape-geometry.js';

import { styleTurn } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/annotation-lift.js';

const PAGE = 792;
const bounds = ({ x, y, w, h }) => ({ left: x, bottom: PAGE - y - h, right: x + w, top: PAGE - y });
const base = { strokeColor: '#1e3a8a', color: '#1e3a8a', strokeEnabled: true, borderWidth: 3, opacity: 0.5 };

/** Every point of the path operators of an appearance, `cm` applied, in the shape's box (y down). */
function appearancePoints(content, box) {
  const points = [];
  let matrix = [1, 0, 0, 1, 0, 0];
  const stack = [];
  let numbers = [];
  for (const token of content.split(/\s+/u).filter(Boolean)) {
    if (/^[-+.\d]/u.test(token)) { numbers.push(Number(token)); continue; }
    if (token === 'q') stack.push(matrix);
    else if (token === 'Q') matrix = stack.pop();
    else if (token === 'cm') matrix = numbers;
    else if (['m', 'l', 'c', 're'].includes(token)) {
      const values = token === 're' ? [numbers[0], numbers[1], numbers[0] + numbers[2], numbers[1] + numbers[3]] : numbers;
      for (let index = 0; index < values.length; index += 2) {
        const [x, y] = [values[index], values[index + 1]];
        points.push([matrix[0] * x + matrix[2] * y + matrix[4] - box.x, PAGE - (matrix[1] * x + matrix[3] * y + matrix[5]) - box.y]);
      }
    }
    numbers = [];
  }
  return points;
}
function svgPoints(parts) {
  return parts.flatMap(part => {
    if (part.line) return [[part.line.x1, part.line.y1], [part.line.x2, part.line.y2]];
    const points = [];
    let at = [0, 0];
    for (const [, name, list] of part.d.matchAll(/([MLCHVZhv])([^MLCHVZhv]*)/gu)) {
      const values = list.trim().split(/[\s,]+/u).filter(Boolean).map(Number);
      if (name === 'h') at = [at[0] + values[0], at[1]];
      else if (name === 'v') at = [at[0], at[1] + values[0]];
      else if (name === 'Z') continue;
      else { for (let index = 0; index < values.length; index += 2) points.push(at = [values[index], values[index + 1]]); continue; }
      points.push(at);
    }
    return points;
  });
}
const rounded = points => points.map(point => point.map(value => Math.round(value * 20) / 20 + 0));
const extent = points => [0, 1].flatMap(axis => [Math.min(...points.map(point => point[axis])), Math.max(...points.map(point => point[axis]))]);

test('the browser draws a shape with the points of PDFium\'s appearance', async t => {
  const worker = await nativeAnnotationWorker(t);
  const document = await PDFLib.PDFDocument.create();
  document.addPage([612, PAGE]);
  const session = worker.open(new Uint8Array(await document.save({ useObjectStreams: false })), 'shape-geometry');
  const box = { x: 100, y: 300, w: 160, h: 90 };
  const line = { x1: 30, y1: 60, x2: 130, y2: 30 };
  const written = { line: [box.x + line.x1, PAGE - box.y - line.y1, box.x + line.x2, PAGE - box.y - line.y2] };
  const ink = [{ x: 110, y: 310 }, { x: 180, y: 360 }, { x: 240, y: 320 }];
  const shapes = {
    rect: [{ type: 'rect', ...box, strokeWidth: 3 }, { subtypeName: 'square' }],
    ellipse: [{ type: 'ellipse', ...box, strokeWidth: 3 }, { subtypeName: 'circle' }],
    draw: [{ type: 'draw', ...box, strokeWidth: 3, points: ink }, { subtypeName: 'ink', inkPoints: ink.map(point => [point.x, PAGE - point.y]) }],
    filled: [{ type: 'arrow', ...box, ...line, strokeWidth: 3 }, { subtypeName: 'line', ...written, lineEndings: [0, 5] }],
    open: [{ type: 'arrow', ...box, ...line, strokeWidth: 3, arrowTipStart: 'open', arrowTipEnd: 'circle' },
      { subtypeName: 'line', ...written, lineEndings: [4, 2] }],
  };
  for (const [targetId, [, payload]] of Object.entries(shapes)) {
    await worker.apply(session, [{ targetId, payload: { pageIndex: 0, bounds: bounds(box), ...base, ...payload } }]);
  }
  const saved = await PDFLib.PDFDocument.load(await worker.save(session), { updateMetadata: false });
  const annots = saved.getPage(0).node.Annots();
  Object.entries(shapes).forEach(([name, [ann]], index) => {
    const stream = annots.lookup(index, PDFLib.PDFDict).lookup(PDFLib.PDFName.of('AP')).lookup(PDFLib.PDFName.of('N'));
    const native = appearancePoints(new TextDecoder('latin1').decode(PDFLib.decodePDFRawStream(stream).decode()), ann);
    const own = svgPoints(shapeParts(ann).parts);
    if (name === 'rect') assert.deepEqual(extent(rounded(own)), extent(rounded(native)), name);
    else {
      const near = (point, list) => list.some(other => Math.hypot(point[0] - other[0], point[1] - other[1]) <= 0.1);
      for (const point of own) assert.ok(near(point, native), `${name}: PDFium has no point at ${point}`);
      for (const point of native) assert.ok(near(point, own), `${name}: the browser has no point at ${point}`);
    }
  });
});

test('the page is drawn without the shape a gesture holds, pixel for pixel as it was before the shape', async t => {
  const worker = await nativeAnnotationWorker(t);
  const document = await PDFLib.PDFDocument.create();
  const page = document.addPage([612, PAGE]);
  page.setRotation(PDFLib.degrees(90));
  page.drawText('Text under the shape', { x: 110, y: 440, size: 20 });
  const session = worker.open(new Uint8Array(await document.save({ useObjectStreams: false })), 'lift');
  const picture = async hideAnnotations => {
    const result = await worker.runtime.renderCommittedTextPicture(worker.pdfium, session, { revision: session.revision, pageIndex: 0,
      scale: 1.5, displayRects: true, hideAnnotations, rects: [{ x: 380, y: 80, w: 160, h: 240 }] });
    assert.equal(result.supported, true, result.reason);
    return Buffer.concat(result.pieces.map(piece => Buffer.from(piece.pixels)));
  };
  const before = await picture([]);
  const shape = { pageIndex: 0, bounds: { left: 100, bottom: 400, right: 260, top: 490 }, ...base };
  const first = await worker.apply(session, [{ targetId: 'held', payload: { ...shape, subtypeName: 'square' } }]);
  await worker.apply(session, [{ targetId: 'stays', payload: { ...shape, subtypeName: 'circle' } }]);
  const both = await picture([]);
  const objectNumber = first.effects.find(effect => effect.stableId === 'held').objectNumber;
  const withoutHeld = await picture([{ objectNumber }]);
  assert.notDeepEqual(withoutHeld, both);
  assert.notDeepEqual(withoutHeld, before, 'the other shape stays');
  assert.deepEqual(await picture([{ objectNumber }, { stableId: 'stays' }]), before);
  assert.deepEqual(await picture([]), both, 'the document itself keeps both');
  const unknown = await worker.runtime.renderCommittedTextPicture(worker.pdfium, session, { revision: session.revision, pageIndex: 0,
    scale: 1.5, displayRects: true, hideAnnotations: [{ objectNumber: 9999 }], rects: [{ x: 380, y: 80, w: 160, h: 240 }] });
  assert.deepEqual([unknown.supported, unknown.reason], [false, 'annotation']);
});

test('a text of the page is left out the same way (a text box of ours that is page content)', async t => {
  const worker = await nativeAnnotationWorker(t);
  let opened = 0;
  const make = async words => {
    const made = await PDFLib.PDFDocument.create(), page = made.addPage([612, PAGE]);
    for (const [word, y] of words) page.drawText(word, { x: 110, y, size: 20 });
    return worker.open(new Uint8Array(await made.save({ useObjectStreams: false })), `text-lift-${opened += 1}`);
  };
  const both = await make([['Stays', 640], ['Moves', 600]]), alone = await make([['Stays', 640]]);
  const picture = async (session, hiddenNativeStableIds = []) => {
    const result = await worker.runtime.renderCommittedTextPicture(worker.pdfium, session, { revision: session.revision, pageIndex: 0,
      scale: 1.5, displayRects: true, hiddenNativeStableIds, rects: [{ x: 100, y: 130, w: 160, h: 80 }] });
    return result.supported ? Buffer.concat(result.pieces.map(piece => Buffer.from(piece.pixels))) : result.reason;
  };
  const { objects } = worker.runtime.inspectSessionPage(worker.pdfium, both, { pageIndex: 0 });
  const { stableId } = objects.find(object => object.text?.trim() === 'Moves');
  const whole = await picture(both);
  assert.deepEqual(await picture(both, [stableId]), await picture(alone), 'the page without it');
  assert.deepEqual(await picture(both), whole, 'the document itself keeps it');
  assert.equal(await picture(both, ['nothing-here']), 'content');
});

test('the turn of a held object is read from its style, several turns added up', () => {
  assert.equal(styleTurn(''), 0);
  assert.ok(Math.abs(styleTurn('rotate(90deg)') - Math.PI / 2) < 1e-9);
  assert.ok(Math.abs(styleTurn('rotate(0.5rad) rotate(-30deg)') - (0.5 - Math.PI / 6)) < 1e-9);
  assert.equal(styleTurn('scale(2, 1)'), 0);
});
