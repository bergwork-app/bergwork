import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const source = readFileSync(new URL('../../web/src/android-back.ts', import.meta.url), 'utf8');
const body = stripTypeScriptTypes(source.replaceAll('export ', ''));

test('Android Back closes the enterprise, report or keyboard shortcuts dialog before touching the document', () => {
  for (const selector of ['.bw-modal-sheet', '.bw-modal-dialog', '.oo-pdf-shortcuts-modal']) {
    const calls = [];
    let visible = true;
    const modal = {
      getClientRects: () => visible ? [{}] : [],
      dispatchEvent(event) { calls.push(event.key); visible = false; },
    };
    const document = { querySelectorAll: selectors => selectors.split(/,\s*/).includes(selector) ? [modal] : [] };
    const page = {};
    const host = Function('globalThis', 'document', 'KeyboardEvent', body + '\nreturn androidBack();')(
      page, document, class { constructor(type, options) { this.key = options.key; } });
    host.onPress(() => { calls.push('editor'); return false; });
    assert.equal(page.__bergworkBack(Infinity), true, selector);
    assert.deepEqual(calls, ['Escape']);
    assert.equal(page.__bergworkBack(Infinity), false);
    assert.deepEqual(calls, ['Escape', 'editor']);
  }
});
