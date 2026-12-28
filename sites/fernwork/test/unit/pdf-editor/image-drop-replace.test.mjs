// Hit test and fitting for "drop an image onto an image" (node --test apps/pdf/tests/unit/).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  annotationFrameQuad, imageFrameAspect, pointInAnnotationFrame, pointInQuad, topmostImageHit,
} from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/image-drop-replace.js';

test('pointInQuad accepts either winding and rejects outside points', () => {
  const square = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
  assert.equal(pointInQuad({ x: 5, y: 5 }, square), true);
  assert.equal(pointInQuad({ x: 5, y: 5 }, [...square].reverse()), true);
  assert.equal(pointInQuad({ x: 11, y: 5 }, square), false);
  const diamond = [{ x: 5, y: 0 }, { x: 10, y: 5 }, { x: 5, y: 10 }, { x: 0, y: 5 }];
  assert.equal(pointInQuad({ x: 1, y: 1 }, diamond), false);
  assert.equal(pointInQuad({ x: 5, y: 5 }, diamond), true);
});

test('annotation frames turn about their top-left corner', () => {
  const ann = { x: 100, y: 100, w: 40, h: 20, angle: Math.PI / 2 };
  // Turned a quarter clockwise (y down): the frame now spans x 80..100, y 100..140.
  assert.equal(pointInAnnotationFrame({ x: 90, y: 130 }, ann), true);
  assert.equal(pointInAnnotationFrame({ x: 120, y: 110 }, ann), false);
  const quad = annotationFrameQuad(ann).map(point => ({ x: Math.round(point.x), y: Math.round(point.y) }));
  assert.deepEqual(quad, [{ x: 100, y: 100 }, { x: 100, y: 140 }, { x: 80, y: 140 }, { x: 80, y: 100 }]);
});

test('imageFrameAspect reads the image matrix, also turned', () => {
  assert.equal(imageFrameAspect({ matrix: [200, 0, 0, 100, 0, 0] }), 2);
  const c = Math.cos(Math.PI / 6);
  const s = Math.sin(Math.PI / 6);
  assert.ok(Math.abs(imageFrameAspect({ matrix: { a: 200 * c, b: 200 * s, c: -100 * s, d: 100 * c } }) - 2) < 1e-9);
  assert.equal(imageFrameAspect({ w: 30, h: 60 }), 0.5);
});

test('topmostImageHit prefers inserted images, then the later PDF draw', () => {
  assert.equal(topmostImageHit([], []), null);
  assert.equal(topmostImageHit([{ id: 'a' }, { id: 'b' }], [{ objectIndex: 9 }]).id, 'b');
  assert.equal(topmostImageHit([], [{ objectIndex: 2, id: 'low' }, { objectIndex: 7, id: 'high' }]).id, 'high');
});

test('replacement fits the whole picture around the same centre, including reflection and rotation', async () => {
  const { fitPicture, pictureMatrix, frameWithin } = await import('../../../../../packages/pdf-editor/src/pdf-editor/model/picture-frame.js');
  const fit = fitPicture(2, 1);
  assert.deepEqual(fit, { x: .25, y: 0, w: .5, h: 1 });
  assert.deepEqual(pictureMatrix({ a: 0, b: -200, c: -100, d: 0, e: 120, f: 230 }, fit),
    { a: 0, b: -100, c: -100, d: 0, e: 120, f: 180 });
  const a = frameWithin({ x: 120, y: 230, w: 200, h: 100, angle: Math.PI / 2 }, fit);
  assert.deepEqual(a, { x: 120, y: 280, w: 100, h: 100 });
  assert.deepEqual(fitPicture(.5, 1), { x: 0, y: .25, w: 1, h: .5 });
});

