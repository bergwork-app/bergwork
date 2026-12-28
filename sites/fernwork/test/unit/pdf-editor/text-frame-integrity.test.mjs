import test from 'node:test';
import assert from 'node:assert/strict';

import { textFrameCarrierMatchesVisibleChildren } from
  '../../../../../packages/pdf-editor/src/pdf-editor/model/text-frame-integrity.js';

test('forged text-frame carriers cannot replace different visible glyphs', () => {
  assert.equal(textFrameCarrierMatchesVisibleChildren({
    semanticText: 'invoice paid',
    visualText: 'INVOICE DUE',
    directTextChildren: [{ text: 'INVOICE DUE' }],
    block: { width: 120, height: 30 },
  }), false);
  assert.equal(textFrameCarrierMatchesVisibleChildren({
    semanticText: 'invoice paid',
    visualText: 'invoice paid',
    directTextChildren: [{ text: 'INVOICE DUE' }],
    block: { width: 120, height: 30 },
  }), false);
});

test('non-empty text frames require extracted visible child text', () => {
  assert.equal(textFrameCarrierMatchesVisibleChildren({
    semanticText: 'CLAIMED TEXT',
    visualText: 'CLAIMED TEXT',
    directTextChildren: [{ typeName: 'text' }],
    block: { width: 120, height: 30 },
  }), false);
});

test('exact visible carriers and structurally explicit empty frames are accepted', () => {
  assert.equal(textFrameCarrierMatchesVisibleChildren({
    semanticText: 'FIRST\nSECOND',
    visualText: 'FIRSTSECOND',
    directTextChildren: [{ text: 'FIRST' }, { text: 'SECOND' }],
    block: { width: 120, height: 30 },
  }), true);
  assert.equal(textFrameCarrierMatchesVisibleChildren({
    semanticText: '',
    visualText: '',
    directTextChildren: [],
    block: { width: 120, height: 30 },
  }), true);
});
