import test from 'node:test';
import assert from 'node:assert/strict';
import { AtomicGenerationController } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/atomic-generation-controller.js';

const page = (controller, id, revision = 0) => {
  controller.setPageParticipating(id, true);
  controller.generationShown({ pageId: id, revision, coverageKey: `${id}@${revision}` });
};
const prepared = (controller, id, revision) =>
  controller.generationPrepared({ pageId: id, revision, coverageKey: `${id}@${revision}` });
const hold = (controller, options = {}) => controller.registerHold({
  id: 'hold-A', pages: ['page-1'], baseRevision: 0,
  targetId: 'text:A', kind: 'move', ...options,
});

test('composition admission distinguishes own single-target moves from pending, committed, and unknown foreign edits', () => {
  const controller = new AtomicGenerationController();
  page(controller, 'page-1');
  const query = { pages: ['page-1'], baseRevision: 0, targetId: 'text:A', kind: 'move' };
  assert.equal(controller.canShowComposition(query), true);
  controller.commitPending({ id: 'own', pages: ['page-1'], targetIds: ['text:A'], kind: 'move' });
  assert.equal(controller.canShowComposition(query), true);
  controller.commitPending({ id: 'foreign', pages: ['page-1'], targetIds: ['image:B'], kind: 'move' });
  assert.equal(controller.canShowComposition(query), false);
  controller.commitRejected('foreign');
  assert.equal(controller.canShowComposition(query), true);
  hold(controller);
  controller.commitSettled({ id: 'own', revision: 1 });
  page(controller, 'page-1', 1);
  assert.equal(controller.canShowComposition(query), true);
  controller.commitSettled({ id: 'unknown', revision: 2, pages: ['page-1'] });
  page(controller, 'page-1', 2);
  assert.equal(controller.canShowComposition(query), false);
  assert.equal(controller.canShowComposition({ ...query, baseRevision: 3 }), false,
    'layers newer than the shown tiles cannot be used');
  controller.updateHoldRevision('hold-A', 2);
  prepared(controller, 'page-1', 2);
  controller.applySwitch(controller.planSwitches()[0]);
  assert.equal(controller.canShowComposition(query), false,
    'an old base fails closed after its proof history is pruned');
});

test('a settled foreign commit still forbids A2 while the page shows the older generation', () => {
  const controller = new AtomicGenerationController();
  page(controller, 'page-1', 0);
  const query = { pages: ['page-1'], baseRevision: 0, targetId: 'text:A', kind: 'move' };
  assert.equal(controller.canShowComposition(query), true);
  controller.commitSettled({ id: 'B-move', revision: 2, pages: ['page-1'],
    targetIds: ['image:B'], kind: 'move' });
  assert.equal(controller.canShowComposition(query), false,
    'foreign committed ink not yet present in G0 is still incompatible with A2');
});

test('regressive or malformed shown generations fail without changing the visible revision', () => {
  const controller = new AtomicGenerationController();
  page(controller, 'page-1', 2);
  hold(controller, { baseRevision: 2 });
  assert.equal(controller.generationShown({ pageId: 'page-1', revision: 1,
    coverageKey: 'stale-raster' }), false);
  assert.equal(controller.generationShown({ pageId: 'page-1', revision: NaN,
    coverageKey: 'invalid-raster' }), false);
  assert.equal(controller.generationShown(), false);
  assert.equal(controller.hasBarrier('page-1'), true);
  assert.equal(controller.canShowComposition({ pages: ['page-1'], baseRevision: 2,
    targetId: 'text:A', kind: 'move' }), true,
  'the regressive callback must not poison the already shown generation');
  prepared(controller, 'page-1', 3);
  assert.equal(controller.planSwitches()[0].pages[0].revision, 3);
});

