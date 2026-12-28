import assert from 'node:assert/strict';
import test from 'node:test';
import { RebindStatus } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/bindings.js';
import { validateNativeEnvelopeIndexMap } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/native-envelope-bindings.js';
import { planNativeEnvelopeSessionMigration } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/native-envelope-session.js';

const locator = (index, nested = false) => nested ? {
  nested: true, objectId: `p0:o${index}/f2/f4`, objectIndex: 4,
  parentObjectId: `p0:o${index}/f2`, parentObjectIndex: index, formPath: [2, 4],
} : {
  nested: false, objectId: `p0:o${index}`, objectIndex: index,
  parentObjectId: '', parentObjectIndex: null, formPath: [],
};
const binding = (id, index, extra = {}) => ({
  stableId: id, pageIndex: 0, pageEpoch: 7, kind: 'text',
  status: RebindStatus.BOUND, locator: locator(index),
  fingerprint: Object.freeze({ kind: 'text', contentHash: id }), ...extra,
});
const validated = () => validateNativeEnvelopeIndexMap({
  oldCount: 7, newCount: 3, selectedIndices: [1, 2, 3, 4, 5],
  primaryOldIndex: 1, oldToNew: [0, 1, -1, -1, -1, -1, 2],
});

test('plans exact twins, deep nested shift, alias retirement, and target nonfirst', () => {
  const target = binding('target', 4, { logicalTextGroup: { text: 'old', members: [] } });
  const primaryAlias = binding('primary-alias', 1);
  const twinBefore = binding('twin-before', 0);
  const collapsedAlias = binding('alias', 3);
  const nested = binding('nested', 6, {
    kind: 'path', locator: locator(6, true),
    logicalTextGroup: { text: 'safe', members: [{ locator: locator(6, true), fingerprint: { kind: 'text' } }] },
  });
  const inputs = {
    bindings: new Map([[target.stableId, target], [primaryAlias.stableId, primaryAlias],
      [twinBefore.stableId, twinBefore],
      [collapsedAlias.stableId, collapsedAlias], [nested.stableId, nested]]),
    semanticBindings: new Map([['semantic-target', 'target'],
      ['semantic-primary', 'primary-alias'], ['semantic-alias', 'alias']]),
    groups: new Map([['group', Object.freeze(['target', 'primary-alias', 'alias', 'nested'])],
      ['existing-empty', Object.freeze([])]]),
    pageIndex: 0, currentEpoch: 7, targetId: 'target', validated: validated(),
  };
  const beforeBindings = new Map(inputs.bindings);
  const plan = planNativeEnvelopeSessionMigration(inputs);
  assert.deepEqual(inputs.bindings, beforeBindings);
  assert.equal(target.locator.objectIndex, 4);
  assert.equal(plan.bindings.get('target').locator.objectIndex, 1);
  assert.equal(plan.bindings.get('target').logicalTextGroup, undefined);
  assert.equal(plan.bindings.get('twin-before').locator.objectIndex, 0);
  assert.equal(plan.bindings.get('nested').locator.parentObjectIndex, 2);
  assert.equal(plan.bindings.get('nested').locator.objectId, 'p0:o2/f2/f4');
  assert.equal(plan.bindings.get('nested').logicalTextGroup.members[0].locator.objectId, 'p0:o2/f2/f4');
  assert.deepEqual(plan.retiredStableIds, ['primary-alias', 'alias']);
  assert.equal(plan.bindings.has('primary-alias'), false);
  assert.equal(plan.semanticBindings.has('semantic-primary'), false);
  assert.equal(plan.semanticBindings.has('semantic-alias'), false);
  assert.deepEqual(plan.groups.get('group'), ['target', 'nested']);
  assert.deepEqual(plan.groups.get('existing-empty'), []);
  assert.strictEqual(plan.bindings.get('twin-before').fingerprint, twinBefore.fingerprint);
  assert.equal(plan.futureEpoch, 8);
  plan.bindings.get('target').status = RebindStatus.AMBIGUOUS;
  plan.bindings.get('twin-before').pageEpoch = 99;
  assert.equal(target.status, RebindStatus.BOUND);
  assert.equal(twinBefore.pageEpoch, 7);
});

