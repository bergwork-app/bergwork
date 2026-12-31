// A browser can group the letters before and after a Save into a single Undo. Reuse the
// form field's typing runs once a field has a save point. An ordinary form text field
// already owns its history and Escape, including the distinction between /V and display.
import {
  breakFieldRun, createFieldUndo, fieldEditKind, fieldUndoCaret, recordFieldChange, redoFieldChange, undoFieldChange,
} from '../model/form-field-undo.js';

const sessions = new WeakMap();

function session(field) {
  if (!sessions.has(field)) sessions.set(field, { history: createFieldUndo(), value: field.defaultValue });
  return sessions.get(field);
}

export function recordTyping(field, inputType) {
  if (!field.saveTextDraft && !field.matches('.is-combo-edit')) return;
  const state = session(field);
  if (state.replaying) return;
  recordFieldChange(state.history, state.value, { kind: fieldEditKind(inputType), now: performance.now() });
  state.value = field.value;
}

export function saveTypingPoint(field) {
  const state = session(field);
  breakFieldRun(state.history);
  state.value = state.point = field.value;
}

export function forgetTypingPoint(field) {
  sessions.delete(field);
}

export function typingKey(event) {
  const field = event.target;
  const state = sessions.get(field);
  if (state?.point === undefined || event.nativeEvent.isComposing || event.altKey) return;
  const key = event.key.toLowerCase();
  // Escape is not for here: in all of these fields it ends the writing and keeps the words. For a while it went back to the
  // saved text after a Save, and what was typed since was gone without a word (0.1.6).
  const undo = (event.ctrlKey || event.metaKey) && (key === 'z' || key === 'y');
  if (!undo) {
    if (['arrowleft', 'arrowright', 'arrowup', 'arrowdown', 'home', 'end'].includes(key)) breakFieldRun(state.history);
    return;
  }
  const redo = key === 'y' || event.shiftKey;
  const next = redo ? redoFieldChange(state.history, field.value) : undoFieldChange(state.history, field.value);
  // A selected comment can have focus after a move without a single typed letter.
  // Leave document Undo/Redo to the existing comment handler when this run is empty.
  if (next === null && field.matches('.oo-pdf-comment-popover textarea')) return;
  event.stopPropagation();
  event.preventDefault();
  if (next === null || next === field.value) return;
  // Let the same input handler update the controlled value, preview and recovery timer.
  state.replaying = true;
  try {
    const caret = fieldUndoCaret(field.value, next);
    state.value = next;
    field.setRangeText(next, 0, field.value.length);
    field.setSelectionRange(caret, caret);
    field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: redo ? 'historyRedo' : 'historyUndo' }));
  } finally {
    state.replaying = false;
  }
}
