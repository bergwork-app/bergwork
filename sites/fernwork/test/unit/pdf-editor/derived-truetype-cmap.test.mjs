import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import * as harfbuzz from '../../../tools/vendor/pdf-tools/harfbuzz/index.mjs';
import { initializeComplexTextShaper, shapeComplexText } from '../../../../../packages/pdf-editor/src/pdf-editor/text/complex-text.js';
import { deriveTrueTypeCmap } from '../../../../../packages/pdf-editor/src/pdf-editor/text/derived-truetype-cmap.js';

const LICENSED_FONT = new URL('../../../../../node_modules/@embedpdf/fonts-latin/fonts/NotoSans-Regular.ttf', import.meta.url);
const MAGIC = 0xb1b0afba;
const PAIRS = [[0x41, 36], [0x42, 37], [0x43, 38], [0x44, 39], [0x1f600, 40]];
const align4 = value => (value + 3) & ~3;
const sum = bytes => {
  let value = 0;
  for (let offset = 0; offset < align4(bytes.length); offset += 4) value = (value + ((((bytes[offset] || 0) << 24) |
    ((bytes[offset + 1] || 0) << 16) | ((bytes[offset + 2] || 0) << 8) | (bytes[offset + 3] || 0)) >>> 0)) >>> 0;
  return value;
};
function tableMap(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const result = new Map();
  for (let index = 0; index < view.getUint16(4, false); index += 1) {
    const record = 12 + index * 16;
    const tag = String.fromCharCode(...bytes.slice(record, record + 4));
    const offset = view.getUint32(record + 8, false);
    result.set(tag, bytes.slice(offset, offset + view.getUint32(record + 12, false)));
  }
  return result;
}
function buildSfnt(tables) {
  const ordered = [...tables].sort(([left], [right]) => left.localeCompare(right));
  const count = ordered.length;
  const power = 2 ** Math.floor(Math.log2(count));
  let cursor = align4(12 + count * 16);
  const output = new Uint8Array(ordered.reduce((length, [, bytes]) => length + align4(bytes.length), cursor));
  const view = new DataView(output.buffer);
  view.setUint32(0, 0x00010000, false); view.setUint16(4, count, false);
  view.setUint16(6, power * 16, false); view.setUint16(8, Math.log2(power), false);
  view.setUint16(10, count * 16 - power * 16, false);
  let headOffset = -1;
  ordered.forEach(([tag, source], index) => {
    const bytes = new Uint8Array(source);
    if (tag === 'head') { bytes.fill(0, 8, 12); headOffset = cursor; }
    const record = 12 + index * 16;
    output.set([...tag].map(char => char.charCodeAt(0)), record);
    view.setUint32(record + 4, sum(bytes), false); view.setUint32(record + 8, cursor, false);
    view.setUint32(record + 12, bytes.length, false); output.set(bytes, cursor);
    cursor += align4(bytes.length);
  });
  view.setUint32(headOffset + 8, (MAGIC - sum(output)) >>> 0, false);
  assert.equal(sum(output), MAGIC);
  return output;
}
async function cmaplessFixture(transform = tables => tables) {
  const source = new Uint8Array(await readFile(LICENSED_FONT));
  const tables = [...tableMap(source)].filter(([tag]) => tag !== 'cmap').map(([tag, bytes]) => [tag, new Uint8Array(bytes)]);
  return buildSfnt(transform(tables));
}

test('format 12 preserves source bytes and shapes authoritative BMP and supplementary mappings', async () => {
  const original = await cmaplessFixture();
  const immutableCopy = new Uint8Array(original);
  const { bytes, provenance } = deriveTrueTypeCmap(original, [...PAIRS, PAIRS[0]]);
  assert.deepEqual(original, immutableCopy, 'input bytes mutated');
  assert.equal(provenance.kind, 'verified-unicode-glyph-map-v1');
  assert.equal(provenance.mappings, PAIRS.length);
  const before = tableMap(original);
  const after = tableMap(bytes);
  for (const [tag, table] of before) {
    const derived = after.get(tag);
    if (tag === 'head') {
      assert.deepEqual(derived.slice(0, 8), table.slice(0, 8));
      assert.notDeepEqual(derived.slice(8, 12), table.slice(8, 12));
      assert.deepEqual(derived.slice(12), table.slice(12));
    } else assert.deepEqual(derived, table, `${tag} changed`);
  }
  const cmap = after.get('cmap');
  const view = new DataView(cmap.buffer, cmap.byteOffset, cmap.byteLength);
  assert.equal(view.getUint16(12, false), 12);
  assert.equal(view.getUint32(24, false), 2, 'contiguous A-D should form one group');
  assert.deepEqual([view.getUint32(28, false), view.getUint32(32, false), view.getUint32(36, false)], [0x41, 0x44, 36]);
  assert.deepEqual([view.getUint32(40, false), view.getUint32(44, false), view.getUint32(48, false)], [0x1f600, 0x1f600, 40]);
  await initializeComplexTextShaper(() => harfbuzz);
  const shaped = shapeComplexText({ text: 'ABCD😀', fontResources: [{ family: 'Fixture', bytes }], fontSize: 12 });
  assert.deepEqual(shaped.glyphs.map(glyph => glyph.glyphId), [36, 37, 38, 39, 40]);
});

