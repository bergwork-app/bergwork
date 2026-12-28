import assert from 'node:assert/strict';
import test from 'node:test';

import {
  displayGeometryNumber,
  existingDimensionMinimum,
} from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/geometry-number.js';

const UNITS = { pt: 1, mm: 72 / 25.4, in: 72 };

test('geometry display keeps normal three-decimal formatting', () => {
  assert.equal(displayGeometryNumber(12.34567), '12.346');
  assert.equal(displayGeometryNumber(0.5004), '0.5');
  assert.equal(displayGeometryNumber(0), '0');
});

test('non-zero dimensions that round to zero retain a precise positive display', () => {
  assert.equal(displayGeometryNumber(0.0004), '0.0004');
  assert.equal(displayGeometryNumber(0.0000001), '1e-7');
  assert.notEqual(Number(displayGeometryNumber(0.0000001)), 0);
});

test('existing sub-1pt dimensions remain valid in every display unit', () => {
  for (const factor of Object.values(UNITS)) {
    const displayed = Number(displayGeometryNumber(0.5 / factor));
    const minimum = existingDimensionMinimum(0.5 / factor, 1 / factor);
    assert.ok(displayed >= minimum, `displayed=${displayed}, minimum=${minimum}, factor=${factor}`);
    assert.equal(minimum, displayed);
  }
});

test('tiny existing dimensions derive their minimum from the non-zero displayed baseline', () => {
  for (const factor of Object.values(UNITS)) {
    const value = 0.00001 / factor;
    const displayed = Number(displayGeometryNumber(value));
    const minimum = existingDimensionMinimum(value, 1 / factor);
    assert.ok(displayed > 0);
    assert.equal(minimum, displayed);
  }
});

test('normal and invalid baselines retain the standard minimum', () => {
  for (const factor of Object.values(UNITS)) {
    const standard = 1 / factor;
    assert.equal(existingDimensionMinimum(10 / factor, standard), standard);
    assert.equal(existingDimensionMinimum(0, standard), standard);
    assert.equal(existingDimensionMinimum(-1 / factor, standard), standard);
    assert.equal(existingDimensionMinimum(Number.NaN, standard), standard);
  }
});

test('the derived minimum still rejects deliberate invalid or smaller edits', () => {
  const normalMinimum = existingDimensionMinimum(10, 1);
  for (const draft of ['', 'NaN', '0', '-1', '0.5']) {
    const numeric = Number(draft);
    const valid = draft.trim() !== '' && Number.isFinite(numeric) && numeric >= normalMinimum;
    assert.equal(valid, false, `draft ${JSON.stringify(draft)} must remain invalid`);
  }

  const inheritedMinimum = existingDimensionMinimum(0.5, 1);
  assert.ok(0.499 < inheritedMinimum, 'an inherited tiny dimension cannot be shrunk below its displayed baseline');
});
