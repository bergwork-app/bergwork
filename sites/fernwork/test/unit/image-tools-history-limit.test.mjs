import test from 'node:test';
import assert from 'node:assert/strict';
import { appendVersion } from '../../vendor/build/src/image-tools-state.js';

test('bounded image history always retains the true original for Reset', () => {
  let versions = [{ label: 'original' }];
  for (let edit = 1; edit <= 40; edit += 1) {
    versions = appendVersion(versions, { label: `edit ${edit}` }, 30);
  }
  assert.equal(versions.length, 30);
  assert.equal(versions[0].label, 'original');
  assert.equal(versions.at(-1).label, 'edit 40');
  assert.equal(versions[1].label, 'edit 12');
});