test('a conflicting settled commit identity fails without replacing its compatibility proof', () => {
  const controller = new AtomicGenerationController();
  page(controller, 'page-1');
  const own = { id: 'commit-A', revision: 1, pages: ['page-1'],
    targetIds: ['text:A'], kind: 'move' };
  assert.equal(controller.commitSettled(own), true);
  assert.equal(controller.commitSettled(own), true, 'an identical callback is idempotent');
  assert.equal(controller.commitSettled({ ...own, revision: 2,
    targetIds: ['image:B'] }), false);
  assert.equal(controller.commitSettled({ id: 'malformed', revision: 3 }), false);
  assert.equal(controller.commitSettled(), false);
  assert.equal(controller.canShowComposition({ pages: ['page-1'], baseRevision: 0,
    targetId: 'text:A', kind: 'move' }), true,
  'the conflicting foreign record must not replace the original own record');
  const circularKind = {}; circularKind.self = circularKind;
  assert.equal(controller.commitSettled({ id: 'malformed-kind', revision: 3,
    pages: ['page-1'], kind: circularKind }), true,
  'malformed runtime metadata is normalized before conflict comparison');
  assert.equal(controller.canShowComposition({ pages: ['page-1'], baseRevision: 0,
    targetId: 'text:A', kind: 'move' }), false);
});

test('a long unpainted commit queue stays fail-closed after detailed history is compacted', () => {
  const controller = new AtomicGenerationController();
  page(controller, 'page-1');
  const query = { pages: ['page-1'], baseRevision: 0, targetId: 'text:A', kind: 'move' };
  for (let revision = 1; revision <= 400; revision += 1) {
    controller.commitSettled({ id: `A-${revision}`, revision, pages: ['page-1'],
      targetIds: ['text:A'], kind: 'move' });
  }
  assert.equal(controller.canShowComposition(query), true,
    'a compacted queue of only own moves remains compatible');
  controller.commitSettled({ id: 'B-foreign', revision: 401, pages: ['page-1'],
    targetIds: ['image:B'], kind: 'move' });
  for (let revision = 402; revision <= 800; revision += 1) {
    controller.commitSettled({ id: `A-${revision}`, revision, pages: ['page-1'],
      targetIds: ['text:A'], kind: 'move' });
  }
  assert.equal(controller.canShowComposition(query), false,
    'a compacted foreign edit cannot disappear while G0 is still shown');
  hold(controller, { commitRevision: 800 });
  prepared(controller, 'page-1', 800);
  const plan = controller.planSwitches()[0];
  assert.ok(plan, 'the owner can still retire its hold at the complete generation');
  assert.deepEqual(controller.applySwitch(plan).dismissHoldIds, ['hold-A']);
  assert.equal(controller.canShowComposition(query), false,
    'the old base remains denied after the compacted history is pruned');
  assert.equal(controller.canShowComposition({ ...query, baseRevision: 800 }), true);
});

test('same-revision coverage-key changes can switch atomically and stale preparations can be invalidated', () => {
  const controller = new AtomicGenerationController();
  controller.setPageParticipating('page-1', true);
  controller.generationShown({ pageId: 'page-1', revision: 1, coverageKey: 'old-zoom' });
  hold(controller, { baseRevision: 1 });
  controller.generationPrepared({ pageId: 'page-1', revision: 1, coverageKey: 'stale-zoom' });
  assert.equal(controller.planSwitches()[0].pages[0].coverageKey, 'stale-zoom');
  controller.generationInvalidated({ pageId: 'page-1', coverageKey: 'stale-zoom' });
  assert.deepEqual(controller.planSwitches(), []);
  controller.generationPrepared({ pageId: 'page-1', revision: 1, coverageKey: 'new-zoom' });
  const plan = controller.planSwitches()[0];
  assert.equal(plan.pages[0].revision, 1);
  assert.equal(plan.pages[0].coverageKey, 'new-zoom');
  controller.applySwitch(plan);
  assert.deepEqual(controller.planSwitches(), []);
});

