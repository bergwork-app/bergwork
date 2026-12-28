import assert from 'node:assert/strict';
import test from 'node:test';
import { differingOutside, judgeNewLine, judgeRoomBelow, linePitch, lostGlyphs } from '../../support/text-edit-measure.mjs';

// A line "ab cd", its neighbour 12 pt below, and what Enter with "ef gh" behind it leaves in the file.
const glyph = (text, x, y, size = 10) => ({ text, gid: '5', font: 'F', x, y, em: size, level: true, size, adv: 0.5, color: '0', visible: true });
const row = (text, y, { x = 0, size = 10, space = 0.3 } = {}) => {
  let at = x; const out = [];
  for (const letter of text) { if (letter === ' ') at += space * size; else { out.push(glyph(letter, at, y, size)); at += size * 0.5; } }
  return out;
};
const oldLine = row('ab cd', 100); const below = row('xyz', 112); const page = [...oldLine, ...below];
const judge = added => judgeNewLine({ text: 'ef gh', oldText: 'ab cd', oldLine, originalGlyphs: page, newGlyphs: [...page, ...added] }).checks;
const red = checks => Object.entries(checks).filter(([, check]) => !check.ok).map(([name]) => name);

test('a new line one pitch below, at the same edge, with its word gap is right, also over the next line', () => {
  assert.equal(linePitch(page, oldLine), 12);
  assert.deepEqual(red(judge(row('ef gh', 112))), []);
  const twin = row('ex gh', 112);
  assert.equal(judgeNewLine({ text: 'ex gh', oldText: 'ab cd', oldLine, originalGlyphs: [...oldLine, twin[1]], newGlyphs: [...oldLine, twin[1], ...twin] }).checks.neue_zeile_da.ok, true, 'a letter on its like');
});

test('what is wrong with a new line has a name each', () => {
  assert.deepEqual(red(judge([])), ['neue_zeile_da']);
  assert.deepEqual(red(judge(row('ef gh', 118))), ['neue_zeile_abstand']);
  assert.deepEqual(red(judge(row('ef gh', 112, { x: 4 }))), ['neue_zeile_anfang']);
  assert.deepEqual(red(judge(row('ef gh', 112, { space: 0 }))), ['neue_zeile_luecken'], 'the words run together');
  assert.deepEqual(red(judge(row('ef gh', 112, { size: 12 }))), ['neue_zeile_groesse']);
});

test('a line that stands alone takes a usual distance', () => {
  const alone = down => red(judgeNewLine({ text: 'ef gh', oldText: 'ab cd', oldLine, originalGlyphs: oldLine, newGlyphs: [...oldLine, ...row('ef gh', 100 + down)] }).checks);
  assert.equal(linePitch(oldLine, oldLine), null);
  assert.deepEqual([alone(12), alone(20)], [[], ['neue_zeile_abstand']]);
});

test('the other lines of the page stay where they are', () => {
  assert.equal(lostGlyphs(page, [...row('ab cd', 104), ...below], oldLine), 0, 'the edited line is not asked');
  assert.equal(lostGlyphs(page, [...oldLine, ...row('xyz', 112.4)], oldLine), 3);
});

test('the text right below may make room for the new line: as it is, by its height, up to the first gap', () => {
  const second = row('uvw', 124); const far = row('rst', 160); const added = row('ef gh', 112);
  const before = [...oldLine, ...below, ...second, ...far];
  const room = (...after) => { const { lost, moved } = judgeRoomBelow({ oldLine, added, originalGlyphs: before, newGlyphs: [...oldLine, ...added, ...after.flat()] }); return { lost, moved }; };
  const down = (text, y) => row(text, y + 12);
  assert.deepEqual(room(below, second, far), { lost: 0, moved: 0 }, 'nothing moved');
  assert.deepEqual(room(down('xyz', 112), down('uvw', 124), far), { lost: 0, moved: 6 });
  assert.equal(room(down('xyz', 112), second, far).lost > 0, true, 'the first row onto the second');
  assert.equal(room(down('xyz', 112), row('uvw', 130), far).lost, 6, 'not all by the same way');
  assert.equal(room(row('xyz', 118), row('uvw', 130), far).lost, 6, 'half a line');
  assert.equal(room(down('xyz', 112), down('uvw', 124), down('rst', 160)).lost > 0, true, 'beyond the gap');
  assert.equal(room(row('xyz', 124, { x: 1 }), down('uvw', 124), far).lost, 6, 'sideways');
  assert.equal(room(down('xyz', 112), far).lost, 6, 'a row is gone');
  const like = [...oldLine, ...below, ...row('xyw', 124)];
  assert.deepEqual(judgeRoomBelow({ oldLine, added, originalGlyphs: like, newGlyphs: [...oldLine, ...added, ...row('xyz', 124), ...row('xyw', 136)] }).moved, 6, 'the same letters, one below the other');
  assert.equal(judgeRoomBelow({ oldLine, added, originalGlyphs: like, newGlyphs: [...oldLine, ...added, ...row('xyz', 124), ...row('xyw', 136).slice(0, 2)] }).lost > 0, true, 'and one of them lost');
  const above = row('klm', 88);
  assert.equal(judgeRoomBelow({ oldLine, added, originalGlyphs: [...above, ...before], newGlyphs: [...row('klm', 100), ...oldLine, ...added, ...below, ...second, ...far] }).lost, 3, 'a row above');
});

test('the picture may change where the text made room, and beside it not', () => {
  const picture = (...dark) => { const g = new Uint8Array(100).fill(255); for (const at of dark) g[at] = 0; return { w: 10, h: 10, g, scale: 1, ox: 0, oy: 0 }; };
  const box = { x0: 0, x1: 4, y0: 5, y1: 8 };
  assert.equal(differingOutside(picture(), picture(62), 0, 2), 1);
  assert.equal(differingOutside(picture(), picture(62), 0, 2, box), 0);
  assert.equal(differingOutside(picture(), picture(62, 67, 92), 0, 2, box), 2);
});
