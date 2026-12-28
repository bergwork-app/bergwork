import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { frameScale, groupTransformRect } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/shape-gestures.js';

const shell = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8');
const start = shell.indexOf('function selectionBounds(');
const bounds = new Function(shell.slice(start, shell.indexOf('\n}\n', start) + 3) + '\nreturn selectionBounds;')();

test('the common frame and its scale anchor enclose the turned outer edges, including the stroke', () => {
  const shape = (x, y, angle) => ({ type: 'annotation', ann: { type: 'rect', strokeWidth: 6, angle },
    rect: { x, y, w: 80, h: 20 } });
  const items = [shape(20, 40, Math.PI / 2), shape(110, 110, -Math.PI / 4)];
  const frame = bounds(items);
  assert.equal(frame.x, 50);
  assert.equal(frame.y, 10);
  assert.ok(Math.abs(frame.w - (100 + 50 * Math.SQRT1_2)) < 1e-6);
  assert.ok(Math.abs(frame.h - (110 + 50 * Math.SQRT1_2)) < 1e-6);
  const scale = { kind: 'resize', ...frameScale(frame, 'se', frame.w, frame.h) };
  const resized = bounds(items.map(item => ({ ...item, rect: groupTransformRect(scale, frame, item.rect) })));
  assert.equal(resized.x, frame.x);
  assert.equal(resized.y, frame.y);
  assert.ok(Math.abs(resized.w - frame.w * 2) < 1e-6);
  assert.ok(Math.abs(resized.h - frame.h * 2) < 1e-6);
});
