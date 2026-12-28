// A gesture (drop, resize, turn, nudge) hands over the whole edit of its object as it was when the pointer went down. What
// changed since then (a Bold that landed during the drag, a letter typed) belongs to the step before it and stays; the
// gesture owns where the object is, and what covers its old place (history-order-style-then-drag: the drop wrote the
// line back to regular, in the saved file too).

// `keepAspectRatio` is the object's setting (`imagePreferences`), handed over as it was when the gesture used it; the edit in
// the document holds the value of the last resize.
const OWNED_BY_GESTURE = /^(x|y|targetSource|sourceCover|pendingRotation|rotation|keepAspectRatio)/u;
// A resize owns the size as well, and only then: all of its fields together. A text frame names its size twice (`w`/`h` and
// `inlineSize`/`blockSize`); with one from the gesture and the other from the resize before it the letters left the frame.
// The quad is the same size once more, of a turned image or object.
const SIZE = /^(w|h|inlineSize|blockSize|quad|resize\w*)$/u;
// What only some gestures change: the points of a freehand line, the angle of a shape turned in a group, the page of a drop,
// and that a resized line is a frame of a fixed width. A gesture that changes one of them owns it.
const OWNED_WHEN_CHANGED = /^(points|angle|pageId|textFrame|textBlock|richTextAutoWidth)$/u;

/** Whether two field values are the same (nested values by content). */
export function sameEditField(a, b) {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  try { return JSON.stringify(a) === JSON.stringify(b); } catch { return false; }
}

/**
 * @param {object | null} previous the edit when the gesture began
 * @param {object} next the edit the gesture hands over
 * @param {object | null} now the edit in the document
 * @returns {{ previous: object, next: object, taken: string[] } | null} both with what changed meanwhile (`taken`: the
 *   fields); null when nothing did
 */
export function gestureOnCurrentEdit(previous, next, now) {
  if (!previous || !next || !now || previous === now) return null;
  // The drop names the line's look too (read from the page when it was picked up). That is no wish of the user: whatever
  // the gesture does not own comes from the document.
  const resized = Object.keys(next).some(key => SIZE.test(key) && !sameEditField(previous[key], next[key]));
  const taken = Object.keys(now).filter(key => !OWNED_BY_GESTURE.test(key) && !sameEditField(previous[key], now[key]) &&
    !(resized && SIZE.test(key)) && !(OWNED_WHEN_CHANGED.test(key) && !sameEditField(previous[key], next[key])));
  if (!taken.length) return null;
  const meanwhile = Object.fromEntries(taken.map(key => [key, now[key]]));
  return { previous: { ...previous, ...meanwhile }, next: { ...next, ...meanwhile }, taken };
}
