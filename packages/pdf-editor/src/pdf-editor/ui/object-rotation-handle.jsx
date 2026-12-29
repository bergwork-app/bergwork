// Umbau U5b3: the rotate handle of an object on the page (kept on the page, hidden for members of a multi-selection)
// and the quick preview of a turn. Moved verbatim out of pdf-tools-shell.jsx.
import { t as tr } from '../i18n.js';
import React, { useLayoutEffect, useRef, useState } from 'react';
import { interactionDraftRuntime } from '../interaction/draft-runtime.js';
import { usePdfInteractionCancel } from '../interaction/pdf-drag-session.js';
import { formatTurn } from '../interaction/selection-shape.js';
import { passPressToInk } from '../interaction/selection-stack.js';
import { Icon } from './pdf-icon.jsx';
import { PointerChip } from './index.js';
import { startTransformRestPreview } from '../interaction/transform-rest-preview.js';
import { GestureKind } from '../model/source-edit-commands.js';

// The page surface clips its overlays (overflow: clip). A rotate handle placed
// outside the page (above an object at the top edge, or beside a rotated
// object at a side edge) would be cut off and unreachable. Keep it on the
// page: first mirror it through the object's centre (it then sits beyond the
// opposite edge, turned so its stem still points at the object), otherwise
// push it just inside the page. Uses the individual `translate`/`rotate`
// properties so the positional `transform` of the placement helpers stays.
// Members of a multi-selection show no handles of their own (the group frame has them; CSS hides theirs).
export const MultiSelectionMemberContext = React.createContext(false);

export function useRotateHandleOnPage(handleRef, enabled = true) {
  const [correction, setCorrection] = useState(null);
  useLayoutEffect(() => {
    const handle = handleRef.current;
    const target = handle?.parentElement;
    const surface = handle?.closest?.('.oo-pdf-page-surface');
    if (!enabled || !handle || !target || !surface) {
      if (correction) setCorrection(null);
      return;
    }
    // A running gesture transforms the object; keep the placement it had.
    if (target.closest('[data-interaction-draft="active"]')) return;
    // Measure the untransformed handle. Only a placed handle is reset for it: a style write between two handles'
    // reads forces a layout per handle (PDF-F47).
    const previous = [handle.style.translate, handle.style.rotate];
    const placed = Boolean(previous[0] || previous[1]);
    if (placed) {
      handle.style.translate = '';
      handle.style.rotate = '';
    }
    const base = handle.getBoundingClientRect();
    if (placed) {
      handle.style.translate = previous[0];
      handle.style.rotate = previous[1];
    }
    if (!(base.width > 0 && base.height > 0)) return;
    const page = surface.getBoundingClientRect();
    const scale = surface.offsetWidth > 0 && page.width > 0 ? page.width / surface.offsetWidth : 1;
    const fits = (dx, dy) => base.left + dx >= page.left - 0.5 && base.right + dx <= page.right + 0.5 &&
      base.top + dy >= page.top - 0.5 && base.bottom + dy <= page.bottom + 0.5;
    let next = null;
    if (!fits(0, 0)) {
      const frame = target.getBoundingClientRect();
      const mirrorX = 2 * (frame.left + frame.width / 2 - (base.left + base.right) / 2);
      const mirrorY = 2 * (frame.top + frame.height / 2 - (base.top + base.bottom) / 2);
      if (fits(mirrorX, mirrorY)) {
        // `rotate` turns the handle about its untransformed box centre, which
        // itself maps through the centre; translate by twice the distance
        // from that box centre to the object's centre (local CSS pixels).
        next = {
          // offsetLeft/Top are measured from the padding edge.
          x: 2 * (target.clientWidth / 2 - (handle.offsetLeft + handle.offsetWidth / 2)),
          y: 2 * (target.clientHeight / 2 - (handle.offsetTop + handle.offsetHeight / 2)),
          mirrored: true,
        };
      } else {
        const inside = (low, high, min, max) => (
          high - low > max - min ? min - low : Math.max(min - low, Math.min(0, max - high))
        );
        next = {
          x: inside(base.left, base.right, page.left, page.right) / scale,
          y: inside(base.top, base.bottom, page.top, page.bottom) / scale,
          mirrored: false,
        };
      }
    }
    const same = next && correction
      ? Math.abs(next.x - correction.x) < 0.5 && Math.abs(next.y - correction.y) < 0.5 &&
        next.mirrored === correction.mirrored
      : !next && !correction;
    if (!same) setCorrection(next);
  });
  if (!correction) return null;
  return {
    translate: `${correction.x.toFixed(2)}px ${correction.y.toFixed(2)}px`,
    ...(correction.mirrored ? { rotate: '180deg' } : {}),
  };
}

