// Umbau U2b, review F1-F3/F5: a text action waiting for PDFium's data belongs to its object, a blocked one waits for
// its control, and every end other than a run says why in one line. U2c0 (A17): the actions of one object form a row.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FONT_STYLE_UNAVAILABLE_HINTS, TEXT_ACTION_HINTS, TEXT_ACTION_QUEUE_MAX, TEXT_BUSY_WAIT_LIMIT_MS, TEXT_DATA_WAIT_LIMIT_MS, dropAllTextActions,
  enqueueTextAction, fontStyleTogglePatch, historyStepBetween, resolveFontStyleToggle, stepTextActions,
  TEXT_LIVE_VALUE_QUIET_MS, releaseTextValue, textActionMustQueue, textActionNotices, textActionsWaiting,
  TEXT_VALUE_GRACE_MS, forgetTextValue, pruneTextRunners, queueTextValue, settleTextValues, shownTextValue, startTextValue, textValueAlreadyThere,
  endTextValueWithStep, rangeValueName, releaseRangeActions, TEXT_ROW_GONE_MS,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/text-action-queue.js';

const A = { key: 'text:p1:txt:4', sourceId: 'p1:txt:4' };
const B = { key: 'text:p1:txt:1', sourceId: 'p1:txt:1' };
const row = (owner, now, fields = {}) => ({ sourceId: owner.sourceId, seenAt: now, waiting: false, dataMissing: '', ...fields });

test('F1: a waiting action never runs on another, now selected text', () => {
  const queue = new Map();
  assert.equal(enqueueTextAction(queue, A, { kind: 'decoration', args: ['underline', true] }, 0), '');
  // A is no longer rendered (deselected); B is selected and read.
  const runners = new Map([[B.key, row(B, 2000)], [A.key, row(A, 500, { waiting: true })]]);
  const step = stepTextActions(queue, runners, 2000);
  assert.deepEqual(step.run, []);
  assert.equal(step.drop.length, 1);
  assert.equal(step.drop[0].key, A.key);
  assert.equal(step.drop[0].hint, TEXT_ACTION_HINTS.gone);
  assert.equal(queue.size, 0);
});

test('F1: the same key now holding another object is not the owner', () => {
  const queue = new Map();
  enqueueTextAction(queue, A, { kind: 'decoration', args: ['underline', true] }, 0);
  const runners = new Map([[A.key, { ...row(B, 100), sourceId: 'p1:txt:9' }]]);
  const step = stepTextActions(queue, runners, 100);
  assert.deepEqual(step.run, []);
  assert.equal(step.drop[0].hint, TEXT_ACTION_HINTS.gone);
});

test('the owner runs once its data are there', () => {
  const queue = new Map();
  enqueueTextAction(queue, A, { kind: 'decoration', args: ['underline', true] }, 0);
  let step = stepTextActions(queue, new Map([[A.key, row(A, 200, { waiting: true })]]), 200);
  assert.deepEqual(step, { run: [], drop: [] });
  step = stepTextActions(queue, new Map([[A.key, row(A, 900)]]), 900);
  assert.equal(step.run.length, 1);
  assert.deepEqual(step.run[0].action.args, ['underline', true]);
  assert.equal(queue.size, 0);
});

test('U2c0 (A17): a second and third click while one waits queue behind it and run in click order, one per step', () => {
  const queue = new Map();
  assert.equal(enqueueTextAction(queue, A, { kind: 'decoration', args: ['underline', true] }, 0), '');
  assert.equal(enqueueTextAction(queue, A, { kind: 'fontStyle', args: ['bold'] }, 50), '');
  assert.equal(enqueueTextAction(queue, A, { kind: 'fontStyle', args: ['italic'] }, 60), '');
  assert.equal(textActionsWaiting(queue, A.key), true);
  assert.equal(textActionsWaiting(queue, B.key), false);
  const ran = [];
  // Each step runs the head only; the next runs from a later step (a later render), never in the same one.
  for (let now = 300; queue.size; now += 100) {
    const step = stepTextActions(queue, new Map([[A.key, row(A, now)]]), now);
    assert.ok(step.run.length <= 1);
    assert.deepEqual(step.drop, []);
    ran.push(...step.run.map(each => `${each.action.kind}:${each.action.args[0]}`));
  }
  assert.deepEqual(ran, ['decoration:underline', 'fontStyle:bold', 'fontStyle:italic']);
  // Another object queues on its own.
  assert.equal(enqueueTextAction(queue, B, { kind: 'decoration', args: ['underline', true] }, 400), '');
});

test('U2c0: while the first change runs (blocked) the next waits; it runs once the change is applied', () => {
  const queue = new Map();
  enqueueTextAction(queue, A, { kind: 'fontStyle', args: ['bold'] }, 0);
  enqueueTextAction(queue, A, { kind: 'property', args: ['size', 14] }, 10);
  const busy = { blocked: { fontStyle: 'busy', property: 'busy' } };
  assert.deepEqual(stepTextActions(queue, new Map([[A.key, row(A, 200, busy)]]), 200), { run: [], drop: [] });
  let step = stepTextActions(queue, new Map([[A.key, row(A, 900)]]), 900);
  assert.deepEqual(step.run.map(each => each.action.kind), ['fontStyle']);
  // The bold change now runs: the size waits for it, then runs on the bold text.
  assert.deepEqual(stepTextActions(queue, new Map([[A.key, row(A, 1000, busy)]]), 1000), { run: [], drop: [] });
  step = stepTextActions(queue, new Map([[A.key, row(A, 2200)]]), 2200);
  assert.deepEqual(step.run.map(each => each.action.args), [['size', 14]]);
  assert.equal(queue.size, 0);
});

