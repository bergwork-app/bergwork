// A style of characters marked in the on-page editor (Ctrl+B, the bar, Properties) closes the editor for its commit, and
// the shell reopens it with the same mark once that landed (`barSession` in pdf-tools-shell.jsx): half a second, more on
// a slow machine. What a person does in between belongs to the text. Holding single keys and playing them back missed
// something every time (letters became shortcuts of the page, a key's release switched the bar, ´ + e, paste, Ctrl+Left).
//
// So the text has a real field all the time: from the close to the reopen an invisible <textarea> with the same text and
// the same mark has the focus. The browser types, deletes, marks, composes, pastes and undoes in it as in any field; the
// reopened editor then takes over the difference and the caret (`handoverEdit`).
//
// Where each event goes meanwhile (`waitingKey` decides the keys; the test has this table):
//   letters, AltGr characters, Enter, Backspace, Delete, arrows, Home/End, with Shift or Ctrl, Ctrl+A/C/X/V  the field
//   keypress, beforeinput, input, keyup, dead keys, IME, a phone's keyboard, paste from the menu             the field
//   Ctrl+B/I/U: nothing typed yet                                         a further style of the marked characters
//               something typed                                           after the takeover, on the text as it is then
//   Ctrl+Z/Y:   something typed                                           the field's own undo
//               nothing typed yet                                         the document's Undo, behind the style
//   Escape, Ctrl+Enter, Tab, a press elsewhere, Save (they take the focus)  end the writing: what was typed is taken over
//               and committed, then the text closes; with nothing typed it just stays closed
//   a letter while nothing has the focus                                  back to the field, never a shortcut
//   other shortcuts (Ctrl+S, Ctrl+F, zoom)                                as in the open text

/** What a key pressed in the waiting field means: 'text' (the browser's own), 'style', 'page' or 'end'. */
export function waitingKey(event, { changed = false } = {}) {
  if (event.isComposing) return 'text';
  if (event.key === 'Escape') return 'end';
  // AltGr arrives as Ctrl+Alt on Windows: @, € and { are characters.
  if (event.altKey || !(event.ctrlKey || event.metaKey)) return 'text';
  const key = String(event.key || '').toLowerCase();
  if (key === 'enter') return 'end';
  if (!event.shiftKey && (key === 'b' || key === 'i' || key === 'u')) return 'style';
  if ((key === 'z' || key === 'y') && !changed) return 'page';
  return 'text';
}

/** Whether a key pressed while nothing has the focus is meant for the text: a character or a key that edits text. */
export function typesText(event) {
  if (event.isComposing || ['Dead', 'Process', 'Unidentified'].includes(event.key) || event.keyCode === 229) return true;
  const altGr = event.getModifierState?.('AltGraph') === true;
  if ((event.ctrlKey || event.metaKey || event.altKey) && !altGr) return false;
  return String(event.key || '').length === 1 || ['Enter', 'Backspace', 'Delete', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key);
}

/** The one replacement that makes `before` into `after`: `{ start, end, text }`, or null when they are the same. */
export function handoverEdit(before, after) {
  if (before === after) return null;
  const shortest = Math.min(before.length, after.length);
  let start = 0;
  while (start < shortest && before[start] === after[start]) start += 1;
  let tail = 0;
  while (tail < shortest - start && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail += 1;
  // Never between the two halves of an emoji.
  const half = code => code >= 0xD800 && code <= 0xDBFF;
  if (start > 0 && half(before.charCodeAt(start - 1))) start -= 1;
  if (tail > 0 && half(before.charCodeAt(before.length - tail - 1))) tail -= 1;
  return { start, end: before.length - tail, text: after.slice(start, after.length - tail) };
}

/** Makes `area` hold what was typed into the waiting field, with the same caret, through the browser's own text input. */
export function takeOver(area, before, { value, start, end, direction = 'none' }) {
  const edit = handoverEdit(before, value);
  if (edit) {
    area.setSelectionRange(edit.start, edit.end);
    const typed = edit.text ? document.execCommand('insertText', false, edit.text) : document.execCommand('delete');
    if (!typed || area.value !== value) {
      area.setRangeText(edit.text, edit.start, edit.end, 'end');
      area.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: edit.text }));
    }
  }
  area.setSelectionRange(start, end, direction);
  area.dispatchEvent(new Event('select', { bubbles: true }));
}