test('rejects overlapping unrelated logical groups without mutating inputs', () => {
  const other = binding('other', 6, {
    logicalTextGroup: { text: 'overlap', members: [{ locator: locator(1), fingerprint: {} }] },
  });
  const bindings = new Map([['target', binding('target', 1)], ['other', other]]);
  assert.throws(() => planNativeEnvelopeSessionMigration({
    bindings, semanticBindings: new Map(), groups: new Map(), pageIndex: 0,
    currentEpoch: 7, targetId: 'target', validated: validated(),
  }), /overlaps/);
  assert.strictEqual(bindings.get('other'), other);
});

test('rejects stale or ambiguous page bindings and leaves every map unchanged', () => {
  for (const bad of [
    { pageEpoch: 6, status: RebindStatus.BOUND },
    { pageEpoch: 7, status: RebindStatus.AMBIGUOUS },
    { pageEpoch: 7, status: RebindStatus.MISSING },
  ]) {
    const bindings = new Map([
      ['target', binding('target', 1)],
      ['bad', binding('bad', 6, bad)],
    ]);
    const semanticBindings = new Map([['semantic', 'bad']]);
    const groups = new Map([['group', Object.freeze(['bad'])]]);
    const snapshots = [new Map(bindings), new Map(semanticBindings), new Map(groups)];
    assert.throws(() => planNativeEnvelopeSessionMigration({
      bindings, semanticBindings, groups, pageIndex: 0, currentEpoch: 7,
      targetId: 'target', validated: validated(),
    }), /cannot be stamped as exact/);
    assert.deepEqual(bindings, snapshots[0]);
    assert.deepEqual(semanticBindings, snapshots[1]);
    assert.deepEqual(groups, snapshots[2]);
  }
});

test('preserves other pages and separate annotation bindings unchanged', () => {
  const target = binding('target', 1);
  const otherPage = { ...binding('other-page', 6), pageIndex: 1, pageEpoch: 2 };
  const annotation = { ...binding('annotation', 6), kind: 'annotation', annotationObjectNumber: 12 };
  const plan = planNativeEnvelopeSessionMigration({
    bindings: new Map([['target', target], ['other-page', otherPage], ['annotation', annotation]]),
    semanticBindings: new Map(), groups: new Map(), pageIndex: 0,
    currentEpoch: 7, targetId: 'target', validated: validated(),
  });
  assert.strictEqual(plan.bindings.get('other-page'), otherPage);
  assert.strictEqual(plan.bindings.get('annotation'), annotation);
});

test('rejects malformed target identity and malformed groups without mutation', () => {
  const malformedTarget = binding('target', 4);
  malformedTarget.locator = { ...malformedTarget.locator, objectId: 'forged' };
  const bindings = new Map([['target', malformedTarget]]);
  assert.throws(() => planNativeEnvelopeSessionMigration({
    bindings, semanticBindings: new Map(), groups: new Map(), pageIndex: 0,
    currentEpoch: 7, targetId: 'target', validated: validated(),
  }), /inconsistent/);
  assert.strictEqual(bindings.get('target'), malformedTarget);

  const validBindings = new Map([['target', binding('target', 1)]]);
  const malformedGroups = new Map([['bad', { member: 'target' }]]);
  assert.throws(() => planNativeEnvelopeSessionMigration({
    bindings: validBindings, semanticBindings: new Map(), groups: malformedGroups,
    pageIndex: 0, currentEpoch: 7, targetId: 'target', validated: validated(),
  }), /member array/);
  assert.deepEqual(malformedGroups, new Map([['bad', { member: 'target' }]]));
});
