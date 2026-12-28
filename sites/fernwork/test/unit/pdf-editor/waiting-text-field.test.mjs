// While a style of marked characters commits, the on-page editor is closed and an invisible field with the same text and
// mark has the focus (interaction/waiting-text-field.js). This table says where each event goes meanwhile; nothing may be
// lost and no letter may become a shortcut of the page.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  handoverEdit, lineLayoutOf, openWaitingField, takeOver, typesText, waitingKey, waitingTextTyped,
} from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/waiting-text-field.js';

const key = (name, more = {}) => ({ key: name, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, isComposing: false, ...more });
const ctrl = (name, more = {}) => key(name, { ctrlKey: true, ...more });
const altGr = name => key(name, { ctrlKey: true, altKey: true, getModifierState: which => which === 'AltGraph' });

// [what is pressed, nothing typed yet, something typed already]
const TABLE = [
  ['a letter', key('G'), 'text', 'text'],
  ['ü', key('ü'), 'text', 'text'],
  ['a letter that is a tool of the page (r, h, t)', key('r'), 'text', 'text'],
  ['a space', key(' '), 'text', 'text'],
  ['@ with AltGr', altGr('@'), 'text', 'text'],
  ['a dead key (´)', key('Dead'), 'text', 'text'],
  ['a key of an IME or a phone', key('Process'), 'text', 'text'],
  ['any key while composing, also Escape', key('Escape', { isComposing: true }), 'text', 'text'],
  ['Enter', key('Enter'), 'text', 'text'],
  ['Backspace', key('Backspace'), 'text', 'text'],
  ['Ctrl+Backspace', ctrl('Backspace'), 'text', 'text'],
  ['Delete', key('Delete'), 'text', 'text'],
  ['ArrowLeft', key('ArrowLeft'), 'text', 'text'],
  ['Shift+End', key('End', { shiftKey: true }), 'text', 'text'],
  ['Ctrl+ArrowRight', ctrl('ArrowRight'), 'text', 'text'],
  ['Ctrl+A', ctrl('a'), 'text', 'text'],
  ['Ctrl+C', ctrl('c'), 'text', 'text'],
  ['Ctrl+X', ctrl('x'), 'text', 'text'],
  ['Ctrl+V (the paste event follows)', ctrl('v'), 'text', 'text'],
  ['Tab (takes the focus away: the writing ends)', key('Tab'), 'text', 'text'],
  ['Ctrl+S (Save takes the focus away, then waits for the text)', ctrl('s'), 'text', 'text'],
  ['Ctrl+B', ctrl('b'), 'style', 'style'],
  ['⌘+I', key('i', { metaKey: true }), 'style', 'style'],
  ['Ctrl+U', ctrl('U'), 'style', 'style'],
  ['Ctrl+Shift+B is no style', ctrl('B', { shiftKey: true }), 'text', 'text'],
  ['Ctrl+Z', ctrl('z'), 'page', 'text'],
  ['Ctrl+Shift+Z', ctrl('Z', { shiftKey: true }), 'page', 'text'],
  ['Ctrl+Y', ctrl('y'), 'page', 'text'],
  ['Escape', key('Escape'), 'end', 'end'],
  ['Ctrl+Enter', ctrl('Enter'), 'end', 'end'],
];
for (const [name, event, untouched, typed] of TABLE) {
  test(`waiting: ${name} → ${untouched}${typed === untouched ? '' : `, after typing → ${typed}`}`, () => {
    assert.equal(waitingKey(event, { changed: false }), untouched);
    assert.equal(waitingKey(event, { changed: true }), typed);
  });
}

test('a key with the focus nowhere is the text\'s when it writes, the page\'s when it is a shortcut', () => {
  for (const event of [key('r'), key('ü'), key(' '), altGr('€'), key('Dead'), key('Process'), key('Unidentified'), key('Enter'),
    key('Backspace'), key('ArrowLeft'), key('End')]) assert.equal(typesText(event), true, event.key);
  for (const event of [ctrl('s'), ctrl('z'), key('a', { altKey: true }), key('F2'), key('Tab'), key('Escape'), key('Shift')]) {
    assert.equal(typesText(event), false, event.key);
  }
});

test('the takeover is one replacement: only what changed', () => {
  assert.equal(handoverEdit('gleich', 'gleich'), null);
  assert.deepEqual(handoverEdit('Zusammengestellt von Lea', 'Geprüft von Lea'), { start: 0, end: 15, text: 'Geprüf' });
  assert.deepEqual(handoverEdit('ab', 'aXb'), { start: 1, end: 1, text: 'X' });
  assert.deepEqual(handoverEdit('aXb', 'ab'), { start: 1, end: 2, text: '' });
  assert.deepEqual(handoverEdit('aaa', 'aa'), { start: 2, end: 3, text: '' });
  assert.deepEqual(handoverEdit('', 'neu'), { start: 0, end: 0, text: 'neu' });
  // 😀 and 😁 share their first half.
  assert.deepEqual(handoverEdit('a😀b', 'a😁b'), { start: 1, end: 3, text: '😁' });
  for (const [before, after] of [['a😀b', 'a😁b'], ['Zeile eins', 'Zeile\nzwei'], ['von von', 'von'], ['x', '']]) {
    const edit = handoverEdit(before, after);
    assert.equal(before.slice(0, edit.start) + edit.text + before.slice(edit.end), after);
  }
});

