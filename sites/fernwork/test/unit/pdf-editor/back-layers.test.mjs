// The Back key's contract (packages/pdf-editor/src/pdf-editor/interaction/back-layers.js, mobile concept group D):
// the guard entry is pushed only from a press or a key, one Back closes one layer, Back with nothing open asks
// `leaving()`, and leave() goes back past the page only when the tab has an earlier entry.
import assert from 'node:assert/strict';
import test from 'node:test';
import { installBackGuard } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/back-layers.js';

function fakeWindow(entries = 2) {
  const listeners = new Map();
  const stack = Array.from({ length: entries }, () => null);
  let index = stack.length - 1;
  const win = {
    history: {
      get length() { return stack.length; },
      get state() { return stack[index]; },
      pushState(state) { stack.splice(index + 1); stack.push(state); index += 1; },
      replaceState(state) { stack[index] = state; },
      back() { win.history.go(-1); },
      go(delta) { const next = Math.max(0, Math.min(stack.length - 1, index + delta)); if (next !== index) { index = next; win.fire('popstate', { state: stack[index] }); } },
    },
    addEventListener(type, fn) { listeners.set(type, [...(listeners.get(type) || []), fn]); },
    removeEventListener(type, fn) { listeners.set(type, (listeners.get(type) || []).filter(item => item !== fn)); },
    // Another tool of the page: a new entry without a state, and popstate for it.
    toHash() { win.history.pushState(null); win.fire('popstate', { state: null }); },
    fire(type, event = {}) { for (const fn of listeners.get(type) || []) fn(event); },
    get index() { return index; },
  };
  return win;
}

test('the guard is pushed by a press, and one Back closes one layer before anything else', () => {
  const win = fakeWindow();
  const open = ['menu', 'selection'];
  const closed = [];
  let left = 0;
  const guard = installBackGuard({ win, active: () => true,
    closeTop: () => { const top = open.pop(); if (top) closed.push(top); return Boolean(top); },
    leaving: () => { left += 1; return false; } });
  assert.equal(win.history.length, 2, 'nothing is pushed without a gesture');
  win.fire('pointerdown');
  assert.equal(win.history.length, 3);
  win.fire('pointerdown');
  assert.equal(win.history.length, 3, 'one guard at a time');
  win.history.back();
  assert.deepEqual(closed, ['selection']);
  win.fire('pointerdown');
  win.history.back();
  assert.deepEqual(closed, ['selection', 'menu']);
  win.fire('pointerdown');
  win.history.back();
  assert.equal(left, 1, 'Back with nothing open asks leaving()');
  guard.dispose();
});

test('Back without a document pushes no guard; leave() goes back only past an earlier entry', () => {
  const win = fakeWindow(1);
  let active = false;
  const guard = installBackGuard({ win, active: () => active, closeTop: () => false, leaving: () => true });
  win.fire('keydown');
  assert.equal(win.history.length, 1, 'no document: no guard');
  active = true;
  win.fire('keydown');
  assert.equal(win.history.length, 2);
  win.history.back();
  assert.equal(win.index, 0);
  guard.leave();
  assert.equal(win.index, 0, 'no entry before the page: the next Back leaves instead');
  guard.dispose();
});

test('leave() after the answer\'s own press pushed the guard again goes back past both', () => {
  const win = fakeWindow(2);
  const guard = installBackGuard({ win, active: () => true, closeTop: () => false, leaving: () => true });
  win.fire('pointerdown');
  win.history.back();
  assert.equal(win.index, 1);
  win.fire('pointerdown'); // the tap on "Don't save"
  assert.equal(win.index, 2);
  guard.leave();
  assert.equal(win.index, 0, 'before the editor\'s page');
  guard.dispose();
});

test('another tool of the page (a new hash) is not Back; Back afterwards asks once and leave() goes past all tools', () => {
  const win = fakeWindow(2);
  let asked = 0;
  const guard = installBackGuard({ win, active: () => true, closeTop: () => false, leaving: () => { asked += 1; return true; } });
  win.fire('pointerdown');
  win.toHash();
  win.fire('pointerdown');
  win.toHash();
  assert.equal(asked, 0, 'choosing a tool asks nothing');
  win.fire('pointerdown');
  win.history.back();
  assert.equal(asked, 1, 'Back asks');
  win.fire('pointerdown'); // the tap on "Don't save"
  guard.leave();
  assert.equal(win.index, 0, 'before the editor\'s page, not on a tool chosen earlier');
  guard.dispose();
});

test('a tool chosen before a document is open, and a reload on the guard, keep the count', () => {
  const win = fakeWindow(2);
  let active = false;
  const make = () => installBackGuard({ win, active: () => active, closeTop: () => false, leaving: () => true });
  let guard = make();
  win.toHash();
  active = true;
  win.fire('pointerdown');
  guard.dispose();
  guard = make(); // the page was loaded again; the entries keep their state
  guard.leave();
  assert.equal(win.index, 0);
  guard.dispose();
});
