// Review U1d4 (Leitstand): a project file (.bwpdf) carries the version it was saved with; one from an older or a newer
// version is not opened, with a notice that says which, and the file itself is never changed.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PDF_PROJECT_FILE_VERSION, pdfProjectVersionRefusal,
} from '../../../../../packages/pdf-editor/src/pdf-editor/persistence/project-version.js';

const OLDER = 'This PDF project comes from an older version of the PDF editor and cannot be opened here. ' +
  'The file was not changed. Open the PDF itself again to keep working on it.';
const NEWER = 'This PDF project comes from a newer version of the PDF editor and cannot be opened here. ' +
  'The file was not changed. Open it with that version.';

test('a project of this version opens', () => {
  assert.equal(PDF_PROJECT_FILE_VERSION, 3, 'raised with U1d4: text keys are the PDFium line\'s');
  assert.equal(pdfProjectVersionRefusal({ format: 'fernwork-pdf-project', version: PDF_PROJECT_FILE_VERSION }), '');
});

test('an older project is refused, saying it comes from an older version', () => {
  assert.equal(pdfProjectVersionRefusal({ version: 2 }), OLDER);
  assert.equal(pdfProjectVersionRefusal({ version: 1 }), OLDER);
  assert.equal(pdfProjectVersionRefusal({}), OLDER, 'without a version');
  assert.equal(pdfProjectVersionRefusal({ version: '3' }), OLDER, 'not a number');
});

test('a newer project is refused, saying it comes from a newer version', () => {
  assert.equal(pdfProjectVersionRefusal({ version: PDF_PROJECT_FILE_VERSION + 1 }), NEWER);
  assert.equal(pdfProjectVersionRefusal({ version: 99 }), NEWER);
});
