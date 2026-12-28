import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { BUNDLED_FONT_LIBRARY } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/bundled-font-library.js';
import { createAdvanceMeasurer } from '../../../../../packages/pdf-editor/src/pdf-editor/ocr/truetype-subset.js';
import { initializeComplexTextShaper, shapeComplexText } from '../../../../../packages/pdf-editor/src/pdf-editor/text/complex-text.js';
import { fontProgramIdentity } from '../../../../../packages/pdf-editor/src/pdf-editor/text/font-program-identity.js';

const root = new URL('../../../tools/vendor/pdf-tools/fallback-fonts/latin/', import.meta.url);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function sfntTable(bytes, wanted) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint16(4);
  for (let index = 0; index < count; index += 1) {
    const at = 12 + index * 16;
    const tag = String.fromCharCode(...bytes.subarray(at, at + 4));
    if (tag === wanted) return { offset: view.getUint32(at + 8), length: view.getUint32(at + 12) };
  }
  return null;
}

test('catalogue files, hashes, licences and OS/2 embedding permissions are valid', () => {
  for (const entry of BUNDLED_FONT_LIBRARY) {
    const licence = new URL(entry.license.file, root);
    assert.ok(existsSync(licence), `${entry.id}: missing ${entry.license.file}`);
    assert.ok(readFileSync(licence, 'utf8').trim().length > 100, `${entry.id}: empty licence`);
    for (const face of entry.faces) {
      const bytes = new Uint8Array(readFileSync(new URL(face.file, root)));
      assert.equal(bytes.byteLength, face.bytes, `${face.file}: byte count`);
      assert.equal(sha256(bytes), face.sha256, `${face.file}: SHA-256`);
      const os2 = sfntTable(bytes, 'OS/2');
      const fsType = os2 ? new DataView(bytes.buffer, bytes.byteOffset).getUint16(os2.offset + 8) : 0;
      assert.equal(fsType, face.fsType, `${face.file}: catalogue fsType`);
      assert.equal(fsType & 0x0002, 0, `${face.file}: restricted embedding`);
      assert.equal(fsType & 0x0200, 0, `${face.file}: bitmap-only embedding`);
      assert.deepEqual(fontProgramIdentity(bytes), {
        family: entry.family,
        weight: face.weight,
        style: face.style,
      }, `${face.file}: stable family and face identity`);
    }
  }
});

await initializeComplexTextShaper();

test('every face covers Latin and German editing characters', () => {
  const sample = 'AaZz ä ö ü Ä Ö Ü ß € „ “';
  for (const entry of BUNDLED_FONT_LIBRARY) {
    for (const face of entry.faces) {
      assert.equal(face.missingGerman, '', `${face.file}: importer found missing German glyphs`);
      const bytes = new Uint8Array(readFileSync(new URL(face.file, root)));
      const shaped = shapeComplexText({ text: sample, fontResources: [{ family: entry.family, bytes }], fontSize: 12 });
      assert.equal(shaped.missingGlyphCount, 0, face.file);
    }
  }
});

// Frozen normalized advances for the two reference strings below. These are
// the reference-font signatures used when the approved fit mappings were
// established; a replacement file cannot retain a "fits" label if any width
// changes. Visual equivalents are intentionally absent from this table.
const FIT_REFERENCE_ADVANCES = {
  caladea: [[12.058, 13.148], [13.313, 14.368], [11.806, 12.688], [13.215, 14.077]],
  carlito: [[12.328125, 12.844727], [12.493652, 13.16748], [12.317383, 12.767578], [12.509766, 13.129883]],
  gelasio: [[13.478027, 14.102051], [13.684082, 14.252441], [15.535156, 16.456543], [15.750977, 16.568359]],
  'liberation-mono': [[15.602539, 19.803223], [15.602539, 19.803223], [15.602539, 19.803223], [15.602539, 19.803223]],
  'liberation-sans': [[13.398438, 13.837402], [14.0625, 15.166016], [13.398438, 13.837402], [14.0625, 15.166016]],
  'liberation-sans-narrow': [[10.987305, 11.349121], [11.53125, 12.437988], [10.987305, 11.349121], [11.53125, 12.437988]],
  'liberation-serif': [[12.248535, 13.219238], [12.75, 14.11084], [12.193848, 13.38916], [12.472656, 13.779297]],
  selawik: [[13.307129, 13.736816], [14.286133, 15.083496]],
};
const REFERENCE_STRINGS = ['Hamburgefontsiv 0123456789', 'Äffin grölt: „Öl für süße Füße“ €'];

test('every fits claim retains its verified reference advance widths', () => {
  const fitted = BUNDLED_FONT_LIBRARY.filter(entry => entry.fits.length);
  assert.deepEqual(fitted.map(entry => entry.id).toSorted(), Object.keys(FIT_REFERENCE_ADVANCES).toSorted());
  for (const entry of fitted) {
    const actual = entry.faces.map(face => {
      const measure = createAdvanceMeasurer(new Uint8Array(readFileSync(new URL(face.file, root))));
      return REFERENCE_STRINGS.map(text => Number(measure(text).toFixed(6)));
    });
    assert.deepEqual(actual, FIT_REFERENCE_ADVANCES[entry.id], entry.id);
  }
});
