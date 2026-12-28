import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { assertNativeDirectMoveBaseline } from
  '../../../../../packages/pdf-editor/src/pdf-editor/interaction/native-move-baseline.js';

const data = JSON.parse(readFileSync(new URL('../../fixtures/native-aabb-real-inspections.json',
  import.meta.url), 'utf8'));
const shell = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx',
  import.meta.url), 'utf8') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/model/source-edit-commands.js', import.meta.url), 'utf8').replace(/^export /gmu, '');
const start = shell.indexOf('function topLeftEditToPdfBounds(');
const end = shell.indexOf('\nfunction translatedPdfObjectMatrix(', start);
assert.ok(start >= 0 && end > start);
const topLeftEditToPdfBounds = vm.runInNewContext(
  `${shell.slice(start, end)}\n topLeftEditToPdfBounds`,
  { sourceRectForDisplayRect() { throw new Error('actual native source rect expected'); } },
);

for (const fixture of data.cases) {
  test(`${fixture.name}: real inspected page AABB admits the selected UI source rect`, () => {
    const [left, bottom, right, top] = fixture.viewBox;
    const page = { width: right - left, height: top - bottom, viewBox: fixture.viewBox };
    const edit = {
      targetSourceX: fixture.style.left,
      targetSourceY: fixture.style.top,
      targetSourceW: fixture.style.width,
      targetSourceH: fixture.style.height,
    };
    const uiBounds = topLeftEditToPdfBounds(page, edit);
    assert.doesNotThrow(() => assertNativeDirectMoveBaseline(
      uiBounds, fixture.nativePageBounds, 0.5));
    for (const side of ['left', 'bottom', 'right', 'top']) {
      assert.ok(Math.abs(uiBounds[side] - fixture.nativePageBounds[side]) <= 0.5,
        `${side} came from real PDFium inspection, not a synthetic guard input`);
    }
    // A real stale placement must still fail even for rotated and clipped
    // source objects; otherwise making the guard permissive would pass.
    assert.throws(() => assertNativeDirectMoveBaseline(
      { ...uiBounds, left: uiBounds.left + 0.75 }, fixture.nativePageBounds, 0.5),
    error => error.code === 'stale-placement-baseline');
  });
}
