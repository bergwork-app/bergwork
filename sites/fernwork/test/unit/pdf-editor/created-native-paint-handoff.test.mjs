import assert from 'node:assert/strict';
import test from 'node:test';
import { CreatedNativePaintHandoff } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/created-native-paint-handoff.js';

test('created text stays in DOM until its bound native generation is shown', () => {
  const handoff = new CreatedNativePaintHandoff();
  const runtime = {};
  handoff.reset(runtime, 'page-a');
  handoff.show(0);
  assert.equal(handoff.observe('created-text', 'stable-1', 1), false);
  assert.equal(handoff.show(0), false);
  assert.equal(handoff.observe('created-text', 'stable-1', 1), false);
  assert.equal(handoff.show(1), true);
  assert.equal(handoff.observe('created-text', 'stable-1', 1), true);
  assert.equal(handoff.show(2), false, 'unrelated revisions do not change paint ownership');
  assert.equal(handoff.observe('created-text', 'stable-1', 2), true,
    'an unchanged binding never makes DOM ink reappear');
});

test('new binding, removal, and reopened runtime reset the paint handoff', () => {
  const handoff = new CreatedNativePaintHandoff();
  const firstRuntime = {};
  handoff.reset(firstRuntime, 'page-a');
  handoff.show(2);
  assert.equal(handoff.observe('created-text', 'stable-1', 1), true);
  assert.equal(handoff.observe('created-text', 'stable-2', 3), false,
    'replacement native object waits for its own generation');
  handoff.prune(new Set());
  assert.equal(handoff.observe('created-text', 'stable-2', 3), false,
    'a deleted and restored annotation has a new handoff');
  handoff.reset({}, 'page-a');
  assert.equal(handoff.observe('created-text', 'stable-2', 0), false,
    'a reopened session cannot inherit the previous runtime paint latch');
  assert.equal(handoff.show(0), true);
});
