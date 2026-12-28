import test from 'node:test';
import assert from 'node:assert/strict';
import { createDurableWorkspaceDocs } from '../../../../../packages/pdf-editor/src/pdf-editor/persistence/durable-workspace-docs.js';

// w16-leadin: a commit skips its pre-edit workspace save when the record holds that state: the very object it was
// written from at the engine's revision, or a rebuilt state that serializes to the stored entry.
test('the pre-edit save is skipped only for the object the record was written from, at its revision', async () => {
  const durable = createDurableWorkspaceDocs();
  const doc = { id: 'a', kernelUiRevision: 3 };
  const other = { id: 'b' };
  assert.equal(durable.holds(doc, 3), false, 'nothing written yet');

  durable.wroteRecord({ docs: [{ id: 'a', kernelUiRevision: 3 }, { id: 'b' }] }, [doc, other]);
  assert.equal(durable.holds(doc, 3), true);
  assert.equal(durable.holds(doc, 4), false, 'the engine moved on: the baseline carries another revision');
  assert.equal(durable.holds({ ...doc }, 3), false, 'an equal copy is not known to serialize the same');
  assert.equal(durable.holds(other, 0), true, 'no kernel revision is revision 0');

  // A per-document write: the target from its object, the others carried or gone.
  const next = { id: 'a', kernelUiRevision: 4 };
  durable.wroteDocuments({ docs: [{ id: 'a', kernelUiRevision: 4 }, { id: 'b' }] }, [next], ['b']);
  assert.equal(durable.holds(doc, 3), false);
  assert.equal(durable.holds(next, 4), true);
  assert.equal(durable.holds(other, 0), true, 'a document carried byte for byte keeps its source');
  durable.wroteDocuments({ docs: [{ id: 'a', kernelUiRevision: 4 }] }, [next], []);
  assert.equal(durable.holds(other, 0), false, 'a document that left the record');

  // Writes queued before the check decide: the baseline save would have waited for them too.
  let release;
  const tail = new Promise(resolve => { release = resolve; });
  const pending = durable.holdsAfter(tail, next, 4);
  durable.forget('a');
  release(true);
  assert.equal(await pending, false);

  durable.wroteRecord({ docs: [{ id: 'a', kernelUiRevision: 4 }] }, [next]);
  assert.ok(durable.record);
  durable.forget();
  assert.equal(durable.holds(next, 4), false, 'a failed write forgets everything');
  assert.equal(durable.record, null, 'and the record is read again');
});

test('a rebuilt pre-edit state is skipped when it serializes to the stored entry', () => {
  const durable = createDurableWorkspaceDocs();
  const bytes = new Uint8Array([1, 2, 3]);
  const serialize = doc => ({ id: doc.id, kernelUiRevision: doc.kernelUiRevision, textEdits: { ...doc.textEdits }, bytes: doc.bytes });
  const written = { id: 'a', kernelUiRevision: 2, textEdits: { t1: { text: 'Nord' } }, bytes };
  durable.wroteRecord({ docs: [serialize(written)] }, [written]);
  // The draft rolled back: another object, the same content.
  const rebuilt = { ...written, textEdits: { t1: { text: 'Nord' } }, bytes: new Uint8Array([1, 2, 3]) };
  assert.equal(durable.holds(rebuilt, 2), false, 'without a serializer only the object itself counts');
  assert.equal(durable.holds(rebuilt, 2, serialize), true);
  assert.equal(durable.holds({ ...rebuilt, textEdits: { t1: { text: 'Nord 2' } } }, 2, serialize), false);
  assert.equal(durable.holds({ ...rebuilt, bytes: new Uint8Array([1, 2, 4]) }, 2, serialize), false);
  assert.equal(durable.holds(rebuilt, 3, serialize), false, 'the stored entry has the earlier revision');
  // A record read back from storage knows its entries but not their sources.
  durable.readRecord({ docs: [serialize(written)] });
  assert.equal(durable.holds(written, 2), false);
  assert.equal(durable.holds(written, 2, serialize), true);
});
