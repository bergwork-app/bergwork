import assert from 'node:assert/strict';
import test from 'node:test';

import { fontFromOutlines, quadraticsForCubic, storedOutlines } from '../../../../../packages/pdf-editor/src/pdf-editor/ocr/outline-font.js';

const at = (x, y) => ({ x, y });
const square = (from, to) => [{ type: 'move', to: at(from, from) }, { type: 'line', to: at(from, to) }, { type: 'line', to: at(to, to) }, { type: 'line', to: at(to, from) }];
function table(bytes, tag) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let index = 0; index < view.getUint16(4); index += 1) {
    const record = 12 + index * 16;
    if (String.fromCharCode(...bytes.subarray(record, record + 4)) === tag) return new DataView(bytes.buffer, bytes.byteOffset + view.getUint32(record + 8), view.getUint32(record + 12));
  }
  return null;
}
const box = (bytes, glyph) => { const start = table(bytes, 'loca').getUint32(glyph * 4); return [2, 4, 6, 8].map(offset => table(bytes, 'glyf').getInt16(start + offset)); };

test('a quadratic curve written as a cubic comes back as the one curve it was', () => {
  const [from, control, to] = [at(0, 0), at(0.3, 0.6), at(0.9, 0.1)];
  const third = (a, b) => at(a.x + (b.x - a.x) * 2 / 3, a.y + (b.y - a.y) * 2 / 3);
  const points = quadraticsForCubic(from, third(from, control), third(to, control), to);
  assert.equal(points.length, 2);
  assert.ok(Math.hypot(points[0].x - control.x, points[0].y - control.y) < 1e-9);
  assert.deepEqual(points[1], { ...to, on: 1 });
});

test('a real cubic is split until the curves lie on it', () => {
  const [from, one, two, to] = [at(0, 0), at(0, 0.55), at(0.45, 1), at(1, 1)];
  const points = [{ ...from, on: 1 }, ...quadraticsForCubic(from, one, two, to)];
  assert.ok(points.length > 3);
  const cubic = Array.from({ length: 2001 }, (_, index) => { const t = index / 2000; const u = 1 - t;
    return at(3 * u * u * t * one.x + 3 * u * t * t * two.x + t ** 3, 3 * u * u * t * one.y + 3 * u * t * t * two.y + t ** 3); });
  for (let index = 0; index + 2 < points.length; index += 2) for (const t of [0.25, 0.5, 0.75]) {
    const [a, b, c] = points.slice(index, index + 3); const u = 1 - t;
    const x = u * u * a.x + 2 * u * t * b.x + t * t * c.x; const y = u * u * a.y + 2 * u * t * b.y + t * t * c.y;
    assert.ok(Math.min(...cubic.map(point => Math.hypot(point.x - x, point.y - y))) < 0.0006);
  }
});

test('heavier strokes grow outwards by half on each side, the advance stays, a letter without ink stays empty', () => {
  const glyphs = [{ advance: 0.6, contours: [square(0.1, 0.5)] }, { advance: 0.25, contours: [] }];
  const [plain, bold] = [0, 0.04].map(thicken => fontFromOutlines('FWBAAA+Aptos,Bold', glyphs, { thicken }));
  assert.deepEqual(box(plain, 1), [205, 205, 1024, 1024]);
  box(bold, 1).forEach((value, index) => assert.ok(Math.abs(value - (box(plain, 1)[index] + (index < 2 ? -41 : 41))) <= 1));
  for (const font of [plain, bold]) {
    assert.equal(table(font, 'hmtx').getUint16(4), Math.round(0.6 * 2048));
    assert.equal(table(font, 'hmtx').getUint16(8), 512);
    assert.equal(table(font, 'loca').getUint32(8), table(font, 'loca').getUint32(12));
  }
});

test('the plain letters behind the heavier ones come back as they were', () => {
  const round = [{ type: 'move', to: at(0.1, 0) }, { type: 'curve', one: at(0.1, 0.3), two: at(0.3, 0.5), to: at(0.5, 0.5) }, { type: 'line', to: at(0.5, 0) }];
  const letters = [{ advance: 0.6, contours: [square(0.1, 0.5)] }, { advance: 0.55, contours: [round] }, { advance: 0.25, contours: [] }];
  const stored = storedOutlines(fontFromOutlines('FWSNBA+Aptos,Bold', letters, { thicken: 0.04, plain: letters }));
  assert.equal(stored.length, 3);
  stored.forEach((letter, index) => assert.ok(Math.abs(letter.advance - letters[index].advance) < 0.0005));
  assert.deepEqual(stored[0].contours[0].map(step => step.type), ['move', 'line', 'line', 'line']);
  assert.ok(stored[0].contours[0].every((step, index) => Math.hypot(step.to.x - square(0.1, 0.5)[index].to.x, step.to.y - square(0.1, 0.5)[index].to.y) < 0.0005));
  assert.deepEqual(stored[2].contours, []);
  // Written again from what was stored they are the same bytes: no loss from step to step.
  assert.deepEqual(fontFromOutlines('A', stored), fontFromOutlines('A', storedOutlines(fontFromOutlines('B', stored, { plain: stored }))));
  assert.equal(storedOutlines(fontFromOutlines('A', letters)), null, 'a font without them says so');
  assert.equal(storedOutlines(null), null);
});
