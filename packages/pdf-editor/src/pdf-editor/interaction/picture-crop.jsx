import { t as tr } from '../i18n.js';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button, Checkbox, IconButton, Select } from '../ui/index.js';
import { trimPictureReason, wholePicture } from '../model/picture-frame.js';
import { cropAspect, cropCursor, dragCrop, pictureDelta } from './picture-crop.js';

const grips = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
const ratios = ['Free', '1:1', '4:3', '16:9', 'Original'].map(label => ({ label, value: label }));
const reset = { crop: wholePicture, pan: { x: 0, y: 0 } };

// Crop mode hides the native picture in the page tiles. After Enter or Escape, keep only the
// requested pixels on screen until the visible page replaces those tiles, even on a same-revision
// cancellation. Otherwise a touch user briefly sees an empty white selection after every crop.
function holdPicture(session, canvas, zoom, draft, pending) {
  const page = session.surface.querySelector('.oo-pdf-page-surface');
  if (!page || !canvas) return;
  const { inline, block, origin } = session.frame;
  const { crop, pan } = draft || session.initial;
  const copy = canvas.cloneNode(false);
  copy.className = 'oo-picture-crop-hold';
  copy.setAttribute('aria-hidden', 'true');
  Object.assign(copy.style, {
    transform: canvas.parentElement.style.transform,
    width: canvas.parentElement.style.width, height: canvas.parentElement.style.height,
    left: `${zoom * (origin.x + inline.x * pan.x + block.x * pan.y)}px`,
    top: `${zoom * (origin.y + inline.y * pan.x + block.y * pan.y)}px`,
    clipPath: `inset(${crop.y * 100}% ${(1 - crop.x - crop.w) * 100}% ${(1 - crop.y - crop.h) * 100}% ${crop.x * 100}%)`,
  });
  copy.getContext('2d').drawImage(canvas, 0, 0);
  session.surface.append(copy);
  const target = session.revision + (pending ? 1 : 0);
  const observer = new MutationObserver(() => {
    if (Number(page.dataset.shownRevision) >= target) remove();
  });
  const remove = () => {
    observer.disconnect();
    clearTimeout(timer);
    for (const name of events) window.removeEventListener(name, remove, true);
    copy.remove();
  };
  const events = ['pointerdown', 'keydown', 'wheel', 'resize'];
  for (const name of events) window.addEventListener(name, remove, true);
  const timer = setTimeout(remove, 3000);
  observer.observe(page, { attributes: true, attributeFilter: ['data-shown-revision'] });
  pending?.then?.(accepted => { if (accepted === false) remove(); }, remove);
}

