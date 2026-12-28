import assert from 'node:assert/strict';
import test from 'node:test';
import { bindingSignature, buildKeymap, formatShortcut, isPaletteShortcut, matchShortcut, parseShortcut, parseShortcuts } from '../src/commands/keymap.js';
import { buildCommandModel } from '../src/commands/model.js';
import word from '../src/commands/curation/word.js';
import { wordFixtures } from './helpers.mjs';

const event = (init = {}) => ({ key: '', code: '', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, getModifierState: () => false, ...init });

test('Mod is Ctrl, or Cmd on a Mac', () => {
  assert.deepEqual(['ctrl', 'meta'].map(name => parseShortcut('Mod+B', 'other')[name]), [true, false]);
  assert.deepEqual(['ctrl', 'meta'].map(name => parseShortcut('Mod+B', 'mac')[name]), [false, true]);
});

test('alternatives are split, punctuation and named keys are understood', () => {
  const keys = parseShortcuts('Mod+O / Mod+F12 / Mod+Alt+F2').map(binding => binding.key);
  assert.deepEqual(keys, ['o', 'F12', 'F2']);
  assert.equal(parseShortcut('Mod+Shift+-').key, '-');
  assert.equal(parseShortcut('Mod+=').key, '=');
  assert.equal(parseShortcut('Mod+Shift+>').shift, true);
  assert.equal(parseShortcut('Left').key, 'ArrowLeft');
  assert.equal(parseShortcut('Mod+Space').key, 'Space');
  assert.equal(parseShortcut('Hyper+X'), null);
  assert.equal(parseShortcut(''), null);
});

test('display text: Ctrl+Shift+B on Windows and Linux, symbols on a Mac', () => {
  assert.equal(formatShortcut('Mod+Shift+B', 'other'), 'Ctrl+Shift+B');
  assert.equal(formatShortcut('Mod+Shift+B', 'mac'), '⇧⌘B');
  assert.equal(formatShortcut('Mod+Y / Mod+Shift+Z', 'other'), 'Ctrl+Y / Ctrl+Shift+Z');
  assert.equal(formatShortcut('Alt+Left', 'other'), 'Alt+Left');
});

test('matching: letters by the typed character (QWERTZ), digits and punctuation by key or physical key', () => {
  const entries = [{ id: 'format.bold', shortcut: 'Mod+B' }, { id: 'format.subscript', shortcut: 'Mod+=' }, { id: 'view.zoomIn', shortcut: 'Mod+Shift+>' },
    { id: 'para.heading1', shortcut: 'Mod+Alt+1' }, { id: 'edit.undo', shortcut: 'Mod+Z' }];
  const keymap = buildKeymap(entries, 'other');
  assert.equal(matchShortcut(keymap, event({ key: 'b', code: 'KeyB', ctrlKey: true }))?.id, 'format.bold');
  assert.equal(matchShortcut(keymap, event({ key: 'B', code: 'KeyB', ctrlKey: true }))?.id, 'format.bold', 'caps lock');
  assert.equal(matchShortcut(keymap, event({ key: 'z', code: 'KeyY', ctrlKey: true }))?.id, 'edit.undo', 'German keyboard: Z is on the Y key');
  assert.equal(matchShortcut(keymap, event({ key: '=', code: 'Equal', ctrlKey: true }))?.id, 'format.subscript');
  assert.equal(matchShortcut(keymap, event({ key: '>', code: 'Period', ctrlKey: true, shiftKey: true }))?.id, 'view.zoomIn');
  assert.equal(matchShortcut(keymap, event({ key: '1', code: 'Digit1', ctrlKey: true, altKey: true }))?.id, 'para.heading1');
  assert.equal(matchShortcut(keymap, event({ key: 'b', code: 'KeyB' })), null, 'no modifier');
  assert.equal(matchShortcut(keymap, event({ key: 'b', code: 'KeyB', ctrlKey: true, shiftKey: true })), null, 'extra modifier');
  assert.equal(matchShortcut(keymap, event({ key: 'b', code: 'KeyB', metaKey: true })), null, 'Cmd is not Mod on Windows');
});

test('a Mac matches Cmd, and Option+letter by the physical key', () => {
  const keymap = buildKeymap([{ id: 'a', shortcut: 'Mod+B' }, { id: 'b', shortcut: 'Mod+Alt+C' }], 'mac');
  assert.equal(matchShortcut(keymap, event({ key: 'b', code: 'KeyB', metaKey: true }))?.id, 'a');
  assert.equal(matchShortcut(keymap, event({ key: 'b', code: 'KeyB', ctrlKey: true })), null);
  assert.equal(matchShortcut(keymap, event({ key: 'ç', code: 'KeyC', metaKey: true, altKey: true }))?.id, 'b');
});

test('AltGr, composition and dead keys never fire a shortcut', () => {
  const keymap = buildKeymap([{ id: 'x', shortcut: 'Mod+Alt+2' }], 'other');
  const altGr = event({ key: '²', code: 'Digit2', ctrlKey: true, altKey: true, getModifierState: name => name === 'AltGraph' });
  assert.equal(matchShortcut(keymap, altGr), null);
  assert.equal(matchShortcut(keymap, event({ key: '2', code: 'Digit2', ctrlKey: true, altKey: true, isComposing: true })), null);
  assert.equal(matchShortcut(keymap, event({ key: 'Dead', code: 'Quote', ctrlKey: true })), null);
});