test('an upper generation is withheld until every hold is compatible or committed by that revision', () => {
  const controller = new AtomicGenerationController();
  page(controller, 'page-1');
  hold(controller);
  controller.commitSettled({ id: 'own', revision: 1, pages: ['page-1'],
    targetIds: ['text:A'], kind: 'move' });
  prepared(controller, 'page-1', 1);
  const ownPlan = controller.planSwitches()[0];
  assert.equal(ownPlan.pages[0].revision, 1);
  assert.deepEqual(ownPlan.dismissHoldIds, []);
  assert.deepEqual(controller.applySwitch(ownPlan).dismissHoldIds, []);
  controller.commitSettled({ id: 'foreign', revision: 2, pages: ['page-1'],
    targetIds: ['image:B'], kind: 'move' });
  prepared(controller, 'page-1', 2);
  assert.deepEqual(controller.planSwitches(), [], 'an uncommitted hold cannot survive foreign ink');
  controller.updateHoldRevision('hold-A', 2);
  const settledPlan = controller.planSwitches()[0];
  assert.equal(settledPlan.pages[0].revision, 2);
  assert.deepEqual(settledPlan.dismissHoldIds, ['hold-A']);
  assert.deepEqual(controller.applySwitch(settledPlan).dismissHoldIds, ['hold-A']);
  assert.equal(controller.hasBarrier('page-1'), false);
  assert.equal(controller.applySwitch(settledPlan), null, 'a switch decision cannot be applied twice');
});

test('one incompatible hold blocks the page even when another hold is compatible', () => {
  const controller = new AtomicGenerationController();
  page(controller, 'page-1');
  hold(controller, { id: 'A', targetId: 'text:A' });
  hold(controller, { id: 'B', targetId: 'image:B' });
  controller.commitSettled({ id: 'A-move', revision: 1, pages: ['page-1'],
    targetIds: ['text:A'], kind: 'move' });
  prepared(controller, 'page-1', 1);
  assert.deepEqual(controller.planSwitches(), [], 'B cannot reuse its base layers over A\'s move');
  controller.updateHoldRevision('B', 1);
  const plan = controller.planSwitches()[0];
  assert.deepEqual(plan.dismissHoldIds, ['B']);
  assert.deepEqual(controller.applySwitch(plan).dismissHoldIds, ['B']);
  assert.equal(controller.hasBarrier('page-1'), true, 'A remains held on the compatible generation');
});

test('linked pages switch together only after both complete the same generation', () => {
  const controller = new AtomicGenerationController();
  page(controller, 'source'); page(controller, 'destination');
  hold(controller, { pages: ['source', 'destination'], commitRevision: 1 });
  prepared(controller, 'source', 1);
  assert.deepEqual(controller.planSwitches(), []);
  prepared(controller, 'destination', 1);
  const plan = controller.planSwitches()[0];
  assert.deepEqual(plan.pages.map(value => value.pageId), ['destination', 'source']);
  assert.ok(plan.pages.every(value => value.revision === 1));
  assert.deepEqual(plan.dismissHoldIds, ['hold-A']);
  assert.deepEqual(controller.applySwitch(plan).dismissHoldIds, ['hold-A']);
  assert.equal(controller.hasBarrier('source'), false);
  assert.equal(controller.hasBarrier('destination'), false);
});

test('an offscreen linked page keeps its paint barrier while the visible partner switches', () => {
  const controller = new AtomicGenerationController();
  page(controller, 'source'); page(controller, 'destination');
  hold(controller, { pages: ['source', 'destination'], commitRevision: 1 });
  controller.commitSettled({ id: 'move-A', revision: 1, pages: ['source', 'destination'],
    targetIds: ['text:A'], kind: 'move' });
  controller.setPageParticipating('source', false);
  assert.equal(controller.hasBarrier('source'), true,
    'offscreen overview paint must still stage beneath the linked hold');
  assert.equal(controller.hasBarrier('destination'), true);
  prepared(controller, 'destination', 1);
  const plan = controller.planSwitches()[0];
  assert.deepEqual(plan.pages.map(value => value.pageId), ['destination'],
    'offscreen source readiness must not block visible destination publication');
  assert.deepEqual(controller.applySwitch(plan).dismissHoldIds, ['hold-A']);
  assert.equal(controller.hasBarrier('source'), false,
    'the shell can now flush the offscreen staged overview before reentry');
  controller.generationShown({ pageId: 'source', revision: 1, coverageKey: 'source@1' });
  controller.setPageParticipating('source', true);
  assert.equal(controller.canShowComposition({ pages: ['source'], baseRevision: 1,
    targetId: 'text:A', kind: 'move' }), true);
});

