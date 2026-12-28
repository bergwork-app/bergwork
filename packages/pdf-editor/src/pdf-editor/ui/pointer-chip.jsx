import React, { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { cx } from './icon.jsx';
import { layerRoot } from './popover.jsx';

const OFFSET = { x: 18, y: 16 };
const MARGIN = 8;

/**
 * A small dark chip next to the pointer (a HUD): the angle while turning, what Alt+click will select. It never takes
 * the pointer and always stays whole inside the window. `x`/`y` are viewport pixels. It takes the first corner around
 * the pointer that lies in the window and clear of `avoid` (a selector: chips and bars it must not cover) and of
 * `avoidRect`; `away` (a point, e.g. the centre of what turns) puts it on the far side of the pointer, off the object;
 * `side` prefers below (default) or above. `static` renders it in place (gallery).
 */
export function PointerChip({ x = 0, y = 0, side = 'below', away = null, avoid = '', avoidRect = null, children,
  tone = 'default', static: inPlace = false, className, ...rest }) {
  const ref = useRef(null);
  const [position, setPosition] = useState(null);
  useLayoutEffect(() => {
    if (inPlace) return;
    const node = ref.current;
    if (!node) return;
    const width = node.offsetWidth;
    const height = node.offsetHeight;
    const viewWidth = Math.min(window.innerWidth, document.documentElement.clientWidth || Infinity);
    const viewHeight = Math.min(window.innerHeight, document.documentElement.clientHeight || Infinity);
    const obstacles = [];
    if (avoid) {
      for (const other of document.querySelectorAll(avoid)) {
        if (other === node || other.contains(node)) continue;
        const r = other.getBoundingClientRect();
        if (r.width && r.height) obstacles.push(r);
      }
    }
    if (avoidRect) obstacles.push(avoidRect);
    const right = away ? x >= away.x : true;
    const below = away ? y >= away.y : side !== 'above';
    const spots = [];
    for (const dx of right ? [1, -1] : [-1, 1]) {
      for (const dy of below ? [1, -1] : [-1, 1]) {
        spots.push({ left: dx > 0 ? x + OFFSET.x : x - OFFSET.x - width, top: dy > 0 ? y + OFFSET.y : y - OFFSET.y - height });
      }
    }
    const fits = spot => spot.left >= MARGIN && spot.top >= MARGIN && spot.left + width <= viewWidth - MARGIN &&
      spot.top + height <= viewHeight - MARGIN;
    const clear = spot => !obstacles.some(r => spot.left < r.right && spot.left + width > r.left &&
      spot.top < r.bottom && spot.top + height > r.top);
    const spot = spots.find(candidate => fits(candidate) && clear(candidate)) || spots.find(fits) || spots[0];
    const left = Math.max(MARGIN, Math.min(spot.left, viewWidth - width - MARGIN));
    const top = Math.max(MARGIN, Math.min(spot.top, viewHeight - height - MARGIN));
    setPosition(previous => (previous && previous.left === left && previous.top === top ? previous : { left, top }));
  });
  const chip = <span ref={ref} {...rest} role="status" aria-live="polite"
    className={cx('oo-ui-pointer-chip', tone !== 'default' && `is-${tone}`, inPlace && 'is-static', className)}
    style={inPlace ? undefined : { left: position?.left ?? -10000, top: position?.top ?? -10000 }}>
    {children}
  </span>;
  if (inPlace || typeof document === 'undefined') return chip;
  const target = layerRoot(null);
  return target ? createPortal(chip, target) : null;
}
