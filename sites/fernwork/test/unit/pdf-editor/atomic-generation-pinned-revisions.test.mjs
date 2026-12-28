import assert from 'node:assert/strict';
import test from 'node:test';
import { AtomicGenerationController } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/atomic-generation-controller.js';

const shown = (gate, pageId, revision, coverageKey = `${pageId}@${revision}`) => {
  gate.setPageParticipating(pageId, true);
  assert.equal(gate.generationShown({ pageId, revision, coverageKey }), true);
};
const prepared = (gate, pageId, revision, coverageKey = `${pageId}@${revision}`) =>
  gate.generationPrepared({ pageId, revision, coverageKey });
const ownMove = (gate, revision, pages = ['page']) => gate.commitSettled({
  id: `move-${revision}`, revision, pages, targetIds: ['text:A'], kind: 'move',
});
const hold = (gate, options = {}) => gate.registerHold({
  id: 'pinned', pages: ['page'], baseRevision: 0, targetId: 'text:A', kind: 'move',
  ...options,
});

test('a pinned hold allows new coverage at its shown revision but not an own intermediate move', () => {
  const gate = new AtomicGenerationController();
  shown(gate, 'page', 0, 'old-coverage');
  hold(gate, { pinRevisions: { page: 0 } });
  assert.equal(ownMove(gate, 1), true);
  prepared(gate, 'page', 1);
  assert.deepEqual(gate.planSwitches(), [], 'own move R1 must not expose uncovered old ink');

  prepared(gate, 'page', 0, 'new-coverage');
  const coverage = gate.planSwitches()[0];
  assert.deepEqual(coverage.pages, [{ pageId: 'page', revision: 0,
    coverageKey: 'new-coverage' }]);
  assert.deepEqual(coverage.dismissHoldIds, []);
  assert.ok(gate.applySwitch(coverage));
  assert.deepEqual(gate.planSwitches(), [], 'R1 remains blocked after coverage replacement');
});

test('the final committed generation dismisses its hold without testing that hold’s pin', () => {
  const gate = new AtomicGenerationController();
  shown(gate, 'page', 0);
  hold(gate, { pinRevisions: { page: 0 }, commitRevision: 2 });
  assert.equal(ownMove(gate, 1), true);
  prepared(gate, 'page', 1);
  assert.deepEqual(gate.planSwitches(), []);
  assert.equal(ownMove(gate, 2), true);
  prepared(gate, 'page', 2);
  const final = gate.planSwitches()[0];
  assert.deepEqual(final.pages, [{ pageId: 'page', revision: 2, coverageKey: 'page@2' }]);
  assert.deepEqual(final.dismissHoldIds, ['pinned']);
  assert.deepEqual(gate.applySwitch(final).dismissHoldIds, ['pinned']);
  assert.equal(gate.hasBarrier('page'), false);
});

test('a pinned gesture blocks even without a raster composition and exit releases its pin', () => {
  const gate = new AtomicGenerationController();
  shown(gate, 'page', 0);
  hold(gate, { id: 'uncovered-owner' });
  gate.enterGesture({ id: 'gesture', pages: ['page'], baseRevision: 0,
    targetId: 'text:A', kind: 'move', usesComposition: false,
    pinRevisions: { page: 0 } });
  assert.equal(ownMove(gate, 1), true);
  prepared(gate, 'page', 1);
  assert.deepEqual(gate.planSwitches(), []);
  assert.equal(gate.exitGesture('gesture'), true);
  assert.equal(gate.planSwitches()[0].pages[0].revision, 1,
    'the unpinned predecessor may now publish its covered own move');
});

test('linked pages with different pins reject an intermediate global revision', () => {
  const gate = new AtomicGenerationController();
  shown(gate, 'source', 0);
  shown(gate, 'destination', 1);
  hold(gate, { pages: ['source', 'destination'], pinRevisions: {
    source: 0, destination: 1,
  }, commitRevision: 3 });
  assert.equal(ownMove(gate, 2, ['source', 'destination']), true);
  prepared(gate, 'source', 2);
  prepared(gate, 'destination', 2);
  assert.deepEqual(gate.planSwitches(), []);
  assert.equal(ownMove(gate, 3, ['source', 'destination']), true);
  prepared(gate, 'source', 3);
  prepared(gate, 'destination', 3);
  const final = gate.planSwitches()[0];
  assert.deepEqual(final.pages.map(page => [page.pageId, page.revision]),
    [['destination', 3], ['source', 3]]);
  assert.deepEqual(final.dismissHoldIds, ['pinned']);
});

test('one page pin does not constrain a separate participating page', () => {
  const gate = new AtomicGenerationController();
  shown(gate, 'source', 0);
  shown(gate, 'destination', 1);
  hold(gate, { id: 'source-hold', pages: ['source'], pinRevisions: { source: 0 } });
  hold(gate, { id: 'destination-hold', pages: ['destination'], baseRevision: 1,
    pinRevisions: { destination: 1 } });
  prepared(gate, 'source', 0, 'source-new-zoom');
  prepared(gate, 'destination', 1, 'destination-new-zoom');
  const plans = gate.planSwitches();
  assert.deepEqual(plans.map(plan => [plan.pages[0].pageId, plan.pages[0].revision]),
    [['source', 0], ['destination', 1]]);
});

test('endHold removes its pin while another hold keeps the page’s publication barrier', () => {
  const gate = new AtomicGenerationController();
  shown(gate, 'page', 0);
  hold(gate, { id: 'pinned', pinRevisions: { page: 0 } });
  hold(gate, { id: 'predecessor' });
  assert.equal(ownMove(gate, 1), true);
  prepared(gate, 'page', 1);
  assert.deepEqual(gate.planSwitches(), []);
  assert.equal(gate.endHold('pinned'), true);
  assert.equal(gate.planSwitches()[0].pages[0].revision, 1);
});

test('offscreen final dismissal does not wait for an intermediate publication pin', () => {
  const gate = new AtomicGenerationController();
  shown(gate, 'page', 0);
  gate.setPageParticipating('page', false);
  hold(gate, { pinRevisions: { page: 0 }, commitRevision: 2 });
  assert.equal(ownMove(gate, 2), true);
  assert.deepEqual(gate.planSwitches(), []);
  const plan = gate.planOffscreenHolds(2)[0];
  assert.deepEqual(plan, { pages: ['page'], revision: 2, dismissHoldIds: ['pinned'] });
  assert.deepEqual(gate.dismissOffscreenHolds(plan), plan);
  assert.equal(gate.hasBarrier('page'), false);
});

test('pins are copied and malformed or unlinked page revisions fail before registration', () => {
  const gate = new AtomicGenerationController();
  shown(gate, 'page', 0);
  const mutable = { page: 0 };
  hold(gate, { pinRevisions: mutable });
  mutable.page = 1;
  assert.equal(ownMove(gate, 1), true);
  prepared(gate, 'page', 1);
  assert.deepEqual(gate.planSwitches(), [], 'caller mutation cannot lift a registered pin');
  assert.throws(() => hold(gate, { id: 'invalid', pinRevisions: { page: -1 } }), TypeError);
  assert.throws(() => hold(gate, { id: 'invalid', pinRevisions: { other: 0 } }), TypeError);
  assert.throws(() => gate.enterGesture({ id: 'invalid', pages: ['page'], baseRevision: 0,
    targetId: 'text:A', pinRevisions: new Map([['page', 0]]) }), TypeError);
});