test('an unmounted linked destination cannot block visible source publication by default', () => {
  const controller = new AtomicGenerationController();
  page(controller, 'source');
  hold(controller, { pages: ['source', 'never-mounted'], commitRevision: 1 });
  assert.equal(controller.hasBarrier('never-mounted'), true);
  assert.equal(controller.canShowComposition({ pages: ['never-mounted'], baseRevision: 0,
    targetId: 'text:A', kind: 'move' }), false);
  prepared(controller, 'source', 1);
  const plan = controller.planSwitches()[0];
  assert.deepEqual(plan.pages.map(value => value.pageId), ['source']);
  assert.deepEqual(controller.applySwitch(plan).dismissHoldIds, ['hold-A']);
});

test('a participation change releases the joint gate without ending its linked hold early', () => {
  const controller = new AtomicGenerationController();
  page(controller, 'source'); page(controller, 'destination');
  hold(controller, { pages: ['source', 'destination'], commitRevision: 1 });
  prepared(controller, 'source', 1);
  assert.deepEqual(controller.planSwitches(), [],
    'a still-visible destination needs a complete matching generation');
  controller.setPageParticipating('destination', false);
  assert.equal(controller.hasBarrier('destination'), true,
    'unmounted or offscreen paint remains gated until the linked switch');
  assert.deepEqual(controller.planSwitches()[0].dismissHoldIds, ['hold-A'],
    'the adapter can retry immediately with the remaining visible page');
  controller.setPageParticipating('destination', true);
  assert.deepEqual(controller.planSwitches(), [],
    'reentry before the switch restores the joint readiness requirement');
  prepared(controller, 'destination', 1);
  const plan = controller.planSwitches()[0];
  assert.deepEqual(plan.pages.map(value => value.pageId), ['destination', 'source']);
  assert.deepEqual(controller.applySwitch(plan).dismissHoldIds, ['hold-A']);
});

test('all-offscreen linked holds dismiss only after current overview preflight and revalidation', () => {
  const controller = new AtomicGenerationController();
  page(controller, 'source', 0);
  page(controller, 'destination', 0);
  controller.registerHold({ id: 'linked', pages: ['source', 'destination'],
    baseRevision: 0, targetId: 'text:A', kind: 'move', commitRevision: 1 });
  assert.deepEqual(controller.planOffscreenHolds(1), [],
    'a visible linked page must use the joint full-generation switch');
  controller.setPageParticipating('source', false);
  controller.setPageParticipating('destination', false);
  const [plan] = controller.planOffscreenHolds(1);
  assert.deepEqual(plan, { pages: ['destination', 'source'], revision: 1,
    dismissHoldIds: ['linked'] });
  assert.equal(controller.hasBarrier('source'), true,
    'a plan alone never removes the old-paint barrier');
  assert.deepEqual(controller.dismissOffscreenHolds(plan), plan);
  assert.equal(controller.hasBarrier('source'), false);
  assert.equal(controller.hasBarrier('destination'), false);
});

test('a never-mounted linked page is included in the offscreen plan for shell skip', () => {
  const controller = new AtomicGenerationController();
  page(controller, 'source', 0);
  controller.registerHold({ id: 'linked', pages: ['source', 'never-mounted'],
    baseRevision: 0, targetId: 'text:A', kind: 'move', commitRevision: 1 });
  controller.setPageParticipating('source', false);
  const [plan] = controller.planOffscreenHolds(1);
  assert.deepEqual(plan.pages, ['never-mounted', 'source']);
  assert.equal(controller.hasBarrier('never-mounted'), true);
});

