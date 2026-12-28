import assert from 'node:assert/strict';
import test from 'node:test';
import { judgeWholeLine } from '../../support/text-edit-measure.mjs';

// A line "ab cd" over "abx", made smaller and moved by (20, 9).
const row = (text, x, y, size, color = '0') => {
  let at = x; const out = [];
  for (const letter of text) { if (letter === ' ') at += 0.3 * size; else { out.push({ text: letter, gid: '5', font: 'F', x: at, y, em: size, level: true, size, adv: 0.5, color, visible: true }); at += size * 0.5; } }
  return out;
};
const oldLine = row('ab cd', 0, 100, 10); const below = row('abx', 0, 112, 10); const page = [...oldLine, ...below];
const red = (line, given = {}) => Object.entries(judgeWholeLine({ oldText: 'ab cd', oldLine, originalGlyphs: page, newGlyphs: [...below, ...line], moved: { x: 20, y: 9 }, ...given }).checks)
  .filter(([, check]) => !check.ok).map(([name]) => name);

test('smaller and moved, recoloured and smaller: right, also with the other line close by', () => {
  assert.deepEqual(red(row('ab cd', 20, 109, 9)), []);
  assert.deepEqual(red(row('ab cd', 20, 112, 9)), [], 'held to the line below');
  assert.deepEqual(red(row('ab cd', 0, 100, 9, '0.8 0 0'), { moved: undefined, color: '0.8 0 0' }), []);
});

test('what is wrong with it has a name each', () => {
  assert.deepEqual(red(row('ab c', 20, 109, 9)), ['text_gespeichert'], 'a letter is gone');
  assert.deepEqual(red([...row('ab cd', 20, 109, 9), ...oldLine]), ['text_gespeichert'], 'the old line still stands there');
  assert.deepEqual(red(row('ab cd', 20, 109, 10)), ['kleiner'], 'the move took the size back');
  assert.deepEqual(red(row('ab cd', 0, 100, 9)), ['ort'], 'the size took the move back');
  assert.deepEqual(red(row('ab cd', 0, 100, 9), { moved: undefined, color: '0.8 0 0' }), ['farbe'], 'the size took the colour back');
  const mixed = row('ab cd', 20, 109, 9); mixed[3] = { ...mixed[3], size: 10 };
  assert.deepEqual(red(mixed), ['groesse']);
  const wide = row('ab cd', 20, 109, 9).map((item, index) => ({ ...item, x: item.x + index }));
  assert.deepEqual(red(wide), ['abstaende']);
});
