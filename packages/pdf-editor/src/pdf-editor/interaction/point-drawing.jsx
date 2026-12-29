// Finishing what is drawn point by point (dimension chain, perimeter, area, polyline, polygon, cloud) with a finger. A mouse
// has the double click and Enter; a finger has no keys, and two taps are never on the same spot. While such a drawing is on
// its way, the tool's options bar shows Done and "Remove last point" instead of the tool's settings.
//
// The page's measure layer says what is being drawn (publishPointDrawing), the options bars read it (usePointDrawing).

import { t as tr } from '../i18n.js';
import React, { useSyncExternalStore } from 'react';
import { IconButton, ToolOptionsGroup } from '../ui/index.js';

/** Two taps this close in time and place (px on the screen) are a double tap: it finishes the drawing. */
export const DOUBLE_TAP_MS = 400;
export const DOUBLE_TAP_PX = 24;

let drawing = null; // { owner, canFinish, finish, back } or null
const listeners = new Set();

/** `next` is what `owner` (a page's layer) is drawing by touch now, or null; another page's drawing stays. */
export function publishPointDrawing(owner, next) {
  if (!next && drawing?.owner !== owner) return;
  drawing = next ? { owner, ...next } : null;
  for (const listener of [...listeners]) listener();
}

const subscribe = listener => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** What is being drawn by touch: `group` for the bar's row and `confirm`, the props of its Done button; null otherwise. */
export function usePointDrawing() {
  const current = useSyncExternalStore(subscribe, () => drawing, () => null);
  if (!current) return null;
  return {
    group: <ToolOptionsGroup key="points" label={tr("Points")}>
      <IconButton icon="undo-2" label={tr("Remove last point")} onClick={current.back} />
    </ToolOptionsGroup>,
    confirm: { onConfirm: current.finish, confirmDisabled: !current.canFinish },
  };
}

/** Is this press the second tap of a double tap? `last` is the tap before it ({ x, y, at }) or null. */
export function isDoubleTap(last, event) {
  return Boolean(last) && event.timeStamp - last.at < DOUBLE_TAP_MS && Math.hypot(event.clientX - last.x, event.clientY - last.y) < DOUBLE_TAP_PX;
}
