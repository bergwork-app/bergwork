import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { annotationRotationPayload } from '../../../../../packages/pdf-editor/src/pdf-editor/model/freetext-appearance-policy.js';
import { shapeMoveOffset } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/native-annotation-writes.js';

const shell = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/model/live-commit-runtime.js', import.meta.url), 'utf8').replace(/^export /gmu, '') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/model/source-edit-commands.js', import.meta.url), 'utf8').replace(/^export /gmu, '');
const start = shell.indexOf('async function commitLiveMultiMove(');
const end = shell.indexOf('function beginLiveEditCommit(', start);
assert.ok(start >= 0 && end > start);
const multiMove = shell.slice(start, end);

const boundsStart = shell.indexOf('function topLeftEditToPdfBounds(');
const boundsEnd = shell.indexOf('\nfunction translatedPdfObjectMatrix(', boundsStart);
assert.ok(boundsStart >= 0 && boundsEnd > boundsStart);
const topLeftEditToPdfBounds = new Function('sourceRectForDisplayRect', 'firstFinite',
  `${shell.slice(boundsStart, boundsEnd)} return topLeftEditToPdfBounds;`)(
  (_page, rect) => rect,
  (...values) => values.find(Number.isFinite),
);

const payloadStart = multiMove.indexOf('    const nativeAnnotationBounds =');
const payloadEnd = multiMove.indexOf("    // A shape's text is laid out for its new size", payloadStart);
assert.ok(payloadStart >= 0 && payloadEnd > payloadStart);
const payloadFrom = new Function('page', 'next', 'previous', 'nativeAnnotation',
  'topLeftEditToPdfBounds', 'semanticPdfAnnotationSubtype', 'semanticPdfAnnotationGeometry', 'operation', 'annotationRotationPayload',
  'transformKind', 'crossesPages', 'sourcePage', 'shapeMoveOffset',
  `${multiMove.slice(payloadStart, payloadEnd)} return annotationPayload;`);
const makePayload = (...args) => payloadFrom(...args.slice(0, 7), args[7] || {}, annotationRotationPayload,
  args[7]?.transformKind || 'resize', false, args[0], shapeMoveOffset);

const page = { sourceIndex: 0, viewBox: [20, 30, 620, 830], width: 600, height: 800 };
const previous = { type: 'rect', sourceSubtype: 'square', annotationIndex: 2,
  annotationObjectNumber: 19, x: 1, y: 2, w: 30, h: 40 };
const next = { ...previous, x: 10, y: 20 };
const subtype = annotation => annotation.sourceSubtype;

test('a native multi-selection rectangle resize sends its PDF-space bounds to annotation.set', () => {
  const payload = makePayload(page, next, previous, true, topLeftEditToPdfBounds,
    subtype, () => ({}));
  assert.equal(payload.pageIndex, 0);
  assert.equal(payload.annotationIndex, 2);
  assert.equal(payload.annotationObjectNumber, 19);
  assert.equal(payload.subtypeName, 'square');
  assert.deepEqual(payload.bounds, { left: 30, bottom: 770, right: 60, top: 810 });
  assert.notDeepEqual(payload.bounds, topLeftEditToPdfBounds(page, previous));
});

test('line and ink geometry stays alongside the rectangle needed by the native annotation', () => {
  for (const [type, geometry] of [
    ['arrow', { line: [30, 800, 45, 790] }],
    ['draw', { inkPoints: [[30, 800], [45, 790]] }],
    ['highlight', { quadPoints: [30, 810, 60, 810, 30, 770, 60, 770] }],
  ]) {
    const moved = { ...next, type, sourceSubtype: type };
    const payload = makePayload(page, moved, previous, true, topLeftEditToPdfBounds,
      subtype, () => geometry);
    assert.deepEqual(payload.bounds, { left: 30, bottom: 770, right: 60, top: 810 });
    for (const [key, value] of Object.entries(geometry)) assert.deepEqual(payload[key], value);
  }
});

test('a rectangle, line or ink that is only moved with others keeps its appearance: an offset, no bounds', () => {
  for (const sourceSubtype of ['square', 'circle', 'line', 'ink']) {
    const send = shape => makePayload(page, { ...next, sourceSubtype, ...shape }, { ...previous, sourceSubtype }, true, topLeftEditToPdfBounds, subtype,
      (_page, { x, y }) => sourceSubtype === 'line' ? { line: [20 + x, 830 - y, 50 + x, 790 - y] } : { inkPoints: [[20 + x, 830 - y], [50 + x, 790 - y]] },
      { transformKind: 'move' });
    assert.deepEqual(send({}), { pageIndex: 0, annotationIndex: 2, annotationObjectNumber: 19, subtypeName: sourceSubtype, translate: { dx: 9, dy: -18 } });
    // Turned, or of another size: written anew.
    assert.equal(send({ angle: 0.5 }).translate, undefined);
    assert.equal(send({ w: 50 }).translate, undefined);
  }
});

test('ordinary native object moves keep matrix-only payloads and exact snapshot Undo', () => {
  const payload = makePayload(page, next, previous, false, () => {
    throw new Error('Non-annotations must not calculate annotation bounds');
  }, subtype, () => ({}));
  assert.deepEqual(payload, {});
  assert.match(multiMove, /type: CommandType\.DOCUMENT_RESTORE_SNAPSHOT,[\s\S]*?payload: \{ resourceHash: beforeResource\.hash \}/);
  assert.doesNotMatch(multiMove, /inverseAnnotationPayload/);
});

test('a turn or scale of the selection sends the angle of a shape and the pen of a line; a move sends neither', () => {
  const send = (shape, operation) => makePayload(page, { ...next, ...shape }, previous, true, topLeftEditToPdfBounds, subtype, () => ({}), operation);
  assert.equal(send({ angle: Math.PI / 2 }, { transformKind: 'rotate' }).rotation, 90);
  assert.equal(send({ angle: Math.PI / 2 }, {}).rotation, undefined);
  const arrow = send({ type: 'arrow', angle: 0, stroke: '#cc0000', strokeWidth: 3 }, { transformKind: 'rotate' });
  assert.deepEqual([arrow.rotation, arrow.color, arrow.borderWidth], [undefined, '#cc0000', 3]);
  assert.equal(send({ type: 'arrow', stroke: '#cc0000', strokeWidth: 3 }, {}).color, undefined);
});
