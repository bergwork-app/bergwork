// A gesture owns every field it sets itself (model/gesture-rebase.js names them). 2026-12-23: the rule knew two of the four
// size fields of a text frame, and the letters left the frame after fast resizes. Here the editor's own geometry functions
// make the gestures, for each kind of object: an earlier gesture of the same kind has landed while this one was held, and
// not one field this one sets may come from it. A new field in one of these functions turns this red until the rule knows it.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { gestureOnCurrentEdit, sameEditField } from '../../../../../packages/pdf-editor/src/pdf-editor/model/gesture-rebase.js';
import {
  pdfPointForDisplayPoint, quadBounds, targetSourceRectForPatch, textEditResizePatch,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/text-frame-geometry.js';
import { lineEndingsReach } from '../../../../../packages/pdf-editor/src/pdf-editor/model/arrow-tips.js';
import { groupTransformPoint, groupTransformRect, lineEnds } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/shape-gestures.js';

const shell = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8');
const names = ['resizePatch', 'resizeMatrixMetadata', 'uniformQuadResizePatch', 'freeQuadResizePatch', 'twoFingerScalePatch',
  'twoFingerScaledImageEdit', 'arrowGeometryForEndpoints', 'groupTransformedAnnotation'];
const sourceOf = name => {
  const start = shell.indexOf(`\nfunction ${name}(`);
  assert.ok(start > 0, `${name} is in the shell`);
  return shell.slice(start, shell.indexOf('\n}\n', start) + 3);
};
const scope = { pdfPointForDisplayPoint, quadBounds, targetSourceRectForPatch, groupTransformPoint, groupTransformRect, lineEnds, lineEndingsReach };
const shellFunctions = new Function(...Object.keys(scope), `${names.map(sourceOf).join('\n')}\nreturn { ${names.join(', ')} };`)(...Object.values(scope));
const { resizePatch, resizeMatrixMetadata, uniformQuadResizePatch, freeQuadResizePatch, twoFingerScaledImageEdit, groupTransformedAnnotation } = shellFunctions;

const page = { id: 'p1', width: 600, height: 800, rotation: 0 };
const box = { pageId: 'p1', x: 100, y: 200, w: 120, h: 60, targetSourceX: 100, targetSourceY: 540, targetSourceW: 120, targetSourceH: 60 };
const quad = [{ x: 20, y: 0 }, { x: 120, y: 20 }, { x: 100, y: 60 }, { x: 0, y: 40 }];
const absolute = quad.map(point => ({ x: box.x + point.x, y: box.y + point.y }));
const withSource = (from, patch) => {
  const rect = targetSourceRectForPatch(page, from, patch);
  return { ...from, ...patch, targetSourceX: rect.x, targetSourceY: rect.y, targetSourceW: rect.w, targetSourceH: rect.h };
};
const boxResize = (from, handle, dx, dy) => {
  const patch = resizePatch(from, handle, dx, dy);
  return withSource(from, { ...patch, ...resizeMatrixMetadata(page, from, patch, handle) });
};
const quadResize = resize => (from, index, dx, dy) => {
  const patch = resize(from, quad, index, dx, dy);
  return withSource(from, { ...patch, resizeHandle: ['nw', 'ne', 'se', 'sw'][index], resizeAnchorPdf: pdfPointForDisplayPoint(page, patch.resizeAnchorDisplay) });
};
const bounds = { x: 80, y: 180, w: 300, h: 200 };
const grouped = transform => from => ({ ...from, ...groupTransformedAnnotation(from, from, transform, bounds) });
const wider = { kind: 'resize', scaleX: 1.5, scaleY: 1.2, anchorX: bounds.x, anchorY: bounds.y, handle: 'se' };
const smaller = { kind: 'resize', scaleX: 0.7, scaleY: 0.8, anchorX: bounds.x, anchorY: bounds.y, handle: 'se' };
const turned = degrees => ({ kind: 'rotate', degrees });
const text = { ...box, inlineSize: 120, blockSize: 60, fontSize: 12, text: 'A line', textFrame: true, textBlock: true };
const line = { type: 'arrow', ...box, x1: 0, y1: 0, x2: 120, y2: 60 };
const freehand = { type: 'draw', ...box, points: [{ x: 100, y: 200 }, { x: 160, y: 260 }, { x: 220, y: 220 }] };
const shape = { type: 'rect', ...box, angle: 0.3 };

// [the object, the gesture of this moment, the one that landed meanwhile]
const cases = {
  'text frame, resize': [text, e => ({ ...e, ...textEditResizePatch(e, 'nw', -30, -20) }), e => ({ ...e, ...textEditResizePatch(e, 'se', 50, 70) })],
  'text frame, height only': [text, e => ({ ...e, ...textEditResizePatch(e, 's', 0, 40) }), e => ({ ...e, ...textEditResizePatch(e, 'se', 50, 70) })],
  'turned text frame, resize': [{ ...text, angle: 0.5, rotation: 0.5 }, e => ({ ...e, ...textEditResizePatch(e, 'ne', 25, -35) }), e => ({ ...e, ...textEditResizePatch(e, 'se', 50, 70) })],
  'line of text, first resize makes it a frame': [{ ...box, fontSize: 12, text: 'A line', textFrame: false, textBlock: false, richTextAutoWidth: true },
    e => ({ ...e, ...textEditResizePatch(e, 'e', 40, 0), richTextAutoWidth: false }), e => ({ ...e, w: 130, inlineSize: 130, richTextAutoWidth: undefined })],
  'image, resize': [box, e => boxResize(e, 'nw', -30, -20), e => boxResize(e, 'se', 50, 70)],
  'image, two fingers': [box, e => twoFingerScaledImageEdit(page, e, 1.4), e => twoFingerScaledImageEdit(page, e, 0.6)],
  'turned image, resize': [{ ...box, quad: absolute }, e => quadResize(uniformQuadResizePatch)(e, 0, -30, -20), e => quadResize(uniformQuadResizePatch)(e, 2, 40, 30)],
  'turned image, two fingers': [{ ...box, quad: absolute }, e => twoFingerScaledImageEdit(page, e, 1.4), e => twoFingerScaledImageEdit(page, e, 0.6)],
  'turned shape of the page, resize': [{ ...box, quad: absolute }, e => quadResize(freeQuadResizePatch)(e, 1, 30, -20), e => quadResize(freeQuadResizePatch)(e, 3, -40, 30)],
  'image or shape, turn': [box, e => ({ ...e, pendingRotationDegrees: 30 }), e => ({ ...e, pendingRotationDegrees: 90 })],
  'move': [box, e => withSource(e, { x: 150, y: 220 }), e => withSource(e, { x: 90, y: 90 })],
  'move to another page': [box, e => withSource(e, { x: 150, y: 20, pageId: 'p2' }), e => withSource(e, { x: 90, y: 90, pageId: 'p3' })],
  'group: object, resize': [box, e => withSource(e, groupTransformRect(wider, bounds, e)), e => withSource(e, groupTransformRect(smaller, bounds, e))],
  'group: line with two ends, resize': [line, grouped(wider), grouped(smaller)],
  'group: line with two ends, turn': [line, grouped(turned(30)), grouped(turned(90))],
  'group: freehand line, resize': [freehand, grouped(wider), grouped(smaller)],
  'group: freehand line, turn': [freehand, grouped(turned(30)), grouped(turned(90))],
  'group: freehand line, move': [freehand, e => ({ ...e, x: 130, points: e.points.map(point => ({ x: point.x + 30, y: point.y })) }),
    e => ({ ...e, x: 90, points: e.points.map(point => ({ x: point.x - 10, y: point.y })) })],
  'group: shape, resize': [shape, grouped(wider), grouped(smaller)],
  'group: shape, turn': [shape, grouped(turned(30)), grouped(turned(90))],
};

for (const [name, [pressed, gesture, landed]] of Object.entries(cases)) {
  test(`${name}: every field the gesture sets stays its own, a style set meanwhile stays too`, () => {
    const asked = gesture(structuredClone(pressed)), now = { ...landed(structuredClone(pressed)), opacity: 0.4 };
    const set = Object.keys(asked).filter(key => !sameEditField(pressed[key], asked[key]));
    assert.ok(set.length, 'the gesture sets something');
    const { next } = gestureOnCurrentEdit(pressed, asked, now);
    assert.deepEqual(Object.fromEntries(set.map(key => [key, next[key]])), Object.fromEntries(set.map(key => [key, asked[key]])));
    assert.equal(next.opacity, 0.4);
    // One size: what names it is all from this gesture, also a field it left as it was.
    if (set.some(key => ['w', 'h'].includes(key))) for (const key of ['w', 'h', 'inlineSize', 'blockSize', 'quad']) assert.deepEqual(next[key], asked[key], key);
  });
}