test('eight crop grips, pan, Shift, Ctrl and aspect choices work in local axes', async () => {
  const { dragCrop, pictureDelta, cropAspect } = await import('../../../../../packages/pdf-editor/src/pdf-editor/interaction/picture-crop.js');
  const start = { crop: { x: 0, y: 0, w: 1, h: 1 }, pan: { x: 0, y: 0 } };
  for (const handle of ['n', 'e', 's', 'w', 'nw', 'ne', 'se', 'sw']) {
    const delta = { x: handle.includes('e') ? -.25 : .25, y: handle.includes('s') ? -.25 : .25 };
    const { crop } = dragCrop(start, handle, delta);
    assert.equal(crop.w, /[ew]/.test(handle) ? .75 : 1);
    assert.equal(crop.h, /[ns]/.test(handle) ? .75 : 1);
    const centred = dragCrop(start, handle, delta, { ratio: 1, centred: true });
    assert.deepEqual(centred.crop, { x: .25, y: .25, w: .5, h: .5 });
    const moved = dragCrop(centred, '', { x: -.6, y: .1 });
    assert.equal(moved.crop.x, .5);
    assert.equal(moved.pan.x + moved.crop.x, centred.crop.x);
  }
  assert.deepEqual(pictureDelta(-25, -50, { x: 0, y: -200 }, { x: -100, y: 0 }), { x: .25, y: .25 });
  for (const ratio of [1, 4 / 3, 16 / 9, 2]) {
    const result = cropAspect(start.crop, ratio, 2);
    assert.ok(Math.abs(result.w * 2 / result.h - ratio) < 1e-6);
  }
});

test('gesture directions turn with the picture and fractional crop edges never expose hidden pixels', async () => {
  const { cropCursor } = await import('../../../../../packages/pdf-editor/src/pdf-editor/interaction/picture-crop.js');
  const { retainedPixels, trimPictureReason } = await import('../../../../../packages/pdf-editor/src/pdf-editor/model/picture-frame.js');
  const inline = { x: 0, y: -320 }, block = { x: -160, y: 0 };
  assert.equal(cropCursor('e', inline, block), 'ns-resize');
  assert.equal(cropCursor('s', inline, block), 'ew-resize');
  assert.equal(cropCursor('nw', inline, block), 'nwse-resize');
  const crop = { x: .25001, y: .01, w: .49998, h: .95 };
  assert.deepEqual(retainedPixels(crop, { width: 100, height: 20 }), { x: 26, y: 1, width: 48, height: 18 });
  assert.match(trimPictureReason(crop, { width: 1, height: 1 }), /complete pixel/);
  assert.match(trimPictureReason(crop, { width: 7500, height: 7500 }), /too large/);
});

test('B13: replace in the visible axes after page rotation, reflection, crop and a user turn', async () => {
  const { replacementMatrix, replacementPlacement, pictureMatrix } = await import(
    '../../../../../packages/pdf-editor/src/pdf-editor/model/picture-frame.js');
  const frame = { x: .2, y: .1, w: .65, h: .5 };
  const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-7, a + ' expected ' + b);
  const centre = m => [m.e + (m.a + m.c) / 2, m.f + (m.b + m.d) / 2];
  for (const page of [0, 90, 180, 270]) for (const source of [0, 90, 180, 270]) {
    for (const turn of [0, 90, -90, 31]) for (const sign of [1, -1]) {
      const t = (source - turn) * Math.PI / 180;
      const original = { a: 240 * Math.cos(t), b: 240 * Math.sin(t),
        c: -120 * Math.sin(t) * sign, d: 120 * Math.cos(t) * sign, e: 220, f: 125 };
      const target = replacementMatrix(original, replacementPlacement(original, frame, 1.5, page, turn));
      const angle = (page - turn) * Math.PI / 180;
      const w = (source - page) % 180 ? 60 : 90;
      close(target.a, Math.cos(angle) * w);
      close(target.b, Math.sin(angle) * w);
      close(target.c, -Math.sin(angle) * w / 1.5);
      close(target.d, Math.cos(angle) * w / 1.5);
      centre(pictureMatrix(original, frame)).forEach((value, i) => close(centre(target)[i], value));
    }
  }
});

test('B13: keep oblique imported placements and pictures already placed by the user', async () => {
  const { replacementMatrix, replacementPlacement, wholePicture } = await import(
    '../../../../../packages/pdf-editor/src/pdf-editor/model/picture-frame.js');
  for (const [deg, turn] of [[15, 0], [89.99, 0], [90, null], [180, null]]) {
    const t = deg * Math.PI / 180;
    const matrix = { a: 80 * Math.cos(t), b: 80 * Math.sin(t), c: -40 * Math.sin(t), d: 40 * Math.cos(t), e: 22, f: 38 };
    const placement = replacementPlacement(matrix, wholePicture, 2, 0, turn);
    assert.deepEqual(replacementMatrix(matrix, placement), matrix);
  }
});
