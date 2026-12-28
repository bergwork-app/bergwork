import test from 'node:test';
import assert from 'node:assert/strict';
import { fileNoLongerThere, userFacingError, refreshableBindingError } from '../../../../../packages/pdf-editor/src/pdf-editor/model/user-facing-error.js';

test('technical binding details become an action-level page-changed message', () => {
  const error = Object.assign(new Error('Stable binding target is not live in the current Page Epoch.'), {
    code: 'transaction-rejected', details: { stableId: 'internal-id' },
  });
  assert.equal(
    userFacingError(error, 'The object could not be moved.'),
    "Couldn't change this object because the page changed. Select it again and retry.",
  );
  assert.equal(refreshableBindingError(error), true);
  error.bindingRefreshAttempted = true;
  assert.equal(refreshableBindingError(error), false);
});

test('genuine user-relevant font and password reasons stay verbatim', () => {
  const glyph = new Error('The selected font has no glyph for “Ω”.');
  const password = new Error('The PDF password is incorrect.');
  assert.equal(userFacingError(glyph, 'Text could not be changed.'), glyph.message);
  assert.equal(userFacingError(password, 'The PDF could not be opened.'), password.message);
});

test('other internal engine terms use the supplied action sentence', () => {
  assert.equal(
    userFacingError(new Error('Checkpoint transaction descriptor was unavailable.'), 'Export failed.'),
    'Export failed.',
  );
});

test('Base-14 and color engine messages become plain sentences (PDF-F3)', () => {
  const cases = [
    ['Color-only editing requires an exact native transparency state.', /color/i],
    ['Base-14 character styles require an exact native Base-14 resource writer.', /style/i],
    ['Styled text is not encodable by its exact Base14 face.', /characters/i],
    ['Font file registered, but My.ttf could not be applied to this PDF text.', /My\.ttf/],
  ];
  for (const [raw, expected] of cases) {
    const text = userFacingError(new Error(raw), 'Text could not be changed.');
    assert.match(text, expected);
    assert.doesNotMatch(text, /Base-?14|registered|exact native|encodable|writer/i, text);
  }
});

test('a text line the engine could not bind is said as a page change, not in engine words', () => {
  for (const raw of [
    "This text line's object 1 of 1 is not bound to exactly one PDF object.",
    'The text edit target could not be uniquely bound to a PDFium object.',
  ]) {
    const said = userFacingError(new Error(raw), 'The object could not be moved.');
    assert.doesNotMatch(said, /bound|PDFium/u, raw);
  }
  assert.equal(userFacingError(new Error("This text line's object 1 of 1 is not bound to exactly one PDF object."), 'x'),
    "Couldn't change this object because the page changed. Select it again and retry.");
});

test('engine reasons for a refused change are said in plain words', () => {
  for (const [raw, expected] of [
    ['This transparent page cannot be safely edited because the affected content stream cannot be isolated for verification. The original document was preserved; this edit was not applied.', /damaging the page/],
    ['This page cannot be safely edited because its document exceeds the content verification memory limit. The original document was preserved; this edit was not applied.', /too large/],
    ['Tagged or marked-content paths cannot be detached safely.', /separated/],
  ]) {
    const said = userFacingError(new Error(raw), 'x');
    assert.match(said, expected);
    assert.match(said, /Nothing was changed\.$/);
    assert.doesNotMatch(said, /stream|verification|marked|detached/i);
  }
});

test('a chosen file that is gone is named, in words a person understands', () => {
  const error = new DOMException('A requested file or directory could not be found at the time an operation was processed.', 'NotFoundError');
  assert.equal(fileNoLongerThere(error, 'plan.pdf'), '“plan.pdf” was moved, deleted or replaced meanwhile. Choose it again.');
  assert.equal(userFacingError(error, 'Could not open.'), 'The file was moved, deleted or replaced meanwhile. Choose it again.');
  assert.equal(fileNoLongerThere(new Error('Something else')), '');
});

test('a refused Delete explains why the object could not be identified and what to do next', () => {
  for (const reason of ['uniquely bound', 'inspected']) {
    const said = userFacingError(new Error(`Delete target could not be ${reason}: page-1:txt:17`));
    assert.match(said, /couldn't identify.*nothing was deleted/i);
    assert.match(said, /select.*again/i);
    assert.doesNotMatch(said, /txt:17|page changed/i);
  }
});