test('U2c0: a refused first change does not take the next with it; nothing runs twice', () => {
  const queue = new Map();
  enqueueTextAction(queue, A, { kind: 'decoration', args: ['underline', true] }, 0);
  enqueueTextAction(queue, A, { kind: 'fontStyle', args: ['bold'] }, 10);
  const refused = { refused: { decoration: 'locked' } };
  let step = stepTextActions(queue, new Map([[A.key, row(A, 100, refused)]]), 100);
  assert.deepEqual(step.drop.map(each => each.hint), ['locked']);
  assert.deepEqual(step.run, []);
  step = stepTextActions(queue, new Map([[A.key, row(A, 200, refused)]]), 200);
  assert.deepEqual(step.run.map(each => each.action.args[0]), ['bold']);
  assert.deepEqual(stepTextActions(queue, new Map([[A.key, row(A, 300)]]), 300), { run: [], drop: [] });
});

test('U2c0: deselected or Undo/Redo while several wait: each ends with a hint, none runs', () => {
  const queue = new Map();
  enqueueTextAction(queue, A, { kind: 'decoration', args: ['underline', true] }, 0);
  enqueueTextAction(queue, A, { kind: 'fontStyle', args: ['bold'] }, 10);
  const gone = stepTextActions(queue, new Map([[B.key, row(B, 5000)]]), 5000);
  assert.deepEqual(gone.run, []);
  assert.deepEqual(gone.drop.map(each => each.hint), [TEXT_ACTION_HINTS.gone, TEXT_ACTION_HINTS.gone]);
  enqueueTextAction(queue, A, { kind: 'decoration', args: ['underline', true] }, 0);
  enqueueTextAction(queue, A, { kind: 'fontStyle', args: ['bold'] }, 10);
  assert.deepEqual(dropAllTextActions(queue, TEXT_ACTION_HINTS.history).map(each => each.hint),
    [TEXT_ACTION_HINTS.history, TEXT_ACTION_HINTS.history]);
});

test('U2c0: the row holds at most TEXT_ACTION_QUEUE_MAX actions, and never another object under the same key', () => {
  const queue = new Map();
  for (let i = 0; i < TEXT_ACTION_QUEUE_MAX; i += 1) {
    assert.equal(enqueueTextAction(queue, A, { kind: 'fontStyle', args: ['bold'] }, i), '');
  }
  assert.equal(enqueueTextAction(queue, A, { kind: 'fontStyle', args: ['bold'] }, 99), TEXT_ACTION_HINTS.full);
  assert.equal(enqueueTextAction(queue, { key: A.key, sourceId: 'p1:txt:9' }, { kind: 'fontStyle', args: ['bold'] }, 99),
    TEXT_ACTION_HINTS.second);
  assert.equal(queue.get(A.key).actions.length, TEXT_ACTION_QUEUE_MAX);
});

test('F3: data there but the control busy: it waits for it, then runs; at the limit it says why', () => {
  const queue = new Map();
  enqueueTextAction(queue, A, { kind: 'decoration', args: ['underline', true] }, 0);
  const busy = 'Wait for the current PDF edit to finish.';
  let step = stepTextActions(queue, new Map([[A.key, row(A, 100, { blocked: { decoration: busy } })]]), 100);
  assert.deepEqual(step, { run: [], drop: [] });
  step = stepTextActions(queue, new Map([[A.key, row(A, 600)]]), 600);
  assert.equal(step.run.length, 1);
  enqueueTextAction(queue, A, { kind: 'decoration', args: ['underline', true] }, 1000);
  stepTextActions(queue, new Map([[A.key, row(A, 1000, { blocked: { decoration: busy } })]]), 1000);
  step = stepTextActions(queue, new Map([[A.key, row(A, 1001 + TEXT_DATA_WAIT_LIMIT_MS, { blocked: { decoration: busy } })]]),
    1001 + TEXT_DATA_WAIT_LIMIT_MS);
  assert.deepEqual(step, { run: [], drop: [] }, 'a change can take longer than the data of a text');
  step = stepTextActions(queue, new Map([[A.key, row(A, 1001 + TEXT_BUSY_WAIT_LIMIT_MS, { blocked: { decoration: busy } })]]),
    1001 + TEXT_BUSY_WAIT_LIMIT_MS);
  assert.equal(step.drop[0].hint, busy);
});

test('F3: a lasting reason ends the action at once with that reason', () => {
  const queue = new Map();
  enqueueTextAction(queue, A, { kind: 'decoration', args: ['underline', true] }, 0);
  const step = stepTextActions(queue, new Map([[A.key, row(A, 10, { refused: { decoration: 'Unlock this layer before editing its text.' } })]]), 10);
  assert.equal(step.drop[0].hint, 'Unlock this layer before editing its text.');
  assert.equal(queue.size, 0);
});

test('the 10 s limit: data that do not come end with a hint; data that cannot come end at once', () => {
  const queue = new Map();
  enqueueTextAction(queue, A, { kind: 'decoration', args: ['underline', true] }, 0);
  let step = stepTextActions(queue, new Map([[A.key, row(A, TEXT_DATA_WAIT_LIMIT_MS, { waiting: true })]]), TEXT_DATA_WAIT_LIMIT_MS);
  assert.deepEqual(step, { run: [], drop: [] });
  step = stepTextActions(queue, new Map([[A.key, row(A, TEXT_DATA_WAIT_LIMIT_MS + 1, { waiting: true })]]), TEXT_DATA_WAIT_LIMIT_MS + 1);
  assert.equal(step.drop[0].hint, TEXT_ACTION_HINTS.late);
  enqueueTextAction(queue, A, { kind: 'decoration', args: ['underline', true] }, 0);
  const load = 'Not all objects of this page are loaded yet: choose "Load more editable objects", then try again.';
  step = stepTextActions(queue, new Map([[A.key, row(A, 5, { waiting: true, dataMissing: load })]]), 5);
  assert.equal(step.drop[0].hint, load);
});

