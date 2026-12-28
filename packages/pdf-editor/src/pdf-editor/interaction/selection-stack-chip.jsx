import React, { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { DEFAULT_AVOID, layerRoot, placePopover, StackSwitcher } from '../ui/index.js';

const GAP = 10;

function obstacles(selector, self) {
  const rects = [];
  for (const node of document.querySelectorAll(selector)) {
    if (node === self || self?.contains(node)) continue;
    const rect = node.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0 && getComputedStyle(node).visibility !== 'hidden') {
      rects.push({ left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom });
    }
  }
  return rects;
}

/**
 * The stack chip next to the selection on the desktop (PDF-A17, variant A): below the selected object, inside the
 * window and clear of the islands and of the mini toolbar; hidden while an object is being dragged. `getAnchor`
 * returns the selection's screen rect (or null when it is gone).
 */
export function SelectionStackChip({ entries, index, onPick, onPreview, getAnchor, shortcuts = true }) {
  const ref = useRef(null);
  const [position, setPosition] = useState(null);
  useLayoutEffect(() => {
    let frame = 0;
    let last = '';
    const update = () => {
      frame = requestAnimationFrame(update);
      const node = ref.current;
      const anchor = getAnchor?.();
      const dragging = Boolean(document.querySelector('[data-interaction-draft="active"]'));
      if (!node || !anchor || dragging) {
        if (last !== 'hidden') { last = 'hidden'; setPosition(null); }
        return;
      }
      const viewport = { width: Math.min(window.innerWidth, document.documentElement.clientWidth || Infinity), height: window.innerHeight };
      const next = placePopover({
        anchor, size: { width: node.offsetWidth, height: node.offsetHeight }, viewport,
        obstacles: obstacles(`${DEFAULT_AVOID}, .oo-pdf-mini-toolbar, .oo-pdf-context-menu`, node),
        side: 'bottom', align: 'start', gap: GAP,
      });
      const key = `${Math.round(next.left)}:${Math.round(next.top)}`;
      if (key !== last) { last = key; setPosition({ left: next.left, top: next.top }); }
    };
    update();
    return () => cancelAnimationFrame(frame);
  }, [getAnchor]);
  if (typeof document === 'undefined') return null;
  const target = layerRoot(null);
  if (!target) return null;
  return createPortal(<div ref={ref} className="oo-pdf-stack-chip" data-ui-avoid=""
    style={{ left: position?.left ?? -10000, top: position?.top ?? -10000, visibility: position ? undefined : 'hidden' }}>
    <StackSwitcher items={entries} index={index} onPick={onPick} onPreview={onPreview} shortcuts={shortcuts} />
  </div>, target);
}
