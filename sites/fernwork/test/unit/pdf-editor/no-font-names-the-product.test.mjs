// "No font in Fernwork has the character" stood in berg:work PDF as well. The Worker that finds out does not know the product; the page does.
import assert from 'node:assert/strict';
import test from 'node:test';
import { setProduct } from '../../../../../packages/pdf-editor/src/pdf-editor/brand.js';
import { PdfEngineError } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/session-orchestrator.js';
import { characterWithoutFontMessage } from '../../../../../packages/pdf-editor/src/pdf-editor/text/letters-outside-standard-faces.js';

const fromWorker = () => new PdfEngineError('TRANSACTION_REJECTED', 'No font in Fernwork has the character “🚧”. Nothing was changed in your PDF. Remove it and try again.',
  { code: 'character-without-font', characters: ['🚧'] });

for (const [id, name] of [['bergwork', 'berg:work PDF'], ['fernwork', 'Fernwork']]) test(`a letter no font has: the message names ${name}`, () => {
  setProduct(id);
  try {
    const expected = `No font in ${name} has the character “🚧”. Nothing was changed in your PDF. Remove it and try again.`;
    assert.equal(characterWithoutFontMessage(['🚧']), expected);
    assert.equal(fromWorker().message, expected);
    assert.equal(new PdfEngineError('X', 'Another message', { characters: ['🚧'] }).message, 'Another message');
    assert.equal(new PdfEngineError('X', 'No details').message, 'No details');
  } finally { setProduct(); }
});