// Text typed and not taken over yet: Undo, Save and the next gesture wait for it (`stepsPending` in the shell).
const unsaved = new Set();
export const waitingTextTyped = () => unsaved.size > 0;

/**
 * How the editor `area` breaks its lines, for the waiting field: Home, End and the arrows then go where they would have
 * gone. (In a field 1 px wide every word was a line, and End went to the end of the marked word.) Scaled up to 16 px, below
 * which a phone zooms to a field.
 */
export function lineLayoutOf(area) {
  const style = getComputedStyle(area);
  const px = value => Number.parseFloat(value) || 0;
  const scale = Math.max(1, 16 / (px(style.fontSize) || 16));
  return {
    width: `${Math.max(1, (area.clientWidth - px(style.paddingLeft) - px(style.paddingRight)) * scale)}px`,
    fontSize: `${px(style.fontSize) * scale || 16}px`,
    letterSpacing: style.letterSpacing === 'normal' ? 'normal' : `${px(style.letterSpacing) * scale}px`,
    fontFamily: style.fontFamily, fontWeight: style.fontWeight, fontStyle: style.fontStyle,
    whiteSpace: style.whiteSpace, wordBreak: style.wordBreak, overflowWrap: style.overflowWrap,
  };
}

/**
 * Opens the field: `text` with `start`..`end` marked, its lines as in `layout` (`lineLayoutOf`; none: one line each). `onStyle(letter)` and `onPage(event)` get the keys that are not the
 * text's, `onEnd(handle, byKey)` runs when the field loses the focus (by Escape or Ctrl+Enter, or to something else). Returns the field's handle.
 */
export function openWaitingField({ text, start, end, layout = null, onStyle, onPage, onEnd }) {
  const field = document.createElement('textarea');
  field.dataset.waitingText = '';
  field.setAttribute('aria-label', 'Text');
  field.tabIndex = -1;
  field.value = text;
  // On screen and 16 px, so that a phone neither closes its keyboard nor zooms or scrolls to it.
  field.style.cssText = 'position:fixed;left:0;top:40%;width:1px;height:1px;padding:0;border:0;opacity:0;font-size:16px;white-space:pre;resize:none;pointer-events:none;';
  Object.assign(field.style, layout);
  document.body.append(field);
  const handle = {
    field,
    // The writing has ended: the reopened editor takes the text over and closes.
    ended: false,
    byKey: false,
    // Styles pressed after typing, for the reopened editor (letters of the shortcuts).
    styles: [],
    composing: false,
    changed: () => field.value !== text,
    state: () => ({ value: field.value, start: field.selectionStart, end: field.selectionEnd, direction: field.selectionDirection || 'none' }),
    focus() { handle.ended = false; field.focus({ preventScroll: true }); },
    close() { unsaved.delete(handle); handle.closed = true; field.remove(); },
    closed: false,
  };
  field.addEventListener('compositionstart', () => { handle.composing = true; });
  field.addEventListener('compositionend', () => { handle.composing = false; });
  field.addEventListener('input', () => { if (handle.changed()) unsaved.add(handle); else unsaved.delete(handle); });
  field.addEventListener('keydown', event => {
    const to = waitingKey(event, { changed: handle.changed() });
    if (to === 'text') return;
    event.preventDefault();
    event.stopPropagation();
    if (to === 'end') { handle.byKey = true; field.blur(); }
    else if (to === 'page') onPage(event);
    else if (handle.changed()) handle.styles.push(event.key.toLowerCase());
    else onStyle(event.key.toLowerCase());
  });
  field.addEventListener('blur', () => {
    // Another window in front: the field still is the focused one.
    if (handle.closed || !document.hasFocus()) return;
    handle.ended = true;
    onEnd(handle, handle.byKey);
    handle.byKey = false;
  });
  field.focus({ preventScroll: true });
  field.setSelectionRange(start, end);
  return handle;
}