test('every hint is one line', () => {
  for (const hint of Object.values(TEXT_ACTION_HINTS)) assert.doesNotMatch(hint, /\n/u);
});

// Review N1/F6: Bold/Italic waits as a toggle and meets the control's own condition when it runs.
test('F6: a waiting Bold toggles from the value known when it runs', () => {
  assert.deepEqual(fontStyleTogglePatch('bold', { fontWeight: '700' }), { fontWeight: '400' });
  assert.deepEqual(fontStyleTogglePatch('bold', { fontWeight: '400' }), { fontWeight: '700' });
  assert.deepEqual(fontStyleTogglePatch('italic', { fontStyle: 'italic' }), { fontStyle: 'normal' });
  assert.deepEqual(fontStyleTogglePatch('italic', { fontStyle: 'normal' }), { fontStyle: 'italic' });
  const queue = new Map();
  enqueueTextAction(queue, A, { kind: 'fontStyle', args: ['bold'] }, 0);
  // Unknown at the click; the page read says bold: the run turns it off.
  const step = stepTextActions(queue, new Map([[A.key, row(A, 400)]]), 400);
  assert.deepEqual(step.run[0].action.args, ['bold']);
  const runsWith = resolveFontStyleToggle(step.run[0].action.args[0], { fontWeight: '700' }, () => true);
  assert.deepEqual(runsWith, { patch: { fontWeight: '400' }, hint: '' });
});

test('N1: without the matching face a waiting Bold ends with the control\'s hint and does not run', () => {
  // The control's condition: only the regular face is there.
  const canToggle = patch => patch.fontWeight !== '700';
  assert.deepEqual(resolveFontStyleToggle('bold', { fontWeight: '400' }, canToggle),
    { patch: null, hint: FONT_STYLE_UNAVAILABLE_HINTS.bold });
  const queue = new Map();
  enqueueTextAction(queue, A, { kind: 'fontStyle', args: ['bold'] }, 0);
  const refused = { fontStyle: trait => resolveFontStyleToggle(trait, { fontWeight: '400', fontStyle: 'italic' }, canToggle).hint };
  const step = stepTextActions(queue, new Map([[A.key, row(A, 300, { refused })]]), 300);
  assert.deepEqual(step.run, []);
  assert.equal(step.drop.length, 1);
  assert.equal(step.drop[0].hint, FONT_STYLE_UNAVAILABLE_HINTS.bold);
  assert.equal(queue.size, 0);
  // With the face there the same toggle runs.
  enqueueTextAction(queue, A, { kind: 'fontStyle', args: ['bold'] }, 400);
  const ok = { fontStyle: trait => resolveFontStyleToggle(trait, { fontWeight: '400' }, () => true).hint };
  assert.equal(stepTextActions(queue, new Map([[A.key, row(A, 500, { refused: ok })]]), 500).run.length, 1);
});

// Review F7: Undo or Redo while an action waits drops it with a hint; a new edit does not.
test('F7: Undo and Redo are told apart from a new edit', () => {
  const e = (id = '') => (id ? { __historyTransition: { optimisticId: id } } : {});
  const p1 = e('1'); const p2 = e('2'); const f1 = e('3'); const f2 = e('4');
  const look = (past, future, id = 'doc') => ({ id, past, future });
  const before = look([p1, p2], [f1, f2]);
  assert.equal(historyStepBetween(before, before), '');
  assert.equal(historyStepBetween(null, before), '');
  // Undo: the last past entry goes to the front of the future.
  assert.equal(historyStepBetween(before, look([p1], [e('2'), f1, f2])), 'undo');
  // Redo: the first future entry goes to the past.
  assert.equal(historyStepBetween(before, look([p1, p2, e('3')], [f2])), 'redo');
  // Redo of the last future entry vs. a new edit (both empty the future).
  assert.equal(historyStepBetween(look([p1], [f1]), look([p1, e('3')], [])), 'redo');
  assert.equal(historyStepBetween(look([p1], [f1]), look([p1, e('9')], [])), '');
  // A new edit appends and clears the future; a merged edit keeps the past.
  assert.equal(historyStepBetween(before, look([p1, p2, e('9')], [])), '');
  assert.equal(historyStepBetween(look([p1], []), look([p1, e('9')], [])), '');
  assert.equal(historyStepBetween(look([p1], [f1]), look([p1], [])), '');
  // Another document is no step.
  assert.equal(historyStepBetween(before, look([p1], [p2, f1, f2], 'other')), '');
  // Undo at the history cap: the future keeps its length, the past shrinks.
  assert.equal(historyStepBetween(look([p1, p2], [f1]), look([p1], [e('2')])), 'undo');
});

test('F7: dropping all waiting actions gives each one a hint and empties the queue', () => {
  const queue = new Map();
  enqueueTextAction(queue, A, { kind: 'decoration', args: ['underline', true] }, 0);
  enqueueTextAction(queue, B, { kind: 'fontStyle', args: ['bold'] }, 0);
  const drop = dropAllTextActions(queue, TEXT_ACTION_HINTS.history);
  assert.equal(drop.length, 2);
  assert.ok(drop.every(d => d.hint === TEXT_ACTION_HINTS.history));
  assert.equal(queue.size, 0);
});

test('review U2c0 F1: live values of one picker gesture coalesce, the last one counts; toggles stay one each', () => {
  const queue = new Map();
  enqueueTextAction(queue, A, { kind: 'property', args: ['color', '#111111'] }, 0);
  enqueueTextAction(queue, A, { kind: 'fontStyle', args: ['bold'] }, 1);
  for (let i = 0; i < 20; i += 1) {
    assert.equal(enqueueTextAction(queue, A, { kind: 'property', args: ['color', `#0000${String(i).padStart(2, '0')}`],
      holdUntil: 2 + i + TEXT_LIVE_VALUE_QUIET_MS }, 2 + i), '');
  }
  enqueueTextAction(queue, A, { kind: 'fontStyle', args: ['bold'] }, 32);
  assert.deepEqual(queue.get(A.key).actions.map(a => [a.kind, ...a.args]),
    [['property', 'color', '#111111'], ['fontStyle', 'bold'], ['property', 'color', '#000019'], ['fontStyle', 'bold']]);
});