test('offscreen dismissal fails closed for pending or later foreign commits and active gestures', () => {
  const controller = new AtomicGenerationController();
  page(controller, 'source', 0);
  controller.setPageParticipating('source', false);
  controller.registerHold({ id: 'linked', pages: ['source'], baseRevision: 0,
    targetId: 'text:A', kind: 'move', commitRevision: 1 });
  const [before] = controller.planOffscreenHolds(1);
  controller.commitPending({ id: 'foreign', pages: ['source'], targetIds: ['image:B'], kind: 'move' });
  assert.deepEqual(controller.planOffscreenHolds(1), []);
  assert.equal(controller.dismissOffscreenHolds(before), null,
    'a pending edit invalidates a previously checked plan');
  controller.commitSettled({ id: 'foreign', revision: 2 });
  assert.deepEqual(controller.planOffscreenHolds(1), [],
    'an overview at R1 cannot dismiss a hold after a foreign R2 commit');
  controller.enterGesture({ id: 'new-gesture', pages: ['source'], baseRevision: 0,
    targetId: 'image:B', kind: 'move', usesComposition: true });
  assert.deepEqual(controller.planOffscreenHolds(2), []);
  controller.exitGesture('new-gesture');
  const [current] = controller.planOffscreenHolds(2);
  assert.equal(current.revision, 2,
    'a current R2 overview may include both committed edits');
  assert.deepEqual(controller.dismissOffscreenHolds(current), current);
  assert.equal(controller.hasBarrier('source'), false);
});

test('an active raster gesture defers a switch that would make its layers stale', () => {
  const controller = new AtomicGenerationController();
  page(controller, 'page-1');
  hold(controller, { commitRevision: 1 });
  controller.enterGesture({ id: 'A-again', pages: ['page-1'], baseRevision: 0,
    targetId: 'text:A', kind: 'move', usesComposition: true });
  controller.commitSettled({ id: 'B-move', revision: 1, pages: ['page-1'],
    targetIds: ['image:B'], kind: 'move' });
  prepared(controller, 'page-1', 1);
  assert.deepEqual(controller.planSwitches(), []);
  controller.exitGesture('A-again');
  assert.deepEqual(controller.planSwitches()[0].dismissHoldIds, ['hold-A']);
});

test('an active exact gesture is a barrier even before any release hold exists', () => {
  const controller = new AtomicGenerationController();
  page(controller, 'page-1');
  controller.enterGesture({ id: 'active-A', pages: ['page-1'], baseRevision: 0,
    targetId: 'text:A', kind: 'move', usesComposition: true });
  assert.equal(controller.hasBarrier('page-1'), true);
  controller.commitPending({ id: 'B-pending', pages: ['page-1'],
    targetIds: ['image:B'], kind: 'move' });
  controller.commitSettled({ id: 'B-pending', revision: 2 });
  prepared(controller, 'page-1', 2);
  assert.deepEqual(controller.planSwitches(), [],
    'foreign R2 cannot show progressively beneath A before A becomes a hold');
  controller.exitGesture('active-A');
  assert.equal(controller.hasBarrier('page-1'), false);
});

test('a cold gesture is a barrier but can continue while a complete generation switches', () => {
  const controller = new AtomicGenerationController();
  page(controller, 'page-1');
  controller.enterGesture({ id: 'cold-A', pages: ['page-1'], baseRevision: 0,
    targetId: 'text:A', kind: 'move', usesComposition: false });
  assert.equal(controller.hasBarrier('page-1'), true);
  prepared(controller, 'page-1', 1);
  const plan = controller.planSwitches()[0];
  assert.equal(plan.pages[0].revision, 1);
  assert.deepEqual(plan.dismissHoldIds, []);
  controller.applySwitch(plan);
  controller.exitGesture('cold-A');
  assert.equal(controller.hasBarrier('page-1'), false);
});

test('render error and unmount end affected holds without waiting for a timer', () => {
  for (const reason of ['render-error', 'page-unmounted']) {
    const controller = new AtomicGenerationController();
    page(controller, 'source'); page(controller, 'destination');
    hold(controller, { pages: ['source', 'destination'] });
    const ended = controller.terminalPage('destination', reason);
    assert.deepEqual(ended, { pageId: 'destination', reason, dismissHoldIds: ['hold-A'] });
    assert.equal(controller.hasBarrier('source'), false);
    assert.equal(controller.hasBarrier('destination'), false);
  }
});

