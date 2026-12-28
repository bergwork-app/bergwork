// Undo and Redo inside a form text field, in typing runs (form-multiline-undo-one-char).
//
// The field is a controlled input: its value is set on every change, which breaks the browser's own grouping of typing into
// undo steps (one Ctrl+Z took back one character in a multiline field, "cdef" then "ab" in a single-line one). The field keeps
// its own history instead: a run of typing, of deleting or one paste is one step; a run ends after a pause, a caret move or a
// change of kind. Entries are the field's text before a run with the caret to restore.

export const FIELD_UNDO_RUN_PAUSE_MS = 1000;

export function createFieldUndo() {
  return { undo: [], redo: [], open: false, lastAt: 0, lastKind: null };
}

/** The kind of an edit from an InputEvent's `inputType`. */
export function fieldEditKind(inputType) {
  const type = String(inputType || '');
  if (type === 'insertText' || type === 'insertCompositionText' || type === 'insertLineBreak') return 'insert';
  if (type.startsWith('delete')) return 'delete';
  return 'other';
}

/** Records the text before a change; starts a new step unless the change continues the current run. */
export function recordFieldChange(state, before, { now, kind }) {
  const continues = state.open && kind !== 'other' && kind === state.lastKind && now - state.lastAt <= FIELD_UNDO_RUN_PAUSE_MS;
  if (!continues) state.undo.push(before);
  state.redo = [];
  state.open = kind !== 'other';
  state.lastAt = now;
  state.lastKind = kind;
}

/** A caret move, a click or focus ends the current run. */
export function breakFieldRun(state) {
  state.open = false;
}

/** The entry to show for Ctrl+Z, or null; `current` goes onto the redo stack. */
export function undoFieldChange(state, current) {
  const entry = state.undo.pop();
  state.open = false;
  if (entry === undefined) return null;
  state.redo.push(current);
  return entry;
}

/** The entry to show for Ctrl+Y / Ctrl+Shift+Z, or null; `current` goes back onto the undo stack. */
export function redoFieldChange(state, current) {
  const entry = state.redo.pop();
  state.open = false;
  if (entry === undefined) return null;
  state.undo.push(current);
  return entry;
}

/** Where the caret goes after showing `next` in place of `current`: at the end of what differs. */
export function fieldUndoCaret(current, next) {
  const a = String(current ?? '');
  const b = String(next ?? '');
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix += 1;
  let suffix = 0;
  while (suffix < a.length - prefix && suffix < b.length - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix += 1;
  return b.length - suffix;
}
