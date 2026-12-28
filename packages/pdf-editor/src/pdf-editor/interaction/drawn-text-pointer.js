// The mouse in a text field whose letters PDFium draws: the field's own glyphs are transparent and stand elsewhere, so the place of a
// press comes from the drawn text (`offsetOf`). Clicks are counted here, a press in the text drags a selection.
import { wordRangeAt } from './positioned-text-editor.js';

/** `refs`: { click, drag } (React refs that outlive a render); `active()`: whether the drawn text takes the mouse; `sync()` draws the selection. */
export function drawnTextPointer({ active, offsetOf, sync, refs }) {
  const down = event => {
    if (!active() || event.button !== 0) return;
    const node = event.currentTarget;
    const offset = offsetOf(event);
    if (offset == null) return;
    // preventDefault also suppresses the compatibility mousedown, so the
    // textarea neither places its own caret nor selects a word by its own
    // (different) glyph layout. Clicks are counted here instead.
    event.preventDefault();
    event.stopPropagation();
    // Like a native field, keep a marked word for a Ctrl+press inside it (context menu on macOS).
    if (event.ctrlKey && !event.shiftKey && node.selectionStart !== node.selectionEnd &&
        offset >= node.selectionStart && offset <= node.selectionEnd) {
      refs.click.current = null;
      return;
    }
    const last = refs.click.current;
    const clicks = last && event.timeStamp - last.at < 500 && Math.hypot(event.clientX - last.x, event.clientY - last.y) < 5
      ? last.clicks + 1 : 1;
    refs.click.current = { at: event.timeStamp, x: event.clientX, y: event.clientY, clicks };
    try { node.focus({ preventScroll: true }); } catch { node.focus(); }
    if (clicks >= 3) {
      node.setSelectionRange(0, node.value.length);
    } else if (clicks === 2) {
      const [start, end] = wordRangeAt(node.value, offset);
      node.setSelectionRange(start, end);
    } else {
      const anchor = event.shiftKey
        ? (node.selectionDirection === 'backward' ? node.selectionEnd : node.selectionStart)
        : offset;
      node.setSelectionRange(Math.min(anchor, offset), Math.max(anchor, offset), offset < anchor ? 'backward' : 'forward');
      // A finger moving over the line pans or drags the native selection handles; only a mouse or pen selects by
      // dragging.
      if (event.pointerType !== 'touch') {
        refs.drag.current = { pointerId: event.pointerId, anchor };
        try { node.setPointerCapture(event.pointerId); } catch {}
      }
    }
    sync();
  };
  const move = event => {
    const drag = refs.drag.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const offset = offsetOf(event);
    if (offset == null) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setSelectionRange(Math.min(drag.anchor, offset), Math.max(drag.anchor, offset),
      offset < drag.anchor ? 'backward' : 'forward');
    sync();
  };
  const up = event => {
    if (refs.drag.current?.pointerId !== event.pointerId) return;
    refs.drag.current = null;
    event.stopPropagation();
  };
  return { down, move, up };
}
