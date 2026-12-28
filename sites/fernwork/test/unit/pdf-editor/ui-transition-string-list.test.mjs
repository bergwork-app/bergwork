import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyOwnedStringListDifference,
  ownedStringListMatches,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/ui-transition-string-list.js';

test('late indexed layer keys do not invalidate an owned insertion and remain ahead of it', () => {
  const current = ['original:text:1', 'original:image:2'];
  const before = undefined;
  const after = ['edit:text:replacement'];

  assert.equal(ownedStringListMatches(current, before, after), true);
  assert.deepEqual(
    applyOwnedStringListDifference(current, before, after),
    ['original:text:1', 'original:image:2', 'edit:text:replacement'],
  );
  assert.equal(
    ownedStringListMatches(
      ['original:text:1', 'edit:text:replacement'],
      after,
      before,
    ),
    true,
    'a marker-stale already-projected insertion is recognized through its owned key',
  );
});

test('owned deletion and reordering preserve unrelated keys at their existing slots', () => {
  const current = ['lazy:front', 'owned:a', 'lazy:middle', 'owned:b', 'owned:deleted'];
  const before = ['owned:a', 'owned:b', 'owned:deleted'];
  const after = ['owned:b', 'owned:a', 'owned:new'];

  assert.equal(ownedStringListMatches(current, before, after), true);
  assert.deepEqual(
    applyOwnedStringListDifference(current, before, after),
    ['lazy:front', 'owned:b', 'lazy:middle', 'owned:a', 'owned:new'],
  );
  assert.deepEqual(
    applyOwnedStringListDifference(
      ['owned:a', 'owned:b', 'owned:deleted'],
      before,
      after,
    ),
    after,
    'a fully owned list reaches the exact requested order and membership',
  );
  assert.equal(
    ownedStringListMatches(
      ['lazy:front', 'owned:b', 'lazy:middle', 'owned:a', 'owned:deleted'],
      before,
      after,
    ),
    false,
    'an owned reorder cannot be accepted when the current owned subsequence is already different',
  );
  assert.deepEqual(
    applyOwnedStringListDifference(
      ['lazy:front', 'edit:text:replacement'],
      ['edit:text:replacement'],
      undefined,
    ),
    ['lazy:front'],
    'removing the transition property retains unrelated keys added to that list',
  );
  assert.deepEqual(
    applyOwnedStringListDifference(
      ['edit:text:replacement'],
      ['edit:text:replacement'],
      undefined,
    ),
    [],
    'the parent object may delete the property only when no unrelated keys survive',
  );
});

test('duplicate or non-string arrays stay outside the string-key merge contract', () => {
  assert.equal(ownedStringListMatches(['a', 'a'], ['a'], ['a', 'b']), null);
  assert.equal(applyOwnedStringListDifference([{ id: 'a' }], [], ['a']), null);
});
