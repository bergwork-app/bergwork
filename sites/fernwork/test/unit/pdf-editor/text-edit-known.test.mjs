// The known deviations of the text edit measurement (test/support/text-edit-known.mjs): new is red, gone has to come out.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { changedLooks, checksOf, compareEdits, editKey, judgeEdits, loadKnownEdits } from '../../support/text-edit-known.mjs';

const known = { offen: { 'a.pdf': { 'h/loeschen': ['undo', 'redo'] } }, wackelt: { 'a.pdf': { 'h/loeschen': ['stil'] } } };
const cell = (bedienung, grund) => ({ bedienung, grund });

test('known and wobbling deviations are quiet, a new check, operation or file is named', () => {
  assert.deepEqual(judgeEdits(known, 'a.pdf', [cell('h/loeschen', 'undo,redo,stil')], ['h/loeschen']), { neu: [], weg: [] });
  assert.deepEqual(judgeEdits(known, 'a.pdf', [cell('h/loeschen', 'undo,redo,breite'), cell('h/leerzeichen', 'undo')], ['h/loeschen', 'h/leerzeichen']).neu, ['h/loeschen: breite', 'h/leerzeichen: undo']);
  assert.deepEqual(judgeEdits(known, 'b.pdf', [cell('h/loeschen', 'undo')], ['h/loeschen']).neu, ['h/loeschen: undo']);
});

test('what is gone is named, a wobble is not, and an operation that was not measured is no proof', () => {
  assert.deepEqual(judgeEdits(known, 'a.pdf', [cell('h/loeschen', 'undo')], ['h/loeschen']).weg, ['h/loeschen: redo']);
  assert.deepEqual(judgeEdits(known, 'a.pdf', [], ['h/loeschen']).weg, ['h/loeschen: undo,redo']);
  assert.deepEqual(judgeEdits(known, 'a.pdf', [], []).weg, []);
});

test('the text of an error counts as one check', () => {
  assert.deepEqual(checksOf('undo,Timeout 30000ms exceeded, waiting'), ['fehler', 'undo']);
});

test('an operation that broke off proves nothing gone', () => {
  assert.deepEqual(judgeEdits(known, 'a.pdf', [cell('h/loeschen', 'Timeout 30000ms exceeded')], ['h/loeschen']), { neu: ['h/loeschen: fehler'], weg: [] });
});

const run = (checks, ran = ['h/loeschen']) => ({ red: checks.length ? { 'a.pdf': { 'h/loeschen': checks } } : {}, ran: { 'a.pdf': ran } });
const key = check => editKey('a.pdf', 'h/loeschen', check);

test('gone, kept and new are told apart, and new is not taken in without a cause', () => {
  const seen = compareEdits(known, [run(['undo', 'breite']), run(['undo', 'stil'])]);
  assert.deepEqual([seen.weggefallen, seen.geblieben, seen.neu, seen.aufgenommen], [[key('redo')], [key('stil'), key('undo')], [key('breite')], []]);
  assert.deepEqual(seen.next, { offen: { 'a.pdf': { 'h/loeschen': ['undo'] } }, wackelt: { 'a.pdf': { 'h/loeschen': ['stil'] } }, ursachen: {} });
  const looked = compareEdits(known, [run(['undo', 'breite']), run(['undo', 'stil'])], { [key('breite')]: 'a font without this width' });
  assert.deepEqual([looked.neu, looked.aufgenommen], [[], [key('breite')]]);
  assert.deepEqual(looked.next.wackelt, { 'a.pdf': { 'h/loeschen': ['stil', 'breite'] } });
  assert.deepEqual(looked.next.ursachen, { [key('breite')]: 'a font without this width' });
  assert.deepEqual(compareEdits(known, [run(['breite'])], { [key('breite')]: ' ' }).neu, [key('breite')], 'an empty cause is none');
});

test('what one run did not measure stays on the list', () => {
  for (const other of [run([], []), run(['fehler'])]) {
    const seen = compareEdits(known, [run([]), other]);
    assert.deepEqual([seen.weggefallen, seen.nicht_gemessen.length], [[], 3]);
    assert.deepEqual([seen.next.offen, seen.next.wackelt], [known.offen, known.wackelt]);
  }
});

test('the list names only files of the corpus', () => {
  const at = name => path.resolve(import.meta.dirname, '../../fixtures', name), list = loadKnownEdits(at('text-edit-offen.json'));
  const files = new Set(JSON.parse(readFileSync(at('text-edit-corpus.json'), 'utf8')).files.map(file => file.id));
  assert.deepEqual([...Object.keys(list.offen), ...Object.keys(list.wackelt)].filter(file => !files.has(file)), []);
});

test('a word that looks different is named, within the limits and when it was red before', () => {
  const at = (strichstaerke, breite = 0, extra = {}) => ({ datei: 'a.pdf', bedienung: 'h/wort', grund: 'stil', messwerte: {
    strichstaerke: { ok: true, wert: strichstaerke }, breite: { ok: true, wert: breite }, vorschau: { ms_max: 40 }, ...extra } });
  assert.deepEqual(changedLooks([at(0.99, 0.039)], [at(0.85, 0.065)]), [{ file: 'a.pdf', operation: 'h/wort', moved: { strichstaerke: [0.99, 0.85] } }]);
  assert.deepEqual(changedLooks([at(0.95, 0.145)], [at(0.976, 0.261)]).map(item => item.moved), [{ breite: [0.145, 0.261] }]);
  assert.deepEqual(changedLooks([at(0.99)], [at(0.94)]), [], 'the noise of the picture');
  assert.deepEqual(changedLooks([at(0.99)], [at(0.99, 0, { stil: { ok: false, wert: 1 } })]), [], 'measured only once: nothing to compare');
  assert.deepEqual(changedLooks([], [at(0.5)]), []);
});
