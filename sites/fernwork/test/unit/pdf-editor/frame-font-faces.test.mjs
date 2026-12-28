import test from 'node:test';
import assert from 'node:assert/strict';

import { familiesToComplete, familyFetchFailed, familyFetchStarted, missingFaceHint } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/frame-font-faces.js';

const face = (family, weight = '400', style = 'normal') => ({ resourceId: `${family}-${weight}-${style}`, family, weight, style });
const SANS = 'Liberation Sans', SERIF = 'Liberation Serif', OWN = 'use an own file';
const all = family => ['400', '700'].flatMap(weight => ['normal', 'italic'].map(style => face(family, weight, style)));

test('a frame of two bundled families, of which the file has one face each, asks for both', () => {
  const used = [face(SANS), face(SERIF, '700', 'italic')];
  assert.deepEqual(familiesToComplete(used, used).split(' ').sort(), ['liberation-sans', 'liberation-serif']);
  assert.equal(familiesToComplete([...all(SANS), ...all(SERIF)], used), '');
});

test('a family the user brought a file of is not completed with ours', () => {
  const used = [face('Noto Sans')];
  assert.equal(familiesToComplete(used, used, ['Noto Sans']), '');
  assert.equal(missingFaceHint(used, used, OWN, ['Noto Sans']), OWN);
});

test('the hint: on its way, then not to be had, then on its way again; a font that is not ours keeps the advice', () => {
  const used = [face(SANS)];
  assert.match(missingFaceHint(used, used, OWN), /^Loading font/u);
  familyFetchFailed('liberation-sans');
  assert.match(missingFaceHint(used, used, OWN), /offline/u);
  familyFetchStarted('liberation-sans');
  assert.match(missingFaceHint(used, used, OWN), /^Loading font/u);
  // Broken off half way, some of its faces are in the list: it is still ours to complete.
  assert.match(missingFaceHint(used, used, OWN, [SANS]), /^Loading font/u);
  assert.equal(missingFaceHint([face('Corporate')], [face('Corporate')], OWN), OWN);
});
