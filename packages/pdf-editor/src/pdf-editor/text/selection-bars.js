// @ts-check
// The bars of a selection over the caret stops of a text (device pixels): one per line the text shows, also where it wraps. One shape
// from the first stop to the last was a slanted sliver across the lines, and nothing at all from one line start to the next.

/**
 * @param {{ stops: Array<{ x: number, y: number }>, up: { x: number, y: number }, lines?: boolean }} caret
 * @param {number} start
 * @param {number} end
 * @returns {Array<{ from: { x: number, y: number }, to: { x: number, y: number } }>}
 */
export function selectionBars(caret, start, end) {
  const { stops, up } = caret;
  const within = index => Math.max(0, Math.min(stops.length - 1, index));
  const first = within(start), last = within(end);
  if (!caret.lines) return [{ from: stops[first], to: stops[last] }];
  const height = up.x * up.x + up.y * up.y || 1;
  const level = stop => (stop.x * up.x + stop.y * up.y) / height;
  const bars = [];
  for (let from = first; from <= last;) {
    let to = from;
    while (to < last && Math.abs(level(stops[to + 1]) - level(stops[from])) < 0.35) to += 1;
    // The break at the end of a line is marked as well, so an empty line shows that it belongs to the selection.
    const broken = to < last, bare = Math.hypot(stops[to].x - stops[from].x, stops[to].y - stops[from].y) < 0.5;
    if (broken || !bare) {
      const room = broken && bare ? 0.3 : 0;
      bars.push({ from: stops[from], to: { x: stops[to].x - up.y * room, y: stops[to].y + up.x * room } });
    }
    from = to + 1;
  }
  return bars.length ? bars : [{ from: stops[first], to: stops[last] }];
}
