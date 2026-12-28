import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PDF_PROJECT_MAX_JSON_CHARS,
  PdfProjectSizeError,
  assertPdfProjectFileReadable,
  pdfProjectJsonText,
} from '../../../../../packages/pdf-editor/src/pdf-editor/persistence/project-json.js';

// wikimedia-commons/NDL0000000_part1.pdf: a 143 MB scan with an edit history
// inlines about 570 M base64 characters, more than one JavaScript string can
// hold; the workspace save threw "Invalid string length".
const project = payload => ({
  format: 'fernwork-pdf-project',
  docs: [{ sources: [{ bytesBase64: payload }], nativeState: { resources: [{ bytesBase64: payload }] } }],
});

test('a project JSON text is the plain JSON.stringify result while it fits', () => {
  const value = project('QUJD');
  assert.equal(pdfProjectJsonText(value), JSON.stringify(value));
  assert.ok(PDF_PROJECT_MAX_JSON_CHARS < 2 ** 29 - 24, 'below the V8 string length limit');
});

test('a workspace whose inlined PDFs exceed the limit is refused with a typed reason', () => {
  assert.throws(() => pdfProjectJsonText(project('x'.repeat(600)), { maxChars: 1000 }), error =>
    error instanceof PdfProjectSizeError && error.code === 'resource-limit' &&
    /too large to save as a project file/u.test(error.message) && /Save the PDF instead/u.test(error.message));
  // JSON.stringify's own RangeError ("Invalid string length") maps to the same reason.
  const overflowing = { toJSON() { throw new RangeError('Invalid string length'); } };
  assert.throws(() => pdfProjectJsonText(overflowing), error => error instanceof PdfProjectSizeError);
  assert.throws(() => pdfProjectJsonText({ toJSON() { throw new TypeError('other'); } }), TypeError);
});

test('a project file too large to read as one text is refused before reading it', () => {
  assert.doesNotThrow(() => assertPdfProjectFileReadable({ size: 1000 }, { maxChars: 1000 }));
  assert.throws(() => assertPdfProjectFileReadable({ size: 3 * 1024 * 1024 }, { maxChars: 1024 }),
    error => error.code === 'resource-limit' && /too large to open \(about 3 MB/u.test(error.message));
});
