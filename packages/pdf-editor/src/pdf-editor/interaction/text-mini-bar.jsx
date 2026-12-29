import { t as tr } from '../i18n.js';
import React from 'react';
import { ToggleButton } from '../ui/index.js';

// Umbau U3a: the mini toolbar's content for a text, one markup for a line and for a text frame. Underline (or a range
// format) makes a line a frame while the bar is open; the bar keeps its controls, width and form, and a press on B, I,
// U or S that falls into that switch lands on the same button node and runs (before, the line's bar was swapped for
// the frame's bar under the pressed button and the click was lost without a word).
// The owner passes the values and handlers of the object as it is now; the font, size and colour fields come as nodes
// (their pickers belong to the owner), each in a fixed slot.
export const TEXT_MINI_BAR_STYLES = Object.freeze([
  { key: 'bold', get label() { return tr("Bold"); }, glyph: 'B' },
  { key: 'italic', get label() { return tr("Italic"); }, glyph: 'I' },
  { key: 'underline', get label() { return tr("Underline"); }, glyph: 'U' },
  { key: 'strike', get label() { return tr("Strikethrough"); }, glyph: 'S' },
]);

export function TextMiniBar({ font = null, styles = {}, size = null, color = null, extras = null, title, variant = 'line' }) {
  return (
    <div className="oo-pdf-mini-legacy-text" data-text-variant={variant} title={title}>
      <div className="oo-pdf-font-field">{font}</div>
      {TEXT_MINI_BAR_STYLES.map(({ key, label, glyph }) => {
        const style = styles[key] || {};
        // A press reports the toggle to the owner, which decides from the object as it is when the step runs.
        return (
          // `blocked`: shown as unavailable, but a press still reaches the owner, which says why (never a silent press).
          <ToggleButton key={key} data-pdf-action={{ bold: "Bold", italic: "Italic", underline: "Underline", strike: "Strikethrough" }[key]} aria-label={label} title={style.title || label} pressed={Boolean(style.pressed)}
            aria-disabled={style.blocked ? 'true' : undefined}
            onPressedChange={() => style.onClick?.()} disabled={Boolean(style.disabled)}
            onMouseDown={event => event.preventDefault()}>{glyph}</ToggleButton>
        );
      })}
      <span className="oo-pdf-mini-width" title={tr("Font size")}>{size}</span>
      {color}
      {extras}
    </div>
  );
}