export function ObjectRotationHandle({ onRotate, onDraft = null, label = tr("Rotate object"), className = '', disabled = false, style = undefined, baseAngle = 0, zoneStyles = null, restPreview = null }) {
  const handleRef = useRef(null);
  const multiSelectionMember = React.useContext(MultiSelectionMemberContext);
  const pageCorrection = useRotateHandleOnPage(handleRef, !multiSelectionMember);
  const gestureRef = useRef(null);
  // The angle chip at the pointer while turning (PDF-A16): the object's resulting turn, Shift snaps it to 15°.
  const [angleChip, setAngleChip] = useState(null);
  const cancel = () => {
    setAngleChip(null);
    const gesture = gestureRef.current;
    if (!gesture) return;
    gesture.rest?.cancel();
    interactionDraftRuntime.end(gesture.pointerId, { commit: false });
    // Umbau U2d3: the owner's draft of the turn goes with it.
    if (gesture.active) onDraft?.(null, 'cancel');
    try {
      if (gesture.element?.hasPointerCapture?.(gesture.pointerId)) {
        gesture.element.releasePointerCapture(gesture.pointerId);
      }
    } catch { /* Pointer capture may already have ended. */ }
    gestureRef.current = null;
  };
  usePdfInteractionCancel(cancel);
  const start = event => {
    if (disabled) return;
    if (event.button != null && event.button !== 0) return;
    if (event.pointerType === 'touch' && !event.isPrimary) return;
    if (event.currentTarget.classList.contains('oo-pdf-rotate-zone') && passPressToInk(event)) return;
    event.preventDefault();
    event.stopPropagation();
    const element = event.currentTarget;
    const target = element.parentElement;
    const rect = target?.getBoundingClientRect();
    if (!target || !rect) return;
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;
    gestureRef.current = {
      pointerId: event.pointerId,
      element,
      target,
      centerX,
      centerY,
      startAngle: Math.atan2(event.clientY - centerY, event.clientX - centerX),
      delta: 0,
      active: false,
    };
    try { element.setPointerCapture(event.pointerId); } catch { /* Synthetic events need no capture. */ }
  };
  const move = event => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    event.preventDefault();
    event.stopPropagation();
    let delta = (Math.atan2(event.clientY - gesture.centerY, event.clientX - gesture.centerX) - gesture.startAngle) * 180 / Math.PI;
    delta = ((delta + 540) % 360) - 180;
    // Shift snaps the object's own angle (not the drag) to 15° steps.
    if (event.shiftKey) delta = Math.round((Number(baseAngle || 0) + delta) / 15) * 15 - Number(baseAngle || 0);
    if (!gesture.active) {
      if (Math.abs(delta) < 1) return;
      gesture.active = true;
      interactionDraftRuntime.begin(event.pointerId, gesture.target);
      // PDF-A15 step 2c: PDFium's picture of the turned object when the pointer rests.
      gesture.rest = restPreview?.(gesture.target) || null;
    }
    gesture.delta = delta;
    interactionDraftRuntime.updateRotation(event.pointerId, delta);
    onDraft?.(delta, 'turn');
    gesture.rest?.update(delta);
    setAngleChip({ x: event.clientX, y: event.clientY, cx: gesture.centerX, cy: gesture.centerY,
      text: formatTurn(Number(baseAngle || 0) + delta) });
  };
  const finish = event => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    event.preventDefault();
    event.stopPropagation();
    gestureRef.current = null;
    try {
      if (gesture.element?.hasPointerCapture?.(gesture.pointerId)) {
        gesture.element.releasePointerCapture(gesture.pointerId);
      }
    } catch { /* Capture can end before pointerup is delivered. */ }
    if (!gesture.active) return;
    if (Math.abs(gesture.delta) < 0.01) {
      gesture.rest?.cancel();
      interactionDraftRuntime.end(event.pointerId, { commit: false });
      onDraft?.(null, 'cancel');
      return;
    }
    const draft = interactionDraftRuntime.end(event.pointerId, { commit: true });
    const pending = onRotate(gesture.delta);
    onDraft?.(gesture.delta, pending ? 'settle' : 'cancel');
    gesture.rest?.release(pending);
    if (pending && typeof pending.then === 'function') {
      Promise.resolve(pending).then(result => {
        if (result === false) draft?.restore?.(); else draft?.accept?.();
      }, () => draft?.restore?.());
    } else {
      queueMicrotask(() => draft?.accept?.());
    }
  };
  const keyDown = event => {
    if (disabled) return;
    if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    const direction = event.key === 'ArrowLeft' ? -1 : 1;
    onRotate(direction * (event.shiftKey ? 15 : 1));
  };
  // A corner zone sits outside its owner. Dragging there turns the selection, but a double click
  // on the next line must open that line, even when the transparent zone covers its letters.
  const doubleClickZone = event => {
    event.stopPropagation();
    const zone = event.currentTarget;
    const sheet = zone.closest('.oo-pdf-sheet');
    const hit = zone.ownerDocument.elementsFromPoint(event.clientX, event.clientY)
      .find(node => !node.closest('.oo-pdf-rotate-zone'));
    const line = hit?.closest('.oo-pdf-textbox');
    if (!line || !sheet?.contains(line) || line.contains(zone)) return;
    line.dispatchEvent(new MouseEvent('dblclick', event.nativeEvent));
  };
  const lostCapture = event => {
    const gesture = gestureRef.current;
    if (gesture && gesture.pointerId === event.pointerId && !event.currentTarget.hasPointerCapture?.(event.pointerId)) cancel();
  };
  if (multiSelectionMember) return null;
  return (
    <>
      <button
        ref={handleRef}
        type="button"
        className={`oo-pdf-rotate-handle ${className}`}
        aria-label={label}
        disabled={disabled}
        style={pageCorrection ? { ...style, ...pageCorrection } : style}
        title={tr("{label}. Drag; hold Shift for 15 degree steps. Arrow keys rotate precisely.", { label })}
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={event => { setAngleChip(null); finish(event); }}
        onPointerCancel={cancel}
        onLostPointerCapture={lostCapture}
        onKeyDown={keyDown}
      >
        <Icon name="rotate-cw" />
      </button>
      {angleChip && <PointerChip x={angleChip.x} y={angleChip.y} away={{ x: angleChip.cx, y: angleChip.cy }}
        avoid=".oo-pdf-mini-toolbar, .oo-pdf-stack-chip">{angleChip.text}</PointerChip>}
      {/* With a mouse the frame rotates from just outside its corners (Figma); the round handle stays for
          touch and the keyboard. The zones share the handle's gesture. */}
      {!disabled && ['nw', 'ne', 'se', 'sw'].map(corner => (
        <span key={corner} className={`oo-pdf-rotate-zone ${corner}`} style={zoneStyles?.[corner]} aria-hidden="true" title={tr("Drag to rotate; Shift for 15° steps")}
          onPointerDown={start} onPointerMove={move} onPointerUp={event => { setAngleChip(null); finish(event); }} onPointerCancel={cancel}
          onLostPointerCapture={lostCapture} onDoubleClick={doubleClickZone} />
      ))}
    </>
  );
}

