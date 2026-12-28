import test from 'node:test';
import assert from 'node:assert/strict';
import {
  fontFamilyIdentityKey,
  fontFamilyIdentityListsMatch,
} from '../../../../../packages/pdf-editor/src/pdf-editor/text/font-family-identity.js';

test('matches typographic and PostScript Regular names without erasing real variants', () => {
  assert.equal(fontFamilyIdentityKey('ABCDEF+NotoSans-Regular'), 'notosans');
  assert.equal(fontFamilyIdentityListsMatch(
    ['DejaVuSerif', 'Noto Sans'],
    ['DejaVuSerif', 'NotoSans-Regular'],
  ), true);
  assert.equal(fontFamilyIdentityListsMatch(['Noto Sans'], ['NotoSans-Bold']), false);
  assert.equal(fontFamilyIdentityListsMatch(['Noto Sans'], ['NotoSans-Italic']), false);
  assert.equal(fontFamilyIdentityListsMatch(['思源 黑体'], ['思源黑体-Regular']), true);
  assert.equal(fontFamilyIdentityListsMatch(['思源黑体'], ['思源宋体-Regular']), false);
  assert.equal(fontFamilyIdentityListsMatch(['思源黑体'], ['思源黑体-Bold']), false);
  assert.equal(fontFamilyIdentityListsMatch(['思源黑体'], ['思源黑体-Italic']), false);
  assert.equal(fontFamilyIdentityListsMatch(['Noto Sans', 'DejaVuSerif'], ['DejaVuSerif', 'NotoSans-Regular']), false);
  assert.equal(fontFamilyIdentityListsMatch(['Noto Sans'], ['CompletelyDifferent-Regular']), false);
});
