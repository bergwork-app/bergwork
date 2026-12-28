import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { EngineErrorCode } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/protocol.js';

const workerSource = await readFile(new URL(
  '../../../../../packages/pdf-editor/src/pdfium-worker.js',
  import.meta.url,
), 'utf8');

function extractTokenizer() {
  const startMarker = 'const PDF_CONTENT_CHAR_WHITESPACE = 1;';
  const endMarker = '\nfunction pageContentStreams';
  const start = workerSource.indexOf(startMarker);
  const end = workerSource.indexOf(endMarker, start + startMarker.length);
  assert.ok(start >= 0 && end > start, 'Could not locate the PDF content tokenizer.');
  assert.equal(workerSource.indexOf(startMarker, start + startMarker.length), -1);
  const implementation = workerSource.slice(start, end);
  const errorStart = workerSource.indexOf('function pdfEngineError(');
  const errorEnd = workerSource.indexOf('\nfunction newStableId(', errorStart);
  assert.ok(errorStart >= 0 && errorEnd > errorStart);
  const pdfEngineError = new Function(
    `${workerSource.slice(errorStart, errorEnd)}\nreturn pdfEngineError;`,
  )();
  return new Function(
    'pdfEngineError',
    'EngineErrorCode',
    `${implementation}\nreturn { pdfContentIsWhitespace, pdfContentIsDelimiter, tokenizePdfContent };`,
  )(pdfEngineError, EngineErrorCode);
}

const {
  pdfContentIsWhitespace,
  pdfContentIsDelimiter,
  tokenizePdfContent,
} = extractTokenizer();

test('PDF content classification matches the lexical contract for every UTF-16 code unit', () => {
  const whitespace = new Set([0, 9, 10, 12, 13, 32]);
  const additionalDelimiters = new Set([37, 40, 41, 47, 60, 62, 91, 93, 123, 125]);
  for (let code = 0; code <= 0xffff; code += 1) {
    const char = String.fromCharCode(code);
    const expectedWhitespace = whitespace.has(code);
    assert.equal(
      pdfContentIsWhitespace(char),
      expectedWhitespace,
      `Unexpected whitespace classification for code unit ${code}.`,
    );
    assert.equal(
      pdfContentIsDelimiter(char),
      expectedWhitespace || additionalDelimiters.has(code),
      `Unexpected delimiter classification for code unit ${code}.`,
    );
  }
});

test('PDF content tokenizer preserves token boundaries, raw slices, and source offsets', () => {
  const source = '\x00\x09/Name% ignored\r\n<4142> (a\\)b) [12 -3.5]';
  assert.deepEqual(tokenizePdfContent(source), [
    { type: 'name', raw: '/Name', value: 'Name', start: 2, end: 7 },
    { type: 'string', raw: '<4142>', value: '', start: 18, end: 24 },
    { type: 'string', raw: '(a\\)b)', value: '', start: 25, end: 31 },
    { type: 'delimiter', raw: '[', value: '[', start: 32, end: 33 },
    { type: 'number', raw: '12', value: 12, start: 33, end: 35 },
    { type: 'number', raw: '-3.5', value: -3.5, start: 36, end: 40 },
    { type: 'delimiter', raw: ']', value: ']', start: 40, end: 41 },
  ]);

  const nested = '(outer (inner\\) tail)) Tj';
  assert.deepEqual(tokenizePdfContent(nested), [
    { type: 'string', raw: '(outer (inner\\) tail))', value: '', start: 0, end: 22 },
    { type: 'word', raw: 'Tj', value: 'Tj', start: 23, end: 25 },
  ]);
});

test('PDF content tokenizer keeps inline-image markers and binary payload tokens exact', () => {
  const source = 'BI /W 1 /H 1 ID \x01\xff EI';
  assert.deepEqual(tokenizePdfContent(source), [
    { type: 'word', raw: 'BI', value: 'BI', start: 0, end: 2 },
    { type: 'name', raw: '/W', value: 'W', start: 3, end: 5 },
    { type: 'number', raw: '1', value: 1, start: 6, end: 7 },
    { type: 'name', raw: '/H', value: 'H', start: 8, end: 10 },
    { type: 'number', raw: '1', value: 1, start: 11, end: 12 },
    { type: 'word', raw: 'ID', value: 'ID', start: 13, end: 15 },
    { type: 'word', raw: '\x01\xff', value: '\x01\xff', start: 16, end: 18 },
    { type: 'word', raw: 'EI', value: 'EI', start: 19, end: 21 },
  ]);
});

test('PDF content tokenizer retains its fail-closed malformed string errors', () => {
  assert.throws(
    () => tokenizePdfContent('(unterminated'),
    error => error?.code === 'unsupported-operation' &&
      error.message === 'A PDF content string is unterminated.',
  );
  assert.throws(
    () => tokenizePdfContent('<ABC'),
    error => error?.code === 'unsupported-operation' &&
      error.message === 'A PDF hexadecimal string is unterminated.',
  );
});
