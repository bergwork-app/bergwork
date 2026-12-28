import assert from 'node:assert/strict';
import test from 'node:test';
import { parseJsonData, parseNdjsonData, stringifyJsonData, withBigInts } from '../../../tools/js/converters/json-data.js';
import { json5, toml, yaml, XMLBuilder } from '../../../tools/js/converters/vendor/data-formats.js';

test('keeps integers beyond 2^53 digit for digit from JSON to JSON', () => {
  const value = parseJsonData('{"id":9007199254740993}');
  assert.equal(value.id, 9007199254740993n);
  assert.equal(stringifyJsonData(value), '{"id":9007199254740993}');
});

test('keeps negative and nested large integers, and leaves safe numbers as numbers', () => {
  const source = '{"a":[-9007199254740995,{"b":12345678901234567890123}],"safe":9007199254740991,"neg":-1,"f":1.5,"e":1e400}';
  const value = parseJsonData(source);
  assert.equal(value.a[0], -9007199254740995n);
  assert.equal(value.a[1].b, 12345678901234567890123n);
  assert.equal(value.safe, 9007199254740991);
  assert.equal(value.neg, -1);
  assert.equal(value.f, 1.5);
  assert.equal(value.e, Infinity);
  assert.equal(
    stringifyJsonData(value, 2),
    '{\n  "a": [\n    -9007199254740995,\n    {\n      "b": 12345678901234567890123\n    }\n  ],\n  "safe": 9007199254740991,\n  "neg": -1,\n  "f": 1.5,\n  "e": null\n}',
  );
});

test('reads NDJSON lines losslessly and names the bad line', () => {
  const rows = parseNdjsonData('{"id":9007199254740993}\r\n\n{"id":-9007199254740993}\n');
  assert.deepEqual(rows, [{ id: 9007199254740993n }, { id: -9007199254740993n }]);
  assert.equal(rows.map(row => stringifyJsonData(row)).join('\n'), '{"id":9007199254740993}\n{"id":-9007199254740993}');
  assert.throws(() => parseNdjsonData('{"a":1}\n{"a":'), /line 2/);
});

test('behaves like JSON.parse for duplicate keys, __proto__ and strings that look like numbers', () => {
  const value = parseJsonData('{"a":1,"__proto__":{"x":1},"a":9007199254740993,"s":"9007199254740993"}');
  assert.deepEqual(Object.keys(value), ['a', '__proto__', 's']);
  assert.equal(value.a, 9007199254740993n);
  assert.equal(Object.getPrototypeOf(value), Object.prototype);
  assert.equal(value.s, '9007199254740993');
  assert.throws(() => parseJsonData('{"a": }'), SyntaxError);
});

test('writes large integers back as numbers in JSON5, YAML, TOML and XML', () => {
  const value = parseJsonData('{"id":9007199254740993,"neg":-9007199254740995,"s":"x"}');
  assert.equal(
    withBigInts(replacer => json5.stringify(value, replacer, 2)),
    "{\n  id: 9007199254740993,\n  neg: -9007199254740995,\n  s: 'x',\n}",
  );
  assert.equal(
    withBigInts(replacer => yaml.dump(value, { indent: 2, lineWidth: 120, replacer })),
    'id: 9007199254740993\nneg: -9007199254740995\ns: x\n',
  );
  assert.equal(yaml.load(withBigInts(replacer => yaml.dump(value, { replacer }))).s, 'x');
  assert.match(toml.stringify(value), /^id = 9007199254740993$/m);
  assert.match(new XMLBuilder({}).build({ r: value }), /<id>9007199254740993<\/id>/);
});
