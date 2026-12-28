import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveCommittedUiProjection } from '../../../../../packages/pdf-editor/src/pdf-editor/model/ui-transition-recovery.js';

const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const firstMismatch = (current, expected, alternate, path = '') => {
  if (same(expected, alternate) || same(current, expected)) return '';
  if (
    current && expected && alternate &&
    typeof current === 'object' && typeof expected === 'object' && typeof alternate === 'object'
  ) {
    for (const key of new Set([...Object.keys(expected), ...Object.keys(alternate)])) {
      if (same(expected[key], alternate[key])) continue;
      const mismatch = firstMismatch(
        current[key],
        expected[key],
        alternate[key],
        path ? `${path}.${key}` : key,
      );
      if (mismatch) return mismatch;
    }
    return '';
  }
  return path || '(root)';
};
const applyDifference = (_current, _before, after) => structuredClone(after);

test('committed recovery upgrades an explicitly recorded optimistic workspace phase', () => {
  const before = { textEdits: { a: { x: 10 } } };
  const optimisticAfter = { textEdits: { a: { x: 20, pendingRotationDegrees: 30 } } };
  const after = { textEdits: { a: { x: 18, orientationDegrees: 30 } } };
  const resolved = resolveCommittedUiProjection({
    currentState: optimisticAfter,
    transition: { before, optimisticAfter, after },
    historyBaselineMatches: true,
    firstMismatch,
    applyDifference,
  });
  assert.equal(resolved.phase, 'optimistic');
  assert.deepEqual(resolved.state, after);
});

test('committed recovery rejects unrecorded intermediate UI state and a wrong history baseline', () => {
  const transition = {
    before: { textEdits: { a: { x: 10 } } },
    optimisticAfter: { textEdits: { a: { x: 20 } } },
    after: { textEdits: { a: { x: 18 } } },
  };
  assert.equal(resolveCommittedUiProjection({
    currentState: { textEdits: { a: { x: 19 } } },
    transition,
    historyBaselineMatches: true,
    firstMismatch,
    applyDifference,
  }), null);
  assert.equal(resolveCommittedUiProjection({
    currentState: transition.optimisticAfter,
    transition,
    historyBaselineMatches: false,
    firstMismatch,
    applyDifference,
  }), null);
});

test('phase matching owns fields that exist only in the optimistic transition', () => {
  const before = { textEdits: { a: { x: 10 } } };
  const optimisticAfter = {
    textEdits: { a: { x: 10, pendingRotationDegrees: 360 } },
  };
  const after = { textEdits: { a: { x: 10 } } };
  const optimistic = resolveCommittedUiProjection({
    currentState: optimisticAfter,
    transition: { before, optimisticAfter, after },
    historyBaselineMatches: true,
    firstMismatch,
    applyDifference,
  });
  assert.equal(optimistic.phase, 'optimistic');
  assert.deepEqual(optimistic.state, after);
  assert.equal(resolveCommittedUiProjection({
    currentState: { textEdits: { a: { x: 10, pendingRotationDegrees: 180 } } },
    transition: { before, optimisticAfter, after },
    historyBaselineMatches: true,
    firstMismatch,
    applyDifference,
  }), null);
});
