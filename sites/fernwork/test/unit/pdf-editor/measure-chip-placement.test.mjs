// The value field of a chosen measurement never lies on its line (user tour 2026-12-25: a chain could not be taken).
import test from 'node:test';
import assert from 'node:assert/strict';
import { measurementAppearance } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/measure-annotations.js';
import { addPointGrip, placeMeasureChip, segmentTouches } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/measure-chip-placement.js';

const area = { left: 8, top: 120, right: 1272, bottom: 640 }, size = { width: 300, height: 34 };
const around = (segments, caption = 16) => {
  const points = segments.flat(), xs = points.map(point => point.x), ys = points.map(point => point.y);
  return { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys) - caption, bottom: Math.max(...ys) + 6 };
};
const place = segments => placeMeasureChip({ drawn: around(segments), segments, size, area });
const covers = (at, segments) => segments.some(([a, b]) => segmentTouches({ ...at, ...size }, a, b));

test('above the drawing, below it without room there, always inside the free room', () => {
  const line = y => [[{ x: 400, y }, { x: 460, y }]];
  assert.deepEqual(place(line(400)), { left: 400, top: 400 - 16 - 8 - 34 });
  assert.deepEqual(place(line(130)), { left: 400, top: 130 + 6 + 8 });
  assert.equal(place([[{ x: 1200, y: 400 }, { x: 1260, y: 400 }]]).left, 1272 - 300);
});

test('no place on the line, whatever its length and direction', () => {
  for (let turn = 0; turn < 180; turn += 7.5) for (const length of [30, 200, 900, 4000]) for (const [cx, cy] of [[640, 380], [60, 150], [1240, 620]]) {
    const [dx, dy] = [Math.cos(turn * Math.PI / 180) * length / 2, Math.sin(turn * Math.PI / 180) * length / 2];
    const segments = [[{ x: cx - dx, y: cy - dy }, { x: cx, y: cy }], [{ x: cx, y: cy }, { x: cx + dx, y: cy + dy }]];
    const at = place(segments);
    assert.ok(at, `${turn}° ${length} px`);
    assert.equal(covers(at, segments), false, `${turn}° ${length} px at ${cx},${cy}: ${JSON.stringify(at)}`);
    assert.ok(at.left >= area.left - 0.5 && at.left + size.width <= area.right + 0.5 && at.top >= area.top - 0.5 && at.top + size.height <= area.bottom + 0.5);
  }
});

test('scrolled out of the view it is not shown; between the bars it stays beside them', () => {
  const view = { left: 8, top: 56, right: 1272, bottom: 712 };
  const at = y => { const segments = [[{ x: 400, y }, { x: 460, y }]]; return placeMeasureChip({ drawn: around(segments), segments, size, area, view }); };
  assert.equal(at(20), null);
  assert.equal(at(740), null);
  assert.deepEqual(at(670), { left: 468, top: 640 - 34 }); // to the right of it
  assert.deepEqual(at(90), { left: 468, top: 120 });
});

test('the plus for a new point sits beside its section: away from the value, outside of a shape, on the page', () => {
  const page = { zoom: 1, width: 600, height: 400 };
  const grip = (a, b, more = {}) => { const at = addPointGrip([a, b], 0, { ...page, ...more }); return at && [Math.round(at.x), Math.round(at.y)]; };
  // Level: below, whichever end came first; the value stands above. Upright: the value stands on the right of a line drawn downwards.
  assert.deepEqual(grip({ x: 100, y: 200 }, { x: 300, y: 200 }), [200, 217]);
  assert.deepEqual(grip({ x: 300, y: 200 }, { x: 100, y: 200 }), [200, 217]);
  assert.deepEqual(grip({ x: 100, y: 100 }, { x: 100, y: 300 }), [83, 200]);
  assert.deepEqual(grip({ x: 100, y: 300 }, { x: 100, y: 100 }), [117, 200]);
  // Where the style puts the value: below, or on the line (large when zoomed in).
  assert.deepEqual(grip({ x: 100, y: 200 }, { x: 300, y: 200 }, { text: 'below' }), [200, 183]);
  assert.deepEqual(grip({ x: 100, y: 200 }, { x: 300, y: 200 }, { text: 'inline', textHeight: 50 }), [200, 237]);
  // No room beside it but on the value, or too short on the screen: none.
  assert.equal(grip({ x: 100, y: 392 }, { x: 300, y: 392 }), null);
  assert.equal(grip({ x: 100, y: 200 }, { x: 130, y: 200 }), null);
  assert.equal(grip({ x: 100, y: 200 }, { x: 160, y: 200 }, { zoom: 0.5, width: 300, height: 200 }), null);
  const square = [{ x: 100, y: 100 }, { x: 200, y: 100 }, { x: 200, y: 200 }, { x: 100, y: 200 }];
  assert.deepEqual([0, 1, 2, 3].map(index => { const at = addPointGrip(square, index, { ...page, closed: true }); return [at.x, at.y]; }),
    [[150, 83], [217, 150], [150, 217], [83, 150]]);
});

test('the plus is on the other side than the value the file draws, for a line in any direction and on a turned page', () => {
  const width = 600, height = 600;
  for (const rotation of [0, 90, 180, 270]) for (let turn = 0; turn < 360; turn += 15) {
    // From user space (y up) to the turned page on the screen (y down), about its middle.
    const shown = ({ x, y }) => { const by = -rotation * Math.PI / 180, dx = x - 300, dy = y - 300;
      return { x: 300 + dx * Math.cos(by) - dy * Math.sin(by), y: 300 - dx * Math.sin(by) - dy * Math.cos(by) }; };
    const angle = turn * Math.PI / 180, points = [-60, 60].map(end => ({ x: 300 + end * Math.cos(angle), y: 300 + end * Math.sin(angle) }));
    // The value is centred on its light box ("cos sin -sin cos x y cm").
    const [x, y] = measurementAppearance('distance', points, '21 mm', { fontSize: 11 }, { rotation }).content.match(/([-\d.]+) ([-\d.]+) cm/).slice(1).map(Number);
    const plus = addPointGrip(points.map(shown), 0, { zoom: 1, straight: true, width, height }), value = shown({ x, y });
    assert.ok((plus.x - 300) * (value.x - 300) + (plus.y - 300) * (value.y - 300) < -50, `page turned by ${rotation}, line at ${turn}`);
  }
});