test('kind verlauf: U, red, B, blue (each value chosen and released) are four steps in click order', () => {
  const queue = new Map();
  enqueueTextAction(queue, A, { kind: 'decoration', args: ['underline'] }, 0);
  enqueueTextAction(queue, A, { kind: 'property', args: ['color', '#ff0000'], holdUntil: 10 + TEXT_LIVE_VALUE_QUIET_MS }, 10);
  assert.equal(releaseTextValue(queue, A.key, 'color'), true);
  enqueueTextAction(queue, A, { kind: 'fontStyle', args: ['bold'] }, 20);
  assert.equal(enqueueTextAction(queue, A, { kind: 'property', args: ['color', '#0000ff'], holdUntil: 30 + TEXT_LIVE_VALUE_QUIET_MS }, 30), '');
  assert.deepEqual(queue.get(A.key).actions.map(a => [a.kind, ...a.args]),
    [['decoration', 'underline'], ['property', 'color', '#ff0000'], ['fontStyle', 'bold'], ['property', 'color', '#0000ff']]);
  // Values without a picker gesture (a size typed or stepped) with a click between are one step each as well.
  enqueueTextAction(queue, B, { kind: 'property', args: ['size', 13] }, 40);
  enqueueTextAction(queue, B, { kind: 'fontStyle', args: ['bold'] }, 41);
  enqueueTextAction(queue, B, { kind: 'property', args: ['size', 14] }, 42);
  assert.deepEqual(queue.get(B.key).actions.map(a => a.args), [['size', 13], ['bold'], ['size', 14]]);
});

test('Reihe 3: a live value that replaces one of its gesture moves behind the clicks made since', () => {
  const queue = new Map();
  enqueueTextAction(queue, A, { kind: 'decoration', args: ['underline'] }, 0);
  enqueueTextAction(queue, A, { kind: 'property', args: ['color', '#ff0000'], holdUntil: 10 + TEXT_LIVE_VALUE_QUIET_MS }, 10);
  enqueueTextAction(queue, A, { kind: 'fontStyle', args: ['bold'] }, 20);
  assert.equal(enqueueTextAction(queue, A, { kind: 'property', args: ['color', '#0000ff'], holdUntil: 30 + TEXT_LIVE_VALUE_QUIET_MS }, 30), '');
  const actions = queue.get(A.key).actions;
  assert.deepEqual(actions.map(a => [a.kind, ...a.args]),
    [['decoration', 'underline'], ['fontStyle', 'bold'], ['property', 'color', '#0000ff']]);
  // It keeps the time of its first value (the wait limit is not stretched) and is no longer blocked as a head.
  assert.equal(actions[2].startedAt, 10);
  assert.equal(actions[2].blockedSince, null);
  assert.equal(actions.length, 3);
});

test('review U2c0 F1: a live value waits while the picker moves, its final value releases it at once', () => {
  const queue = new Map();
  const runners = now => new Map([[A.key, row(A, now)]]);
  enqueueTextAction(queue, A, { kind: 'property', args: ['color', '#000001'], holdUntil: 100 + TEXT_LIVE_VALUE_QUIET_MS }, 100);
  enqueueTextAction(queue, A, { kind: 'property', args: ['color', '#000002'], holdUntil: 200 + TEXT_LIVE_VALUE_QUIET_MS }, 200);
  assert.deepEqual(stepTextActions(queue, runners(300), 300), { run: [], drop: [] });
  // The change event releases it with the last live value (its own value is the controlled field's old one).
  assert.equal(releaseTextValue(queue, A.key, 'color'), true);
  assert.equal(releaseTextValue(queue, B.key, 'color'), false);
  const step = stepTextActions(queue, runners(330), 330);
  assert.deepEqual(step.run.map(each => each.action.args), [['color', '#000002']]);
  // Without a change event the quiet time ends the wait.
  enqueueTextAction(queue, A, { kind: 'property', args: ['color', '#000003'], holdUntil: 400 + TEXT_LIVE_VALUE_QUIET_MS }, 400);
  assert.deepEqual(stepTextActions(queue, runners(500), 500).run, []);
  assert.deepEqual(stepTextActions(queue, runners(800), 800).run.map(each => each.action.args), [['color', '#000003']]);
});

test('review U2c0 F5: a head that times out on a running change ends the whole row with one notice', () => {
  const queue = new Map();
  enqueueTextAction(queue, A, { kind: 'fontStyle', args: ['bold'] }, 0);
  enqueueTextAction(queue, A, { kind: 'decoration', args: ['underline', true] }, 1);
  enqueueTextAction(queue, A, { kind: 'property', args: ['size', 14] }, 2);
  const busy = now => new Map([[A.key, row(A, now, { blocked: { fontStyle: 'busy', decoration: 'busy', property: 'busy' } })]]);
  assert.deepEqual(stepTextActions(queue, busy(100), 100), { run: [], drop: [] });
  const step = stepTextActions(queue, busy(100 + TEXT_BUSY_WAIT_LIMIT_MS + 1), 100 + TEXT_BUSY_WAIT_LIMIT_MS + 1);
  assert.equal(step.drop.length, 3);
  assert.deepEqual(textActionNotices(step.drop), ['busy']);
  assert.equal(queue.size, 0);
  // Undo/Redo with several waiting: one notice.
  enqueueTextAction(queue, A, { kind: 'fontStyle', args: ['bold'] }, 0);
  enqueueTextAction(queue, B, { kind: 'fontStyle', args: ['bold'] }, 0);
  assert.deepEqual(textActionNotices(dropAllTextActions(queue, TEXT_ACTION_HINTS.history)), [TEXT_ACTION_HINTS.history]);
});

