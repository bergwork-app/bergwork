// U1d4: the version of a document's entry in the workspace record; an entry without it is refused, with a notice.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  WORKSPACE_DOC_VERSION, newerWorkspaceNotice, refusedWorkspaceNotice, splitWorkspaceDocsByVersion, stampWorkspaceDoc,
  unreadableWorkspaceNotice, unstampWorkspaceDoc, withHeldWorkspaceDocs,
} from '../../../../../packages/pdf-editor/src/pdf-editor/persistence/workspace-version.js';

test('a stamped entry is accepted and comes back without its version field', () => {
  const entry = { id: 'a', name: 'a.pdf', textEdits: { 'p1:txt:native:7': { text: 'x' } } };
  const stored = stampWorkspaceDoc(entry);
  assert.equal(stored.workspaceVersion, WORKSPACE_DOC_VERSION);
  const { accepted, refused } = splitWorkspaceDocsByVersion([stored]);
  assert.deepEqual(refused, []);
  assert.deepEqual(unstampWorkspaceDoc(accepted[0]), entry);
});

test('an entry without the version or with an older one is refused; a newer one is held, not refused', () => {
  const old = { id: 'old', name: 'plan.pdf', textEdits: { 'p1:txt:4': { text: 'x', liveStableId: 's1' } } };
  const older = { id: 'older', workspaceVersion: WORKSPACE_DOC_VERSION - 1 };
  const odd = { id: 'odd', workspaceVersion: '1' };
  const newer = { id: 'newer', workspaceVersion: WORKSPACE_DOC_VERSION + 1 };
  const current = stampWorkspaceDoc({ id: 'now' });
  const { accepted, refused, newer: held } = splitWorkspaceDocsByVersion([old, current, newer, older, odd, null]);
  assert.deepEqual(accepted.map(entry => entry.id), ['now']);
  assert.deepEqual(refused.map(entry => entry.id), ['old', 'older', 'odd']);
  // Review U1d4 finding 7: after a rolled-back deploy or in an old tab, a newer entry is neither opened nor removed.
  assert.deepEqual(held, [newer]);
  assert.equal(held[0], newer, 'held as stored, the same object');
});

test('held newer entries are carried byte for byte into every record written, after the window\'s own', () => {
  const newer = { id: 'newer', workspaceVersion: WORKSPACE_DOC_VERSION + 1, name: 'n.pdf', sources: [{ bytes: new Uint8Array([1, 2]) }] };
  const own = [stampWorkspaceDoc({ id: 'a' })];
  const docs = withHeldWorkspaceDocs(own, [newer]);
  assert.deepEqual(docs.map(entry => entry.id), ['a', 'newer']);
  assert.equal(docs[1], newer);
  // An entry the window writes itself under the same id wins (it is not written twice).
  assert.deepEqual(withHeldWorkspaceDocs([stampWorkspaceDoc({ id: 'newer' })], [newer]).map(entry => entry.workspaceVersion),
    [WORKSPACE_DOC_VERSION]);
  assert.equal(withHeldWorkspaceDocs(own, []), own);
  assert.deepEqual(withHeldWorkspaceDocs([], [newer]), [newer], 'an empty workspace still keeps them');
});

test('the notice says what happened and what to do', () => {
  assert.equal(refusedWorkspaceNotice([]), '');
  assert.equal(refusedWorkspaceNotice([{ name: 'plan.pdf' }]),
    '“plan.pdf” was not reopened: its unsaved changes come from an older version of the PDF editor and cannot be ' +
    'taken over. Open the PDF again to keep working on it.');
  const two = refusedWorkspaceNotice([{ name: 'a.pdf' }, {}]);
  assert.match(two, /^2 PDFs were not reopened \(“a\.pdf”\): their unsaved changes/u);
  assert.match(refusedWorkspaceNotice([{}]), /^A PDF was not reopened: /u);
});

test('the notice for newer entries says they are kept and not opened here', () => {
  assert.equal(newerWorkspaceNotice([]), '');
  assert.equal(newerWorkspaceNotice([{ name: 'plan.pdf' }]),
    '“plan.pdf” was not opened here: its unsaved changes come from a newer version of the PDF editor. They stay saved ' +
    'and open again in that version.');
  assert.match(newerWorkspaceNotice([{ name: 'a.pdf' }, {}]),
    /^2 PDFs were not opened here \(“a\.pdf”\): their unsaved changes come from a newer version/u);
  assert.match(newerWorkspaceNotice([{}]), /^A PDF was not opened here: /u);
});

test('the notice for documents that could not be read says they are kept', () => {
  assert.equal(unreadableWorkspaceNotice([{ name: 'plan.pdf' }]),
    '“plan.pdf” was not reopened: it could not be read. It stays saved and is tried again the next time the editor opens.');
  assert.match(unreadableWorkspaceNotice([{ name: 'a.pdf' }, {}]), /^2 PDFs were not reopened \(“a\.pdf”\): they could not be read\. They stay saved and are/u);
  assert.match(unreadableWorkspaceNotice(), /^The PDFs of your last visit could not be read\. They stay saved/u);
});
