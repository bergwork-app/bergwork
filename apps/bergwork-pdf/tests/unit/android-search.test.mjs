import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8');

test('closing the phone keyboard keeps the chosen search hit but restores the view for property fields', () => {
  class Field { matches() { return true; } }
  const search = new Field();
  const start = src.indexOf('const writesBeside =');
  const remembersOldView = Function('document', 'HTMLElement', 'viewport', 'window', 'PDF_COMPACT_QUERY', 'searchInputRef',
    src.slice(start, src.indexOf('\n    };', start) + 7) + '\nreturn writesBeside;');
  const document = { activeElement: search };
  const keep = remembersOldView(document, Field, { contains: () => false },
    { matchMedia: () => ({ matches: true }) }, 'phone', { current: search });
  assert.equal(keep(), false, 'a search is navigation, closing its keyboard must not bring the previous page back');
  document.activeElement = new Field();
  assert.equal(keep(), true, 'the properties card still restores its previous position');
});
