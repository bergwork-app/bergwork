import test from 'node:test';
import assert from 'node:assert/strict';
import { createSaveAgain } from '../../../../../packages/pdf-editor/src/pdf-editor/persistence/save-again.js';

function host(state) {
  const first = Promise.withResolvers(), saves = [];
  const again = createSaveAgain({ running: () => first.promise, left: async () => state.left,
    save: async options => { saves.push(options); return { saved: true, second: true }; } });
  return { first, saves, again };
}

for (const [left, saves] of [['changed', 1], ['same', 0], ['gone', 0]]) test(`pressed three times while a save runs, afterwards ${left}: ${saves} more`, async () => {
  const app = host({ left }), done = [app.again('a'), app.again('a'), app.again('a')];
  assert.deepEqual(app.saves, []);
  app.first.resolve({ saved: true });
  const results = await Promise.all(done);
  assert.equal(app.saves.length, saves);
  assert.ok(results.every(result => result.saved && Boolean(result.second) === Boolean(saves)));
});

test('Save as asks for its place also without a change, a save that failed or was cancelled brings nothing after it', async () => {
  const app = host({ left: 'same' }), done = [app.again('a'), app.again('a', { chooseTarget: true })];
  app.first.resolve({ saved: true });
  await Promise.all(done);
  assert.deepEqual(app.saves, [{ chooseTarget: true }]);
  const cancelled = host({ left: 'changed' }), result = cancelled.again('a');
  cancelled.first.resolve({ saved: false, cancelled: true });
  assert.equal((await result).cancelled, true);
  assert.deepEqual(cancelled.saves, []);
});

test('after it is through, the next one can wait again, also after an error', async () => {
  let run = 0;
  const again = createSaveAgain({ running: async () => { run += 1; if (run === 1) throw new Error('disk'); return { saved: true }; },
    left: async () => 'same', save: async () => assert.fail('nothing to save') });
  await assert.rejects(again('a'), /disk/u);
  assert.equal((await again('a')).saved, true);
  assert.equal(run, 2);
});
