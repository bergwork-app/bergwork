import test from 'node:test';
import assert from 'node:assert/strict';
import { arrowTipOfLineEnding, lineEndingsForTips } from '../../../../../packages/pdf-editor/src/pdf-editor/model/arrow-tips.js';

test('a line without an ending is no arrow, and each tip Fernwork offers comes back as it was written', () => {
  assert.equal(arrowTipOfLineEnding(undefined), 'none');
  for (const tip of ['none', 'circle', 'open', 'filled']) assert.equal(arrowTipOfLineEnding(lineEndingsForTips(tip, 'none')[0]), tip);
});

test('an ending of another program stays until another tip is chosen', () => {
  const file = [1, 9]; // Square, Slash
  const shown = file.map(arrowTipOfLineEnding);
  assert.deepEqual(lineEndingsForTips(...shown, file), file);
  assert.deepEqual(lineEndingsForTips('open', shown[1], file), [4, 9]);
  assert.deepEqual(lineEndingsForTips('none', 'filled'), [0, 5]);
});