test('nachtrag N2: a step taken from the row counts as running before the render that shows it busy', () => {
  // Render R registered the row (token T) with nothing running; its effect takes the head and starts it. A click
  // handled before the next render still holds R's closure: not busy, the row empty, the token unchanged.
  const queue = new Map();
  const token = {};
  enqueueTextAction(queue, A, { kind: 'decoration', args: ['underline'] }, 0);
  const runner = { ...row(A, 100), token };
  const runners = new Map([[A.key, runner]]);
  const look = () => textActionMustQueue({ queue, key: A.key, runner: runners.get(A.key), token, viewed: true });
  assert.equal(look(), true, 'something waits: a click queues');
  const step = stepTextActions(queue, runners, 100);
  assert.deepEqual(step.run.map(each => each.action.kind), ['decoration']);
  assert.equal(textActionsWaiting(queue, A.key), false);
  assert.equal(look(), true, 'the started step runs: a click of the same render queues behind it');
  // The next render registers the row anew (with the change's busy state); a click of that render sees it.
  const next = {};
  runners.set(A.key, { ...row(A, 120), token: next });
  assert.equal(textActionMustQueue({ queue, key: A.key, runner: runners.get(A.key), token: next, viewed: true, busy: true }), true);
  assert.equal(textActionMustQueue({ queue, key: A.key, runner: runners.get(A.key), token: next, viewed: true }), false,
    'nothing runs or waits: a click goes straight through');
});

test('nachtrag N2: the normal case stays direct; a queued action running now does not queue itself', () => {
  const queue = new Map();
  const token = {};
  const runner = { ...row(A, 0), token };
  assert.equal(textActionMustQueue({ queue, key: A.key, runner, token, viewed: true }), false);
  assert.equal(textActionMustQueue({ queue, key: A.key, runner, token, viewed: false, busy: true }), false);
  assert.equal(textActionMustQueue({ queue, key: A.key, runner, token, viewed: true, busy: true, fromQueue: true }), false);
  assert.equal(textActionMustQueue({ queue, key: A.key, runner, token: {}, viewed: true }), true, 'a control of an earlier render');
});

test('nachtrag N1: a value set back right behind the waiting one replaces it (one edit of the field)', () => {
  const queue = new Map();
  enqueueTextAction(queue, A, { kind: 'decoration', args: ['underline'] }, 0);
  enqueueTextAction(queue, A, { kind: 'property', args: ['size', 13] }, 1);
  enqueueTextAction(queue, A, { kind: 'property', args: ['size', 12] }, 2);
  enqueueTextAction(queue, A, { kind: 'property', args: ['color', '#ff0000'] }, 3);
  enqueueTextAction(queue, A, { kind: 'property', args: ['color', '#000000'] }, 4);
  assert.deepEqual(queue.get(A.key).actions.map(a => [a.kind, ...a.args]),
    [['decoration', 'underline'], ['property', 'size', 12], ['property', 'color', '#000000']]);
});

test('nachtrag M1: a queued size is shown while it waits and runs, and gone once its change is over', () => {
  const records = new Map();
  queueTextValue(records, A.key, A.sourceId, 'size', 13, 12);
  assert.equal(shownTextValue(records, A.key, A.sourceId, 'size'), 13);
  assert.equal(shownTextValue(records, A.key, 'other', 'size'), undefined, 'never on another text');
  startTextValue(records, A.key, A.sourceId, 'size', 13, 100);
  settleTextValues(records, false, 120);
  assert.equal(shownTextValue(records, A.key, A.sourceId, 'size'), 13, 'started, not busy yet: still running');
  settleTextValues(records, true, 200);
  assert.equal(shownTextValue(records, A.key, A.sourceId, 'size'), 13);
  settleTextValues(records, false, 900);
  assert.equal(shownTextValue(records, A.key, A.sourceId, 'size'), undefined, 'done (or failed): the text\'s own value');
  assert.equal(records.size, 0);
  // A later change of the text (busy again) shows nothing remembered.
  settleTextValues(records, true, 1000);
  assert.equal(shownTextValue(records, A.key, A.sourceId, 'size'), undefined);
});

test('nachtrag M1: a run that never becomes busy ends after the grace; a dropped value at once', () => {
  const records = new Map();
  queueTextValue(records, A.key, A.sourceId, 'color', '#c00000', '#000000');
  startTextValue(records, A.key, A.sourceId, 'color', '#c00000', 0);
  settleTextValues(records, false, TEXT_VALUE_GRACE_MS - 1);
  assert.equal(shownTextValue(records, A.key, A.sourceId, 'color'), '#c00000');
  settleTextValues(records, false, TEXT_VALUE_GRACE_MS + 1);
  assert.equal(shownTextValue(records, A.key, A.sourceId, 'color'), undefined);
  queueTextValue(records, A.key, A.sourceId, 'color', '#c00000', '#000000');
  forgetTextValue(records, A.key, 'color', 'queued');
  assert.equal(shownTextValue(records, A.key, A.sourceId, 'color'), undefined);
});

test('nachtrag M1: a direct change is not shown (the field shows the text) but makes a value queued meanwhile unclean', () => {
  const records = new Map();
  startTextValue(records, A.key, A.sourceId, 'color', '#c00000', 0, { shown: '#000000', direct: true });
  assert.equal(shownTextValue(records, A.key, A.sourceId, 'color'), undefined);
  queueTextValue(records, A.key, A.sourceId, 'color', '#000000', '#000000');
  assert.equal(shownTextValue(records, A.key, A.sourceId, 'color'), '#000000');
  settleTextValues(records, true, 10);
  settleTextValues(records, false, 20);
  startTextValue(records, A.key, A.sourceId, 'color', '#000000', 30);
  assert.equal(textValueAlreadyThere(records, A.key, 'color', '#000000', '#000000'), false,
    'the red ran meanwhile: the black is committed, not skipped');
});