// PDF-A15 step 2c: a text line's quick preview while PDFium's picture of it stands: its box's content and the cover
// over its source, wherever React renders them.
export function textRestPreviewHideSelector(pageId, sourceId) {
  const sheet = `.oo-pdf-sheet[data-page-id="${CSS.escape(String(pageId))}"]`;
  const id = `[data-source-id="${CSS.escape(String(sourceId))}"]`;
  return `${sheet} .oo-pdf-textbox${id} > :not(.oo-pdf-resize):not(.oo-pdf-rotate-handle):not(.oo-pdf-rotate-zone), ` +
    `${sheet} .oo-pdf-text-cover${id}`;
}

// PDF-A15 step 2c: the turn of an object by its rotate handle asks the page for PDFium's picture at a pointer rest.
export function rotationRestPreview(page, kind, sourceId, base) {
  return element => {
    const controller = startTransformRestPreview(page.id, { kind, sourceId, gestureKind: GestureKind.ROTATE, base,
      element: kind === 'text' ? null : element,
      hideSelector: kind === 'text' ? textRestPreviewHideSelector(page.id, sourceId) : '' });
    return {
      update: degrees => controller.update({ ...base, pendingRotationDegrees: degrees }),
      release: pending => controller.release(pending),
      cancel: () => controller.cancel(),
    };
  };
}
