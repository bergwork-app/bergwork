import assert from 'node:assert/strict';
import test from 'node:test';
import { libraryFontUnavailableError } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/bundled-font-library.js';
import { registerFontSupplement, supplementSubstitute } from '../../../../../packages/pdf-editor/src/pdf-editor/model/text-font-supplement.js';

// Which face completes a font, what the notice names, and what is said when no face could be loaded.

const loads = reply => { const asked = []; globalThis.fetch = async url => { asked.push(String(url)); return reply(String(url)); }; return asked; };
const program = async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) });
const register = async (_runtime, file) => ({ hash: `hash of ${file.name}` });

test('the notice names another family, never the font itself', () => {
  assert.equal(supplementSubstitute('CMR10'), null, 'TeX Modern is the same family');
  assert.equal(supplementSubstitute('ABCDEE+Georgia').entry.label, 'Gelasio');
  assert.deepEqual([supplementSubstitute('ABCDEE+Unheard', { serif: true })].map(item => [item.tier, item.sourceLabel, item.entry.label]),
    [['general', 'Unheard', 'Liberation Serif']]);
});

for (const [font, family] of [['CMR10', /TeX Modern/u], ['ABCDEE+Calibri', /Carlito/u], ['ABCDEE+Unheard', /Liberation/u]]) {
  test(`offline: ${font} says which font could not be loaded, and the next edit asks again`, async t => {
    const fetchBefore = globalThis.fetch;
    t.after(() => { globalThis.fetch = fetchBefore; });
    const runtime = { kernel: {} };
    const asked = loads(async () => { throw new TypeError('Failed to fetch'); });
    const offline = await registerFontSupplement(runtime, font, null, register);
    assert.match(offline.unavailable, family);
    assert.equal(offline.hashes, undefined);
    const error = libraryFontUnavailableError(offline.unavailable);
    assert.equal(error.code, 'font-unavailable');
    assert.match(error.message, /are you offline\?\)\. Nothing was changed in your PDF\./u);
    const before = asked.length;
    const again = loads(program);
    const online = await registerFontSupplement(runtime, font, null, register);
    assert.ok(before > 0 && again.length > 0 && online.hashes.length > 0);
  });
}
