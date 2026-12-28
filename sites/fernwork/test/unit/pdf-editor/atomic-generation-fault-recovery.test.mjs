import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { AtomicGenerationController } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/atomic-generation-controller.js';

const shell = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8')
  .replace(/\r\n/gu, '\n') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/interaction/atomic-drag-gesture.js', import.meta.url), 'utf8').replace(/^export /gmu, '');
const start = shell.indexOf('function atomicGenerationFault(');
const settleStart = shell.indexOf('function settleAtomicCommitRevision(', start);
const end = shell.indexOf('\n}\n', settleStart);
assert.ok(start >= 0 && end > start);

test('a terminal atomic fault preserves mounted-page participation for the next revision', () => {
  const repaints = [];
  const settleAtomicCommitRevision = new Function('notifyAtomicPageRepaint', 'window', 'console',
    `${shell.slice(start, end + 2)}\nreturn settleAtomicCommitRevision;`)(
    (_runtime, pages) => repaints.push(...pages), {}, { error() {} },
  );
  const gate = new AtomicGenerationController();
  gate.setPageParticipating('page-a', true);
  assert.equal(gate.generationShown({ pageId: 'page-a', revision: 0, coverageKey: 'r0' }), true);
  gate.commitPending({ id: 'same', pages: ['page-a'], targetIds: ['image:one'], kind: 'move' });
  assert.equal(gate.commitSettled({ id: 'same', revision: 1, pages: ['page-a'],
    targetIds: ['image:one'], kind: 'move' }), true);
  // Reusing this ID with different native effects is a real conflict. The
  // second pending record must not survive the terminal fallback.
  gate.commitPending({ id: 'same', pages: ['page-a'], targetIds: ['image:two'], kind: 'move' });
  gate.registerHold({ id: 'faulted', pages: ['page-a'], baseRevision: 0,
    targetId: 'image:one', kind: 'move' });
  const terminal = [];
  const runtime = {
    engine: { revision: 2 }, atomicGeneration: gate,
    releaseHandoff: { terminal: (pageId, reason) => terminal.push([pageId, reason]) },
    atomicShownCoverageKeys: new Map([['page-a', 'r0']]),
    atomicPageParticipation: new Map([['page-a', true]]),
  };
  settleAtomicCommitRevision(runtime, { committedRevision: 2, dirtyPages: ['page-a'] },
    { id: 'same', pages: ['page-a'], targetIds: ['image:two'], kind: 'move' });
  assert.deepEqual(terminal, [['page-a', 'commit-identity-conflict']]);
  assert.deepEqual(repaints, ['page-a']);
  assert.equal(runtime.atomicFaults?.[0]?.code, 'commit-identity-conflict');
  assert.equal(gate.hasBarrier('page-a'), false);
  assert.equal(runtime.atomicShownCoverageKeys.has('page-a'), false);

  // A stationary page has no new intersection callback. Its next native
  // generation must still join the visible atomic switch.
  assert.equal(gate.generationShown({ pageId: 'page-a', revision: 2, coverageKey: 'r2' }), true);
  gate.registerHold({ id: 'next', pages: ['page-a'], baseRevision: 2,
    targetId: 'image:one', kind: 'move' });
  assert.equal(gate.updateHoldRevision('next', 3), true);
  gate.generationPrepared({ pageId: 'page-a', revision: 3, coverageKey: 'r3' });
  assert.deepEqual(gate.planSwitches(), [{
    pages: [{ pageId: 'page-a', revision: 3, coverageKey: 'r3' }],
    dismissHoldIds: ['next'],
  }]);
});
