/**
 * Document selection. Upstream (Selection.swift) keeps a CoreGraphics path and combines outlines
 * with CGPath boolean operations, rasterising coverage (nonzero winding, optional antialiasing)
 * whenever an edit is clipped. The browser port stores that coverage directly: a 1-channel raster
 * placed at an integer document offset and not clipped to the canvas, so an outline moved off the
 * canvas and back stays intact, as upstream promises. Boolean modes become per-pixel max/min.
 *
 * `null` on the document means no selection; a selection with no covered pixel is an explicit
 * empty selection that edits must treat as "touch nothing".
 */

import type { Raster } from './raster';

export interface DocumentSelection {
  /** Coverage, 255 = selected. */
  readonly mask: Raster;
  /** Document position of the mask's top-left pixel. */
  readonly x: number;
  readonly y: number;
  readonly antialiased: boolean;
}

export type SelectionMode = 'New' | 'Add' | 'Subtract';
export type LassoKind = 'Freehand' | 'Polygonal' | 'Rectangle' | 'Ellipse';

// Menus query the same immutable mask on every update, including while its pixels are on disk.
const emptyMasks = new WeakMap<Raster, boolean>();

/** True for the explicit-empty selection (as opposed to `null`, which means no selection). */
export function selectionIsEmpty(selection: DocumentSelection): boolean {
  const known = emptyMasks.get(selection.mask);
  if (known !== undefined) return known;
  // A recovered mask may still be entirely on disk. Keep commands available until
  // they hydrate their inputs, then check the actual coverage before editing.
  if (selection.mask.hasSwappedTiles) return false;
  const empty = maskIsEmpty(selection.mask);
  emptyMasks.set(selection.mask, empty);
  return empty;
}

function maskIsEmpty(mask: Raster): boolean {
  for (const tile of mask.tiles) {
    if (!tile) continue;
    for (let i = 0; i < tile.length; i++) if (tile[i] !== 0) return false;
  }
  return true;
}