export function PictureCrop({ session, zoom, viewport, onFinish, applyRef }) {
  const { surface, raster, frame, initial, pixels } = session;
  const [draft, setDraft] = useState(initial);
  const [choice, setChoice] = useState('Free');
  const [discard, setDiscard] = useState(false);
  const presetBase = useRef(null);
  const [position, setPosition] = useState({});
  const drag = useRef(null), canvas = useRef(null), toolbar = useRef(null);
  const { crop, pan } = draft;
  const { inline, block, origin } = frame;
  const w = Math.hypot(inline.x, inline.y), h = Math.hypot(block.x, block.y);
  const aspect = w / h;
  const ratio = choice === 'Original' ? pixels.width / pixels.height
    : ({ '1:1': 1, '4:3': 4 / 3, '16:9': 16 / 9 })[choice] || 0;
  const close = useRef(null), finished = useRef(false);
  const trimReason = trimPictureReason(crop, pixels);
  close.current = accept => {
    if (finished.current) return;
    finished.current = true;
    const requested = accept ? { ...draft, discard: discard && !trimReason } : null;
    const pending = onFinish(requested);
    holdPicture(session, canvas.current, zoom, requested, pending);
  };
  useLayoutEffect(() => {
    const bytes = raster.pixels;
    const rgba = ArrayBuffer.isView(bytes) ? new Uint8ClampedArray(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      : new Uint8ClampedArray(bytes);
    canvas.current.getContext('2d').putImageData(new ImageData(rgba, raster.width, raster.height), 0, 0);
  }, [raster]);
  useLayoutEffect(() => {
    const apply = () => close.current(true);
    applyRef.current = apply;
    toolbar.current?.focus({ preventScroll: true });
    const key = event => {
      if (event.key === 'Escape' || event.key === 'Enter') {
        if (event.key === 'Enter' && event.target?.closest?.('.oo-picture-crop-bar button')) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        close.current(event.key === 'Enter');
      } else if (event.ctrlKey || event.metaKey) {
        // Save, Undo, Find and Find and replace come after the crop.
        if (['s', 'z', 'y', 'f', 'h'].includes(event.key.toLowerCase())) apply();
      } else if (['Delete', 'Backspace', 'ArrowUp', 'ArrowRight', 'ArrowDown', 'ArrowLeft'].includes(event.key) &&
          !event.target?.closest?.('.oo-picture-crop-bar')) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    };
    const outside = event => {
      if (!drag.current && !event.target?.closest?.('.oo-picture-crop, .oo-picture-crop-bar, [data-picture-action="crop"]')) {
        apply();
        if (event.target?.closest?.('.oo-pdf-page-surface')) {
          event.stopImmediatePropagation();
          event.preventDefault();
        }
      }
    };
    window.addEventListener('keydown', key, true);
    window.addEventListener('pointerdown', outside, true);
    return () => {
      applyRef.current = null;
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('pointerdown', outside, true);
    };
  }, [applyRef]);
  useEffect(() => {
    const align = () => {
      const area = viewport.getBoundingClientRect();
      setPosition({ left: area.left + area.width / 2, maxWidth: area.width - 16,
        bottom: Math.max(12, window.innerHeight - area.bottom + 12) });
    };
    align();
    const observer = new ResizeObserver(align);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [viewport]);
  const start = event => {
    if (event.button !== 0 || drag.current) return;
    event.preventDefault();
    event.stopPropagation();
    presetBase.current = null;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { id: event.pointerId, handle: event.target.closest('[data-grip]')?.dataset.grip,
      x: event.clientX, y: event.clientY, draft };
  };
  const move = event => {
    const d = drag.current;
    if (!d || d.id !== event.pointerId) return;
    event.stopPropagation();
    const delta = pictureDelta((event.clientX - d.x) / zoom, (event.clientY - d.y) / zoom, inline, block);
    setDraft(dragCrop(d.draft, d.handle, delta, {
      ratio: ratio ? ratio / aspect : event.shiftKey ? d.draft.crop.w / d.draft.crop.h : 0,
      centred: event.ctrlKey || event.metaKey,
      minWidth: Math.max(1 / pixels.width, 12 / (w * zoom)), minHeight: Math.max(1 / pixels.height, 12 / (h * zoom)),
    }));
  };
  const stop = event => {
    if (drag.current?.id !== event.pointerId) return;
    if (event.type === 'pointercancel') setDraft(drag.current.draft);
    drag.current = null;
    event.stopPropagation();
  };
  const x = origin.x + inline.x * pan.x + block.x * pan.y;
  const y = origin.y + inline.y * pan.x + block.y * pan.y;
  const rect = { left: crop.x * w * zoom, top: crop.y * h * zoom, width: crop.w * w * zoom, height: crop.h * h * zoom };
  return <>
    {createPortal(<div className="oo-picture-crop" style={{ left: x * zoom, top: y * zoom, width: w * zoom, height: h * zoom,
      transform: `matrix(${inline.x / w},${inline.y / w},${block.x / h},${block.y / h},0,0)` }}
      onPointerDown={start} onPointerMove={move} onPointerUp={stop} onPointerCancel={stop} onLostPointerCapture={stop}
      onContextMenu={event => { event.stopPropagation(); event.preventDefault(); }}>
      <canvas ref={canvas} width={raster.width} height={raster.height} />
      <div className="oo-picture-crop-shade"><div style={rect} /></div>
      <div className="oo-picture-crop-frame" style={rect}>
        {grips.map(grip => <div data-grip={grip} key={grip} style={{
          left: grip.includes('w') ? 0 : grip.includes('e') ? '100%' : '50%',
          top: grip.includes('n') ? 0 : grip.includes('s') ? '100%' : '50%',
          cursor: cropCursor(grip, inline, block),
        }} />)}
      </div>
    </div>, surface)}
    <div className="oo-picture-crop-bar" ref={toolbar} tabIndex={-1} role="toolbar" aria-label={tr("Crop picture")} style={position}>
      <div>
        <Select label={tr("Aspect ratio")} labelPosition="hidden" options={ratios.map(option => ({ ...option, label: tr(option.label) }))} value={choice} width={100} onChange={value => {
          setChoice(value);
          const next = value === 'Original' ? pixels.width / pixels.height
            : ({ '1:1': 1, '4:3': 4 / 3, '16:9': 16 / 9 })[value];
          // Switching presets is reversible. Only a drag establishes a new area to fit them into.
          presetBase.current ||= crop;
          setDraft({ ...draft, crop: cropAspect(presetBase.current, next, aspect) });
        }} />
        <IconButton label={tr("Reset crop")} icon="rotate-ccw" onClick={() => {
          setChoice('Free');
          presetBase.current = null;
          setDiscard(false);
          setDraft(reset);
          // Keyboard activation of this button resets once. The next Enter accepts the result.
          toolbar.current?.focus({ preventScroll: true });
        }} />
        <Button variant="primary" icon="crop" onClick={() => close.current(true)}>{tr("Crop")}</Button>
        <IconButton label={tr("Cancel crop")} icon="x" onClick={() => close.current(false)} />
      </div>
      <Checkbox label={tr("Delete cropped areas")} checked={discard && !trimReason} disabled={!!trimReason}
        title={trimReason || tr("Keep only the visible pixels of this picture.")} onChange={setDiscard} />
      <span>{discard && !trimReason ? tr("Hidden pixels will be deleted from this picture. Other copies keep their pixels.") : tr("Cropped areas stay in the PDF.")}</span>
    </div>
  </>;
}
