import test from 'node:test';
import assert from 'node:assert/strict';

import { decodeDelimitedBytes, detectDelimiter, maxRowWidth, parseDelimited, parseDelimitedBytes } from '../../tools/js/viewers/delimited-data.js';

test('detects semicolon-separated European data without confusing decimal commas', () => {
  const text = 'Name;City;Amount\r\nJürgen;Köln;12,50\r\nAnaïs;München;3,25\r\n';
  assert.equal(detectDelimiter(text), ';');
  assert.deepEqual(parseDelimited(text, ';')[1], ['Jürgen', 'Köln', '12,50']);
});

test('decodes Windows-1252 CSV and reports its import choices', () => {
  const bytes = Uint8Array.from(Buffer.from('Name;City\r\nJürgen;Köln\r\n', 'latin1'));
  const result = parseDelimitedBytes(bytes);
  assert.equal(result.encoding, 'Windows-1252');
  assert.equal(result.delimiter, ';');
  assert.deepEqual(result.rows[1], ['Jürgen', 'Köln']);
});

test('handles UTF BOMs, quotes and wide row sets without argument spreading', () => {
  const utf8 = Uint8Array.from([0xef, 0xbb, 0xbf, ...Buffer.from('a,b\n"x,y",z')]);
  assert.equal(decodeDelimitedBytes(utf8).encoding, 'UTF-8');
  assert.deepEqual(parseDelimitedBytes(utf8).rows[1], ['x,y', 'z']);
  const rows = Array.from({ length: 200_000 }, () => ['a', 'b', 'c']);
  assert.equal(maxRowWidth(rows), 3);
});

test('reports the BOM and the line ending, so saving writes the file\'s own dialect back', () => {
  const excel = parseDelimitedBytes(Uint8Array.from([0xef, 0xbb, 0xbf, ...Buffer.from('a;b\r\n1;2\r\n')]));
  assert.deepEqual([excel.bom, excel.eol, excel.delimiter], [true, '\r\n', ';']);
  const plain = parseDelimitedBytes(Uint8Array.from(Buffer.from('a,b\n1,2\n')));
  assert.deepEqual([plain.bom, plain.eol], [false, '\n']);
  assert.equal(parseDelimitedBytes(Uint8Array.from(Buffer.from('a;b\r\nJürgen;1\r\n', 'latin1'))).bom, false);
});
