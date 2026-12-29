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
