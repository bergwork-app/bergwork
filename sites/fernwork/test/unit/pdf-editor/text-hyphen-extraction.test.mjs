import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url), 'utf8');
const start = source.indexOf('function restoreTextObjectHyphenMarkers(');
const end = source.indexOf('\nfunction ', start + 1);
assert.ok(start >= 0 && end > start);
const restore = new Function(`${source.slice(start, end)}; return restoreTextObjectHyphenMarkers;`)();
const native = (characters) => ({
  FPDFText_CountChars: () => characters.length,
  FPDFText_GetTextObject: (_, index) => characters[index].object,
  FPDFText_GetUnicode: (_, index) => characters[index].unicode,
  FPDFText_IsHyphen: (_, index) => characters[index].hyphen,
});

test('only PDFium-confirmed hyphens on the requested object restore as a dash', () => {
  assert.equal(restore(native([{ object: 7, unicode: 2, hyphen: 1 }]), 'Hoch\u0002', 7, 1), 'Hoch-');
  assert.equal(restore(native([{ object: 7, unicode: 2, hyphen: 0 }]), 'Hoch\u0002', 7, 1), 'Hoch\u0002');
  assert.equal(restore(native([{ object: 8, unicode: 2, hyphen: 1 }]), 'Hoch\u0002', 7, 1), 'Hoch\u0002');
  assert.equal(restore(native([{ object: 7, unicode: 2, hyphen: -1 }]), 'Hoch\u0002', 7, 1), 'Hoch\u0002');
});

test('ambiguous marker counts and other control characters stay fail-closed', () => {
  assert.equal(restore(native([{ object: 7, unicode: 2, hyphen: 1 }]), '\u0002\u0002', 7, 1), '\u0002\u0002');
  assert.equal(restore(native([]), 'A\u0000B\ufffd', 7, 1), 'A\u0000B\ufffd');
  assert.equal(restore({}, 'Hoch\u0002', 7, 1), 'Hoch\u0002');
});
