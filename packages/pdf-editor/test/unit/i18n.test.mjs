import test from 'node:test';
import assert from 'node:assert/strict';
import { createI18n } from '../../../web-kit/src/i18n.js';

test('live locale changes and interpolation without reinterpreting file names', () => {
  const { t, locale, setLocale, subscribe, fmt } = createI18n({
    'Open {file}': '{file} öffnen', '{n} page': '{n} Seite', '{n} pages': '{n} Seiten',
  }, 'de-AT');
  const changes = [];
  const stop = subscribe(() => changes.push(locale()));
  assert.equal(t('Open {file}', { file: '$&{file}' }), '$&{file} öffnen');
  assert.equal(t('toString'), 'toString');
  assert.equal(t.plural('{n} page', '{n} pages', 1), '1 Seite');
  assert.equal(t.plural('{n} page', '{n} pages', 0), '0 Seiten');
  assert.equal(fmt.number(1234.5), '1.234,5');
  assert.equal(fmt.bytes(1536), '1,5 KB');
  assert.equal(fmt.list(['a', 'b']), 'a und b');
  assert.equal(fmt.date(new Date(2026, 10, 13)), '13.11.2026');
  setLocale('de');
  setLocale('fr');
  assert.equal(t('Open {file}', { file: 'A' }), 'Open A');
  assert.equal(fmt.bytes(1536), '1.5 KB');
  stop();
  setLocale('de');
  assert.deepEqual(changes, ['en']);
});

test('large selections keep the English warning and use German grouping on a German page', async () => {
  const { setLocale } = await import('../../src/pdf-editor/i18n.js');
  const { tooManyObjectsMessage } = await import('../../src/pdf-editor/model/live-commit-runtime.js');
  assert.equal(tooManyObjectsMessage('moved', 3421), 'At most 2,000 objects can be moved at once; 3,421 are selected.');
  setLocale('de');
  try {
    assert.equal(tooManyObjectsMessage('moved', 3421), 'Du hast 3.421 Objekte ausgewählt. Du kannst höchstens 2.000 auf einmal verschieben.');
    assert.match(tooManyObjectsMessage('turned', 2400), /drehen\.$/);
    assert.match(tooManyObjectsMessage('resized', 2400), /Größe ändern\.$/);
    assert.match(tooManyObjectsMessage('deleted', 2400), /löschen\.$/);
  } finally { setLocale('en'); }
});
