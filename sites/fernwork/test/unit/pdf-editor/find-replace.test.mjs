import test from 'node:test';
import assert from 'node:assert/strict';
import { occurrences, remainingMatches, replacementGroups, tryReplacementGroups } from '../../../../../packages/pdf-editor/src/pdf-editor/model/find-replace.js';
import { createRichTextDocument } from '../../../../../packages/pdf-editor/src/pdf-editor/model/rich-text-document.js';
import { searchReplacements } from '../../../../../packages/pdf-editor/src/pdf-editor/model/replace-search.js';

const edit = (text, query, replacement, options, richTextDocument) =>
  replacementGroups(occurrences({ text, key: 'a', richTextDocument }, query, options), replacement);

test('folded matches replace exactly the original range, leaving other spelling, spaces and astral characters untouched', () => {
  for (const [source, query] of [['Büro', 'Bu\u0308ro'], ['Bu\u0308ro', 'BÜRO'], ['oﬃce', 'Office'], ['Straße', 'STRASSE'],
    ['Netz\u00adwerk', 'Netzwerk'], ['zwei\u00a0Worte', 'zwei Worte'], ['Buch-\nseite', 'Buchseite'], ['“Titel”', '"Titel"']]) {
    const prefix = '😀\u00a0A\u0308  ', suffix = '  ﬃ\u00adÖ';
    const { changes } = edit(prefix + source + suffix, query, 'Neu');
    assert.equal(changes[0].next.text, prefix + 'Neu' + suffix, source);
  }
  assert.equal(edit('ﬀ', 'f', 'z').left.length, 1);
  assert.equal(edit('ß', 's', 'z').changes.length, 0);
});

test('one pass, whole words, case, literal replacement and deletion', () => {
  assert.equal(edit('Haus Haus', 'Haus', 'Hausboot').changes[0].next.text, 'Hausboot Hausboot');
  assert.equal(edit('Haus HAUS Haustür Haus_1', 'Haus', '$&', { caseSensitive: true, wholeWord: true }).changes[0].next.text, '$& HAUS Haustür Haus_1');
  assert.equal(edit('A Haus Haus B  C', 'Haus', '').changes[0].next.text, 'A B  C');
  assert.equal(edit('Haus', 'Haus', '').changes[0].next.text, '');
  assert.equal(edit('Haus', 'Haus', 'Haus').changes.length, 0);
});

test('a range takes its own character style, surrounding runs keep theirs', () => {
  const face = { resourceId: 'base14:Helvetica', family: 'Helvetica', weight: '400', style: 'normal' };
  const plain = { ...face, fontSize: 12, color: '#000000ff' };
  const strong = { ...plain, fontSize: 15, color: '#cc0000ff', decoration: { underline: true } };
  const text = 'A Haus B';
  const rich = createRichTextDocument({ text, fontResources: [{ ...face, kind: 'base14' }], defaultCharacterStyle: plain,
    runs: [{ start: 0, end: 2, style: plain }, { start: 2, end: 6, style: strong }, { start: 6, end: 8, style: plain }] });
  const next = edit(text, 'Haus', 'Dachstuhl', {}, rich).changes[0].next.richTextDocument;
  assert.equal(next.text, 'A Dachstuhl B');
  assert.deepEqual(next.runs.map(run => run.style), rich.runs.map(run => run.style));
  assert.equal(edit(text, 'A Haus', 'Dach', {}, rich).left.length, 1);
});

test('a rejected write in the middle stays in the list and cancellation prevents publication', async () => {
  const changes = ['one', 'two', 'three'].map(text => edit(text, text, 'new').changes[0]);
  const controller = new AbortController();
  const result = await tryReplacementGroups(changes, async batch => {
    if (batch.includes(changes[1])) throw Object.assign(new Error('Cannot write'), { rejected: true });
  }, controller.signal, () => {});
  assert.deepEqual(result.done, [changes[0], changes[2]]);
  assert.equal(result.left[0].text, 'two');
  await assert.rejects(tryReplacementGroups(changes, async () => controller.abort(), controller.signal, () => {}), { name: 'AbortError' });
});

