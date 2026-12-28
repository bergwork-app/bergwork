import { useEffect, useRef } from 'react';
import { isPaletteShortcut, matchShortcut } from '../commands/keymap.js';

/**
 * Keyboard shortcuts of an Office editor page.
 *
 *   useOfficeShortcuts({ keymap: model.keymap, onRun, onTogglePalette, enabled })
 *
 * Ctrl/Cmd+K toggles the command palette from anywhere on the page, including text fields (the site's convention; it
 * wins over Word's "Insert Hyperlink"). Every other shortcut of the keymap runs `onRun(id, params)` and cancels the
 * browser's own action, with these limits:
 *  - in a text field, a dialog or a select outside the editor surface nothing but the palette shortcut fires, so typing
 *    in the Find form never bolds the document;
 *  - plain editing keys (Enter, Backspace, arrows …) are only offered while the focus is inside the editor surface,
 *    an element with `data-office-editor` (the hidden text field of the page editor);
 *  - during IME composition and with AltGr nothing fires (matchShortcut).
 * The listener is on the window in the capture phase, so it runs before the site's own Ctrl+K handler and before page
 * handlers; it cancels what it handles.
 */
const FIELD = 'input, textarea, select, [contenteditable=""], [contenteditable="true"]';

export function useOfficeShortcuts({ keymap, onRun, onTogglePalette, enabled = true, editorSelector = '[data-office-editor]' }) {
  const latest = useRef({});
  latest.current = { keymap, onRun, onTogglePalette, editorSelector };
  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return undefined;
    const listener = event => {
      const { keymap: map, onRun: run, onTogglePalette: toggle, editorSelector: selector } = latest.current;
      if (!map || (event.defaultPrevented && !event.target?.closest?.(selector))) return;
      if (isPaletteShortcut(map, event)) {
        event.preventDefault();
        event.stopPropagation();
        toggle?.();
        return;
      }
      const target = event.target instanceof Element ? event.target : null;
      const inEditor = Boolean(target?.closest(selector));
      if (!inEditor && target && (target.closest(FIELD) || target.closest('dialog, [role="dialog"], [role="menu"], [role="listbox"]'))) return;
      const match = matchShortcut(map, event, { editing: inEditor });
      if (!match) return;
      event.preventDefault();
      event.stopPropagation();
      run?.(match.id, Object.keys(match.params).length ? match.params : undefined);
    };
    window.addEventListener('keydown', listener, true);
    return () => window.removeEventListener('keydown', listener, true);
  }, [enabled]);
}
