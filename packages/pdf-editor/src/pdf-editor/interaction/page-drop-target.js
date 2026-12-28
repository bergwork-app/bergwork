// Umbau U5b3: which page a dragged object lands on (the page surface under most of it, else the nearest) and the
// marker of a drag that crosses pages. Moved verbatim out of pdf-tools-shell.jsx.
import { positionWithinGrabArea } from './drag-page-geometry.js';
import { dragOriginPageId } from './drag-composition-identity.js';
import { interactionDraftRuntime } from './draft-runtime.js';

function viewportIntersectionArea(a, b) {
  const left = Math.max(a.left, b.left);
  const right = Math.min(a.right, b.right);
  const top = Math.max(a.top, b.top);
  const bottom = Math.min(a.bottom, b.bottom);
  return Math.max(0, right - left) * Math.max(0, bottom - top);
}

function viewportRectDistance(a, b) {
  const ax = a.left + a.width / 2;
  const ay = a.top + a.height / 2;
  const bx = b.left + b.width / 2;
  const by = b.top + b.height / 2;
  return Math.hypot(ax - bx, ay - by);
}

function pageSurfacesForDrop() {
  return [...document.querySelectorAll('.oo-pdf-sheet[data-page-id] .oo-pdf-page-surface')]
    .map(surface => {
      const sheet = surface.closest('.oo-pdf-sheet[data-page-id]');
      const rect = surface.getBoundingClientRect();
      return {
        pageId: sheet?.dataset.pageId || '',
        rect,
        width: Math.max(1, rect.width),
        height: Math.max(1, rect.height),
        scaleX: Number(surface.pdfPageSize?.width) > 0
          ? rect.width / surface.pdfPageSize.width : null,
        scaleY: Number(surface.pdfPageSize?.height) > 0
          ? rect.height / surface.pdfPageSize.height : null,
      };
    })
    .filter(entry => entry.pageId && entry.rect.width > 1 && entry.rect.height > 1);
}

function bestPageDropTarget(box, fallbackPageId = '', pointer = null) {
  const targets = pageSurfacesForDrop();
  if (!targets.length) return null;
  // The page under the pointer wins, so a drop lands where it is released.
  const underPointer = pointer && targets.find(({ rect }) =>
    pointer.clientX >= rect.left && pointer.clientX < rect.right &&
    pointer.clientY >= rect.top && pointer.clientY < rect.bottom);
  if (underPointer) return underPointer;
  let bestOverlap = null;
  let bestArea = -1;
  for (const target of targets) {
    const area = viewportIntersectionArea(box, target.rect);
    if (
      area > bestArea
      || (area === bestArea && target.pageId === fallbackPageId)
    ) {
      bestArea = area;
      bestOverlap = target;
    }
  }
  if (bestOverlap && bestArea > 0) return bestOverlap;
  return targets.reduce((best, target) => {
    const distance = viewportRectDistance(box, target.rect);
    if (!best || distance < best.distance || (distance === best.distance && target.pageId === fallbackPageId)) {
      return { ...target, distance };
    }
    return best;
  }, null);
}

function snapViewportBoxToPage(box, zoom, fallbackPageId = '', pointer = null) {
  const target = bestPageDropTarget(box, fallbackPageId, pointer);
  if (!target) return null;
  const scaleX = Math.max(0.001, target.scaleX || zoom);
  const scaleY = Math.max(0.001, target.scaleY || zoom);
  const width = box.width / scaleX;
  const height = box.height / scaleY;
  const pageWidth = target.width / scaleX;
  const pageHeight = target.height / scaleY;
  // Objects may lie partly past the page; only a grab area has to stay on it.
  const x = positionWithinGrabArea((box.left - target.rect.left) / scaleX, width, height, pageWidth, scaleX);
  const y = positionWithinGrabArea((box.top - target.rect.top) / scaleY, height, width, pageHeight, scaleY);
  return { pageId: target.pageId, x, y, w: width, h: height };
}

function viewportBoxForPageItem(pageId, item, zoom) {
  const target = pageSurfacesForDrop().find(entry => entry.pageId === pageId);
  if (!target) return null;
  const scaleX = target.scaleX || zoom;
  const scaleY = target.scaleY || zoom;
  return {
    left: target.rect.left + (item.x || 0) * scaleX,
    top: target.rect.top + (item.y || 0) * scaleY,
    right: target.rect.left + ((item.x || 0) + Math.max(1, item.w || 1)) * scaleX,
    bottom: target.rect.top + ((item.y || 0) + Math.max(1, item.h || 1)) * scaleY,
    width: Math.max(1, item.w || 1) * scaleX,
    height: Math.max(1, item.h || 1) * scaleY,
  };
}

export function snapPageItemToBestPage(item, zoom, fallbackPageId = item?.pageId, pointer = null) {
  const box = viewportBoxForPageItem(fallbackPageId, item, zoom);
  if (!box) return null;
  return snapViewportBoxToPage(box, zoom, fallbackPageId, pointer);
}

