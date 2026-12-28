import assert from 'node:assert/strict';
import { test } from 'node:test';
import { commandForKey } from '../../src/word/keys.js';

const key = (k, mods = {}) => ({ key: k, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods });

test('arrows move the caret, Shift extends, Ctrl jumps by word', () => {
  assert.deepEqual(commandForKey(key('ArrowLeft')), { id: 'caret.left', params: {}, reveal: true });
  assert.deepEqual(commandForKey(key('ArrowRight', { shiftKey: true })), { id: 'caret.right', params: { extend: true }, reveal: true });
  assert.equal(commandForKey(key('ArrowLeft', { ctrlKey: true })).id, 'caret.wordLeft');
  assert.equal(commandForKey(key('End', { ctrlKey: true })).id, 'caret.docEnd');
});

test('Cmd replaces Ctrl on a Mac', () => {
  assert.equal(commandForKey(key('b', { metaKey: true }), { mac: true }).id, 'format.bold');
  assert.equal(commandForKey(key('b', { ctrlKey: true }), { mac: true }), null);
  assert.equal(commandForKey(key('ArrowLeft', { altKey: true }), { mac: true }).id, 'caret.wordLeft');
});

test('formatting and history keys', () => {
  assert.equal(commandForKey(key('b', { ctrlKey: true })).id, 'format.bold');
  assert.equal(commandForKey(key('I', { ctrlKey: true })).id, 'format.italic');
  assert.equal(commandForKey(key('u', { ctrlKey: true })).id, 'format.underline');
  assert.equal(commandForKey(key('z', { ctrlKey: true })).id, 'edit.undo');
  assert.equal(commandForKey(key('z', { ctrlKey: true, shiftKey: true })).id, 'edit.redo');
  assert.equal(commandForKey(key('y', { ctrlKey: true })).id, 'edit.redo');
});

test('editing keys; plain characters and paste/copy are not commands', () => {
  assert.equal(commandForKey(key('Enter')).id, 'text.newParagraph');
  assert.equal(commandForKey(key('Enter', { shiftKey: true })).id, 'text.lineBreak');
  assert.equal(commandForKey(key('Backspace')).id, 'text.backspace');
  assert.equal(commandForKey(key('Backspace', { ctrlKey: true })).id, 'text.deleteWordBack');
  assert.equal(commandForKey(key('Delete')).id, 'text.delete');
  assert.equal(commandForKey(key('a')), null);
  assert.equal(commandForKey(key('v', { ctrlKey: true })), null);
  assert.equal(commandForKey({ ...key('Enter'), isComposing: true }), null);
});
