import assert from 'node:assert/strict';
import test from 'node:test';

import { DocumentSaveCoordinator } from '../../../../../packages/pdf-editor/src/pdf-editor/persistence/document-save-coordinator.js';

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

test('coalesces one document save kind and permits the next save after settlement', async () => {
  const changes = [];
  const coordinator = new DocumentSaveCoordinator({
    onChange: keys => changes.push([...keys]),
  });
  const first = deferred();
  let invocations = 0;

  const pending = coordinator.run('doc-a', 'pdf', () => {
    invocations += 1;
    return first.promise;
  });
  const coalesced = coordinator.run('doc-a', 'pdf', () => {
    invocations += 1;
    return Promise.resolve('wrong');
  });

  assert.equal(invocations, 1);
  assert.equal(coalesced, pending);
  assert.equal(coordinator.isPending('doc-a', 'pdf'), true);
  first.resolve('saved-v1');
  assert.equal(await coalesced, 'saved-v1');
  await coordinator.waitForDocument('doc-a');
  assert.equal(coordinator.isPending('doc-a'), false);

  assert.equal(await coordinator.run('doc-a', 'pdf', () => {
    invocations += 1;
    return 'saved-v2';
  }), 'saved-v2');
  assert.equal(invocations, 2);
  assert.deepEqual(changes, [['doc-a:pdf'], [], ['doc-a:pdf'], []]);
});

test('keeps unlike save kinds independent and waits only for the requested document', async () => {
  const coordinator = new DocumentSaveCoordinator();
  const pdf = deferred();
  const project = deferred();
  const other = deferred();
  coordinator.run('doc-a', 'pdf', () => pdf.promise);
  coordinator.run('doc-a', 'project', () => project.promise);
  coordinator.run('doc-b', 'pdf', () => other.promise);

  let docASettled = false;
  const wait = coordinator.waitForDocument('doc-a').then(() => { docASettled = true; });
  pdf.resolve();
  await Promise.resolve();
  assert.equal(docASettled, false);
  project.reject(new Error('write failed'));
  await wait;
  assert.equal(docASettled, true);
  assert.equal(coordinator.isPending('doc-b'), true);
  other.resolve();
  await coordinator.waitForDocument('doc-b');
});

test('a synchronous work failure does not leave a save pending', async () => {
  const changes = [];
  const coordinator = new DocumentSaveCoordinator({ onChange: keys => changes.push(keys) });

  await assert.rejects(
    coordinator.run('doc-a', 'pdf', () => { throw new Error('picker failed'); }),
    /picker failed/,
  );
  assert.equal(coordinator.isPending('doc-a'), false);
  assert.deepEqual(changes, []);
  assert.equal(await coordinator.run('doc-a', 'pdf', () => 'retry saved'), 'retry saved');
});
