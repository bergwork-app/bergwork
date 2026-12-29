import test from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from '../../../../scripts/check-pdf-i18n.mjs';

test('untranslated PDF controls, accessible names and notifications fail the inventory', () => {
  const ui = `const ui = <Dialog title="Edit"><Button aria-label={open ? "Hide" : "Show"}
    onClick={() => showToast("Done")}>Open</Button></Dialog>;`;
  const errors = inspect(ui, 'draft.jsx', { Open: 'Öffnen' });
  for (const key of ['Edit','Hide','Show','Done','Open']) {
    assert.ok(errors.some(message => message.endsWith(' — ' + key)), key);
  }
  assert.deepEqual(inspect('const ui = <Button>{tr("Open")}</Button>', 'draft.jsx', { Open: 'Öffnen' }), []);
});

test('both plurals and their placeholders are checked, document data and logs stay unchanged', () => {
  const ui = `console.log('Closed'); const name = "Untitled.pdf";
    const count = tr.plural("{n} page", "{n} pages", total);`;
  const errors = inspect(ui, 'draft.jsx', { '{n} page': 'Eine Seite' });
  assert.equal(errors.length, 2);
  assert.match(errors[0], /Different placeholders/);
  assert.match(errors[1], /Missing German translation/);
});

test('PDF dictionary names must not depend on the language', () => {
  const ui = 'const type = PDFLib.PDFName.of(tr("Type"));';
  assert.match(inspect(ui, 'draft.jsx', { Type: 'Typ' })[0], /Translation in a PDF object/);
  assert.deepEqual(inspect('const type = PDFLib.PDFName.of("Type");', 'draft.jsx', {}), []);
});
