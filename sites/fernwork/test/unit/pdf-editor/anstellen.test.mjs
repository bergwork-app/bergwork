// A suite queues itself where there is a queue (test/support/anstellen.mjs).
import assert from 'node:assert/strict';
import test from 'node:test';

import { freeThreads, heavyPath, insideHeavy } from '../../support/anstellen.mjs';

test('the queue is found on the PATH or in the home folder, else there is none', () => {
  const env = { PATH: '/usr/bin:/opt/x', HOME: '/home/a' };
  assert.equal(heavyPath(env, file => file === '/opt/x/heavy'), '/opt/x/heavy');
  assert.equal(heavyPath(env, file => file === '/home/a/.agents/bin/heavy'), '/home/a/.agents/bin/heavy');
  assert.equal(heavyPath(env, () => false), null);
});

test('a run inside heavy knows it, however deep; a command that only mentions it does not count', () => {
  const tree = {
    9: { parent: 8, args: ['npm', 'run', 'x'] },
    8: { parent: 7, args: ['/bin/sh', '.githooks/pre-push'] },
    7: { parent: 1, args: ['/bin/bash', '/home/a/.agents/bin/heavy', '--label', 'x', '--', 'git', 'push'] },
    5: { parent: 4, args: ['node', 'x.mjs', 'heavy'] },
    4: { parent: 1, args: ['bash', '-c', 'heavy --status'] },
  };
  assert.equal(insideHeavy(9, pid => tree[pid]), true);
  assert.equal(insideHeavy(5, pid => tree[pid]), false);
  assert.equal(insideHeavy(3, () => null), false);
});

test('only free threads, at least a quarter', () => {
  assert.equal(freeThreads(8, 0), 8);
  assert.equal(freeThreads(8, 3.5), 4);
  assert.equal(freeThreads(8, 52), 2);
  assert.equal(freeThreads(4, 52), 1);
  assert.equal(freeThreads(1, 9), 1);
});
