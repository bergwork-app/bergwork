import React, { useRef, useState } from 'react';

/**
 * The frame of the selected picture or shape: a rectangle with eight handles (pattern of the PDF editor's selection).
 * Drag the body to move, a handle to resize; the change is sent as one engine command at the end (arrange.bounds, with
 * its undo step) while the frame follows the pointer. Corners keep the proportions, edges do not (Shift on a corner
 * frees them). Arrow keys nudge via arrange.nudge in the view's key handling.
 *
 * `box` is { page, x, y, w, h } in points on the page; `zoom` scales it to CSS pixels.
 */
const HANDLES = [
  ['nw', 0, 0], ['n', 0.5, 0], ['ne', 1, 0], ['e', 1, 0.5], ['se', 1, 1], ['s', 0.5, 1], ['sw', 0, 1], ['w', 0, 0.5],
];
const CURSOR = { nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize', n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize' };
const MIN = 8;

export function ObjectFrame({ box, zoom, client, command, onBox }) {
  const [live, setLive] = useState(null); // the frame while dragging, in pt
  const drag = useRef(null);
  const frame = useRef(null);
  const shown = live || box;

  const start = (event, mode) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    frame.current?.setPointerCapture?.(event.pointerId);
    drag.current = { mode, x0: event.clientX, y0: event.clientY, box: { ...box }, moved: false, shift: event.shiftKey };
  };

  const move = (event) => {
    const d = drag.current;
    if (!d) return;
    const dx = (event.clientX - d.x0) / zoom;
    const dy = (event.clientY - d.y0) / zoom;
    if (!d.moved && Math.hypot(dx, dy) * zoom < 3) return;
    d.moved = true;
    const b = d.box;
    let { x, y, w, h } = b;
    if (d.mode === 'move') { x += dx; y += dy; } else {
      const m = d.mode;
      const keep = (m.length === 2 && !event.shiftKey) ? b.w / b.h : null;
      if (m.includes('e')) w = Math.max(MIN, b.w + dx);
      if (m.includes('w')) { w = Math.max(MIN, b.w - dx); x = b.x + b.w - w; }
      if (m.includes('s')) h = Math.max(MIN, b.h + dy);
      if (m.includes('n')) { h = Math.max(MIN, b.h - dy); y = b.y + b.h - h; }
      if (keep) {
        // The corner follows the larger relative change; the opposite corner stays.
        const byW = Math.abs(w / b.w - 1) >= Math.abs(h / b.h - 1);
        if (byW) h = w / keep; else w = h * keep;
        if (m.includes('w')) x = b.x + b.w - w;
        if (m.includes('n')) y = b.y + b.h - h;
      }
    }
    setLive({ ...b, x, y, w, h });
  };

  const end = async (event) => {
    const d = drag.current;
    drag.current = null;
    frame.current?.releasePointerCapture?.(event.pointerId);
    const final = live;
    setLive(null);
    if (!d?.moved || !final) return;
    const params = d.mode === 'move'
      ? { x: round(final.x), y: round(final.y), page: box.page }
      : { x: round(final.x), y: round(final.y), width: round(final.w), height: round(final.h), page: box.page };
    await command('arrange.bounds', params);
    try {
      const hit = await client.hitInfo(box.page, final.x + final.w / 2, final.y + final.h / 2);
      onBox(hit?.object ? { page: box.page, ...hit.object } : null);
    } catch { onBox(null); }
  };

  return <div ref={frame} className="oo-office-object" data-testid="office-object-frame" data-moving={live ? 'true' : 'false'}
    style={{ left: shown.x * zoom, top: shown.y * zoom, width: shown.w * zoom, height: shown.h * zoom }}
    onPointerDown={(event) => start(event, 'move')} onPointerMove={move} onPointerUp={end} onPointerCancel={end}>
    {HANDLES.map(([name, fx, fy]) => <span key={name} className="oo-office-handle" data-handle={name}
      style={{ left: `${fx * 100}%`, top: `${fy * 100}%`, cursor: CURSOR[name] }}
      onPointerDown={(event) => start(event, name)} />)}
  </div>;
}

const round = (n) => Math.round(n * 10) / 10;