// A selection has one destination. Its frame still belongs to the source sheet while held, so project
// the grab-area correction back there as well. Keyboard moves do not call this.
export function selectionPageDrop(drag, dx, dy, zoom, pointer) {
  const { bounds, pageAnchor, pageId } = drag;
  const x = bounds.x + dx, y = bounds.y + dy;
  if (!pageAnchor || (x >= 0 && y >= 0 && x + bounds.w <= pageAnchor.pageWidth &&
      y + bounds.h <= pageAnchor.pageHeight)) return null;
  const box = viewportBoxForPageItem(pageId, { ...bounds, x, y }, zoom);
  const target = box && bestPageDropTarget(box, pageId, pointer);
  if (!target || target.pageId === pageId) return null;
  const sx = target.scaleX || zoom, sy = target.scaleY || zoom;
  const rawX = (box.left - target.rect.left) / sx, rawY = (box.top - target.rect.top) / sy;
  const left = positionWithinGrabArea(rawX, bounds.w, bounds.h, target.width / sx, sx);
  const top = positionWithinGrabArea(rawY, bounds.h, bounds.w, target.height / sy, sy);
  return { pageId: target.pageId, dx: left - bounds.x, dy: top - bounds.y,
    previewDx: dx + left - rawX, previewDy: dy + top - rawY };
}

// Preview = drop (PDF-A12): a box the drop keeps on its own page stops at the grab area while it is held, so the
// release does not move it. A box the drop gives to another page follows the pointer (that page shows it).
// Boxes inside their page read no layout here.
export function heldDropPosition(drag, rect, zoom) {
  const pageWidth = Number(drag?.pageAnchor?.pageWidth), pageHeight = Number(drag?.pageAnchor?.pageHeight);
  const x = Number(rect?.x), y = Number(rect?.y);
  const w = Math.max(1, Number(rect?.w) || 1), h = Math.max(1, Number(rect?.h) || 1);
  if (!(pageWidth > 0 && pageHeight > 0) || !Number.isFinite(x) || !Number.isFinite(y) ||
      (x >= 0 && y >= 0 && x + w <= pageWidth && y + h <= pageHeight)) return { x, y };
  const pageId = dragOriginPageId(drag);
  const snap = snapPageItemToBestPage({ x, y, w, h }, zoom, pageId, drag.lastPointer);
  if (!snap || snap.pageId !== pageId) return { x, y };
  return { x: snap.x, y: snap.y };
}

// A move follows the pointer freely. Past its page the drop decides: a box with
// nothing on the page, or one the drop would give to another page, cannot be
// shown by this page's preview. Boxes inside their page read no layout here.
export function trackDropPage(drag, rect, zoom) {
  const pageWidth = Number(drag.pageAnchor?.pageWidth), pageHeight = Number(drag.pageAnchor?.pageHeight);
  const x = Number(rect?.x), y = Number(rect?.y);
  const w = Math.max(1, Number(rect?.w) || 1), h = Math.max(1, Number(rect?.h) || 1);
  let offPage = false, dropTarget = null;
  if (pageWidth > 0 && pageHeight > 0 && !(x >= 0 && y >= 0 && x + w <= pageWidth && y + h <= pageHeight)) {
    const pageId = dragOriginPageId(drag);
    const snap = snapPageItemToBestPage({ x, y, w, h }, zoom, pageId, drag.lastPointer);
    offPage = x + w <= 0 || y + h <= 0 || x >= pageWidth || y >= pageHeight ||
      Boolean(snap && snap.pageId !== pageId);
    // Where the drop puts a box another page takes: that page shows the moved pixels (PDF-A12).
    if (snap && snap.pageId !== pageId) dropTarget = { pageId: snap.pageId, x: snap.x, y: snap.y };
  }
  drag.dropTarget = dropTarget;
  if (offPage === Boolean(drag.destinationOffPage)) return;
  drag.destinationOffPage = offPage;
  if (drag.sheet?.pdfCrossDragFits) {
    drag.sheet.classList.toggle('is-cross-drag-source', offPage);
    // The handles were placed for the clip as it was (draft-runtime followPageEdge).
    interactionDraftRuntime.refreshPageEdges(drag.id);
  }
}

export function beginCrossPageElementDrag(event, enabled = true) {
  if (!enabled) return null;
  const sheet = event.currentTarget?.closest?.('.oo-pdf-sheet');
  const surface = event.currentTarget?.closest?.('.oo-pdf-page-surface');
  const dragged = event.currentTarget?.closest?.('[data-selection-key]') || event.currentTarget;
  const surfaceRect = surface?.getBoundingClientRect?.();
  const draggedRect = dragged?.getBoundingClientRect?.();
  const tolerance = 1;
  const fullyInsidePage = Boolean(surfaceRect && draggedRect &&
    draggedRect.left >= surfaceRect.left - tolerance &&
    draggedRect.top >= surfaceRect.top - tolerance &&
    draggedRect.right <= surfaceRect.right + tolerance &&
    draggedRect.bottom <= surfaceRect.bottom + tolerance);
  // The page clips a move until the object leaves it for another page, which
  // trackDropPage turns on. Oversized scan objects stay clipped even then, so
  // their hidden source extent cannot suddenly cover the editor.
  if (sheet) sheet.pdfCrossDragFits = fullyInsidePage;
  document.body.classList.add('oo-pdf-cross-dragging');
  return sheet || null;
}

export function endCrossPageElementDrag(sheet) {
  if (sheet) sheet.pdfCrossDragFits = false;
  sheet?.classList.remove('is-cross-drag-source');
  document.body.classList.remove('oo-pdf-cross-dragging');
}