test('rejects conflicting, invalid and excessive mappings', async () => {
  const bytes = await cmaplessFixture();
  assert.throws(() => deriveTrueTypeCmap(bytes, [[0x41, 36], [0x41, 37]]), /conflicting glyph IDs/);
  assert.throws(() => deriveTrueTypeCmap(bytes, [[0xd800, 36]]), /invalid Unicode scalar/);
  assert.throws(() => deriveTrueTypeCmap(bytes, [[0x110000, 36]]), /invalid Unicode scalar/);
  assert.throws(() => deriveTrueTypeCmap(bytes, [[0x41, 0]]), /invalid glyph ID/);
  assert.throws(() => deriveTrueTypeCmap(bytes, [[0x41, 65535]]), /invalid glyph ID/);
  assert.throws(() => deriveTrueTypeCmap(bytes, []), /mapping list is invalid/);
  assert.throws(() => deriveTrueTypeCmap(bytes, Array.from({ length: 65537 }, (_, index) => [index % 0xd800, 1])), /mapping list is invalid/);
});

test('rejects cmap overwrite and corrupt structure', async () => {
  const original = await cmaplessFixture();
  assert.throws(() => deriveTrueTypeCmap(deriveTrueTypeCmap(original, PAIRS).bytes, PAIRS), /existing cmap/);
  const corruptBounds = new Uint8Array(original);
  new DataView(corruptBounds.buffer).setUint32(24, 0xffffffff, false);
  assert.throws(() => deriveTrueTypeCmap(corruptBounds, PAIRS), /out of bounds/);
  const overlap = new Uint8Array(original);
  const overlapView = new DataView(overlap.buffer);
  overlapView.setUint32(36, overlapView.getUint32(20, false), false);
  assert.throws(() => deriveTrueTypeCmap(overlap, PAIRS), /overlap|checksum/);
  const unaligned = new Uint8Array(original);
  const unalignedView = new DataView(unaligned.buffer);
  unalignedView.setUint32(20, unalignedView.getUint32(20, false) + 1, false);
  assert.throws(() => deriveTrueTypeCmap(unaligned, PAIRS), /not aligned/);
  const corruptChecksum = new Uint8Array(original);
  corruptChecksum[corruptChecksum.length - 1] ^= 1;
  assert.throws(() => deriveTrueTypeCmap(corruptChecksum, PAIRS), /checksum/);
});

test('validates loca length and offsets against maxp and glyf', async () => {
  const badLength = await cmaplessFixture(tables => tables.map(([tag, bytes]) => tag === 'loca' ? [tag, bytes.slice(0, -4)] : [tag, bytes]));
  assert.throws(() => deriveTrueTypeCmap(badLength, PAIRS), /loca length disagrees/);
  const badOffset = await cmaplessFixture(tables => {
    const glyfLength = tables.find(([tag]) => tag === 'glyf')[1].length;
    return tables.map(([tag, bytes]) => {
      if (tag !== 'loca') return [tag, bytes];
      const changed = new Uint8Array(bytes);
      const view = new DataView(changed.buffer);
      const head = tables.find(([name]) => name === 'head')[1];
      const longLoca = new DataView(head.buffer, head.byteOffset, head.byteLength).getInt16(50, false) === 1;
      if (longLoca) view.setUint32(changed.length - 4, glyfLength + 4, false);
      else view.setUint16(changed.length - 2, Math.ceil((glyfLength + 4) / 2), false);
      return [tag, changed];
    });
  });
  assert.throws(() => deriveTrueTypeCmap(badOffset, PAIRS), /loca offsets are invalid/);
});
