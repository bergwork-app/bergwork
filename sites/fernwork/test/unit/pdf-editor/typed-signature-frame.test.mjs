import assert from 'node:assert/strict';
import test from 'node:test';
import { typedSignatureFrame } from '../../../../../packages/pdf-editor/src/pdf-editor/model/typed-signature-frame.js';

test('typed signature frame expands around measured text without changing its font size or center', () => {
  const frame = typedSignatureFrame({ centerX:306, centerY:396, pageWidth:612, pageHeight:792,
    text:'one line', fontSize:34, measureText:() => 278 });
  assert.equal(frame.w, 295);
  assert.equal(frame.h, 52.699999999999996);
  assert.equal(frame.x + frame.w / 2, 306);
  assert.equal(frame.y + frame.h / 2, 396);
});

test('typed signature frame remains inside the page for edge placement and very long text', () => {
  const frame = typedSignatureFrame({ centerX:5, centerY:5, pageWidth:300, pageHeight:200,
    text:'ONE TWO THREE FOUR FIVE SIX', fontSize:34,
    measureText:value => value.length * 25 });
  assert.deepEqual(frame, { x:8, y:8, w:284, h:134.29999999999998 });
  assert.ok(frame.h > 48, 'page-width wrapping must grow the frame height instead of clipping later lines');
});
