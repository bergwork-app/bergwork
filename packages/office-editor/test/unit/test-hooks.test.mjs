import assert from 'node:assert/strict';
import test from 'node:test';
import { installTestHooks } from '../../src/shell/test-hooks.js';

test('the test hooks expose inspect, save (base64) and commands for the e2e specs', async () => {
  globalThis.window = { };
  globalThis.btoa = globalThis.btoa ?? ((text) => Buffer.from(text, 'binary').toString('base64'));
  const calls = [];
  const client = {
    dirty: false, recoveries: 0, timings: [],
    run: async (id, params) => { calls.push([id, params]); return { id }; },
    save: async (name) => { calls.push(['save', name]); return new Uint8Array([80, 75, 3, 4]); },
    commands: async () => [{ id: 'format.bold', label: 'Bold' }],
    info: async () => ({}), caret: async () => ({}),
  };
  const remove = installTestHooks({ app: 'word', client, controllerRef: { current: null } });
  const hooks = window.__fernworkOffice;
  assert.deepEqual(await hooks.inspect(), { id: 'document.inspect' });
  assert.equal(await hooks.save('x.docx'), Buffer.from([80, 75, 3, 4]).toString('base64'));
  assert.deepEqual(await hooks.commands(), [{ id: 'format.bold', label: 'Bold' }]);
  assert.deepEqual(calls, [['document.inspect', {}], ['save', 'x.docx']]);
  remove();
  assert.equal(window.__fernworkOffice, undefined);
});
