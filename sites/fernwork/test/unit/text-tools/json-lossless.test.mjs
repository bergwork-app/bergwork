import test from 'node:test';
import assert from 'node:assert/strict';
import { formatLosslessJson, parseLosslessJson } from '../../../tools/js/text-tools-core.js';

test('preserves integers beyond the JavaScript safe range', () => {
  const source = '{"big":9007199254740993,"negative":-9007199254740995}';
  assert.equal(formatLosslessJson(source, { indent: 0 }), source);
});

test('formats, sorts, and preserves duplicate keys without coercion', () => {
  const source = '{"z":1e400,"a":0.00000000000000000001,"a":2}';
  assert.equal(
    formatLosslessJson(source, { indent: 2, sortKeys: true }),
    '{\n  "a": 0.00000000000000000001,\n  "a": 2,\n  "z": 1e400\n}',
  );
});

test('reports line and column for invalid input', () => {
  assert.throws(
    () => parseLosslessJson('{\n  "ok": true,\n  "bad": }'),
    /line 3, column 10/,
  );
});