test('an individually rejected or transferred hold can end without ending another hold', () => {
  const controller = new AtomicGenerationController();
  page(controller, 'page-1');
  hold(controller, { id: 'old-A' });
  hold(controller, { id: 'new-A' });
  assert.equal(controller.endHold('old-A'), true);
  assert.equal(controller.hasBarrier('page-1'), true);
  assert.equal(controller.endHold('old-A'), false);
  assert.equal(controller.endHold('new-A'), true);
  assert.equal(controller.hasBarrier('page-1'), false);
});

test('a hold whose committed revision is already shown can dismiss without repainting', () => {
  const controller = new AtomicGenerationController();
  page(controller, 'page-1', 2);
  hold(controller, { commitRevision: 1 });
  const plan = controller.planSwitches()[0];
  assert.equal(plan.pages[0].revision, 2);
  assert.deepEqual(plan.dismissHoldIds, ['hold-A']);
  controller.applySwitch(plan);
  assert.deepEqual(controller.planSwitches(), []);
});

test('random gate orders never switch forbidden ink and finish once every gate opens', () => {
  let seed = 0x5eed1234;
  const random = () => ((seed = Math.imul(seed ^ (seed >>> 15), 2246822519) >>> 0) / 0x100000000);
  for (let iteration = 0; iteration < 100; iteration += 1) {
    const controller = new AtomicGenerationController();
    page(controller, 'source'); page(controller, 'destination');
    hold(controller, { pages: ['source', 'destination'] });
    controller.enterGesture({ id: 'active-A', pages: ['source', 'destination'], baseRevision: 0,
      targetId: 'text:A', kind: 'move', usesComposition: true });
    controller.commitPending({ id: 'foreign-B', pages: ['source', 'destination'],
      targetIds: ['image:B'], kind: 'move' });
    const seen = new Set();
    const gates = [
      ['commit', () => controller.updateHoldRevision('hold-A', 1)],
      ['source-ready', () => prepared(controller, 'source', 1)],
      ['destination-ready', () => prepared(controller, 'destination', 1)],
      ['foreign-settled', () => controller.commitSettled({ id: 'foreign-B', revision: 1 })],
      ['gesture-ended', () => controller.exitGesture('active-A')],
    ];
    for (let index = gates.length - 1; index > 0; index -= 1) {
      const other = Math.floor(random() * (index + 1));
      [gates[index], gates[other]] = [gates[other], gates[index]];
    }
    for (const [name, open] of gates) {
      open(); seen.add(name);
      const plans = controller.planSwitches();
      if (plans.length) {
        for (const required of ['commit', 'source-ready', 'destination-ready', 'gesture-ended']) {
          assert.ok(seen.has(required), `iteration ${iteration} switched before ${required}`);
        }
      }
    }
    const plan = controller.planSwitches()[0];
    assert.ok(plan, `iteration ${iteration} deadlocked after all gates opened`);
    assert.deepEqual(plan.dismissHoldIds, ['hold-A']);
    assert.deepEqual(controller.applySwitch(plan).dismissHoldIds, ['hold-A']);
    assert.deepEqual(controller.planSwitches(), []);
  }
});

test('a refused preview hears once, when its page takes part and has its picture, in either order', () => {
  const ask = { pages: ['p1'], baseRevision: 0, targetId: 'text:a', kind: 'move' };
  const picture = (controller, pageId = 'p1') => controller.generationShown({ pageId, revision: 0, coverageKey: `overview:${pageId}` });
  const inView = (controller, pageId = 'p1') => controller.setPageParticipating(pageId, true);
  for (const steps of [[inView, picture], [picture, inView]]) {
    const controller = new AtomicGenerationController();
    const heard = [];
    const hear = () => heard.push(controller.canShowComposition(ask));
    assert.equal(controller.canShowComposition(ask), false);
    controller.whenShown('p1', hear);
    controller.whenShown('p1', hear);
    picture(controller, 'p2'); inView(controller, 'p2');
    steps[0](controller);
    assert.deepEqual(heard, [], 'another page, or one half, does not wake it');
    steps[1](controller);
    picture(controller); inView(controller);
    assert.deepEqual(heard, [true], 'told once, and now it may be shown');
  }
});