test('nachtrag M2: only a clean value set back to what the text had is skipped, and only if the text still has it', () => {
  const records = new Map();
  queueTextValue(records, A.key, A.sourceId, 'size', 13, 12);
  queueTextValue(records, A.key, A.sourceId, 'size', 12, 12);
  startTextValue(records, A.key, A.sourceId, 'size', 12, 0);
  assert.equal(textValueAlreadyThere(records, A.key, 'size', 12, 12), true);
  assert.equal(textValueAlreadyThere(records, A.key, 'size', 12, 13), false, 'the text has another size now: commit');
  // 13 runs, 12 is queued meanwhile: 12 is committed even if the view still says 12.
  const r2 = new Map();
  queueTextValue(r2, A.key, A.sourceId, 'size', 13, 12);
  startTextValue(r2, A.key, A.sourceId, 'size', 13, 0);
  queueTextValue(r2, A.key, A.sourceId, 'size', 12, 12);
  settleTextValues(r2, true, 10);
  settleTextValues(r2, false, 20);
  startTextValue(r2, A.key, A.sourceId, 'size', 12, 30);
  assert.equal(textValueAlreadyThere(r2, A.key, 'size', 12, 12), false);
});


test('fix farbzug: a slow drag in the colour picker (a value every 80 ms, nothing running) is one change, the last value', () => {
  const queue = new Map();
  const token = {};
  const runners = new Map([[A.key, { ...row(A, 0), token }]]);
  const runs = [];
  // A value of a picker that still moves queues also with nothing running or waiting (before: straight through, one
  // Undo step per value when the values came more than one change apart).
  assert.equal(textActionMustQueue({ queue, key: A.key, runner: runners.get(A.key), token, viewed: true, live: true }), true);
  for (let i = 0; i < 15; i += 1) {
    const now = 1000 + i * 80;
    runners.set(A.key, { ...row(A, now), token });
    assert.equal(textActionMustQueue({ queue, key: A.key, runner: runners.get(A.key), token, viewed: true, live: true }), true, `value ${i}`);
    enqueueTextAction(queue, A, { kind: 'property', args: ['color', `#0000${String(i).padStart(2, '0')}`],
      holdUntil: now + TEXT_LIVE_VALUE_QUIET_MS }, now);
    // The panel steps the row while something waits (every 200 ms, here at every value): nothing runs during the drag.
    runs.push(...stepTextActions(queue, runners, now + 40).run);
  }
  assert.deepEqual(runs, [], 'nothing runs while the picker moves');
  assert.equal(releaseTextValue(queue, A.key, 'color'), true, 'the change event releases the waiting value');
  const now = 1000 + 15 * 80;
  const step = stepTextActions(queue, new Map([[A.key, { ...row(A, now), token }]]), now);
  assert.deepEqual(step.run.map(each => each.action.args), [['color', '#000014']]);
  assert.equal(queue.size, 0);
  // A value that is not live (a size typed, a quick colour clicked) stays direct with nothing running.
  assert.equal(textActionMustQueue({ queue, key: A.key, runner: { ...row(A, now), token }, token, viewed: true }), false);
  // Not viewed (no row for the text yet) or run from the row: never queued, also when live.
  assert.equal(textActionMustQueue({ queue, key: A.key, runner: { ...row(A, now), token }, token, viewed: false, live: true }), false);
  assert.equal(textActionMustQueue({ queue, key: A.key, runner: { ...row(A, now), token }, token, viewed: true, live: true, fromQueue: true }), false);
});

test('fix farbzug: without a change event the quiet time ends a slow drag; a pause longer than it starts a second change', () => {
  const queue = new Map();
  const runners = now => new Map([[A.key, row(A, now)]]);
  const runs = [];
  const value = (i, now) => {
    enqueueTextAction(queue, A, { kind: 'property', args: ['color', `#0000${String(i).padStart(2, '0')}`],
      holdUntil: now + TEXT_LIVE_VALUE_QUIET_MS }, now);
    runs.push(...stepTextActions(queue, runners(now + 40), now + 40).run);
  };
  for (let i = 0; i < 5; i += 1) value(i, i * 80);
  // The picker rests: the row's next steps take the last value once the quiet time is over.
  runs.push(...stepTextActions(queue, runners(320 + TEXT_LIVE_VALUE_QUIET_MS - 1), 320 + TEXT_LIVE_VALUE_QUIET_MS - 1).run);
  assert.equal(runs.length, 0);
  runs.push(...stepTextActions(queue, runners(320 + TEXT_LIVE_VALUE_QUIET_MS), 320 + TEXT_LIVE_VALUE_QUIET_MS).run);
  assert.deepEqual(runs.map(each => each.action.args), [['color', '#000004']]);
  for (let i = 5; i < 8; i += 1) value(i, 2000 + i * 80);
  runs.push(...stepTextActions(queue, runners(3000), 3000).run);
  assert.deepEqual(runs.map(each => each.action.args), [['color', '#000004'], ['color', '#000007']]);
});

