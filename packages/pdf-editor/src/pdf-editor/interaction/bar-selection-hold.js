// Characters selected in the on-page text editor survive a click or focus in a control of the bars (mini
// toolbar, Properties, their menus). The textarea would close its editor on blur; when the focus goes to such a
// control, the editor stays open, unfocused, with its selection, until a click on the page, Escape, or the control's
// commit closes it (the shell then reopens it with the same selection, see `barSession` in pdf-tools-shell.jsx).
const BARS = '.oo-pdf-mini-toolbar, .oo-pdf-inspector, [role="listbox"], [role="menu"], [role="dialog"], .oo-pdf-popover, .oo-pdf-color-menu';
const TEXT_ENTRY = 'textarea, [contenteditable="true"]';
// The mini toolbar's extras (the stack switcher, "Edit points") pick or change another object, not the marked
// characters: the editor ends there as it does with a caret (PDF-F42 S7: held, it stayed open over the picked fill).
const NOT_FOR_THE_TEXT = '.oo-pdf-mini-toolbar-extras';

let held = null;

const detach = () => {
  if (!held) return;
  window.removeEventListener('pointerdown', held.onPointer, true);
  window.removeEventListener('keydown', held.onKey, true);
  held.area.removeEventListener('focus', held.onFocus);
  held = null;
};

/** Drop the temporary size only when the editor actually closes. */
export function clearTypingExtent(area) {
  const box = area?.closest?.('[data-typing-grown]');
  if (!box) return;
  box.style.minWidth = '';
  box.style.minHeight = '';
  delete box.dataset.typingGrown;
}

/** Ends a held editor now (its text unchanged: only the editor closes). */
export function finishHeldEditor() {
  const current = held;
  if (!current) return false;
  detach();
  if (current.area.isConnected) {
    clearTypingExtent(current.area);
    current.finish();
  }
  return true;
}

export const heldEditorArea = () => held?.area || null;

/**
 * Called from a text editor's onBlur. Returns true when the editor must stay open: the focus went to a control of the
 * bars, characters are selected and nothing was typed (typed text is committed by the normal blur).
 */
export function holdEditorForBars(event, finish, unchanged) {
  const area = event.currentTarget;
  const next = event.relatedTarget;
  if (!(area instanceof HTMLTextAreaElement) || !(next instanceof Element)) return false;
  if (!next.closest(BARS) || next.matches(TEXT_ENTRY) || next.closest(NOT_FOR_THE_TEXT)) return false;
  if (area.selectionStart === area.selectionEnd || !unchanged()) return false;
  detach();
  const release = () => {
    window.dispatchEvent(new CustomEvent('oo-pdf-bar-release'));
    finishHeldEditor();
  };
  const onPointer = pointer => {
    if (!area.isConnected) { detach(); return; }
    const target = pointer.target;
    if (!(target instanceof Element) || target === area || target.closest(BARS)) return;
    if (target.closest('.oo-pdf-viewport')) release();
  };
  const onKey = key => { if (key.key === 'Escape' && !key.target?.closest?.(BARS)) release(); };
  // The person clicked back into the editor: it is an ordinary editor again.
  const onFocus = () => { window.dispatchEvent(new CustomEvent('oo-pdf-bar-release')); detach(); };
  area.addEventListener('focus', onFocus);
  held = { area, finish, onPointer, onKey, onFocus };
  window.addEventListener('pointerdown', onPointer, true);
  window.addEventListener('keydown', onKey, true);
  window.dispatchEvent(new CustomEvent('oo-pdf-bar-hold', { detail: { start: area.selectionStart, end: area.selectionEnd, text: area.value } }));
  return true;
}
