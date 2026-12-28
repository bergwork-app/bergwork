import React, { useEffect, useRef } from 'react';

/**
 * The two grips of marked or selected text on a touch screen. `places` names each end in pixels of the parent:
 * `{ side: 'start' | 'end', x, y, out: [dx, dy] }`, where `out` points away from the text, so the finger does not cover
 * the line it moves in (also on a turned page). Contract: the target is 44 px, a finger that starts on a grip never
 * moves the page, and grabbing the edge of the target does not move the end. `onDrag(side, clientX, clientY)` gets the
 * point of the text the finger moved the end to, `onEnd(side, cancelled)` ends the gesture.
 */
export function TextRangeGrips({ places, onStart, onDrag, onEnd }) {
  return <div className="oo-pdf-range-grips">
    {places.map(place => <Grip key={place.side} place={place} onStart={onStart} onDrag={onDrag} onEnd={onEnd} />)}
  </div>;
}

function Grip({ place, onStart, onDrag, onEnd }) {
  const ref = useRef(null);
  const drag = useRef(null);
  useEffect(() => {
    // `touch-action: none` alone lets Chrome start a page pan in some layers.
    const keep = event => { if (event.touches.length === 1 && event.cancelable) event.preventDefault(); };
    const node = ref.current;
    node.addEventListener('touchstart', keep, { passive: false });
    return () => node.removeEventListener('touchstart', keep);
  }, []);
  const end = (event, cancelled) => {
    if (drag.current?.id !== event.pointerId) return;
    drag.current = null;
    onEnd?.(place.side, cancelled);
  };
  return <span ref={ref} className="oo-pdf-range-grip" data-range-end={place.side}
    style={{ left: place.x, top: place.y, '--grip-x': place.out[0], '--grip-y': place.out[1] }}
    onPointerDown={event => {
      event.preventDefault();
      event.stopPropagation();
      if (drag.current) return;
      const parent = ref.current.parentElement.getBoundingClientRect();
      drag.current = { id: event.pointerId, dx: parent.left + place.x - event.clientX, dy: parent.top + place.y - event.clientY,
        inward: [-place.out[0] * 6, -place.out[1] * 6] };
      try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* the finger may be gone */ }
      onStart?.(place.side);
    }}
    onPointerMove={event => {
      const held = drag.current;
      if (held?.id !== event.pointerId) return;
      event.stopPropagation();
      // A little into the line, so the end stays on it while the finger moves along.
      onDrag(place.side, event.clientX + held.dx + held.inward[0], event.clientY + held.dy + held.inward[1]);
    }}
    onPointerUp={event => { event.stopPropagation(); end(event, false); }}
    onPointerCancel={event => end(event, true)} />;
}
