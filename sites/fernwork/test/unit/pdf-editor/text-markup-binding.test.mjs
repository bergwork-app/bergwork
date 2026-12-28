import assert from 'node:assert/strict';
import test from 'node:test';
import {
  absoluteMarkupQuads,
  addPiecesToMarkup,
  applyTextMarkupPlan,
  markupTouchesLines,
  markupWithAbsoluteQuads,
  planTextMarkupFollow,
  planTextMarkupFollowRuns,
  textMarkupPlanIds,
  remapQuadsForTextChange,
  removeLinesFromMarkup,
  sameMarkupGeometry,
  splitQuadByTextBox,
  textMarkupBoundToBox,
  textMarkupSelectionState,
  transformMarkupQuad,
  unmarkedLinePieces,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/text-markup-binding.js';

const close = (actual, expected, epsilon = 1e-6) => assert.ok(Math.abs(actual - expected) <= epsilon, `${actual} != ${expected}`);
const rounded = quads => quads.map(quad => Object.fromEntries(Object.entries(quad).map(([key, value]) => [key, Array.isArray(value) ? value : Math.round(value * 1000) / 1000])));

function mark(id, type, quads, extra = {}) {
  return markupWithAbsoluteQuads({ id, type, pageId: 'p1', fill: '#fff176', title: 'Anna', ...extra }, quads);
}

// Two runs on one page, a 14 px line height.
const RUN_A = { x: 72, y: 100, w: 300, h: 14 };
const RUN_B = { x: 72, y: 122, w: 260, h: 14 };

test('absolute quads round-trip through the relative annotation form', () => {
  const annotation = mark('a', 'highlight', [{ x: 80, y: 100, w: 50, h: 14 }, { x: 72, y: 122, w: 30, h: 14 }]);
  assert.deepEqual({ x: annotation.x, y: annotation.y, w: annotation.w, h: annotation.h }, { x: 72, y: 100, w: 58, h: 36 });
  assert.deepEqual(absoluteMarkupQuads(annotation), [{ x: 80, y: 100, w: 50, h: 14 }, { x: 72, y: 122, w: 30, h: 14 }]);
  assert.equal(markupWithAbsoluteQuads(annotation, []), null);
  // A mark without quads marks its own box.
  assert.deepEqual(absoluteMarkupQuads({ type: 'highlight', x: 1, y: 2, w: 3, h: 4 }), [{ x: 1, y: 2, w: 3, h: 4 }]);
});

test('a quad belongs to the run it lies on; slivers stay with it, longer overhangs split at the edge', () => {
  assert.equal(splitQuadByTextBox({ x: 80, y: 122, w: 40, h: 14 }, RUN_A).inside, null);
  const sliver = splitQuadByTextBox({ x: 70, y: 100, w: 304, h: 14 }, RUN_A);
  assert.deepEqual(sliver.inside, { x: 70, y: 100, w: 304, h: 14 });
  assert.deepEqual(sliver.outside, []);
  const across = splitQuadByTextBox({ x: 300, y: 101, w: 200, h: 13 }, RUN_A);
  assert.deepEqual(across.inside, { x: 300, y: 101, w: 72, h: 13 });
  assert.deepEqual(across.outside, [{ x: 372, y: 101, w: 128, h: 13 }]);
  // Half a line of vertical overlap is the minimum.
  assert.equal(splitQuadByTextBox({ x: 80, y: 109, w: 40, h: 14 }, RUN_A).inside, null);
});

test('binding finds only the marks with a piece on the run', () => {
  const onA = mark('a', 'underline', [{ x: 80, y: 100, w: 50, h: 14 }]);
  const onB = mark('b', 'highlight', [{ x: 80, y: 122, w: 50, h: 14 }]);
  const both = mark('c', 'strikeout', [{ x: 72, y: 100, w: 300, h: 14 }, { x: 72, y: 122, w: 100, h: 14 }]);
  const otherPage = { ...mark('d', 'highlight', [{ x: 80, y: 100, w: 50, h: 14 }]), pageId: 'p2' };
  const square = { id: 'e', type: 'rect', pageId: 'p1', x: 72, y: 100, w: 50, h: 14 };
  const bound = textMarkupBoundToBox([onA, onB, both, otherPage, square], 'p1', RUN_A);
  assert.deepEqual(bound.map(entry => entry.annotation.id), ['a', 'c']);
  assert.equal(bound[1].inside.length, 1);
  assert.equal(bound[1].outside.length, 1);
});

test('moving a run moves its marks; a mark over two runs keeps the other run\'s line in place', () => {
  const onA = mark('a', 'underline', [{ x: 80, y: 100, w: 50, h: 14 }]);
  const both = mark('c', 'highlight', [{ x: 72, y: 100, w: 300, h: 14 }, { x: 72, y: 122, w: 100, h: 14 }], { text: 'note' });
  const annotations = [onA, both];
  const plan = planTextMarkupFollow(annotations, { pageId: 'p1', from: RUN_A, to: { ...RUN_A, x: 172, y: 300 }, mode: 'move' });
  const next = applyTextMarkupPlan(annotations, plan);
  assert.deepEqual(absoluteMarkupQuads(next[0]), [{ x: 180, y: 300, w: 50, h: 14 }]);
  // The second annotation keeps identity and properties; only its line on A moved.
  assert.equal(next[1].id, 'c');
  assert.equal(next[1].text, 'note');
  assert.deepEqual(absoluteMarkupQuads(next[1]), [{ x: 72, y: 122, w: 100, h: 14 }, { x: 172, y: 300, w: 300, h: 14 }]);
  // No-op moves produce no update.
  assert.equal(planTextMarkupFollow(annotations, { pageId: 'p1', from: RUN_A, to: RUN_A }).updates.size, 0);
  // Restricting to the marks bound when the gesture began.
  const restricted = planTextMarkupFollow(annotations, { pageId: 'p1', from: RUN_A, to: { ...RUN_A, y: 200 }, onlyIds: new Set(['a']) });
  assert.deepEqual([...restricted.updates.keys()], ['a']);
});

test('moving a run to another page carries its marks there as new annotations', () => {
  const onA = mark('a', 'underline', [{ x: 80, y: 100, w: 50, h: 14 }], { annotationIndex: 3, replies: [{ text: 'r' }] });
  const both = mark('c', 'highlight', [{ x: 72, y: 100, w: 300, h: 14 }, { x: 72, y: 122, w: 100, h: 14 }]);
  let counter = 0;
  const plan = planTextMarkupFollow([onA, both], {
    pageId: 'p1', from: RUN_A, to: { ...RUN_A, y: 50, pageId: 'p2' }, mode: 'move', createId: () => `new-${++counter}`,
  });
  assert.equal(plan.updates.get('a'), null);
  assert.deepEqual(absoluteMarkupQuads(plan.updates.get('c')), [{ x: 72, y: 122, w: 100, h: 14 }]);
  assert.equal(plan.inserts.length, 2);
  assert.deepEqual(plan.inserts.map(item => [item.id, item.pageId, item.liveStableId, item.annotationIndex]), [
    ['new-1', 'p2', 'pdf-annotation-new-1', undefined],
    ['new-2', 'p2', 'pdf-annotation-new-2', undefined],
  ]);
  assert.deepEqual(absoluteMarkupQuads(plan.inserts[0]), [{ x: 80, y: 50, w: 50, h: 14 }]);
  assert.equal(plan.inserts[0].replies, undefined);
  // Re-applying the plan replaces its inserts.
  const once = applyTextMarkupPlan([onA, both], plan);
  assert.deepEqual(applyTextMarkupPlan(once, plan).map(item => item.id), once.map(item => item.id));
});

test('a mark over two moved runs moves each line with its own run', () => {
  const both = mark('c', 'highlight', [{ x: 72, y: 100, w: 300, h: 14 }, { x: 72, y: 122, w: 100, h: 14 }]);
  const plan = planTextMarkupFollowRuns([both], [
    { pageId: 'p1', from: RUN_A, to: { ...RUN_A, x: 82 }, mode: 'move' },
    { pageId: 'p1', from: RUN_B, to: { ...RUN_B, y: 142 }, mode: 'move' },
  ]);
  assert.deepEqual(absoluteMarkupQuads(plan.updates.get('c')).sort((a, b) => a.y - b.y), [
    { x: 82, y: 100, w: 300, h: 14 }, { x: 72, y: 142, w: 100, h: 14 },
  ]);
  assert.deepEqual(textMarkupPlanIds(plan), ['c']);
});

test('deleting a run deletes its marks and keeps the pieces on other runs', () => {
  const onA = mark('a', 'underline', [{ x: 80, y: 100, w: 50, h: 14 }]);
  const both = mark('c', 'highlight', [{ x: 72, y: 100, w: 300, h: 14 }, { x: 72, y: 122, w: 100, h: 14 }]);
  const plan = planTextMarkupFollow([onA, both], { pageId: 'p1', from: RUN_A, mode: 'delete' });
  const next = applyTextMarkupPlan([onA, both], plan);
  assert.deepEqual(next.map(item => item.id), ['c']);
  assert.deepEqual(absoluteMarkupQuads(next[0]), [{ x: 72, y: 122, w: 100, h: 14 }]);
});

test('scaling, reflowing and rotating a run transform its marks', () => {
  const onA = mark('a', 'highlight', [{ x: 72, y: 100, w: 150, h: 14 }]);
  const scaled = planTextMarkupFollow([onA], { pageId: 'p1', from: RUN_A, to: { x: 72, y: 100, w: 600, h: 28 }, mode: 'scale' });
  assert.deepEqual(absoluteMarkupQuads(scaled.updates.get('a')), [{ x: 72, y: 100, w: 300, h: 28 }]);
  const reflowed = planTextMarkupFollow([onA], { pageId: 'p1', from: RUN_A, to: { x: 82, y: 100, w: 100, h: 40 }, mode: 'reflow' });
  assert.deepEqual(absoluteMarkupQuads(reflowed.updates.get('a')), [{ x: 82, y: 100, w: 100, h: 14 }]);
  const quarter = planTextMarkupFollow([onA], { pageId: 'p1', from: RUN_A, to: RUN_A, mode: 'rotate', degrees: 90 });
  // About the run centre (222, 107): a standing box whose corners keep the
  // text direction, so an underline stays on the run's baseline side.
  const [standing] = absoluteMarkupQuads(quarter.updates.get('a'));
  assert.deepEqual(rounded([{ x: standing.x, y: standing.y, w: standing.w, h: standing.h }]), [{ x: 215, y: -43, w: 14, h: 150 }]);
  assert.deepEqual(standing.points.map(point => point.map(value => Math.round(value))), [[229, -43], [229, 107], [215, -43], [215, 107]]);
  const slanted = planTextMarkupFollow([onA], { pageId: 'p1', from: RUN_A, to: RUN_A, mode: 'rotate', degrees: 30 });
  const [quad] = absoluteMarkupQuads(slanted.updates.get('a'));
  assert.equal(quad.points.length, 4);
  // Top-left corner rotated 30 degrees clockwise about the centre.
  const [cx, cy] = [222, 107];
  const angle = Math.PI / 6;
  close(quad.points[0][0], cx + (72 - cx) * Math.cos(angle) - (100 - cy) * Math.sin(angle));
  close(quad.points[0][1], cy + (72 - cx) * Math.sin(angle) + (100 - cy) * Math.cos(angle));
  // Its stored form keeps the corners relative to the annotation box.
  const stored = slanted.updates.get('a');
  close(stored.quads[0].points[0][0] + stored.x, quad.points[0][0]);
  // Translating a slanted quad keeps its corners.
  const moved = transformMarkupQuad(quad, { kind: 'translate', dx: 5, dy: 1 });
  close(moved.points[3][0], quad.points[3][0] + 5);
});

test('retyping a single-line run keeps marks on the same characters', () => {
  // Proportional measure: one unit per character, ten units per character width.
  const from = { x: 0, y: 0, w: 110, h: 14 };
  const quadOver = (start, end, box = from) => ({ x: box.x + start * 10, y: 0, w: (end - start) * 10, h: 14 });
  const oldText = 'Hello world';
  const insert = { oldText, newText: 'Hello brave world', from, to: { x: 0, y: 0, w: 170, h: 14 } };
  // 'world' shifts by the six inserted characters.
  assert.deepEqual(rounded(remapQuadsForTextChange([quadOver(6, 11)], insert)), [{ x: 120, y: 0, w: 50, h: 14 }]);
  // 'Hello' before the change stays put.
  assert.deepEqual(rounded(remapQuadsForTextChange([quadOver(0, 5)], insert)), [{ x: 0, y: 0, w: 50, h: 14 }]);
  // A mark over the whole line grows with an insertion inside it.
  assert.deepEqual(rounded(remapQuadsForTextChange([quadOver(0, 11)], insert)), [{ x: 0, y: 0, w: 170, h: 14 }]);
  // Typing over exactly the marked word keeps the mark on the new word (as a
  // word processor keeps formatting); a mark only over some of the replaced
  // characters is dropped; a mark half over them keeps the unchanged half.
  const replace = { oldText, newText: 'Hello there', from, to: from };
  assert.deepEqual(rounded(remapQuadsForTextChange([quadOver(6, 11)], replace)), [{ x: 60, y: 0, w: 50, h: 14 }]);
  assert.deepEqual(remapQuadsForTextChange([quadOver(7, 10)], replace), []);
  assert.deepEqual(rounded(remapQuadsForTextChange([quadOver(3, 8)], replace)), [{ x: 30, y: 0, w: 30, h: 14 }]);
  // Through the follow plan: the text mode remaps, an unchanged text only translates.
  const annotation = markupWithAbsoluteQuads({ id: 'a', type: 'underline', pageId: 'p1' }, [quadOver(6, 11)]);
  const plan = planTextMarkupFollow([annotation], { pageId: 'p1', from, to: insert.to, mode: 'text', oldText, newText: insert.newText });
  assert.deepEqual(rounded(absoluteMarkupQuads(plan.updates.get('a'))), [{ x: 120, y: 0, w: 50, h: 14 }]);
  const partial = markupWithAbsoluteQuads({ id: 'a', type: 'underline', pageId: 'p1' }, [quadOver(7, 10)]);
  const dropped = planTextMarkupFollow([partial], { pageId: 'p1', from, to: from, mode: 'text', oldText, newText: 'Hello there' });
  assert.equal(dropped.updates.get('a'), null);
});

test('retyping a multi-line run keeps the marks above the first changed line', () => {
  const from = { x: 0, y: 0, w: 200, h: 42 };
  const lines = [0, 14, 28].map(y => ({ x: 0, y, w: 80, h: 14 }));
  const annotation = markupWithAbsoluteQuads({ id: 'a', type: 'highlight', pageId: 'p1' }, lines);
  const plan = planTextMarkupFollow([annotation], {
    pageId: 'p1', from, to: from, mode: 'text', oldText: 'one\ntwo\nthree', newText: 'one\ntwo!\nthree',
  });
  assert.deepEqual(absoluteMarkupQuads(plan.updates.get('a')), [{ x: 0, y: 0, w: 80, h: 14 }]);
});

test('selection state: full, mixed and none per markup type', () => {
  const word = { x: 100, y: 100, w: 60, h: 14 };
  const marked = mark('a', 'highlight', [{ x: 100, y: 100, w: 60, h: 14 }]);
  assert.equal(textMarkupSelectionState([marked], 'p1', 'highlight', [word]), 'full');
  assert.equal(textMarkupSelectionState([marked], 'p1', 'underline', [word]), 'none');
  assert.equal(textMarkupSelectionState([marked], 'p1', 'highlight', [{ x: 80, y: 100, w: 120, h: 14 }]), 'mixed');
  assert.equal(textMarkupSelectionState([marked], 'p1', 'highlight', [{ x: 100, y: 122, w: 60, h: 14 }]), 'none');
  // Two lines, one marked: mixed.
  assert.equal(textMarkupSelectionState([marked], 'p1', 'highlight', [word, { x: 72, y: 122, w: 60, h: 14 }]), 'mixed');
  // Pieces from two annotations together cover the selection.
  const left = mark('l', 'underline', [{ x: 100, y: 100, w: 30, h: 14 }]);
  const right = mark('r', 'underline', [{ x: 130, y: 100, w: 30, h: 14 }]);
  assert.equal(textMarkupSelectionState([left, right], 'p1', 'underline', [word]), 'full');
});

test('removing a selected range trims, splits or deletes the mark', () => {
  const sentence = mark('a', 'highlight', [{ x: 72, y: 100, w: 300, h: 14 }, { x: 72, y: 122, w: 200, h: 14 }], { text: 'keep me', title: 'Anna' });
  const middle = removeLinesFromMarkup(sentence, [{ x: 150, y: 100, w: 60, h: 14 }]);
  assert.equal(middle.id, 'a');
  assert.equal(middle.text, 'keep me');
  assert.equal(middle.title, 'Anna');
  assert.deepEqual(absoluteMarkupQuads(middle), [
    { x: 72, y: 100, w: 78, h: 14 },
    { x: 210, y: 100, w: 162, h: 14 },
    { x: 72, y: 122, w: 200, h: 14 },
  ]);
  // The whole first line and the start of the second.
  const trimmed = removeLinesFromMarkup(sentence, [{ x: 72, y: 100, w: 300, h: 14 }, { x: 72, y: 122, w: 100, h: 14 }]);
  assert.deepEqual(absoluteMarkupQuads(trimmed), [{ x: 172, y: 122, w: 100, h: 14 }]);
  assert.equal(removeLinesFromMarkup(sentence, [{ x: 60, y: 100, w: 330, h: 14 }, { x: 60, y: 122, w: 330, h: 14 }]), null);
  // A selection elsewhere leaves the same object.
  assert.equal(removeLinesFromMarkup(sentence, [{ x: 72, y: 300, w: 100, h: 14 }]), sentence);
});

test('completing a partly marked selection fills only the gaps and merges per line', () => {
  const marked = mark('a', 'underline', [{ x: 100, y: 100, w: 40, h: 14 }]);
  const lines = [{ x: 80, y: 100, w: 120, h: 14 }, { x: 72, y: 122, w: 50, h: 14 }];
  const gaps = unmarkedLinePieces([marked], 'p1', 'underline', lines);
  assert.deepEqual(gaps, [
    { x: 80, y: 100, w: 20, h: 14 },
    { x: 140, y: 100, w: 60, h: 14 },
    { x: 72, y: 122, w: 50, h: 14 },
  ]);
  assert.equal(markupTouchesLines(marked, lines), true);
  const merged = addPiecesToMarkup(marked, gaps);
  assert.equal(merged.id, 'a');
  assert.deepEqual(absoluteMarkupQuads(merged), [{ x: 80, y: 100, w: 120, h: 14 }, { x: 72, y: 122, w: 50, h: 14 }]);
  assert.equal(textMarkupSelectionState([merged], 'p1', 'underline', lines), 'full');
  assert.equal(sameMarkupGeometry(merged, addPiecesToMarkup(merged, [])), true);
});

test('Enter at the end of a marked line: the mark stays as wide as the line, whatever is typed below', () => {
  const from = { x: 100, y: 50, w: 200, h: 12 }, mark = [{ x: 100, y: 50, w: 200, h: 12 }], oldText = 'twenty letters here.';
  for (const typed of ['', 'a', 'thirteen more', 'a second line that is longer than the first']) {
    const letters = Math.max(oldText.length, typed.length), to = { ...from, w: 200 * letters / oldText.length, h: 26 };
    const [quad, ...others] = remapQuadsForTextChange(mark, { from, to, oldText, newText: `${oldText}\n${typed}` });
    assert.equal(others.length, 0, typed);
    assert.ok(Math.abs(quad.x - 100) < 0.01 && Math.abs(quad.w - 200) < 0.01 && quad.y === 50, `${typed}: ${JSON.stringify(quad)}`);
    // As the editor asks: the frame of a line that got another one is as wide as the line was.
    const [kept] = remapQuadsForTextChange(mark, { from, to: { ...from, h: 26 }, oldText, newText: `${oldText}\n${typed}` });
    assert.ok(Math.abs(kept.w - 200) < 0.01, `${typed}, frame as wide as before: ${kept.w}`);
  }
});

test('Enter in the middle of a marked line marks both lines; one word marked stays on its word', () => {
  const from = { x: 100, y: 50, w: 200, h: 12 }, oldText = 'twenty letters here.', newText = 'twenty letters\nhere.', to = { ...from, w: 140, h: 26 };
  const both = remapQuadsForTextChange([{ x: 100, y: 50, w: 200, h: 12 }], { from, to, oldText, newText });
  assert.deepEqual(both.map(quad => [quad.x, Math.round(quad.w), quad.y]), [[100, 140, 50], [100, 50, 63]]);
  const word = remapQuadsForTextChange([{ x: 250, y: 50, w: 50, h: 12 }], { from, to, oldText, newText });
  assert.deepEqual(word.map(quad => [quad.x, Math.round(quad.w), quad.y]), [[100, 50, 63]], '"here." goes to the second line with its mark');
});

