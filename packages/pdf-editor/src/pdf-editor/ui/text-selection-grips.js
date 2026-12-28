const SVG_NS = 'http://www.w3.org/2000/svg';

// A touch grip follows the writer's stop, even when the transparent field's font is
// narrower. Drag from the stop by the finger's displacement, so grabbing the edge
// of the hit circle does not move the selection. The field still owns focus and copy.
function selectionGrip(layer, field, side, preview) {
  const grip = document.createElementNS(SVG_NS, 'g');
  grip.dataset.selectionEnd = side;
  const hit = document.createElementNS(SVG_NS, 'circle');
  hit.setAttribute('r', '22');
  hit.setAttribute('fill', 'transparent');
  const dot = document.createElementNS(SVG_NS, 'circle');
  dot.setAttribute('r', '6');
  grip.append(hit, dot);
  layer.append(grip);
  if (!field) return grip;
  let drag = null;
  // Chromium can start a page pan on an SVG circle even with touch-action: none
  // on the group. Reserve just a finger that started on a grip, never the page.
  grip.addEventListener('touchstart', event => {
    if (event.touches.length === 1 && event.cancelable) event.preventDefault();
  }, { passive: false });
  grip.onpointerdown = event => {
    if (event.pointerType !== 'touch' || drag) return;
    event.preventDefault();
    event.stopPropagation();
    const point = new DOMPoint(Number(grip.dataset.x), Number(grip.dataset.y)).matrixTransform(layer.getScreenCTM());
    drag = { id: event.pointerId, dx: point.x - event.clientX, dy: point.y - event.clientY,
      start: field.selectionStart, end: field.selectionEnd };
    grip.setPointerCapture(event.pointerId);
  };
  grip.onpointermove = event => {
    if (drag?.id !== event.pointerId) return;
    event.preventDefault();
    event.stopPropagation();
    const offset = preview.offsetAtClient(event.clientX + drag.dx, event.clientY + drag.dy);
    if (offset == null) return;
    const anchor = side === 'start' ? drag.end : drag.start;
    if (side === 'start' ? offset >= anchor : offset <= anchor) return;
    field.setSelectionRange(Math.min(anchor, offset), Math.max(anchor, offset), offset < anchor ? 'backward' : 'forward');
    preview.select(field.selectionStart, field.selectionEnd);
  };
  grip.onpointerup = grip.onlostpointercapture = grip.onpointercancel = event => {
    if (drag?.id !== event.pointerId) return;
    if (event.type === 'pointercancel') {
      field.setSelectionRange(drag.start, drag.end);
      preview.select(drag.start, drag.end);
    }
    drag = null;
  };
  return grip;
}

// Move along the glyph's normal by eight CSS pixels beyond its ascent/descent.
export function gripPosition(stop, vector, css) {
  const dx = vector.x * css.x, dy = vector.y * css.y;
  const length = Math.hypot(dx, dy) || 1;
  return { x: stop.x * css.x + dx + 8 * dx / length, y: stop.y * css.y + dy + 8 * dy / length };
}

export function updateSelectionGrips(layer, field, preview, range) {
  for (const side of ['start', 'end']) {
    let grip = layer.querySelector(`[data-selection-end="${side}"]`);
    if (!range) { grip?.remove(); continue; }
    grip ||= selectionGrip(layer, field, side, preview);
    const stop = range[side];
    const { x, y } = gripPosition(stop, side === 'start' ? range.caret.up : range.caret.down, range.css);
    grip.dataset.x = String(stop.x * range.css.x);
    grip.dataset.y = String(stop.y * range.css.y);
    grip.setAttribute('transform', `translate(${x} ${y})`);
  }
}
