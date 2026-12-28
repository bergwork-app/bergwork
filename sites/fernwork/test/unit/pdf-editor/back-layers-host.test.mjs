// The Back key in an app that hands it to the editor (phone-back-key-rest): one layer per press, the question about
// unsaved changes, then the app closes. No press may close it with something open.
import assert from 'node:assert/strict';
import test from 'node:test';

import { installBackGuard } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/back-layers.js';
import { closeTopLayer, isTopLayer, pushLayer } from '../../../../../packages/pdf-editor/src/pdf-editor/ui/open-layers.js';

function app() {
  const state = { press: null, left: 0 };
  return Object.assign(state, {
    onPress(handler) { state.press = handler; return () => { state.press = null; }; },
    leave() { state.left += 1; },
  });
}

test('every press closes one layer; with nothing open the app may close', () => {
  const host = app();
  const open = ['tool', 'panel'];
  const guard = installBackGuard({ host, active: () => true, closeTop: () => Boolean(open.pop()), leaving: () => { guard.leave(); return false; } });
  assert.equal(host.press(), true);
  assert.deepEqual(open, ['tool']);
  assert.equal(host.press(), true);
  assert.equal(host.press(), false);
  assert.equal(host.left, 0, 'the answer closes the app, not a second call');
  guard.dispose();
  assert.equal(host.press, null);
});

test('unsaved changes: the press asks and stays, the answer closes the app', () => {
  const host = app();
  const guard = installBackGuard({ host, active: () => true, closeTop: () => false, leaving: () => true });
  assert.equal(host.press(), true);
  guard.leave();
  assert.equal(host.left, 1);
});

test('without a document Back closes the app at once', () => {
  const host = app();
  installBackGuard({ host, active: () => false, closeTop: () => assert.fail(), leaving: () => assert.fail() });
  assert.equal(host.press(), false);
});

test('the innermost open layer goes first', () => {
  const closed = [];
  const layer = name => { const entry = { close: () => { closed.push(name); remove(); } }; const remove = pushLayer(entry); return entry; };
  const outer = layer('panel');
  layer('menu in the panel');
  assert.equal(isTopLayer(outer), false);
  assert.equal(closeTopLayer(), true);
  assert.equal(isTopLayer(outer), true);
  assert.equal(closeTopLayer(), true);
  assert.equal(closeTopLayer(), false);
  assert.deepEqual(closed, ['menu in the panel', 'panel']);
});
