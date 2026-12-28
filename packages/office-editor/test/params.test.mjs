import assert from 'node:assert/strict';
import test from 'node:test';
import { parseParams } from '../src/commands/params.js';
import { wordFixtures } from './helpers.mjs';

test('required keys are the ones without a question mark', () => {
  const parsed = parseParams('{"text": string, "raw"?: bool, "paragraphs"?: bool} (paragraphs: each line a paragraph, at most 10000 lines)');
  assert.deepEqual(parsed.required, ['text']);
  assert.deepEqual(parsed.optional, ['raw', 'paragraphs']);
  assert.equal(parsed.needsParams, true);
});

test('an empty schema, a dash and all-optional schemas need nothing', () => {
  for (const text of ['{}', '', '-', '{"value"?: bool}', '{"page"?: n, "pageBy"?: int}; none opens Find and Replace on its Go To tab']) {
    assert.equal(parseParams(text).needsParams, false, text);
  }
});

test('alternatives need input only when every alternative has a required key', () => {
  assert.equal(parseParams('{"pos": Pos, "extend"?: bool} | {"page": n, "x": pt, "y": pt}').needsParams, true);
  assert.equal(parseParams('{"value": number (multiple) } | {"atLeast": pt} | {"exactly": pt}').needsParams, true);
  assert.equal(parseParams('{"anchor": Pos} | {"on"?: bool} (no corners: toggle)').needsParams, false);
});

test('nested values, strings with braces and trailing prose do not leak keys', () => {
  const parsed = parseParams('{"text": string, "with": string (^p ^t \\\\1; $1 ${n} ${name}), "styleLevels"?: {style name: 1-9}} (replaces) → {"x": 1}');
  assert.deepEqual(parsed.required, ['text', 'with']);
  assert.deepEqual(parsed.optional, ['styleLevels']);
});

test('a value that is itself a string ("RRGGBB" | "auto") is not read as a key', () => {
  assert.deepEqual(parseParams('{"color": "RRGGBB" | "auto"} (the underline\'s own colour)').required, ['color']);
});

test('every schema of the Word fixtures parses', () => {
  const { commands } = wordFixtures();
  const unparsed = commands.filter(command => parseParams(command.params).unparsed && command.params && command.params !== '-' && command.params !== '{}');
  assert.deepEqual(unparsed.map(command => command.id), []);
  const needing = commands.filter(command => parseParams(command.params).needsParams).map(command => command.id);
  for (const id of ['insert.table', 'format.size', 'edit.find', 'layout.break', 'view.zoom', 'insert.link', 'review.newComment']) assert.ok(needing.includes(id), id);
  for (const id of ['format.bold', 'edit.goto', 'edit.paste', 'layout.margins', 'insert.chart']) assert.ok(!needing.includes(id), id);
});

test('Sheets and Slides write keys bare: {rows, cols, rect?}, {path? | data: base64}', () => {
  assert.deepEqual(parseParams('{rows, cols, rect?}').required, ['rows', 'cols']);
  assert.equal(parseParams('{path? | data: base64, name?, rect?}').needsParams, false);
  assert.equal(parseParams('{path} | {name, base64}, plus {password} for a protected workbook').needsParams, true);
  assert.equal(parseParams('{sample?: "budget"|"sales"}').needsParams, false);
  assert.equal(parseParams('{} → {title, path, format}').needsParams, false);
  assert.deepEqual(parseParams('{text?: plain text to paste, html?: rich text from the clipboard}').required, []);
  assert.deepEqual(parseParams('{from: [r, c], to: [r, c], id?: shape}').required, ['from', 'to']);
});
