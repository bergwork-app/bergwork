// Ctrl+A on a dense map (ctrl-a-dense-map-over-a-minute): every mounted object listens for the editor's cancel
// events. One window listener per object made mounting 16 000 objects cost 7.9 s in addEventListener alone (the
// browser compares each new listener with all of its type). They now share one window listener per event type.
import assert from 'node:assert/strict';
import test from 'node:test';
import { addSharedWindowHandler } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/pdf-drag-session.js';

function fakeWindow() {
  const target = new EventTarget();
  const counts = new Map();
  const add = target.addEventListener.bind(target);
  const remove = target.removeEventListener.bind(target);
  target.addEventListener = (type, listener) => { counts.set(type, (counts.get(type) || 0) + 1); add(type, listener); };
  target.removeEventListener = (type, listener) => { counts.set(type, (counts.get(type) || 0) - 1); remove(type, listener); };
  return { target, counts };
}

test('many handlers share one window listener per event type, in the order they were added', () => {
  const { target, counts } = fakeWindow();
  const previous = globalThis.window;
  globalThis.window = target;
  try {
    const calls = [];
    const removers = Array.from({ length: 5_000 }, (_, index) => addSharedWindowHandler('t-a', event => calls.push([index, event.type])));
    const other = addSharedWindowHandler('t-b', () => calls.push(['b']));
    assert.equal(counts.get('t-a'), 1);
    assert.equal(counts.get('t-b'), 1);
    target.dispatchEvent(new Event('t-a'));
    assert.equal(calls.length, 5_000);
    assert.deepEqual(calls.slice(0, 3), [[0, 't-a'], [1, 't-a'], [2, 't-a']]);
    assert.deepEqual(calls.at(-1), [4_999, 't-a']);
    calls.length = 0;
    removers.slice(1).forEach(remove => remove());
    target.dispatchEvent(new Event('t-a'));
    assert.deepEqual(calls, [[0, 't-a']]);
    removers[0]();
    removers[0]();
    assert.equal(counts.get('t-a'), 0, 'the last handler takes the window listener with it');
    other();
    assert.equal(counts.get('t-b'), 0);
    // A new handler after that installs the listener again.
    const again = addSharedWindowHandler('t-a', () => calls.push(['again']));
    assert.equal(counts.get('t-a'), 1);
    again();
  } finally {
    globalThis.window = previous;
  }
});

test('during a dispatch, as with addEventListener: added handlers wait, removed ones are skipped, a throw stops none', () => {
  const { target } = fakeWindow();
  const previous = globalThis.window;
  const previousReport = globalThis.reportError;
  const reported = [];
  globalThis.window = target;
  globalThis.reportError = error => reported.push(error.message);
  try {
    const calls = [];
    let removeThird = null;
    const first = addSharedWindowHandler('t', () => {
      calls.push('first');
      removeThird();
      addSharedWindowHandler('t', () => calls.push('late'));
    });
    const second = addSharedWindowHandler('t', () => { calls.push('second'); throw new Error('boom'); });
    removeThird = addSharedWindowHandler('t', () => calls.push('third'));
    const fourth = addSharedWindowHandler('t', () => calls.push('fourth'));
    target.dispatchEvent(new Event('t'));
    assert.deepEqual(calls, ['first', 'second', 'fourth']);
    assert.deepEqual(reported, ['boom']);
    calls.length = 0;
    first(); second(); fourth();
    target.dispatchEvent(new Event('t'));
    assert.deepEqual(calls, ['late']);
  } finally {
    globalThis.window = previous;
    globalThis.reportError = previousReport;
  }
});
