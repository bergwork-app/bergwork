import { t as tr } from '../../../../../packages/pdf-editor/src/pdf-editor/i18n.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/model/live-commit-runtime.js', import.meta.url), 'utf8').replace(/^export /gmu, '');
const sourceFunction = name => source.match(new RegExp(`\\nfunction ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}`, 'u'))?.[0];
const names = ['selectionItemKey', 'multiSelectionKeys', 'selectionIncludes', 'selectionDisplayLabel'];
const definitions = names.map(sourceFunction);
assert.ok(definitions.every(Boolean), 'selection helpers must stay top-level functions');
const helpers = new Function('tr', 'annotationLabel', 'nativeObjectLabel',
  `${definitions.join('\n')}; return { ${names.join(', ')} };`)(
  tr, () => 'Annotation', () => 'Form/XObject #6',
);

// The overlap hit-cycle compares the current selection's key while nothing is
// selected (after Escape or a click on empty page space). A null selection
// must read as "no key", not throw inside a pointer handler.
test('selection helpers treat a null selection as empty', () => {
  assert.equal(helpers.selectionItemKey(null), '');
  assert.equal(helpers.selectionItemKey(undefined), '');
  assert.equal(helpers.selectionDisplayLabel(null), 'PDF object');
  assert.equal(helpers.selectionIncludes(null, { type: 'text', sourceId: 'a' }), false);
  assert.equal(helpers.selectionIncludes({ type: 'text', sourceId: 'a' }, null), false);
});

test('selection helpers keep their keys for real selections', () => {
  const text = { type: 'text', sourceId: 'doc:txt:12' };
  const form = { type: 'nativeObject', sourceId: 'doc:object:p0:o6' };
  assert.equal(helpers.selectionItemKey(text), 'text:doc:txt:12');
  assert.equal(helpers.selectionIncludes(text, { ...text }), true);
  assert.equal(helpers.selectionIncludes({ type: 'multi', items: [text, form] }, form), true);
  assert.equal(helpers.selectionDisplayLabel(form), 'Form/XObject #6');
});
