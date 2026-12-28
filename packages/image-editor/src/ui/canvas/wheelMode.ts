/**
 * What the mouse wheel does on the canvas: 'zoom' (CAD style, at the pointer; Shift+wheel moves sideways) or
 * 'scroll' (the wheel moves the canvas; Ctrl/⌘+wheel zooms). Trackpad pinches arrive as Ctrl+wheel and zoom in both.
 * Same switch and wording as Fernwork's PDF Tools. Remembered per user in localStorage. Default: Fernwork's Image Pro
 * zooms (like PDF/Image Tools); berg:work Image keeps the Photoshop-style scrolling wheel until decided otherwise.
 */
import { productId } from '../../product';

export type WheelMode = 'zoom' | 'scroll';
const KEY = 'fw-image-wheel-mode';
const listeners = new Set<() => void>();
let chosen: WheelMode | null = null;

function stored(): WheelMode | null {
  try {
    const value = globalThis.localStorage?.getItem(KEY);
    return value === 'zoom' || value === 'scroll' ? value : null;
  } catch { return null; }
}

export function getWheelMode(): WheelMode {
  return chosen ?? stored() ?? (productId() === 'fernwork' ? 'zoom' : 'scroll');
}

export function setWheelMode(mode: WheelMode): void {
  chosen = mode;
  try { globalThis.localStorage?.setItem(KEY, mode); } catch { /* stays in memory */ }
  listeners.forEach((listener) => listener());
}

export function subscribeWheelMode(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
