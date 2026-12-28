import assert from 'node:assert/strict';
import test from 'node:test';
import {
  coerceDelimitedValue,
  decodeTextBuffer,
  detectDelimiter,
  parseDelimited,
} from '../../../tools/js/converters/delimited-data.js';

test('detects common CSV dialects without being confused by quoted delimiters', () => {
  const csv = 'zip;name;note\n01234;Jürgen;"one,two"\n';
  assert.equal(detectDelimiter(csv), ';');
  assert.deepEqual(parseDelimited(csv, ';')[1], ['01234', 'Jürgen', 'one,two']);
  assert.equal(detectDelimiter('a\tb\n1\t2'), '\t');
});

test('preserves identifiers unless type inference is explicitly enabled', () => {
  assert.equal(coerceDelimitedValue('01234'), '01234');
  assert.equal(coerceDelimitedValue('01234', true), 1234);
  assert.equal(coerceDelimitedValue('true', true), true);
});

test('infers exponent numbers without corrupting unsafe integers', () => {
  assert.equal(coerceDelimitedValue('1.25e-9', true), 1.25e-9);
  assert.equal(coerceDelimitedValue('-2E+12', true), -2e12);
  assert.equal(coerceDelimitedValue('9007199254740993', true), '9007199254740993');
  assert.equal(coerceDelimitedValue('-9007199254740995', true), '-9007199254740995');
});

test('auto decoding falls back from invalid UTF-8 to Windows-1252', () => {
  const bytes = Uint8Array.from([0x4a, 0xfc, 0x72, 0x67, 0x65, 0x6e]);
  assert.equal(decodeTextBuffer(bytes, 'auto'), 'Jürgen');
});