test('pendel: rows the last render did not show are forgotten; a shown row keeps its registration', () => {
  // Render R1 shows A and B; R2 shows only B. The effect of R2 forgets A (its entry held R1's closures).
  const queue = new Map();
  const r1 = {};
  const r2 = {};
  const tokenA = {};
  const runners = new Map([[A.key, { ...row(A, 0), token: tokenA, render: r1 }], [B.key, { ...row(B, 0), render: r1 }]]);
  const tokenB = {};
  runners.set(B.key, { ...row(B, 10), token: tokenB, render: r2 });
  pruneTextRunners(runners, queue, r2);
  assert.deepEqual([...runners.keys()], [B.key]);
  // The shown row: a click of its current render still goes straight through, one of an earlier render queues.
  assert.equal(textActionMustQueue({ queue, key: B.key, runner: runners.get(B.key), token: tokenB, viewed: true }), false);
  assert.equal(textActionMustQueue({ queue, key: B.key, runner: runners.get(B.key), token: {}, viewed: true }), true);
  // Pruning again from the same render changes nothing.
  pruneTextRunners(runners, queue, r2);
  assert.deepEqual([...runners.keys()], [B.key]);
});

test('pendel: a row with waiting actions keeps its registration until they end (the gone grace stays)', () => {
  const queue = new Map();
  const r1 = {};
  const r2 = {};
  enqueueTextAction(queue, A, { kind: 'decoration', args: ['underline'] }, 0);
  const runners = new Map([[A.key, { ...row(A, 100), token: {}, render: r1 }]]);
  pruneTextRunners(runners, queue, r2);
  assert.equal(runners.has(A.key), true, 'its action still waits');
  // Within TEXT_ROW_GONE_MS the row is not gone yet: the action waits on (runs once the row is back).
  const step = stepTextActions(queue, runners, 100 + 500);
  assert.deepEqual([step.run.map(each => each.action.kind), step.drop], [['decoration'], []]);
  // Its step started and left the queue: the next render that does not show it forgets it.
  pruneTextRunners(runners, queue, r2);
  assert.equal(runners.has(A.key), false);
});

// style-queue-failed-step-lives-on: the value shown for a step ends with that step. A step refused before it reached
// the commit queue never became busy; its value stayed in the field until a later render and a step up counted from it.
test('a step refused at once ends its shown value at once; a pending step when it settles; a newer step keeps its own', async () => {
  const records = new Map();
  queueTextValue(records, A.key, A.sourceId, 'size', 19, 18);
  startTextValue(records, A.key, A.sourceId, 'size', 19, 100, { shown: 18 });
  assert.equal(shownTextValue(records, A.key, A.sourceId, 'size'), 19);
  let ended = 0;
  endTextValueWithStep(records, A.key, 'size', false, () => { ended += 1; });
  assert.equal(shownTextValue(records, A.key, A.sourceId, 'size'), undefined, 'refused: the field shows the text again');
  assert.equal(ended, 1);

  // A step that went into the commit queue ends when it settles, also when it is rejected there.
  startTextValue(records, A.key, A.sourceId, 'size', 20, 200, { shown: 18 });
  let reject;
  const pending = new Promise((_, no) => { reject = no; });
  endTextValueWithStep(records, A.key, 'size', pending, () => { ended += 1; });
  assert.equal(shownTextValue(records, A.key, A.sourceId, 'size'), 20, 'still running');
  reject(new Error('refused by the kernel'));
  await pending.catch(() => {});
  await Promise.resolve();
  assert.equal(shownTextValue(records, A.key, A.sourceId, 'size'), undefined);
  assert.equal(ended, 2);

  // An earlier step that settles late does not end the slot of the step that started after it.
  startTextValue(records, A.key, A.sourceId, 'color', '#ff0000', 300, { shown: '#000000' });
  let resolveFirst;
  const first = new Promise(yes => { resolveFirst = yes; });
  endTextValueWithStep(records, A.key, 'color', first);
  startTextValue(records, A.key, A.sourceId, 'color', '#00ff00', 400, { shown: '#000000' });
  resolveFirst(true);
  await first;
  await Promise.resolve();
  assert.equal(shownTextValue(records, A.key, A.sourceId, 'color'), '#00ff00');
});

test('quick-size-clicks: an older size step running keeps the newer one shown; the next "+" counts from the newest', () => {
  const records = new Map();
  const queue = new Map();
  // 18, Bold, 19 wait in the row (a size after another click is a step of its own); the field shows 19.
  enqueueTextAction(queue, A, { kind: 'property', args: ['size', 18] }, 0);
  queueTextValue(records, A.key, A.sourceId, 'size', 18, 17);
  enqueueTextAction(queue, A, { kind: 'fontStyle', args: ['bold'] }, 10);
  enqueueTextAction(queue, A, { kind: 'property', args: ['size', 19] }, 20);
  queueTextValue(records, A.key, A.sourceId, 'size', 19, 17);
  assert.equal(shownTextValue(records, A.key, A.sourceId, 'size'), 19);
  // 18 runs: 19 still waits behind it, so the field stays on 19 (before: it fell back to 18 and "+" gave 19 again).
  queue.get(A.key).actions.shift();
  startTextValue(records, A.key, A.sourceId, 'size', 18, 100, { shown: 17, newerWaits: true });
  assert.equal(shownTextValue(records, A.key, A.sourceId, 'size'), 19);
  endTextValueWithStep(records, A.key, 'size', undefined);
  assert.equal(shownTextValue(records, A.key, A.sourceId, 'size'), 19, 'the older step over: the newer still shows');
  // 19 runs as the last one: shown until its change is over, then the text's own value.
  startTextValue(records, A.key, A.sourceId, 'size', 19, 200, { shown: 18 });
  assert.equal(shownTextValue(records, A.key, A.sourceId, 'size'), 19);
  assert.equal(textValueAlreadyThere(records, A.key, 'size', 19, 19), false, 'waited behind a change: never skipped');
  endTextValueWithStep(records, A.key, 'size', undefined);
  assert.equal(shownTextValue(records, A.key, A.sourceId, 'size'), undefined);
});

