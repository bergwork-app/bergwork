import test from 'node:test';
import assert from 'node:assert/strict';
import { formPictureTapOffset } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/form-picture-tap.js';

function fakeField(value, rect) {
  return {
    value,
    getBoundingClientRect: () => rect,
    ownerDocument: {
      createElement: () => ({
        getContext: () => ({
          font: '',
          measureText: text => ({ width: text.length * 10 }),
        }),
      }),
    },
  };
}

test('formPictureTapOffset maps taps along the text axis across all four rotations', () => {
  const prevGetComputedStyle = globalThis.getComputedStyle;
  globalThis.getComputedStyle = () => ({
    direction: 'ltr',
    fontStyle: 'normal',
    fontWeight: '400',
    fontSize: '14px',
    fontFamily: 'Helvetica',
  });
  try {
    // Field inner local width = 200 (width 202, inset 1), text spans x = [2, 102] (10 equal-width chars: "09.12.2026").
    const metrics = { textLeft: 2, textRight: 102 };
    const value = '09.12.2026';

    // 0 deg: horizontal left-to-right (box.left=100, box.width=200).
    const f0 = fakeField(value, { left: 100, right: 300, top: 50, bottom: 80, width: 200, height: 30 });
    assert.equal(formPictureTapOffset(f0, 100, 202, 1, metrics, 65, 0), 0);
    assert.equal(formPictureTapOffset(f0, 151, 202, 1, metrics, 65, 0), 5);
    assert.equal(formPictureTapOffset(f0, 220, 202, 1, metrics, 65, 0), 10);

    // 90 deg CW: vertical top-to-bottom (box.top=100, box.height=200).
    const f90 = fakeField(value, { left: 50, right: 80, top: 100, bottom: 300, width: 30, height: 200 });
    assert.equal(formPictureTapOffset(f90, 65, 202, 1, metrics, 100, 90), 0);
    assert.equal(formPictureTapOffset(f90, 65, 202, 1, metrics, 151, 90), 5);
    assert.equal(formPictureTapOffset(f90, 65, 202, 1, metrics, 220, 90), 10);
    assert.equal(formPictureTapOffset(f90, 65, 202, 1, metrics, null, 90), null);

    // 180 deg: horizontal right-to-left (box.right=300, box.width=200).
    const f180 = fakeField(value, { left: 100, right: 300, top: 50, bottom: 80, width: 200, height: 30 });
    assert.equal(formPictureTapOffset(f180, 300, 202, 1, metrics, 65, 180), 0);
    assert.equal(formPictureTapOffset(f180, 249, 202, 1, metrics, 65, 180), 5);
    assert.equal(formPictureTapOffset(f180, 180, 202, 1, metrics, 65, 180), 10);

    // 270 deg CW: vertical bottom-to-top (box.bottom=300, box.height=200).
    const f270 = fakeField(value, { left: 50, right: 80, top: 100, bottom: 300, width: 30, height: 200 });
    assert.equal(formPictureTapOffset(f270, 65, 202, 1, metrics, 300, 270), 0);
    assert.equal(formPictureTapOffset(f270, 65, 202, 1, metrics, 249, 270), 5);
    assert.equal(formPictureTapOffset(f270, 65, 202, 1, metrics, 180, 270), 10);
    assert.equal(formPictureTapOffset(f270, 65, 202, 1, metrics, null, 270), null);
  } finally {
    globalThis.getComputedStyle = prevGetComputedStyle;
  }
});
