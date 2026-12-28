import test from 'node:test';
import assert from 'node:assert/strict';
// Umbau U5b1: the actual TextItem render-sampling predicate lives in interaction/text-item-render-mode.js.
import { textRenderNeedsSampledAppearance as needsSample } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/text-item-render-mode.js';

test('canvas-owned native text never samples page pixels merely because selection rerenders', () => {
  const missing = { sourceBackground: '', color: '', dataUrl: '' };
  assert.equal(needsSample(null, false, false, missing, 'PDF ink', 'PDF ink', false), false);
  assert.equal(needsSample({ ...missing }, false, false,
    { ...missing, liveCommitted: true }, 'PDF ink', 'PDF ink', true), false);
  assert.equal(needsSample({ ...missing }, false, true,
    missing, 'PDF ink', 'PDF ink', true), false);
});

test('visible DOM text and the inline editor retain appearance sampling', () => {
  const missing = { sourceBackground: '', color: '', dataUrl: '' };
  assert.equal(needsSample({ ...missing }, false, false,
    missing, 'Edited ink', 'PDF ink', false), true);
  assert.equal(needsSample({ ...missing }, true, true,
    { ...missing, liveCommitted: true }, 'Edited ink', 'PDF ink', false), true);
  assert.equal(needsSample({ sourceBackground: 'white', color: '#111', dataUrl: 'data:' },
    false, false, { sourceBackground: 'white', color: '#111', dataUrl: 'data:' },
    'PDF ink', 'PDF ink', false), false);
});
