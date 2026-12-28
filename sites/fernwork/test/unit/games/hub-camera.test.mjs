import test from 'node:test';
import assert from 'node:assert/strict';
import { fitPoints, fitWidth, projectNdc, viewDirection, isPortrait } from '../../../tools/js/games/hub-camera.js';

const room = [[-4.2, 0, -4], [4.2, 0, -4], [-4.2, 3.4, -4], [4.2, 3.4, -4], [-3.5, 0, 1.4], [3.5, 0, 1.4], [-3.5, 2.2, 1.4], [3.5, 2.2, 1.4], [0, 0, 1.6], [0, 2.2, 1.6]];

test('the room fits at every supported aspect ratio, centred and with the margin', () => {
  for (const aspect of [1440 / 900, 1280 / 720, 1024 / 768, 820 / 390, 1.0, .9]) {
    const dir = viewDirection(0, 12), f = fitPoints(room, { dir, fovDeg: 32, aspect, margin: .96 });
    const ndc = room.map(p => projectNdc(p, f.position, dir, 32, aspect));
    for (const p of ndc) { assert.ok(Math.abs(p.x) <= .9601, `x ${p.x} at ${aspect}`); assert.ok(Math.abs(p.y) <= .9601, `y ${p.y} at ${aspect}`); assert.ok(p.depth > 0); }
    assert.ok(Math.max(...ndc.map(p => Math.abs(p.x))) > .9 || Math.max(...ndc.map(p => Math.abs(p.y))) > .9, 'tight in the limiting axis');
  }
});

test('a wider canvas never needs a closer camera than a narrower one for the same room', () => {
  const dir = viewDirection(0, 12), wide = fitPoints(room, { dir, fovDeg: 32, aspect: 2.1 }), narrow = fitPoints(room, { dir, fovDeg: 32, aspect: 1.1 });
  assert.ok(narrow.distance > wide.distance);
});

test('portrait framing centres the point and spans the requested width', () => {
  const dir = viewDirection(0, 5), point = [1.2, 1.6, -3.9], f = fitWidth(point, 2.8, { dir, fovDeg: 32, aspect: 390 / 790, ndcY: .2 });
  const c = projectNdc(point, f.position, dir, 32, 390 / 790), edge = projectNdc([point[0] + 1.4, point[1], point[2]], f.position, dir, 32, 390 / 790);
  assert.ok(Math.abs(c.x) < 1e-9); assert.ok(Math.abs(c.y - .2) < .01); assert.ok(Math.abs(edge.x - 1) < .001);
});

test('portrait switch point is aspect 0.9', () => {
  assert.equal(isPortrait(390 / 844), true); assert.equal(isPortrait(.89), true); assert.equal(isPortrait(.9), false); assert.equal(isPortrait(1.6), false);
});