// A field as the browser has it, as far as the module uses it.
class Field extends EventTarget {
  constructor(value = '') { super(); Object.assign(this, { dataset: {}, value, selectionStart: 0, selectionEnd: 0, selectionDirection: 'none', style: {}, attributes: {} }); }
  setAttribute(name, value) { this.attributes[name] = value; }
  setSelectionRange(start, end, direction = 'none') { Object.assign(this, { selectionStart: start, selectionEnd: end, selectionDirection: direction }); }
  setRangeText(text, start, end) { this.value = this.value.slice(0, start) + text + this.value.slice(end); this.setSelectionRange(start + text.length, start + text.length); }
  focus() { document.activeElement = this; }
  blur() { if (document.activeElement !== this) return; document.activeElement = null; this.dispatchEvent(new Event('blur')); }
  remove() { if (document.activeElement === this) document.activeElement = null; }
  type(text) { this.setRangeText(text, this.selectionStart, this.selectionEnd); this.dispatchEvent(new Event('input')); }
  press(event) { const sent = Object.assign(new Event('keydown', { cancelable: true }), event); this.dispatchEvent(sent); return sent.defaultPrevented; }
}
globalThis.document = {
  activeElement: null, windowFocused: true, hasFocus: () => document.windowFocused, body: { append() {} }, createElement: () => new Field(),
  execCommand(command, _, text = '') { const area = document.activeElement; if (!(area instanceof Field)) return false;
    area.setRangeText(command === 'insertText' ? text : '', area.selectionStart, area.selectionEnd); return true; },
};
globalThis.InputEvent ||= class extends Event {};
const open = (more = {}) => {
  const log = [];
  const waiting = openWaitingField({ text: 'Liste von Lea', start: 0, end: 5,
    onStyle: letter => log.push(`style ${letter}`), onPage: event => log.push(`page ${event.key}`),
    onEnd: (handle, byKey) => log.push(`end ${byKey} ${handle.ended}`), ...more });
  return { waiting, field: waiting.field, log };
};

test('typed over the mark, the text and the caret go into the reopened editor', () => {
  const { waiting, field } = open();
  assert.equal(document.activeElement, field);
  assert.equal(waitingTextTyped(), false);
  for (const letter of 'Größe') field.type(letter);
  assert.equal(waitingTextTyped(), true, 'Undo, Save and gestures wait for it');
  const typed = waiting.state();
  waiting.close();
  assert.equal(waitingTextTyped(), false);
  const editor = new Field('Liste von Lea');
  editor.focus();
  takeOver(editor, 'Liste von Lea', typed);
  assert.equal(editor.value, 'Größe von Lea');
  assert.deepEqual([editor.selectionStart, editor.selectionEnd], [5, 5]);
});

test('nothing typed: the mark comes back', () => {
  const { waiting } = open();
  const editor = new Field('Liste von Lea');
  const state = waiting.state();
  waiting.close();
  editor.focus();
  takeOver(editor, 'Liste von Lea', state);
  assert.deepEqual([editor.value, editor.selectionStart, editor.selectionEnd], ['Liste von Lea', 0, 5]);
});

test('styles: at once while the mark is untouched, after the takeover once something is typed; letters go on meanwhile', () => {
  const { waiting, field, log } = open();
  assert.equal(field.press(ctrl('i')), true);
  field.type('G');
  assert.equal(field.press(ctrl('u')), true);
  field.type('ut');
  assert.deepEqual(log, ['style i']);
  assert.deepEqual(waiting.styles, ['u']);
  assert.equal(waiting.state().value, 'Gut von Lea');
  waiting.close();
});

test('Undo is the document\'s until something is typed; the browser keeps every other key', () => {
  const { waiting, field, log } = open();
  assert.equal(field.press(ctrl('z')), true);
  assert.equal(field.press(key('r')), false);
  field.type('r');
  assert.equal(field.press(ctrl('z')), false, 'the field\'s own undo');
  assert.deepEqual(log, ['page z']);
  waiting.close();
});

test('Escape and a lost focus end the writing, another window in front does not; focused again it goes on', () => {
  const { waiting, field, log } = open();
  document.windowFocused = false;
  field.dispatchEvent(new Event('blur'));
  document.windowFocused = true;
  assert.deepEqual(log, []);
  field.type('X');
  field.press(key('Escape'));
  assert.deepEqual(log, ['end true true']);
  assert.equal(waitingTextTyped(), true, 'what was typed is still to be taken over');
  waiting.focus();
  assert.equal(waiting.ended, false);
  field.blur();
  assert.equal(log.at(-1), 'end false true');
  waiting.close();
});

test('a composition is known, so the takeover waits for it', () => {
  const { waiting, field } = open();
  field.dispatchEvent(new Event('compositionstart'));
  assert.equal(waiting.composing, true);
  field.dispatchEvent(new Event('compositionend'));
  assert.equal(waiting.composing, false);
  waiting.close();
});

test('its lines break where the editor\'s do: End goes to the end of the line, not of the word', () => {
  const { waiting, field } = open();
  assert.match(field.style.cssText, /white-space:pre;/, 'without a layout nothing wraps');
  waiting.close();
  globalThis.getComputedStyle = area => area.computed;
  const area = { clientWidth: 210, computed: { paddingLeft: '4px', paddingRight: '6px', fontSize: '8px', letterSpacing: '0.5px',
    fontFamily: 'Arial', fontWeight: '400', fontStyle: 'normal', whiteSpace: 'pre-wrap', wordBreak: 'normal', overflowWrap: 'normal' } };
  const layout = lineLayoutOf(area);
  assert.deepEqual([layout.width, layout.fontSize, layout.letterSpacing, layout.whiteSpace], ['400px', '16px', '1px', 'pre-wrap']);
  const second = open({ layout });
  assert.equal(second.field.style.width, '400px');
  second.waiting.close();
});
