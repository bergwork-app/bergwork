import test from 'node:test';
import assert from 'node:assert/strict';
import { overviewDirtyPixelCrop } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/overview-dirty-patch.js';

test('dirty overview crop contains both old and new bounds on PDFium integer pixel grid', () => {
  const scale = 1.375;
  const rects = [{ x: 60.25, y: 45.5, w: 106, h: 74 },
    { x: 120.25, y: 55.5, w: 106, h: 74 }];
  const crop = overviewDirtyPixelCrop(rects, 460, 330, scale);
  assert.ok(crop);
  assert.equal(crop.fullWidth, Math.ceil(460 * scale));
  assert.equal(crop.fullHeight, Math.ceil(330 * scale));
  assert.equal(Math.round(crop.tile.x * scale), crop.renderLeftPx);
  assert.equal(Math.round(crop.tile.y * scale), crop.renderTopPx);
  assert.equal(Math.ceil(crop.tile.width * scale), crop.renderWidthPx);
  assert.equal(Math.ceil(crop.tile.height * scale), crop.renderHeightPx);
  assert.equal(crop.renderLeftPx + crop.writeOffsetX, crop.leftPx);
  assert.equal(crop.renderTopPx + crop.writeOffsetY, crop.topPx);
  assert.ok(crop.renderLeftPx < crop.leftPx);
  assert.ok(crop.renderTopPx < crop.topPx);
  assert.ok(crop.renderLeftPx + crop.renderWidthPx > crop.leftPx + crop.widthPx);
  assert.ok(crop.renderTopPx + crop.renderHeightPx > crop.topPx + crop.heightPx);
  for (const rect of rects) {
    assert.ok(crop.leftPx <= Math.floor(rect.x * scale) - 2);
    assert.ok(crop.topPx <= Math.floor(rect.y * scale) - 2);
    assert.ok(crop.leftPx + crop.widthPx >= Math.ceil((rect.x + rect.w) * scale) + 2);
    assert.ok(crop.topPx + crop.heightPx >= Math.ceil((rect.y + rect.h) * scale) + 2);
  }
});

test('guarded render crop clamps to page edges while write offsets remain exact', () => {
  const scale = 2;
  const crop = overviewDirtyPixelCrop([{ x: 0, y: 0, w: 12, h: 9 }], 100, 100, scale);
  assert.ok(crop);
  assert.equal(crop.renderLeftPx, 0);
  assert.equal(crop.renderTopPx, 0);
  assert.equal(crop.writeOffsetX, 0);
  assert.equal(crop.writeOffsetY, 0);
  assert.equal(crop.leftPx, 0);
  assert.equal(crop.topPx, 0);
  assert.equal(crop.renderWidthPx, crop.widthPx + 8);
  assert.equal(crop.renderHeightPx, crop.heightPx + 8);

  const bottomRight = overviewDirtyPixelCrop([{ x: 91, y: 90, w: 9, h: 10 }], 100, 100, scale);
  assert.ok(bottomRight);
  assert.equal(bottomRight.renderLeftPx + bottomRight.renderWidthPx, bottomRight.fullWidth);
  assert.equal(bottomRight.renderTopPx + bottomRight.renderHeightPx, bottomRight.fullHeight);
  assert.equal(bottomRight.writeOffsetX, 8);
  assert.equal(bottomRight.writeOffsetY, 8);
});

test('large or unproved dirty overview requests fall back to a full native render', () => {
  assert.equal(overviewDirtyPixelCrop([{ x: 0, y: 0, w: 450, h: 320 }], 460, 330, 1.375), null);
  assert.equal(overviewDirtyPixelCrop([{ x: NaN, y: 2, w: 20, h: 20 }], 460, 330, 1.375), null);
  assert.equal(overviewDirtyPixelCrop([], 460, 330, 1.375), null);
});
