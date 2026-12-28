import assert from 'node:assert/strict';
import test from 'node:test';
import word from '../src/commands/curation/word.js';
import { buildCommandModel } from '../src/commands/model.js';
import { createRecent, searchCommands } from '../src/commands/search.js';
import { wordFixtures } from './helpers.mjs';

const { commands, catalog } = wordFixtures();
const model = buildCommandModel({ app: 'word', commands, catalog, curation: word, platform: 'other' });
const find = (query, options) => searchCommands(model.palette, query, options).map(item => item.id);

test('a label prefix finds the command first', () => {
  assert.equal(find('bold')[0], 'format.bold');
  assert.equal(find('word count')[0], 'review.wordCount');
});

test('every word must match; words may be in label, place or id', () => {
  assert.ok(find('home font bold').includes('format.bold'));
  assert.ok(find('review comment').includes('review.newComment'));
  assert.ok(find('format.bold').includes('format.bold'));
  assert.deepEqual(find('zzzzqq'), []);
});

test('unsharp: letters in order and no accents', () => {
  assert.ok(find('wrdcnt').includes('review.wordCount'));
  assert.ok(find('hyperlink').includes('insert.link'), 'keywords');
});

test('recent commands come first on an empty query and win ties', () => {
  const recent = ['format.italic', 'edit.find'];
  assert.deepEqual(find('', { recent }).slice(0, 2), recent);
  assert.ok(find('i', { recent }).indexOf('format.italic') < 10);
});

test('the history is kept per app, newest first, and survives broken storage', () => {
  const store = new Map();
  const storage = { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) };
  const recent = createRecent('word', storage, 3);
  recent.push('a'); recent.push('b'); recent.push('a'); recent.push('c'); recent.push('d');
  assert.deepEqual(recent.list(), ['d', 'c', 'a']);
  assert.deepEqual(createRecent('sheets', storage).list(), []);
  const broken = createRecent('word', { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } });
  assert.deepEqual(broken.list(), []);
  assert.doesNotThrow(() => broken.push('x'));
});
