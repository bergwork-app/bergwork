// The text being written in a shape: its look while the writing goes on (ui/shape-text.jsx). The bar's size, Bold, Italic
// and colour change this draft and the field shows it at once; when the writing ends, words and look go into the document
// together, one Undo step. Before, the bar offered fill and stroke while the user wrote, and a new text had no look to change
// until it was written.
import { useSyncExternalStore } from 'react';

/** The bar and what it opens: the writing goes on while the focus is there (typing a size, choosing a colour). */
const WRITING_BAR = '.oo-pdf-mini-toolbar, .oo-pdf-phone-card, .oo-ui-popover, .oo-pdf-color-menu, [role="listbox"], [role="menu"]';

let current = null;
// A press elsewhere, taken before any other listener of the editor (this module is loaded before the editor listens): it clears the
// bar away on the press, and a size still being typed there went with its field.
let pressed = null;
if (typeof window !== 'undefined') window.addEventListener('pointerdown', event => pressed?.(event), true);

const listeners = new Set();
const publish = next => {
  current = next;
  for (const listener of [...listeners]) listener();
};
const subscribe = listener => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
const snapshot = () => current;

/** `{ id, look }` of the shape written in, or null. */
export const useShapeWriting = () => useSyncExternalStore(subscribe, snapshot, snapshot);

export const lookOfWriting = id => (current?.id === id ? current.look : null);

/** From the bar: the look changes, and the writer goes on where they were. */
export function changeWritingLook(patch) {
  if (!current) return;
  const { field } = current;
  publish({ ...current, look: { ...current.look, ...patch } });
  // Not while the writing is being ended: the size typed last still counts, the focus stays where the press put it.
  if (!current.ending && field?.isConnected && document.activeElement !== field) field.focus({ preventScroll: true });
}

export const toggledLook = (look, style) => (style === 'bold'
  ? { fontWeight: look.fontWeight === '700' ? '400' : '700' }
  : { fontStyle: look.fontStyle === 'italic' ? 'normal' : 'italic' });

/** Done, or a press elsewhere: a number still being typed in the bar is taken first. */
export function finishShapeWriting() {
  if (!current || current.ending) return false;
  const { finish } = current;
  publish({ ...current, ending: true });
  const active = document.activeElement;
  if (active instanceof HTMLElement && active.closest(WRITING_BAR)) active.blur();
  finish();
  return true;
}

/**
 * The field of a shape opened. Returns `{ blurred, stop }`: `blurred(event)` from the field's onBlur ends the writing unless
 * the focus went into the bar; `stop()` when the field is gone.
 */
export function beginShapeWriting({ id, look, field, finish }) {
  const own = node => node instanceof Element && (node === field || node.closest(WRITING_BAR));
  publish({ id, look, field, finish, ending: false });
  // The focus is in the bar: a press or the focus anywhere else ends the writing.
  const elsewhere = event => { if (document.activeElement !== field && !own(event.target)) finishShapeWriting(); };
  pressed = elsewhere;
  document.addEventListener('focusin', elsewhere, true);
  return {
    blurred: event => { if (!own(event.relatedTarget)) finishShapeWriting(); },
    stop: () => {
      if (pressed === elsewhere) pressed = null;
      document.removeEventListener('focusin', elsewhere, true);
      if (current?.field === field) publish(null);
    },
  };
}