test('quick-size-clicks: 39 quick style clicks on one text all queue (none refused)', () => {
  const queue = new Map();
  let refused = 0;
  for (let round = 0; round < 13; round += 1) {
    for (const action of [{ kind: 'fontStyle', args: ['bold'] }, { kind: 'fontStyle', args: ['italic'] }, { kind: 'property', args: ['size', 15 + round] }]) {
      if (enqueueTextAction(queue, A, action, round)) refused += 1;
    }
  }
  assert.equal(refused, 0);
  assert.equal(queue.get(A.key).actions.length, 39);
  assert.ok(TEXT_ACTION_QUEUE_MAX >= 39);
});

test('a style of marked characters waits for the editor to close, then the steps run one after the other', () => {
  const queue = new Map();
  const word = { start: 0, end: 5, text: 'Liste rot' };
  enqueueTextAction(queue, A, { kind: 'range', args: [word, { kind: 'bold' }], wait: true }, 0);
  enqueueTextAction(queue, A, { kind: 'range', args: [word, { kind: 'italic' }], wait: true }, 1);
  const runners = now => new Map([[A.key, row(A, now)]]);
  assert.deepEqual(stepTextActions(queue, runners(10), 10).run, [], 'the editor is still open');
  releaseRangeActions(queue, A.key);
  assert.deepEqual(stepTextActions(queue, runners(20), 20).run.map(each => each.action.args[1].kind), ['bold']);
  const busy = new Map([[A.key, row(A, 30, { blocked: { range: 'busy' } })]]);
  assert.deepEqual(stepTextActions(queue, busy, 30).run, [], 'Italic waits while Bold commits');
  assert.deepEqual(stepTextActions(queue, runners(40), 40).run.map(each => each.action.args[1].kind), ['italic']);
  assert.equal(queue.size, 0);
});

test('a size of marked characters replaces only the waiting size of the same characters', () => {
  const queue = new Map();
  const size = (start, end, value) => ({ kind: 'range', args: [{ start, end }, { kind: 'property', name: 'size', value }] });
  enqueueTextAction(queue, A, size(0, 5, 11), 0);
  enqueueTextAction(queue, A, size(0, 5, 12), 1);
  enqueueTextAction(queue, A, size(6, 9, 20), 2);
  enqueueTextAction(queue, A, { kind: 'property', args: ['size', 30] }, 3);
  assert.deepEqual(queue.get(A.key).actions.map(each => each.args[1].value ?? each.args[1]), [12, 20, 30]);
  const records = new Map();
  const name = rangeValueName({ start: 0, end: 5 }, 'size');
  queueTextValue(records, A.key, A.sourceId, name, 12, 10);
  assert.equal(shownTextValue(records, A.key, A.sourceId, name), 12);
  assert.equal(shownTextValue(records, A.key, A.sourceId, 'size'), undefined, 'the whole text does not show it');
  startTextValue(records, A.key, A.sourceId, name, 12, 0);
  settleTextValues(records, true, 10);
  settleTextValues(records, false, 20);
  assert.equal(records.size, 0, 'the value ends with its step');
});

test('a style key that comes before its row is drawn waits for the row, and says so when the row does not come', () => {
  const queue = new Map();
  const range = [{ start: 0, end: 2, text: 'da' }, { kind: 'italic' }];
  assert.equal(enqueueTextAction(queue, A, { kind: 'range', args: range, wait: true }, 1_000), '');
  assert.deepEqual(stepTextActions(queue, new Map(), 1_200), { run: [], drop: [] });
  // The row is drawn, the on-page editor is still closing.
  assert.deepEqual(stepTextActions(queue, new Map([[A.key, row(A, 1_400)]]), 1_400), { run: [], drop: [] });
  releaseRangeActions(queue, A.key);
  assert.deepEqual(stepTextActions(queue, new Map([[A.key, row(A, 1_600)]]), 1_600).run.map(each => each.action.args), [range]);
  enqueueTextAction(queue, A, { kind: 'range', args: range, wait: true }, 5_000);
  const { run, drop } = stepTextActions(queue, new Map(), 5_000 + TEXT_ROW_GONE_MS + 1);
  assert.deepEqual([run, drop.map(each => each.hint), queue.size], [[], [TEXT_ACTION_HINTS.gone], 0]);
});

test('an Undo drops the steps given before it; one given after it, while it still runs, stays', () => {
  const queue = new Map();
  enqueueTextAction(queue, A, { kind: 'fontStyle', args: ['bold'] }, 100);
  enqueueTextAction(queue, A, { kind: 'fontStyle', args: ['italic'] }, 300);
  enqueueTextAction(queue, B, { kind: 'fontStyle', args: ['bold'] }, 150);
  const drop = dropAllTextActions(queue, TEXT_ACTION_HINTS.history, { until: 200 });
  assert.deepEqual(drop.map(each => [each.key, each.action.args[0]]), [[A.key, 'bold'], [B.key, 'bold']]);
  assert.deepEqual([...queue].map(([key, entry]) => [key, entry.actions.map(each => each.args[0])]), [[A.key, ['italic']]]);
});

test('the same layer and source IDs in a different document or page cannot take a waiting style', () => {
  const owner = { ...A, documentId: 'original', pageId: 'first' };
  const underline = { kind: 'decoration', args: ['underline', true] };
  for (const other of [{ ...owner, documentId: 'copy' }, { ...owner, pageId: 'second' }]) {
    const queue = new Map();
    assert.equal(enqueueTextAction(queue, owner, underline, 0), '');
    assert.equal(enqueueTextAction(queue, other, underline, 1), TEXT_ACTION_HINTS.second);
    const step = stepTextActions(queue, new Map([[owner.key, row(other, 100, other)]]), 100);
    assert.deepEqual(step.run, []);
    assert.equal(step.drop[0]?.hint, TEXT_ACTION_HINTS.gone);
    assert.equal(enqueueTextAction(queue, other, underline, 101), '');
    assert.equal(stepTextActions(queue, new Map([[other.key, row(other, 110, other)]]), 110).run.length, 1);
  }
});