test('repeat Replace from the middle, including an insertion that matches twice and a deleted space', () => {
  const find = text => occurrences({ key: 'row', text }, 'Haus');
  const hits = find('Haus Haus Haus');
  const after = remainingMatches(hits, hits[1], find('Haus HausHaus Haus'));
  assert.deepEqual(after.map(hit => hit.start), [0, 14]);
  const last = remainingMatches(after, after[1], find('Haus HausHaus Hausboot'));
  assert.deepEqual(last.map(hit => hit.start), [0]);
  assert.deepEqual(remainingMatches(last, last[0], find('Hausboot HausHaus Hausboot')), []);
  assert.deepEqual(remainingMatches(hits, hits[1], find('Haus Haus')).map(hit => hit.start), [0, 5]);
});

test('folded matches never cut off another character or rewrite unselected whitespace', () => {
  for (const [needle, source] of [['fö', 'fo\u0308'], ['strasse', 'STRAẞE'], ['Über', 'U\u0308ber'],
    ['ff', 'ﬀ'], ['ffi', 'ﬃ'], ['fi', 'ﬁ'], ['é', 'e\u0301'], ['A B', 'A\u00a0  B'], ['Überblick', 'Über\u00adblick']]) {
    const untouched = ' A\u0308\u00ad\u00a0 \u00a0\u00a0\uFB02  🏠 ';
    const text = source + untouched + source;
    const matches = occurrences({ text, key: 'text' }, needle);
    assert.deepEqual(matches.map(hit => hit.text), [source, source], needle);
    assert.equal(replacementGroups(matches, '🚪').changes[0].next.text, '🚪' + untouched + '🚪');
  }
  for (const [source, part] of [['ﬄ', 'ff'], ['oﬃce', 'of'], ['Maße', 'se']]) {
    const found = edit(source, part, 'X');
    assert.equal(found.changes.length, 0);
    assert.match(found.left[0].reason, /ligature/);
  }
});

test('search respects ownership, native replies, layers, scans and protected documents', async () => {
  const box = { pageId: 'p', x: 10, y: 30, w: 60, h: 12, liveCommitted: true };
  const doc = { id: 'pdf', pages: [{ id: 'p', sourceIndex: 0 }], layerPresentation: { 'ann:locked': { locked: true } },
    annotations: [
      { ...box, type: 'text', id: 'locked', text: 'Haus' },
      { ...box, type: 'rect', id: 's', y: 45, shapeText: { text: 'Haus' } },
      { ...box, type: 'comment', id: 'c', y: 60, text: 'Haus', annotationObjectNumber: 40 },
    ] };
  const engine = {
    revision: 1,
    readAnnotations: async () => ({ pages: [{ pageIndex: 0, annotations: [
      { index: 0, objectNumber: 40, subtype: 1, entries: { Contents: '(Haus)' } },
      { index: 1, objectNumber: 41, subtype: 1, inReplyToObjectNumber: 40, entries: { Contents: '(Mein Haus)' } },
    ] }] }),
    inspectPage: async () => ({ objects: [{ typeName: 'image' }] }),
    pageTextGlyphs: async () => ({ count: 0 }),
  };
  const options = { doc, engine, signal: new AbortController().signal, query: 'Haus', options: {},
    fractions: () => [0, 1], progress() {}, itemsForPage: () => [], widgets: async () => [] };
  const search = await searchReplacements(options);
  assert.equal(search.matches.length, 4);
  assert.deepEqual(search.matches.map(hit => hit.reason), ['This layer is locked.', '', '', 'Replies cannot be replaced.']);
  assert.deepEqual(search.matches.filter(hit => !hit.reason).map(hit => hit.target.kind), ['shape', 'annotation']);
  assert.match(search.warnings[0], /images only/);
  const blocked = await searchReplacements({ ...options, protectedReason: 'Signed PDF' });
  assert.equal(replacementGroups(blocked.matches, 'Villa').changes.length, 0);
});

test('a change during the scan invalidates every match before the next page is read', async () => {
  const engine = { revision: 1, readAnnotations: () => ({}), inspectPage() { engine.revision++; } };
  await assert.rejects(searchReplacements({ engine, doc: { pages: [{ id: 'a', sourceIndex: 0 }] },
    signal: new AbortController().signal }), /PDF changed/);
});
