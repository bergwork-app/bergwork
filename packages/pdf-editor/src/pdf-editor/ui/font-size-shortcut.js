import { useEffect, useRef } from 'react';

/**
 * Ctrl/⌘+Shift+> and Ctrl/⌘+Shift+< make the text one size larger or smaller (Word's shortcuts, stepping through the
 * font size list). Ctrl+] and Ctrl+[ are taken by "bring forward / send back" (Figma, Illustrator), so Word's 1 pt steps
 * have no shortcut: the field's arrows do that.
 *
 * One window handler (`fontSizeShortcutDirection` in the shell) turns the key into a `FONT_SIZE_STEP_EVENT`; the size
 * fields of the selection listen with `useFontSizeShortcut`. Several fields can be on screen at the same time (the
 * panel and the mini toolbar): the first one that acts sets `detail.handled`, so the text steps once.
 */
export const FONT_SIZE_STEP_EVENT = 'oo-pdf-font-size-step';

/** +1 for Ctrl/⌘+Shift+>, -1 for Ctrl/⌘+Shift+<, else 0. By character, so it works on every keyboard layout. */
export function fontSizeShortcutDirection(event) {
  if (!(event.ctrlKey || event.metaKey) || !event.shiftKey || event.altKey || event.isComposing) return 0;
  if (event.key === '>') return 1;
  if (event.key === '<') return -1;
  return 0;
}

/** Asks the size fields of the selection to step by `direction` through the presets; true when one did. */
export function requestFontSizeStep(direction, target = typeof window !== 'undefined' ? window : null) {
  if (!target || !direction) return false;
  const detail = { direction, handled: false };
  target.dispatchEvent(new CustomEvent(FONT_SIZE_STEP_EVENT, { detail }));
  return detail.handled;
}

/** A size field takes part: `step(direction)` runs when the shortcut fires and nobody has handled it yet. */
export function useFontSizeShortcut(step, enabled = true) {
  const latest = useRef(step);
  latest.current = step;
  useEffect(() => {
    if (!enabled) return undefined;
    const listen = event => {
      if (event.detail.handled) return;
      event.detail.handled = true;
      latest.current(event.detail.direction);
    };
    window.addEventListener(FONT_SIZE_STEP_EVENT, listen);
    return () => window.removeEventListener(FONT_SIZE_STEP_EVENT, listen);
  }, [enabled]);
}
