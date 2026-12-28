import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { directMoveBaseline, assertNativeDirectMoveBaseline } from
  '../../../../../packages/pdf-editor/src/pdf-editor/interaction/native-move-baseline.js';

// Exercise the same matrix translation and source/PDF conversion used by the
// direct native MOVE branch, rather than checking the chosen X in isolation.
const shell = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/model/source-edit-commands.js', import.meta.url), 'utf8').replace(/^export /gmu, '');
function extract(name, next) {
  const start = shell.indexOf(`function ${name}(`);
  const end = shell.indexOf(`\n${next}`, start);
  assert.ok(start >= 0 && end > start, `${name} source is available`);
  return shell.slice(start, end);
}
const { topLeftEditToPdfBounds, translatedPdfObjectMatrix } = vm.runInNewContext(
  `${extract('topLeftEditToPdfBounds', 'function translatedPdfObjectMatrix(')}
   ${extract('translatedPdfObjectMatrix', 'function coalescedTransformMatrix(')}
   ({ topLeftEditToPdfBounds, translatedPdfObjectMatrix })`,
  { sourceRectForDisplayRect() { throw new Error('canonical source rect expected'); } },
);
const page = { width: 460, height: 330, viewBox: [0, 0, 460, 330] };
const rect = x => ({ targetSourceX: x, targetSourceY: 100,
  targetSourceW: 94, targetSourceH: 61 });
const native = x => ({ matrix: { a: 1, b: 0, c: 0, d: 1, e: x, f: 169 } });

function commitX({ confirmedX, previousX, visibleX, nativeX, targetX }) {
  const previous = { ...rect(visibleX), x: visibleX, liveCommitted: {
    x: previousX, y: 100, w: 94, h: 61 } };
  const confirmed = { exists: true, value: rect(confirmedX) };
  const next = rect(targetX);
  const before = topLeftEditToPdfBounds(page, directMoveBaseline(confirmed, previous, next));
  const after = topLeftEditToPdfBounds(page, next);
  const nativeBounds = topLeftEditToPdfBounds(page, rect(nativeX));
  assertNativeDirectMoveBaseline(before, nativeBounds);
  const matrix = translatedPdfObjectMatrix(native(nativeX), before, after);
  assert.deepEqual(Array.from(matrix.slice(0, 4)), [1, 0, 0, 1]);
  return matrix[4];
}

test('cross-page and same-page direct image MOVE use confirmed B=257, not stale ACK A=92', () => {
  for (const route of ['cross-page', 'same-page-noncoalesced']) {
    assert.equal(commitX({ confirmedX: 257, previousX: 92, visibleX: 257,
      nativeX: 257, targetX: 185 }), 185, route);
  }
});

test('direct text MOVE chooses confirmed placement even when pointerdown ACK is stale', () => {
  const before = directMoveBaseline({ exists: true, value: rect(257) },
    { ...rect(257), liveCommitted: { x: 92, y: 100, w: 94, h: 61 } }, rect(185));
  assert.equal(before.targetSourceX, 257);
  assert.equal(topLeftEditToPdfBounds(page, before).left, 257);
  assert.equal(topLeftEditToPdfBounds(page, rect(185)).left, 185);
});

test('rejected predecessor uses confirmed native A=92 despite optimistic visible B=257', () => {
  assert.equal(commitX({ confirmedX: 92, previousX: 92, visibleX: 257,
    nativeX: 92, targetX: 185 }), 185);
});

test('image/object native mismatch is typed and cannot create a translated command', () => {
  let commands = 0;
  const attempt = (confirmedX, nativeX) => {
    const before = topLeftEditToPdfBounds(page, directMoveBaseline(
      { exists: true, value: rect(confirmedX) }, { liveCommitted: rect(92) }, rect(185)));
    assertNativeDirectMoveBaseline(before, topLeftEditToPdfBounds(page, rect(nativeX)));
    commands += 1;
    return translatedPdfObjectMatrix(native(nativeX), before,
      topLeftEditToPdfBounds(page, rect(185)));
  };
  assert.throws(() => attempt(92, 257), error =>
    error.code === 'stale-placement-baseline' &&
    error.details.beforeBounds.left === 92 && error.details.nativeBounds.left === 257);
  assert.equal(commands, 0);
  assert.throws(() => assertNativeDirectMoveBaseline(
    topLeftEditToPdfBounds(page, rect(92)), { left: 92, bottom: 169, right: NaN, top: 230 }),
  error => error.code === 'stale-placement-baseline');
  assert.equal(commands, 0);
});

test('fallback to acknowledged placement is reserved for missing confirmed state', () => {
  const before = directMoveBaseline({ exists: false },
    { liveCommitted: { x: 92, y: 100, w: 94, h: 61 } }, rect(185));
  assert.equal(before.targetSourceX, 92);
  assert.equal(before.targetSourceY, 100);
  assert.equal(before.targetSourceW, 94);
  assert.equal(before.targetSourceH, 61);
});