test('plain editing keys only match when the editor surface asks for them', () => {
  const keymap = buildKeymap([{ id: 'text.newParagraph', shortcut: 'Enter' }, { id: 'select.all', shortcut: 'Mod+A' }, { id: 'view.vertical', shortcut: 'Shift+F5' }], 'other');
  assert.equal(matchShortcut(keymap, event({ key: 'Enter', code: 'Enter' })), null);
  assert.equal(matchShortcut(keymap, event({ key: 'Enter', code: 'Enter' }), { editing: true })?.id, 'text.newParagraph');
  assert.equal(matchShortcut(keymap, event({ key: 'a', code: 'KeyA', ctrlKey: true }))?.id, 'select.all');
  assert.equal(matchShortcut(keymap, event({ key: 'F5', code: 'F5', shiftKey: true }))?.id, 'view.vertical', 'function keys are not editing keys');
});

test('Ctrl+K belongs to the palette; Insert Link gets no shortcut', () => {
  const keymap = buildKeymap([{ id: 'insert.link', shortcut: 'Mod+K' }], 'other');
  assert.equal(matchShortcut(keymap, event({ key: 'k', code: 'KeyK', ctrlKey: true })), null);
  assert.equal(isPaletteShortcut(keymap, event({ key: 'k', code: 'KeyK', ctrlKey: true })), true);
  assert.equal(isPaletteShortcut(keymap, event({ key: 'k', code: 'KeyK', ctrlKey: true, shiftKey: true })), false);
  assert.deepEqual(keymap.conflicts, [{ id: 'insert.link', shortcut: 'Mod+K', reason: 'palette' }]);
  const mac = buildKeymap([{ id: 'insert.link', shortcut: 'Mod+K' }], 'mac');
  assert.equal(isPaletteShortcut(mac, event({ key: 'k', code: 'KeyK', metaKey: true })), true);
});

test('shortcuts the browser keeps are not bound', () => {
  const reserved = ['Mod+W', 'Mod+T', 'Mod+N', 'Mod+Shift+T', 'Mod+Tab', 'F5', 'Mod+PageDown', 'Mod+1', 'Alt+F4'];
  const keymap = buildKeymap(reserved.map((shortcut, index) => ({ id: `r${index}`, shortcut })), 'other');
  assert.deepEqual(keymap.bindings, []);
  assert.deepEqual(keymap.conflicts.map(conflict => conflict.reason), reserved.map(() => 'browser'));
  assert.equal(buildKeymap([{ id: 'q', shortcut: 'Mod+Q' }], 'other').bindings.length, 1, 'Ctrl+Q is free on Windows and Linux');
  assert.equal(buildKeymap([{ id: 'q', shortcut: 'Mod+Q' }], 'mac').bindings.length, 0, 'Cmd+Q quits on a Mac');
});

test('two commands with one shortcut: the first keeps it, the second is listed', () => {
  const keymap = buildKeymap([{ id: 'a', shortcut: 'Mod+B' }, { id: 'b', shortcut: 'Mod+B' }], 'other');
  assert.deepEqual(keymap.conflicts, [{ id: 'b', shortcut: 'Mod+B', reason: 'duplicate', with: 'a' }]);
});

// The documented conflict list for Word (keymap.js header). A change here is a decision: update the header and the report.
test('Word: the shortcuts that are not bound are exactly the documented ones', () => {
  const { commands, catalog } = wordFixtures();
  const model = buildCommandModel({ app: 'word', commands, catalog, curation: word, platform: 'other' });
  const list = model.keymap.conflicts.map(conflict => `${conflict.shortcut} ${conflict.id} ${conflict.reason}`).sort();
  assert.deepEqual(list, [
    'F5 edit.goto browser',
    'Mod+1 para.single browser',
    'Mod+2 para.double browser',
    'Mod+5 para.oneAndHalf browser',
    'Mod+8 view.marks browser',
    'Mod+F4 file.close browser',
    'Mod+K insert.link palette',
    'Mod+N file.new browser',
    'Mod+PageDown edit.findNext browser',
    'Mod+PageUp edit.findPrevious browser',
    'Mod+Shift+F5 insert.bookmark browser',
    'Mod+Shift+N para.normal browser',
    'Mod+Shift+T para.removeHanging browser',
    'Mod+Shift+W format.wordUnderline browser',
    'Mod+T para.hangingIndent browser',
    'Mod+Tab text.insertTab browser',
    'Mod+W file.close browser',
  ].sort());
});

test('Word: every command keeps a way to run it even when its shortcut is taken', () => {
  const { commands, catalog } = wordFixtures();
  const model = buildCommandModel({ app: 'word', commands, catalog, curation: word, platform: 'other' });
  const paletteIds = new Set(model.palette.map(item => item.id));
  for (const conflict of model.keymap.conflicts) assert.ok(paletteIds.has(conflict.id), `${conflict.id} is in the palette`);
  // Hyperlink: no shortcut shown anywhere.
  assert.equal(model.palette.find(item => item.id === 'insert.link').shortcut, '');
  // Alternatives survive when one of them is taken: Find Next keeps F3 and Ctrl+G.
  const next = model.keymap.bindings.filter(bound => bound.id === 'edit.findNext').map(bound => bound.binding.text).sort();
  assert.deepEqual(next, ['F3', 'Mod+G', 'Shift+F4']);
});

test('signatures are stable', () => {
  assert.equal(bindingSignature(parseShortcut('Mod+Shift+B')), 'ctrl+shift+b');
  assert.equal(bindingSignature(parseShortcut('Shift+Mod+B')), 'ctrl+shift+b');
});
