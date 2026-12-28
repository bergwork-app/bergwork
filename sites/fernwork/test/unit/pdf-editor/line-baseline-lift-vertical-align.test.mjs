import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url), 'utf8');
const start = source.indexOf('function lineBaselineLift(');
const end = source.indexOf('\n}\n', start);
assert.ok(start >= 0 && end > start);
const lineBaselineLift = new Function(`${source.slice(start, end + 2)}; return lineBaselineLift;`)();

const bounds = { left: 72, top: 660, bottom: 540, right: 312 };
const prior = verticalAlign => ({ block: { keepsLineBaseline: true, firstBaselineFromTop: 18, verticalAlign } });

test('a frame made from a native line keeps its first baseline when only the line height changes (top-aligned)', () => {
  assert.equal(lineBaselineLift(prior('top'), bounds, bounds, 22, true, { verticalAlign: 'top' }), 4);
  assert.equal(lineBaselineLift(prior(undefined), bounds, bounds, 22, true, {}), 4);
});

test('Vertical middle or bottom moves the first baseline instead of being cancelled by the line anchor', () => {
  assert.equal(lineBaselineLift(prior('top'), bounds, bounds, 56.4, true, { verticalAlign: 'middle' }), 0);
  assert.equal(lineBaselineLift(prior('top'), bounds, bounds, 94.8, true, { verticalAlign: 'bottom' }), 0);
  // Undo back to top must not hold the centred baseline either.
  assert.equal(lineBaselineLift(prior('middle'), bounds, bounds, 18, true, { verticalAlign: 'top' }), 0);
});
