import test from 'node:test';
import assert from 'node:assert/strict';
import { roomToSave, roomToWork, inGigabytes } from '../../web/src/memory.js';

test('large PDFs warn only on a real shortage and let the user recheck, cancel or continue', async () => {
  const size = 100_000_000;
  const free = [900_000_000, 1_100_000_000];
  const questions = [];
  assert.equal(await roomToSave(size, () => free.shift(), short => { questions.push(short); return 'again'; }), true);
  assert.deepEqual(questions, [{ needed: 1_100_000_000, free: 900_000_000 }]);
  assert.equal(await roomToSave(size, () => 1e9, () => 'cancel'), false);
  assert.equal(await roomToSave(size, () => 1e9, () => 'anyway'), true);
  assert.deepEqual(inGigabytes(await roomToWork(size, () => 2_014_000_000), 'de-DE'), { needed: '2,5', free: '2,0' });
  assert.equal(await roomToWork(size, () => 2_500_000_000), null);
});

test('unknown memory, small files and view-only files do not cause false warnings', async () => {
  for (const available of [() => null, () => -1, () => NaN, () => Promise.reject(new Error('unsupported'))]) {
    assert.equal(await roomToWork(110_000_000, available), null);
    assert.equal(await roomToSave(110_000_000, available, assert.fail), true);
  }
  for (const size of [0, 40_000_000, 442_000_000]) {
    let calls = 0;
    const available = () => { calls += 1; return 0; };
    assert.equal(await roomToWork(size, available), null);
    assert.equal(await roomToSave(size, available, assert.fail), true);
    assert.equal(calls, 0);
  }
});
