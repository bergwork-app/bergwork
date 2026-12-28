import assert from 'node:assert/strict';
import test from 'node:test';

import { displayRectForSourceRect, textFrameNeighbourRoom } from '../../../../../packages/pdf-editor/src/pdf-editor/model/text-frame-geometry.js';

// PDF-F47: the indexed lookup must give exactly the full scan's answer.
function fullScan(page, line, objects, ownStableId = '') {
  const room = { top: Infinity, bottom: Infinity, covers: false };
  const left = Number(line?.x), top = Number(line?.y), w = Number(line?.w), h = Number(line?.h);
  for (const object of objects) {
    if (!object?.bbox || !/^text$/i.test(String(object.typeName || object.nativeTypeName || object.type || ''))) continue;
    if (ownStableId && String(object.stableId) === String(ownStableId)) continue;
    const r = displayRectForSourceRect(page, object.bbox);
    if (!(r.w > 0.5) || !(r.h > 0.5) || r.x >= left + w || r.x + r.w <= left) continue;
    if (r.y + r.h <= top + h * 0.25) room.top = Math.min(room.top, Math.max(0, top - (r.y + r.h)));
    else if (r.y >= top + h * 0.75) room.bottom = Math.min(room.bottom, Math.max(0, r.y - (top + h)));
    else if (Math.abs(r.y + r.h / 2 - (top + h / 2)) > h / 6) room.covers = true;
  }
  return room;
}

function random(seed) {
  let state = seed >>> 0;
  return () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32);
}

test('the column index answers like the full scan on random scenes, all rotations', () => {
  for (const rotation of [0, 90, 180, 270]) {
    const rand = random(17 + rotation);
    const page = { width: 1190, height: 842, rotation };
    const objects = [];
    for (let i = 0; i < 900; i += 1) {
      const wide = rand() < 0.05;
      objects.push({
        stableId: `o${i}`,
        typeName: rand() < 0.8 ? 'text' : 'path',
        bbox: { x: rand() * 1300 - 60, y: rand() * 900 - 30, w: wide ? 300 + rand() * 900 : rand() * 120, h: rand() < 0.03 ? 0.2 : 4 + rand() * 14 },
      });
    }
    objects.push({ stableId: 'nan', typeName: 'text', bbox: { x: Number.NaN, y: 10, w: 20, h: 10 } });
    objects.push({ stableId: 'empty', typeName: 'text', bbox: null });
    const read = () => objects;
    for (let q = 0; q < 400; q += 1) {
      const source = objects[Math.floor(rand() * 900)];
      const line = displayRectForSourceRect(page, source.bbox);
      if (!(line.w > 0) || !(line.h > 0)) continue;
      const own = rand() < 0.5 ? source.stableId : '';
      assert.deepEqual(textFrameNeighbourRoom(page, line, read, own), fullScan(page, line, objects, own), `rotation ${rotation}, query ${q}`);
    }
  }
});

test('a new scene array is indexed afresh, a small scene is scanned directly', () => {
  const page = { width: 600, height: 800, rotation: 0 };
  const line = { x: 100, y: 100, w: 80, h: 10 };
  const below = (y) => Array.from({ length: 80 }, (_, i) => ({ stableId: `t${i}`, typeName: 'text', bbox: { x: 700 + i, y: 10, w: 5, h: 5 } }))
    .concat([{ stableId: 'n', typeName: 'text', bbox: { x: 110, y, w: 40, h: 10 } }]);
  let scene = below(115);
  assert.equal(textFrameNeighbourRoom(page, line, () => scene).bottom, 5);
  scene = below(130);
  assert.equal(textFrameNeighbourRoom(page, line, () => scene).bottom, 20);
  const small = [{ stableId: 'n', typeName: 'text', bbox: { x: 110, y: 85, w: 40, h: 10 } }];
  assert.equal(textFrameNeighbourRoom(page, line, () => small).top, 5);
});
